import { EntryWriterService } from '@common/v1/entry-writer.service';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { DeviceIngestService } from '@modules/device-protocol/device-ingest.service';
import { DevicePublisherService } from '@modules/device-protocol/device-publisher.service';
import { DeviceRegistrationService } from '@modules/device-protocol/device-registration.service';
import { HardwareReportService } from '@modules/device-protocol/hardware-report.service';
import { DeviceSample } from '@modules/device-protocol/device-sinks';
import { decodeCapabilities, decodeLightHold, decodeSockets } from '@modules/device-protocol/sockets';
import { MqttClientService } from '@modules/mqtt/mqtt-client.service';
import { hashDevicePassword } from '@utils/devicepassword';
import { Published, recordingMqtt } from './support/device-stack';
import { useV1TestDatabase } from './support/v1-database';

/**
 * The boundary between a device's vocabulary and the model.
 *
 * Everything asserted here is a translation that only this module makes: epoch
 * seconds into an instant and device field names into metrics, the chunked
 * socket table into rows, a typed command into the words the firmware reads, a
 * reported camera into a camera of its own. None of it has an HTTP surface the
 * black-box suite could drive - a device speaks MQTT - and every one of them is
 * frozen by hardware in the field.
 */

const DEVICE = 'sim-controller-1';
const OWNER = 'user-1';

const db = useV1TestDatabase();
let published: Published[];
let mqtt: MqttClientService;
let ingest: DeviceIngestService;
let publisher: DevicePublisherService;
let registration: DeviceRegistrationService;
let samples: { deviceId: string; sample: DeviceSample }[];
let metrics: { deviceId: string; values: Record<string, number>; outputs: Record<string, number> }[];
let seen: string[];
let firmwareReports: string[];

const device = (fields: Partial<StoredDevice> = {}) => db.devices.create({ id: DEVICE, type: 'controller', ownerId: OWNER, ...fields });

const messageOn = (topic: string, payload: unknown) =>
  ingest.handle(`/devices/${DEVICE}/${topic}`, typeof payload === 'string' ? payload : JSON.stringify(payload));

const stored = () => db.devices.findOne({ id: DEVICE }).lean<StoredDevice>();

/** The device's target record, oldest first, without the ids and instants every write draws for itself. */
const recordOf = async () =>
  (await db.targetChanges.find({}).sort({ at: 1, _id: 1 }).lean()).map(row => ({ deviceId: row.deviceId, targets: row.targets }));

const targets = (over: { day?: { temperature: number | null; humidity: number | null }; co2?: number }) => ({
  day: over.day ?? { temperature: null, humidity: null },
  night: { temperature: null, humidity: null },
  co2: over.co2 ?? null,
});

beforeEach(async () => {
  await db.reset();
  samples = [];
  metrics = [];
  seen = [];
  firmwareReports = [];

  ({ mqtt, published } = recordingMqtt());

  publisher = new DevicePublisherService(db.devices, mqtt);
  const hardware = new HardwareReportService(db.devices, db.cameras);
  registration = new DeviceRegistrationService(db.devices, db.deviceClasses, db.claimCodes, {
    enableSelfRegistration: true,
    selfRegistrationPassword: 'join-me',
  } as never);

  ingest = new DeviceIngestService(
    db.devices,
    db.cameras,
    db.targetChanges,
    mqtt,
    publisher,
    hardware,
    new EntryWriterService(db.entries),
    { writeSample: async (deviceId, sample) => void samples.push({ deviceId, sample }) },
    { onSample: async sample => void metrics.push({ deviceId: sample.deviceId, values: sample.values, outputs: sample.outputs }) },
    null,
    { onDeviceSeen: deviceId => void seen.push(deviceId), onFirmwareReported: (_, firmwareId) => void firmwareReports.push(firmwareId) },
  );
});

describe('what a device reports', () => {
  it('dates a bulk reading by the device and names its fields by the contract', async () => {
    await device();

    await messageOn('bulk', {
      sensors: { temperature: 24.6, leaf_temperature: 22.1, sensor_type: 2 },
      outputs: { light: 100, 'fan-internal': 40, spindle: 1 },
      timestamp: 1758100000,
    });

    expect(samples[0].sample.measuredAt).toEqual(new Date(1758100000 * 1000));
    // Stored as the device names them, diagnostics included; evaluated under the
    // names the contract gives them, which has no name for `sensor_type`.
    expect(samples[0].sample.sensors).toEqual({ temperature: 24.6, leaf_temperature: 22.1, sensor_type: 2 });
    expect(samples[0].sample.outputs).toEqual({ light: 100, 'fan-internal': 40, spindle: 1 });
    expect(metrics[0].values).toEqual({ temperature: 24.6, leafTemperature: 22.1 });
    // The outputs are named the same way, and an output the API names nothing
    // for is no more evaluated than a diagnostic sensor is.
    expect(metrics[0].outputs).toEqual({ light: 100, fanInternal: 40 });
    expect(seen).toEqual([DEVICE]);
  });

  it('keeps a controller´s "no CO2 sensor fitted" figure out of the store', async () => {
    await device();

    // The protocol says -1 is how a controller with no SCD sensor says there is
    // none, and a plug with no CO2 hardware at all writes a flat zero. Neither
    // is a concentration, so neither is stored or evaluated - while the
    // temperature that came in the same message is both.
    await messageOn('bulk', { sensors: { temperature: 24.6, co2: -1 }, outputs: {}, timestamp: 1758100000 });
    await messageOn('bulk', { sensors: { temperature: 24.7, co2: 0 }, outputs: {}, timestamp: 1758100030 });

    expect(samples[0].sample.sensors).toEqual({ temperature: 24.6 });
    expect(samples[1].sample.sensors).toEqual({ temperature: 24.7 });
    expect(metrics.map(sample => sample.values)).toEqual([{ temperature: 24.6 }, { temperature: 24.7 }]);
  });

  describe('a socket without a reading', () => {
    const outputs = { relais: 1 };
    const ofSocket = async (sensors: Record<string, number>) => {
      await messageOn('bulk', { sensors, outputs, timestamp: 1758100000 });
      return { stored: samples[0].sample, evaluated: { values: metrics[0].values, outputs: metrics[0].outputs } };
    };

    it.each([
      ['no sensor since it started', { temperature: 0, humidity: 0, co2: 0, sensor_type: 0 }],
      ['its last values once the sensor failed', { temperature: 24.6, humidity: 55, co2: 800, sensor_type: 0 }],
      ['a CO2 sensor found but not read yet', { temperature: 0, humidity: 0, co2: 0, sensor_type: 2 }],
      ['zeros handed on by the socket it is plugged into', { temperature: 0, humidity: 0, co2: 0, sensor_type: 3 }],
    ])('stores and evaluates its relay alone: %s', async (_, sensors) => {
      await device({ type: 'plug' });

      const { stored, evaluated } = await ofSocket(sensors);

      expect(stored.sensors).toEqual({ sensor_type: sensors.sensor_type });
      expect(stored.outputs).toEqual(outputs);
      expect(evaluated.values).toEqual({});
      expect(evaluated.outputs).toEqual({ relais: 1 });
    });

    it('keeps a reading, freezing or bone dry air included', async () => {
      await device({ type: 'plug' });

      expect((await ofSocket({ temperature: 0, humidity: 71, co2: 0, sensor_type: 1 })).evaluated.values).toEqual({ temperature: 0, humidity: 71 });
      samples = [];
      metrics = [];
      expect((await ofSocket({ temperature: 24.6, humidity: 0, co2: 800, sensor_type: 3 })).stored.sensors).toEqual({
        temperature: 24.6,
        humidity: 0,
        co2: 800,
        sensor_type: 3,
      });
    });

    it('leaves a controller´s last values to its alarms', async () => {
      await device();

      expect((await ofSocket({ temperature: 24.6, humidity: 55, co2: 800, sensor_type: 0 })).evaluated.values).toEqual({
        temperature: 24.6,
        humidity: 55,
        co2: 800,
      });
    });
  });

  it('keeps a controller´s "no CO2 valve" figure out of the store', async () => {
    await device();

    // The firmware writes -1 into an unsigned field, so absence arrives as
    // 0xFFFFFFFF. The lamp beside it is a real output and stays.
    await messageOn('bulk', { sensors: {}, outputs: { co2: 4294967295, light: 100 }, timestamp: 1758100000 });

    expect(samples[0].sample.outputs).toEqual({ light: 100 });
    expect(metrics[0].outputs).toEqual({ light: 100 });
  });

  it('stores a CO2 valve that really opened', async () => {
    await device();

    // The output is a count of open ticks since the last publish, so zero is a
    // valve that stayed shut and is as much a state as any other.
    await messageOn('bulk', { sensors: {}, outputs: { co2: 0 }, timestamp: 1758100000 });
    await messageOn('bulk', { sensors: {}, outputs: { co2: 240 }, timestamp: 1758100030 });

    expect(samples.map(one => one.sample.outputs)).toEqual([{ co2: 0 }, { co2: 240 }]);
  });

  it('stores the CO2 a fitted sensor really measured', async () => {
    await device();

    await messageOn('bulk', { sensors: { co2: 412 }, outputs: {}, timestamp: 1758100000 });

    expect(samples[0].sample.sensors).toEqual({ co2: 412 });
    expect(metrics[0].values).toEqual({ co2: 412 });
  });

  it('records a reading that arrives on status at server time', async () => {
    await device();
    const before = Date.now();

    // No firmware build sends one; the simulator does, and the timestamp it
    // carries has always been discarded.
    await messageOn('status', { sensors: { temperature: 20 }, outputs: {}, timestamp: 1 });

    expect(samples[0].sample.measuredAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('takes a bare value from a device in custom-MQTT mode and drops it', async () => {
    await device();

    await messageOn('status/sensors/temperature', '23.5');

    expect(samples).toEqual([]);
    // It counts as alive all the same: something published, so something is there.
    expect(seen).toEqual([DEVICE]);
    expect((await stored())?.state.lastSeenAt).not.toBeNull();
  });

  it('hears a device nobody owns without recording what it measured', async () => {
    await device({ ownerId: null });

    await messageOn('bulk', { sensors: { temperature: 21 }, outputs: {}, timestamp: 1758100000 });

    expect(samples).toEqual([]);
    expect((await stored())?.state.lastSeenAt).not.toBeNull();
  });

  it('answers a fetch with the configuration it holds, and with nothing when it holds none', async () => {
    await device();
    await messageOn('fetch', { firmware_id: 'build-1' });
    expect(published).toEqual([]);

    await db.devices.updateOne({ id: DEVICE }, { $set: { configuration: { day: { temperature: 27 } } } });
    await messageOn('fetch', { firmware_id: 'build-1' });

    expect(published).toEqual([{ topic: `/devices/${DEVICE}/configuration`, message: '{"day":{"temperature":27}}\n' }]);
  });

  /**
   * A device registered afresh, or a database restored from before it was set
   * up, holds no configuration, and the device only ever published its own
   * after a change on its menu - so the screens waited for it forever.
   */
  it('takes the settings a fetch carries when it holds no configuration', async () => {
    await device();

    await messageOn('fetch', { firmware_id: 'build-1', configuration: { day: { temperature: 26 }, workmode: 'small' } });

    expect((await stored())?.configuration).toEqual({ day: { temperature: 26 }, workmode: 'small' });
    expect(published).toEqual([]);
  });

  it('never lets the settings a fetch carries replace a configuration it holds, and sends its own down', async () => {
    await device({ configuration: { day: { temperature: 27 }, workmode: 'small' } });

    // A device that missed a change while its connection was down reconnects with what it had before.
    await messageOn('fetch', { firmware_id: 'build-1', configuration: { day: { temperature: 22 }, workmode: 'off' } });

    expect((await stored())?.configuration).toEqual({ day: { temperature: 27 }, workmode: 'small' });
    expect(published).toEqual([{ topic: `/devices/${DEVICE}/configuration`, message: '{"day":{"temperature":27},"workmode":"small"}\n' }]);
  });

  it('keeps a configuration saved between reading the device and taking the settings its fetch carries', async () => {
    await device();
    const before = await stored();
    await db.devices.updateOne({ id: DEVICE }, { $set: { configuration: { day: { temperature: 27 } } } });

    const fetch = (ingest as unknown as { fetch(device: StoredDevice, payload: string): Promise<void> }).fetch.bind(ingest);
    await fetch(before!, JSON.stringify({ firmware_id: 'build-1', configuration: { day: { temperature: 22 } } }));

    expect((await stored())?.configuration).toEqual({ day: { temperature: 27 } });
    expect(await recordOf()).toEqual([]);
  });

  /**
   * A setting changed on the device's own knob while it was offline: before,
   * the cloud's copy won on every reconnect and the change was taken back.
   * The later of the two copies wins now, dated by the age the device sends.
   */
  it('keeps the settings a fetch carries when the device changed them later than the cloud´s copy, and sends them back', async () => {
    const changedAt = new Date(Date.now() - 30 * 60_000);
    await device({ configuration: { day: { temperature: 24 }, workmode: 'small' }, configurationChangedAt: changedAt });

    await messageOn('fetch', { firmware_id: 'build-1', configuration: { day: { temperature: 25 }, workmode: 'small' }, configuration_age: 600 });

    const now = await stored();
    expect(now?.configuration).toEqual({ day: { temperature: 25 }, workmode: 'small' });
    expect(now?.configurationChangedAt?.getTime()).toBeGreaterThan(changedAt.getTime());
    // The reply is how the device learns the cloud heard: it is sent even though nothing needed putting right.
    expect(published).toEqual([{ topic: `/devices/${DEVICE}/configuration`, message: '{"day":{"temperature":25},"workmode":"small"}\n' }]);
    expect(await recordOf()).toEqual([{ deviceId: DEVICE, targets: targets({ day: { temperature: 25, humidity: null } }) }]);
  });

  it('keeps its own copy when the cloud changed it later than the device changed its settings', async () => {
    await device({ configuration: { day: { temperature: 27 }, workmode: 'small' }, configurationChangedAt: new Date(Date.now() - 5 * 60_000) });

    await messageOn('fetch', { firmware_id: 'build-1', configuration: { day: { temperature: 25 }, workmode: 'small' }, configuration_age: 600 });

    expect((await stored())?.configuration).toEqual({ day: { temperature: 27 }, workmode: 'small' });
    expect(published).toEqual([{ topic: `/devices/${DEVICE}/configuration`, message: '{"day":{"temperature":27},"workmode":"small"}\n' }]);
  });

  it('keeps its own copy when the device cannot say how old its change is', async () => {
    for (const age of [undefined, -5, '600', null]) {
      await db.reset();
      published.length = 0;
      await device({ configuration: { day: { temperature: 27 } }, configurationChangedAt: new Date(Date.now() - 60 * 60_000) });

      await messageOn('fetch', { firmware_id: 'build-1', configuration: { day: { temperature: 25 } }, configuration_age: age });

      expect((await stored())?.configuration).toEqual({ day: { temperature: 27 } });
      expect(published).toEqual([{ topic: `/devices/${DEVICE}/configuration`, message: '{"day":{"temperature":27}}\n' }]);
    }
  });

  it('keeps a save that lands between reading the device and taking its later change', async () => {
    await device({ configuration: { day: { temperature: 24 } }, configurationChangedAt: new Date(Date.now() - 30 * 60_000) });
    const before = await stored();
    await db.devices.updateOne({ id: DEVICE }, { $set: { configuration: { day: { temperature: 27 } }, configurationChangedAt: new Date() } });

    const fetch = (ingest as unknown as { fetch(device: StoredDevice, payload: string): Promise<void> }).fetch.bind(ingest);
    await fetch(before!, JSON.stringify({ firmware_id: 'build-1', configuration: { day: { temperature: 25 } }, configuration_age: 600 }));

    expect((await stored())?.configuration).toEqual({ day: { temperature: 27 } });
  });

  it('dates the cloud´s copy when a device upload changes it, and not when it says what the cloud has', async () => {
    const changedAt = new Date(Date.now() - 60 * 60_000);
    await device({ configuration: { day: { temperature: 24 } }, configurationChangedAt: changedAt });

    await messageOn('configuration', { day: { temperature: 24 } });
    expect((await stored())?.configurationChangedAt).toEqual(changedAt);

    await messageOn('configuration', { day: { temperature: 25 } });
    expect((await stored())?.configurationChangedAt?.getTime()).toBeGreaterThan(changedAt.getTime());
  });

  it('takes nothing from a fetch whose settings are not a document', async () => {
    await device();

    await messageOn('fetch', { firmware_id: 'build-1', configuration: '{"day":{"temperature":26}}' });

    expect((await stored())?.configuration).toBeNull();
  });

  /**
   * A command is published once and the broker keeps none, so maintenance sent
   * while a device was reconnecting was lost, while every screen went on saying
   * its heater was parked. The fetch that follows a reconnect says it again,
   * for what is left of the window.
   */
  it('tells a reconnecting device what is left of a maintenance window it may have missed', async () => {
    await device({ state: { maintenanceUntil: new Date(Date.now() + 7.5 * 60_000) } as never });

    await messageOn('fetch', { firmware_id: 'build-1' });

    expect(published).toEqual([{ topic: `/devices/${DEVICE}/command`, message: '{"action":"maintenance","durationMinutes":7}' }]);
  });

  it('says nothing of a window that has run out, or has less than a minute left', async () => {
    await device({ state: { maintenanceUntil: new Date(Date.now() + 30_000) } as never });
    await messageOn('fetch', { firmware_id: 'build-1' });

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.maintenanceUntil': new Date(Date.now() - 60_000) } });
    await messageOn('fetch', { firmware_id: 'build-1' });

    expect(published).toEqual([]);
  });

  it('records the build a device came back running, after saying so', async () => {
    await device({ state: { firmwareId: 'build-1' } as never });

    await messageOn('fetch', { firmware_id: 'build-2' });

    expect(firmwareReports).toEqual(['build-2']);
    expect((await stored())?.state.firmwareId).toBe('build-2');
  });

  it('overwrites its copy of the configuration when the device reports one', async () => {
    await device({ configuration: { day: { temperature: 25 } } });

    await messageOn('configuration', { day: { temperature: 28 }, workmode: 'breed' });

    expect((await stored())?.configuration).toEqual({ day: { temperature: 28 }, workmode: 'breed' });
  });

  it('records the targets it reports where they moved, and nothing for its own echo of them', async () => {
    await device({ configuration: { day: { temperature: 25 } } });

    await messageOn('configuration', { day: { temperature: 28 }, workmode: 'breed' });
    // What the cloud sends comes back on the same topic, and moved nothing.
    await messageOn('configuration', { day: { temperature: 28 }, workmode: 'breed' });

    expect(await recordOf()).toEqual([{ deviceId: DEVICE, targets: targets({ day: { temperature: 28, humidity: null } }) }]);
  });

  it('records a change of the work mode, which decides whose figures hold, with the cycle it leaves', async () => {
    await device({ configuration: { day: { temperature: 28 }, workmode: 'breed' } });

    await messageOn('configuration', { day: { temperature: 28 }, workmode: 'small' });

    const [row] = await db.targetChanges.find({ deviceId: DEVICE }).lean();
    expect(row).toMatchObject({
      targets: targets({ day: { temperature: 28, humidity: null } }),
      cycle: { workmode: 'small', day: 21600, night: 79200 },
    });
  });
});

describe('what a device logs', () => {
  it('writes a line to the timeline with the space the device stands in', async () => {
    await device({ spaceId: 'space-1' });

    await messageOn('log', { severity: 0, message: 'message-device-booted:POWERON' });

    const entry = await db.entries.findOne({ deviceId: DEVICE }).lean();
    expect(entry).toMatchObject({
      kind: 'system',
      source: 'device',
      spaceId: 'space-1',
      message: { key: 'message-device-booted', params: ['POWERON'] },
    });
  });

  it('silences its own alarms for as long as the device says it is being worked on', async () => {
    await device();
    const before = Date.now();

    await messageOn('log', { severity: 0, message: 'message-maintenance-mode-activated-remote:30' });

    const until = (await stored())?.state.maintenanceUntil;
    expect(until?.getTime()).toBeGreaterThanOrEqual(before + 30 * 60 * 1000);
  });

  /** The window was told for whole minutes, rounded down: taken from the device's echo, "bis 09:46" became "bis 09:45". */
  it('keeps the end it handed out when the device says the window back in whole minutes', async () => {
    const handed = new Date(Date.now() + 14 * 60_000 + 45_000);
    await device({ state: { maintenanceUntil: handed } as never });

    await messageOn('log', { severity: 0, message: 'message-maintenance-mode-activated-remote:14' });
    expect((await stored())?.state.maintenanceUntil?.getTime()).toBe(handed.getTime());

    // A window the device itself opened for longer moves the end.
    await messageOn('log', { severity: 0, message: 'message-maintenance-mode-activated:20' });
    expect((await stored())?.state.maintenanceUntil?.getTime()).toBeGreaterThan(handed.getTime() + 5 * 60_000);
  });

  /**
   * Ended on the device's menu a minute after it was started, the window stayed open in the cloud, and every reboot
   * after that sent the fridge the rest of it again (`…-remote:21`, `…-remote:12`).
   */
  it('closes the window when the device says it ended, and sends none of it again on the next fetch', async () => {
    await device({ state: { maintenanceUntil: new Date(Date.now() + 29 * 60_000) } as never });
    const before = Date.now();

    await messageOn('log', { severity: 0, message: 'message-maintenance-mode-activated:0' });

    const until = (await stored())?.state.maintenanceUntil;
    expect(until?.getTime()).toBeGreaterThanOrEqual(before);
    expect(until?.getTime()).toBeLessThanOrEqual(Date.now());

    await messageOn('fetch', { firmware_id: 'build-1' });
    expect(published).toEqual([]);
  });

  /** An end stamped twice would start the alarms' settle again; the echo of the cloud's own end changes nothing. */
  it('leaves a window that is already over as it is when the device says it ended', async () => {
    const ended = new Date(Date.now() - 5 * 60_000);
    await device({ state: { maintenanceUntil: ended } as never });

    await messageOn('log', { severity: 0, message: 'message-maintenance-mode-activated-remote:0' });
    expect((await stored())?.state.maintenanceUntil?.getTime()).toBe(ended.getTime());

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.maintenanceUntil': null } });
    await messageOn('log', { severity: 0, message: 'message-maintenance-mode-activated:0' });
    expect((await stored())?.state.maintenanceUntil).toBeNull();
  });

  it('keeps a hardware report out of the diary and in the device', async () => {
    await device();

    await messageOn('log', { severity: 0, message: 'hardware-info:co2=on' });

    expect(await db.entries.countDocuments()).toBe(0);
    expect((await stored())?.state.hardware).toEqual({ co2: 'on' });
  });

  it('keeps no CO2 report from a fridge, which always has its sensor', async () => {
    await device({ type: 'fridge' });

    await messageOn('log', { severity: 0, message: 'hardware-info:co2=off' });

    expect((await stored())?.state.hardware ?? {}).not.toHaveProperty('co2');
  });

  it('drops a successful capture, and a failed one until the camera says to keep it', async () => {
    await device();
    await messageOn('log', { severity: 0, message: 'message-cam-capture:ok res=1280x720' });
    await messageOn('log', { severity: 1, message: 'message-cam-capture:incomplete res=1280x720 bytes=0' });
    await messageOn('log', { severity: 1, message: 'message-aux-command-failed:cam_capture' });
    expect(await db.entries.countDocuments()).toBe(0);

    await db.cameras.create({ id: 'camera-1', ownerId: OWNER, kind: 'terpcam_controller', deviceId: DEVICE, name: 'Cam', logErrors: true });
    await messageOn('log', { severity: 1, message: 'message-cam-capture:incomplete res=1280x720 bytes=0' });

    // A line about the camera is attached to the camera it is about.
    expect(await db.entries.findOne({}).lean()).toMatchObject({ cameraId: 'camera-1', severity: 'warning' });
  });

  it('counts a still the device could not take as a failed capture, and any other refused command as the device´s', async () => {
    await device();
    await db.cameras.create({ id: 'camera-1', ownerId: OWNER, kind: 'terpcam_controller', deviceId: DEVICE, name: 'Cam', logErrors: false });
    await messageOn('log', { severity: 1, message: 'message-aux-command-failed:cam_capture' });
    await messageOn('log', { severity: 1, message: 'message-aux-command-failed:socket_set:heater' });
    expect(await db.entries.find({}, { cameraId: 1, message: 1 }).lean()).toEqual([
      expect.objectContaining({ cameraId: null, message: { key: 'message-aux-command-failed', params: ['socket_set:heater'] } }),
    ]);

    await db.cameras.updateOne({ id: 'camera-1' }, { $set: { logErrors: true } });
    await messageOn('log', { severity: 1, message: 'message-aux-command-failed:cam_capture' });
    expect(await db.entries.findOne({ 'message.params': 'cam_capture' }).lean()).toMatchObject({ cameraId: 'camera-1' });
  });
});

describe('the hardware report', () => {
  const report = (line: string) => messageOn('log', { severity: 0, message: `hardware-info:${line}` });

  it('never stores the camera credentials it is told', async () => {
    await device();

    await report('webcam_did=ABCD1234');
    await report('webcam_pwd=hunter2');
    await report('webcam_url=rtsp://user:pw@192.168.1.9:554/1');

    // They would be handed out with the sockets; the password belongs to the
    // camera, where nothing serialises it, and nothing reads the stored URL.
    expect(Object.keys((await stored())?.state.hardware ?? {})).toEqual(['webcam_did']);
    expect((await db.cameras.findOne({ deviceId: DEVICE }).select('+secret').lean())?.secret).toBe('hunter2');
  });

  it('makes the camera a controller pairs a camera of its own, with its year of Premium', async () => {
    await device({ spaceId: 'space-1', name: 'Tent' });

    await report('webcam_did=ABCD1234');

    const camera = await db.cameras.findOne({ deviceId: DEVICE }).lean();
    expect(camera).toMatchObject({ kind: 'terpcam_controller', did: 'ABCD1234', spaceId: 'space-1', name: 'Terp Cam', ownerId: OWNER });
    expect(camera?.entitlement.grant).toBe('included');
    expect(camera?.entitlement.validUntil?.getTime()).toBeGreaterThan(Date.now());
  });

  it('names a camera it pairs "Terp Cam", whatever the device is called, and leaves a name given before alone', async () => {
    await device({ spaceId: 'space-1', name: 'controller' });

    await report('webcam_did=TCAM00A41C');
    expect((await db.cameras.findOne({ deviceId: DEVICE }).lean())?.name).toBe('Terp Cam');

    // Paired again after being renamed: the row comes back with the name it carries.
    await db.cameras.updateOne({ deviceId: DEVICE }, { $set: { name: 'Zeltkamera' } });
    await report('webcam_did=TCAM00B52D');
    expect((await db.cameras.findOne({ deviceId: DEVICE }).lean())?.name).toBe('Zeltkamera');
  });

  it('retires the camera when the device says it has none, and gives it back its year when it is paired again', async () => {
    await device();
    await report('webcam_did=ABCD1234');
    const granted = (await db.cameras.findOne({ deviceId: DEVICE }).lean())?.entitlement.validUntil;

    await report('webcam_did=none');
    expect((await db.cameras.findOne({ deviceId: DEVICE }).lean())?.removedAt).not.toBeNull();

    await report('webcam_did=ABCD1234');
    const camera = await db.cameras.findOne({ deviceId: DEVICE }).lean();
    expect(camera?.removedAt).toBeNull();
    // The year is not restarted by re-pairing, and the pictures keep their camera.
    expect(camera?.entitlement.validUntil).toEqual(granted);
    expect(await db.cameras.countDocuments()).toBe(1);
  });

  it('keeps no camera for a device nobody owns', async () => {
    await device({ ownerId: null });

    await report('webcam_did=ABCD1234');

    expect(await db.cameras.countDocuments()).toBe(0);
  });

  it('forgets the chunks of a table that has shrunk', async () => {
    await device();
    await report('sockets_n=4');
    await report('socket_list0=heater|AA|10.0.0.1,heater|BB|10.0.0.2,light|CC|10.0.0.3');
    await report('socket_list1=co2|DD|10.0.0.4');

    await report('sockets_n=2');

    const hardware = (await stored())?.state.hardware ?? {};
    expect(hardware.socket_list1).toBeUndefined();
    expect(hardware.socket_list0).toBeDefined();
  });

  it('stamps a socket row that was seen to change state', async () => {
    await device();
    await report('sockets_n=1');
    await report('socket_list0=heater|AA|10.0.0.1|on');
    expect((await stored())?.state.socketStateChangedAt).toEqual({});

    await report('socket_list0=heater|AA|10.0.0.1|off');

    expect((await stored())?.state.socketStateChangedAt['0']).toBeInstanceOf(Date);
    // An override's row carries the seconds it has left and never an instant,
    // so when the table arrived is what those seconds are read against.
    expect((await stored())?.state.socketsReportedAt).toBeInstanceOf(Date);
  });

  it('stamps when the hold on the light output arrived', async () => {
    await device();

    await report('light_hold=on@600');

    const state = (await stored())?.state;
    expect(state?.hardware.light_hold).toBe('on@600');
    // The value carries the seconds the hold had left, so the instant it arrived is what they count from.
    expect(state?.lightHoldReportedAt).toBeInstanceOf(Date);
  });

  it('stamps a socket that stopped answering, so the row can say since when', async () => {
    await device();
    await report('sockets_n=1');
    await report('socket_list0=heater|AA|10.0.0.1|on');

    // A socket that stops answering says nothing rather than repeating what it
    // was last told, and how long it has been quiet is the rest of that fact.
    await report('socket_list0=heater|AA|10.0.0.1||');

    expect((await stored())?.state.socketStateChangedAt['0']).toBeInstanceOf(Date);
  });

  it('stamps nothing when a build starts reporting the state column', async () => {
    await device();
    await report('sockets_n=1');
    await report('socket_list0=heater|AA|10.0.0.1');

    await report('socket_list0=heater|AA|10.0.0.1|on');

    expect((await stored())?.state.socketStateChangedAt).toEqual({});
  });

  it('forgets when a slot changed state once another socket sits in it', async () => {
    await device();
    await report('sockets_n=1');
    await report('socket_list0=heater|AA|10.0.0.1|on');
    await report('socket_list0=heater|AA|10.0.0.1|off');
    expect((await stored())?.state.socketStateChangedAt['0']).toBeInstanceOf(Date);

    // A stamp is keyed by slot, and a slot outlives the socket that sat in it.
    await report('socket_list0=pump|BB|10.0.0.2|on');
    expect((await stored())?.state.socketStateChangedAt).toEqual({});

    await report('sockets_n=0');
    expect((await stored())?.state.socketStateChangedAt).toEqual({});
  });
});

describe('the socket table', () => {
  it('reads a chunked table into the slots a command addresses', async () => {
    const sockets = decodeSockets({
      sockets_n: '4',
      socket_list0: 'heater|4C7525A1B2C3|192.168.1.60,heater|4C7525A1B2C4|192.168.1.62,light|4C7525A1B2C5|192.168.1.61',
      socket_list1: 'co2|4C7525A1B2C6|192.168.1.63|on|override=off@120',
    });

    expect(sockets.map(socket => [socket.slot, socket.role, socket.address])).toEqual([
      [0, 'heater', '192.168.1.60'],
      [1, 'heater', '192.168.1.62'],
      [2, 'light', '192.168.1.61'],
      [3, 'co2', '192.168.1.63'],
    ]);
    expect(sockets[3].override?.state).toBe('off');
    expect(sockets[0].state).toBe('unknown');
  });

  it('answers the older summary with the role as the address', () => {
    const sockets = decodeSockets({ sockets: 'heater,light', socket_ips: 'heater@192.168.1.60,light@192.168.1.61' });

    expect(sockets).toHaveLength(2);
    expect(sockets[0]).toMatchObject({ slot: -1, role: 'heater', address: '192.168.1.60', state: 'unknown' });
  });

  it('offers a build that announces nothing the roles every build knows', () => {
    const capabilities = decodeCapabilities({ sockets: 'none' });

    expect(capabilities).toMatchObject({ socketOverride: false, socketTimer: false, lightOverride: false });
    // The empty role leads every list: it is how a socket is handed back, and no build announces it.
    expect(capabilities.roles).toEqual(['', 'dehumidifier', 'heater', 'light', 'secondary_light', 'co2']);
  });

  it('reads what a build announces', () => {
    const capabilities = decodeCapabilities({ caps: 'socket_override,socket_timer', socket_roles: 'heater,pump', socket_pulse: 'heater:300' });

    expect(capabilities).toMatchObject({ socketOverride: true, socketTimer: true, lightOverride: false, roles: ['', 'heater', 'pump'] });
    expect(capabilities.pulseSeconds).toEqual({ heater: 300 });
  });

  it('reads the hold on the light output against the instant it arrived', () => {
    const at = new Date('2026-11-13T10:00:00Z');
    const caps = 'socket_override,light_override,light_hold';

    expect(decodeLightHold({ caps, light_hold: 'off@120' }, at)).toEqual({
      override: { state: 'off', validUntil: '2026-11-13T10:02:00.000Z' },
      reportedAt: at.toISOString(),
    });
    expect(decodeLightHold({ caps, light_hold: 'none' }, at)).toEqual({ override: null, reportedAt: at.toISOString() });
    expect(decodeCapabilities({ caps }).lightHold).toBe(true);
  });

  it('reads no hold on the light output from a build that does not announce it', () => {
    const at = new Date('2026-11-13T10:00:00Z');

    // A device put back on an older build stops announcing the hold, and what the newer one last said stays stored.
    expect(decodeLightHold({ caps: 'socket_override,light_override', light_hold: 'on@600' }, at)).toBeNull();
    expect(decodeLightHold({ caps: 'light_hold' }, at)).toBeNull();
    expect(decodeLightHold({ caps: 'light_hold', light_hold: 'on@600' }, null)).toBeNull();
  });
});

describe('what the cloud tells a device', () => {
  const sent = () => JSON.parse(published[0].message);

  it('counts a maintenance window in the minutes the device understands', async () => {
    await device();

    await publisher.command(DEVICE, { kind: 'maintenance', forSeconds: 1800 });

    expect(sent()).toEqual({ action: 'maintenance', durationMinutes: 30 });
    // The window is kept here as well, so it survives a device that never heard.
    expect((await stored())?.state.maintenanceUntil).not.toBeNull();
  });

  it('adds a socket to a role when no slot is named, and configures the named one otherwise', async () => {
    await device({ state: { hardware: { sockets_n: '3', socket_list0: 'heater|AA|10.0.0.1,light|BB|10.0.0.2,heater|CC|10.0.0.3' } } as never });

    await publisher.command(DEVICE, { kind: 'socket_set', slot: null, role: 'heater', address: '10.0.0.9', credentials: null, timer: null });
    expect(sent()).toEqual({ action: 'socket_set', role: 'heater', ip: '10.0.0.9', append: true });

    published.length = 0;
    await publisher.command(DEVICE, {
      kind: 'socket_set',
      slot: 2,
      role: 'heater',
      address: '10.0.0.9',
      credentials: { username: 'admin', password: '' },
      timer: null,
    });
    // An empty password puts the socket back on the device's default; leaving
    // the pair out keeps whatever it had.
    expect(sent()).toEqual({ action: 'socket_set', role: 'heater', ip: '10.0.0.9', slot: 2, user: 'admin', password: '' });
  });

  it('refuses a slot the device reports no socket in, rather than sending one it would drop', async () => {
    await device({ state: { hardware: { sockets_n: '1', socket_list0: 'heater|AA|10.0.0.1' } } as never });

    await expect(
      publisher.command(DEVICE, { kind: 'socket_set', slot: 4, role: 'heater', address: '10.0.0.9', credentials: null, timer: null }),
    ).rejects.toThrow(/no socket in slot 4/);
    expect(published).toEqual([]);
  });

  it('sends nothing a device has not announced it understands', async () => {
    await device({ state: { hardware: { socket_roles: 'heater' } } as never });

    await expect(
      publisher.command(DEVICE, { kind: 'socket_set', slot: null, role: 'pump', address: '10.0.0.9', credentials: null, timer: null }),
    ).rejects.toThrow(/has not announced/);
    await expect(
      publisher.command(DEVICE, { kind: 'socket_override', subject: { type: 'socket', id: '0' }, state: 'on', forSeconds: 60 }),
    ).rejects.toThrow(/has not announced/);
    expect(published).toEqual([]);
  });

  it('merges a step into each section the device runs, so a figure it leaves out stays what it was', async () => {
    await device({
      configuration: { workmode: 'small', day: { temperature: 25, humidity: 60, heating: 'hard' }, lights: { limit: 80, sunrise: 15 } },
    });

    await new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries)).applyConfiguration(
      DEVICE,
      {
        day: { humidity: 55 },
        lights: { limit: 0 },
      },
    );

    const expected = { workmode: 'small', day: { temperature: 25, humidity: 55, heating: 'hard' }, lights: { limit: 0, sunrise: 15 } };
    expect((await stored())?.configuration).toEqual(expected);
    expect(sent()).toEqual(expected);
  });

  it('dates the cloud´s copy when a write changes it, and not when it leaves it as it was', async () => {
    const changedAt = new Date(Date.now() - 60 * 60_000);
    await device({ configuration: { workmode: 'small', day: { temperature: 24, humidity: 60 } }, configurationChangedAt: changedAt });
    const configuration = new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries));

    await configuration.applyConfiguration(DEVICE, { day: { temperature: 24 } });
    expect((await stored())?.configurationChangedAt).toEqual(changedAt);

    await configuration.applyConfiguration(DEVICE, { day: { temperature: 25 } });
    expect((await stored())?.configurationChangedAt?.getTime()).toBeGreaterThan(changedAt.getTime());
  });

  it('writes down which figures a person moved when they save the whole document, and nothing when none moved', async () => {
    await device({ configuration: { workmode: 'small', day: { temperature: 24, humidity: 60 } } });
    const configuration = new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries));

    await configuration.replace(DEVICE, { workmode: 'small', day: { temperature: 25, humidity: 60 } }, OWNER);
    await configuration.replace(DEVICE, { workmode: 'small', day: { temperature: 25, humidity: 60 } }, OWNER);

    expect(await db.entries.find({}).lean()).toEqual([
      expect.objectContaining({
        source: 'device',
        authorId: OWNER,
        deviceId: DEVICE,
        severity: 'info',
        message: { key: 'message-device-configuration-updated', params: ['day.temperature: 24 → 25', '', 'controller'] },
      }),
    ]);
  });

  /**
   * A smart socket keeps its day under `daynight` as a controller does, but no
   * lamp follows it: its switch points by night take over from those by day.
   * Read without its type, the line said a socket's day as a light plan. What
   * its day is for depends on what it switches by - dosing CO2, it doses by
   * day only - so its mode goes beside the figures too.
   */
  it('writes the type of device and a socket´s mode beside the figures, so a smart socket´s day is not read as a lamp´s', async () => {
    await device({ type: 'plug', configuration: { workmode: 'heater', usedaynight: 1, daynight: { day: 21600, night: 79200 } } });
    const configuration = new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries));

    await configuration.configure(DEVICE, { dayFrom: 25200 }, OWNER);
    await configuration.configure(DEVICE, { plugMode: 'co2', dayNight: false }, OWNER);

    expect((await db.entries.find({}).sort({ _id: 1 }).lean()).map(entry => entry.message)).toEqual([
      { key: 'message-device-configuration-updated', params: ['daynight.day: 21600 → 25200\ndaynight.night: 79200 → 79200', 'heater', 'plug'] },
      { key: 'message-device-configuration-updated', params: ['usedaynight: 1 → 0\nworkmode: heater → co2', 'co2', 'plug'] },
    ]);
  });

  it('records the targets each write moved, whoever made it, and nothing for a write that moved none', async () => {
    await device({ configuration: { workmode: 'small', day: { temperature: 24, humidity: 60 }, lights: { limit: 80 } } });
    const configuration = new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries));

    await configuration.replace(DEVICE, { workmode: 'small', day: { temperature: 25, humidity: 60 }, lights: { limit: 80 } }, OWNER);
    // A plan re-sending its step, the lamp dimmed, the clocks changed: the
    // document is written again and the targets are where they were.
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 25 } });
    await configuration.applyConfiguration(DEVICE, { lights: { limit: 60 } });
    await configuration.keepOnClock(DEVICE);
    await configuration.applyConfiguration(DEVICE, { day: { humidity: 55 }, co2: { target: 900 } });

    expect(await recordOf()).toEqual([
      { deviceId: DEVICE, targets: targets({ day: { temperature: 25, humidity: 60 } }) },
      { deviceId: DEVICE, targets: targets({ day: { temperature: 25, humidity: 55 }, co2: 900 }) },
    ]);
  });

  /**
   * Steuerung names the preset the device was put on. A figure moved without one - by hand, by a plan step that
   * names none - makes the figures the grower's own, and the name goes; a write that moves none leaves it.
   */
  it('keeps the climate preset a device was put on until a figure is moved without one', async () => {
    await device({
      type: 'controller',
      configuration: { workmode: 'small', day: { temperature: 24, humidity: 60 }, daynight: { day: 21600, night: 64800 } },
    });
    const configuration = new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries));
    const applied = async () => (await stored())?.appliedClimate ?? null;
    const veg = { stage: 'vegetative', preset: null } as const;

    await configuration.replace(
      DEVICE,
      { workmode: 'small', day: { temperature: 26, humidity: 60 }, daynight: { day: 21600, night: 64800 } },
      OWNER,
      undefined,
      undefined,
      undefined,
      veg,
    );
    expect(await applied()).toEqual(veg);

    // Regulation switched, the clock kept, the same figure written again: nothing a preset sets has moved.
    await configuration.configure(DEVICE, { control: false }, OWNER);
    await configuration.keepOnClock(DEVICE);
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 26 } });
    expect(await applied()).toEqual(veg);

    // A plan step that names no preset and moves a figure: the figures are the plan's, not the preset's.
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 27 } });
    expect(await applied()).toBeNull();

    await configuration.applyConfiguration(DEVICE, { day: { temperature: 24 } }, 'flowering', undefined, {
      stage: 'flowering',
      preset: 'late_flowering',
    });
    expect(await applied()).toEqual({ stage: 'flowering', preset: 'late_flowering' });

    // A plan step with a stage and no preset clears the name though it moves nothing: its stage only decides the mode.
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 24 } }, 'flowering', undefined, null);
    expect(await applied()).toBeNull();
    expect((await stored())?.configuration).toMatchObject({ day: { temperature: 24 } });

    // A preset applied to the place names it again; the name a hand edit cleared comes back with an undo that names it.
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 26 } }, 'vegetative', undefined, veg);
    expect(await applied()).toEqual(veg);
    const named = (await stored())?.configuration as Record<string, unknown>;
    await configuration.replace(DEVICE, { ...named, day: { temperature: 28, humidity: 60 } }, OWNER);
    expect(await applied()).toBeNull();
    await configuration.replace(DEVICE, named, OWNER, undefined, undefined, undefined, veg);
    expect(await applied()).toEqual(veg);

    // The light's hours saved by hand are a figure a preset sets too.
    const now = (await stored())?.configuration as Record<string, unknown>;
    await configuration.replace(DEVICE, { ...now, daynight: { day: 25200, night: 64800 } }, OWNER);
    expect(await applied()).toBeNull();
  });

  it('replaces what is not a section on both sides rather than merging into it', async () => {
    await device({ configuration: { day: 68400, night: 25200, limit: 65 } });

    await new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, new EntryWriterService(db.entries)).applyConfiguration(
      DEVICE,
      {
        day: { temperature: 24 },
        limit: 40,
      },
    );

    expect((await stored())?.configuration).toEqual({ day: { temperature: 24 }, night: 25200, limit: 40 });
  });

  it('names a socket by the role the device reports it under', async () => {
    await device({ state: { hardware: { sockets_n: '2', socket_list0: 'heater|AA|10.0.0.1,light|BB|10.0.0.2' } } as never });

    await publisher.socketAction(DEVICE, 'socket_test', 1);

    expect(sent()).toEqual({ action: 'socket_test', role: 'light', slot: 1 });
  });
});

describe('enrolling and claiming', () => {
  const enrol = () =>
    registration.register({
      registration_password: 'join-me',
      device_id: 'sim-fridge-9',
      device_type: 'fridge',
      username: 'mqtt-user',
      password: 'mqtt-password',
    });

  beforeEach(async () => {
    await db.deviceClasses.create({ id: 'class-1', name: 'fridge', concurrentUpdates: 5, maxFailures: 10, firmwareIds: { stable: 'build-7' } });
  });

  it('answers with the build the class runs and stores what the device signs in with', async () => {
    expect(await enrol()).toEqual({ fw: 'build-7' });

    const enrolled = await db.devices.findOne({ id: 'sim-fridge-9' }).select('+mqtt').lean<StoredDevice>();
    expect(enrolled).toMatchObject({ type: 'fridge', classId: 'class-1', ownerId: null, serialNumber: 1 });
    expect(enrolled?.mqtt?.username).toBe('mqtt-user');
    // The password is never stored as it was sent.
    expect(enrolled?.mqtt?.passwordHash).not.toBe('mqtt-password');
    // On the stable channel, so the next released build reaches it by itself.
    expect(enrolled?.firmware).toEqual({ channel: 'stable', targetId: 'build-7' });
  });

  it('keeps the channel a device follows when it enrols again', async () => {
    const channel = async () => (await db.devices.findOne({ id: 'sim-fridge-9' }).lean<StoredDevice>())?.firmware.channel;

    await enrol();
    await enrol();
    expect(await channel()).toBe('stable');

    for (const chosen of ['beta', 'manual'] as const) {
      await db.devices.updateOne({ id: 'sim-fridge-9' }, { $set: { 'firmware.channel': chosen } });
      await enrol();
      expect(await channel()).toBe(chosen);
    }
  });

  it('tells the display whether to ask for the join password', () => {
    const gate = (config: object) => new DeviceRegistrationService(db.devices, db.deviceClasses, db.claimCodes, config as never).gate();

    expect(gate({ enableSelfRegistration: true, selfRegistrationPassword: 'join-me' })).toBe('password');
    expect(gate({ enableSelfRegistration: true, selfRegistrationPassword: '' })).toBe('open');
    expect(gate({ enableSelfRegistration: true, selfRegistrationPassword: undefined })).toBe('open');
    expect(gate({ enableSelfRegistration: false, selfRegistrationPassword: '' })).toBe('closed');
  });

  it('refuses a wrong join password', async () => {
    expect(
      await registration.register({ registration_password: 'guess', device_id: 'sim-fridge-9', device_type: 'fridge', username: 'u', password: 'p' }),
    ).toBeNull();
  });

  it('enrols without a password where none is configured, whatever an older build sends', async () => {
    const open = new DeviceRegistrationService(db.devices, db.deviceClasses, db.claimCodes, {
      enableSelfRegistration: true,
      selfRegistrationPassword: '',
    } as never);
    const enrolAs = (id: string, registration_password: string) =>
      open.register({ registration_password, device_id: id, device_type: 'fridge', username: `u-${id}`, password: 'p' });

    expect(await enrolAs('sim-fridge-a', '')).toEqual({ fw: 'build-7' });
    expect(await enrolAs('sim-fridge-b', 'typed anyway')).toEqual({ fw: 'build-7' });
  });

  it('refuses a device whose type this cloud has no class for', async () => {
    expect(
      await registration.register({
        registration_password: 'join-me',
        device_id: 'sim-dryer-1',
        device_type: 'dryer',
        username: 'u',
        password: 'p',
      }),
    ).toBeNull();
  });

  it('lets a device that enrolled again issue a claim code, whatever it reported before', async () => {
    await enrol();
    await db.devices.updateOne({ id: 'sim-fridge-9' }, { $set: { 'state.hardware.claimcode_auth': 'on' } });

    await enrol();

    const code = await registration.issueClaimCode({ device_id: 'sim-fridge-9' });
    expect(code?.claim_code).toHaveLength(6);
    expect((await db.claimCodes.findOne({ deviceId: 'sim-fridge-9' }).lean())?.code).toBe(code?.claim_code);
  });

  it('checks the password only where the device asked for it to be checked', async () => {
    await db.devices.create({
      id: DEVICE,
      type: 'controller',
      mqtt: { username: 'u', passwordHash: await hashDevicePassword('secret') },
      state: { hardware: { claimcode_auth: 'on' } },
    });

    expect(await registration.issueClaimCode({ device_id: DEVICE })).toBeNull();
    expect(await registration.issueClaimCode({ device_id: DEVICE, password: 'wrong' })).toBeNull();
    expect(await registration.issueClaimCode({ device_id: DEVICE, password: 'secret' })).not.toBeNull();

    // Firmware that never reported the key predates the check; refusing those
    // would take the claim code off their display for good.
    await db.devices.updateOne({ id: DEVICE }, { $unset: { 'state.hardware.claimcode_auth': '' } });
    expect(await registration.issueClaimCode({ device_id: DEVICE })).not.toBeNull();
  });

  it('gives one device one code', async () => {
    await device();

    const first = await registration.issueClaimCode({ device_id: DEVICE });
    const second = await registration.issueClaimCode({ device_id: DEVICE });

    expect(first?.claim_code).not.toBe(second?.claim_code);
    expect(await db.claimCodes.countDocuments({ deviceId: DEVICE })).toBe(1);
  });
});
