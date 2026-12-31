import { EntryWriterService } from '@common/v1/entry-writer.service';
import { ProblemException } from '@common/v1/problem';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { heldTo, stepSettingsHeld } from '@modules/device-protocol/class-rules';
import { fieldChangesOf } from '@modules/device-protocol/configuration-fields';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { DeviceIngestService } from '@modules/device-protocol/device-ingest.service';
import { DevicePublisherService } from '@modules/device-protocol/device-publisher.service';
import { controlOf, decideWorkmode } from '@modules/device-protocol/work-modes';
import { presetConfiguration } from '@modules/v1/space/climate-presets';
import { Published, deviceStackOn, documentsOf, recordingMqtt } from './support/device-stack';
import { accessOn, devicesOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';

/**
 * What the server decides about a fridge's and a controller's document on
 * every write: the work mode - whether it regulates, which mode, energy saving,
 * drying - and the figures a fridge is held to whoever wrote them. Every way a
 * document is written passes here: the targets saved by hand, a preset or a
 * phase, a plan step and its hourly re-send, a setting changed by name, and the
 * device's own upload.
 */

const DEVICE = 'sim-fridge-1';
const OWNER = 'user-1';

const db = useV1TestDatabase();
let published: Published[];
let configuration: DeviceConfigurationService;
let ingest: DeviceIngestService;

const fridgeDocument = (over: Record<string, unknown> = {}) => ({
  workmode: 'small',
  day: { temperature: 25, humidity: 60 },
  night: { temperature: 20, humidity: 55 },
  daynight: { day: 21600, night: 64800, maxDehumidifySeconds: 2700, targetHumidityDiff: 5, useLongHumidityAvg: 0, linearChange: 1 },
  co2: { target: 900, sunsetOff: 1 },
  lights: { limit: 80 },
  ...over,
});

const device = (fields: Partial<StoredDevice> = {}) =>
  db.devices.create({ id: DEVICE, type: 'fridge', ownerId: OWNER, configuration: fridgeDocument(), ...fields });

const stored = async () => (await db.devices.findOne({ id: DEVICE }).lean<StoredDevice>())!;

/**
 * A device on a named climate: ending a germination by itself gives back the night from before only where a climate
 * had a name; where none had, it ends on "Sämling · mit Licht" (`v1-stage-alarms.spec`).
 */
const NAMED = { appliedClimate: { stage: 'vegetative' as const, preset: null } };

beforeEach(async () => {
  await db.reset();
  ({ published, configuration, ingest } = deviceStackOn(db));
});

describe('the work mode a write leaves', () => {
  it('switches a device that is off back on with the targets, onto the mode it last ran, and leaves a drying one drying', () => {
    expect(decideWorkmode('fridge', 'off', 'full', { kind: 'targets' })).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'off', null, { kind: 'targets' })).toEqual({ workmode: 'small', base: 'small' });
    expect(decideWorkmode('fridge', 'dry', 'full', { kind: 'targets' })).toEqual({ workmode: 'dry', base: 'full' });
    // The firmware reads a word it does not know as off.
    expect(decideWorkmode('fridge', 'exp', null, { kind: 'targets' })).toEqual({ workmode: 'small', base: 'small' });
  });

  it('dries for targets saved as a drying room, and ends a drying spell for targets saved as anything else', () => {
    expect(decideWorkmode('fridge', 'full', null, { kind: 'targets', drying: true })).toEqual({ workmode: 'dry', base: 'full' });
    expect(decideWorkmode('fridge', 'off', 'small', { kind: 'targets', drying: true })).toEqual({ workmode: 'dry', base: 'small' });
    expect(decideWorkmode('fridge', 'dry', 'full', { kind: 'targets', drying: false })).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('controller', 'dry', 'breed', { kind: 'targets', drying: false })).toEqual({ workmode: 'breed', base: 'breed' });
  });

  it('dries for a drying stage, and ends a drying spell or an off for any other', () => {
    expect(decideWorkmode('fridge', 'full', null, { kind: 'climate', stage: 'drying' })).toEqual({ workmode: 'dry', base: 'full' });
    expect(decideWorkmode('fridge', 'dry', 'full', { kind: 'climate', stage: 'vegetative' })).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'off', 'temp', { kind: 'climate', stage: null })).toEqual({ workmode: 'temp', base: 'temp' });
  });

  it('germinates in the dark for a germination stage, and brings any other stage back to the standard mode it last ran', () => {
    expect(decideWorkmode('fridge', 'full', null, { kind: 'climate', stage: 'germination' })).toEqual({ workmode: 'breed', base: 'breed' });
    expect(decideWorkmode('controller', 'off', 'small', { kind: 'climate', stage: 'germination' })).toEqual({ workmode: 'breed', base: 'breed' });
    // Out of the dark, the energy-saving switch stands where it was left; a controller has none.
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'climate', stage: 'seedling' }, 'full')).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'climate', stage: 'vegetative' }, null)).toEqual({ workmode: 'small', base: 'small' });
    expect(decideWorkmode('controller', 'breed', 'breed', { kind: 'climate', stage: 'seedling' }, 'full')).toEqual({
      workmode: 'small',
      base: 'small',
    });
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'climate', stage: 'drying' }, 'full')).toEqual({ workmode: 'dry', base: 'full' });
    expect(decideWorkmode('fridge', 'off', 'breed', { kind: 'climate', stage: 'curing' }, 'small')).toEqual({ workmode: 'small', base: 'small' });
    // A step that names no stage is a climate with light all the same, and the hourly re-send of a seedling step keeps the light.
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'climate', stage: null })).toEqual({ workmode: 'small', base: 'small' });
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'climate', stage: null }, 'full')).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'small', 'small', { kind: 'climate', stage: 'seedling' })).toEqual({ workmode: 'small', base: 'small' });
    expect(decideWorkmode('fridge', 'temp', 'temp', { kind: 'climate', stage: 'seedling' })).toEqual({ workmode: 'temp', base: 'temp' });
  });

  it('germinates for targets saved for germination, ends it for targets saved otherwise, and goes on as it is where neither is said', () => {
    expect(decideWorkmode('fridge', 'full', null, { kind: 'targets', germination: true })).toEqual({ workmode: 'breed', base: 'breed' });
    expect(decideWorkmode('fridge', 'dry', 'small', { kind: 'targets', drying: false, germination: true })).toEqual({
      workmode: 'breed',
      base: 'breed',
    });
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'targets', germination: false }, 'full')).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'targets', drying: true, germination: false }, 'small')).toEqual({
      workmode: 'dry',
      base: 'small',
    });
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'targets' })).toEqual({ workmode: 'breed', base: 'breed' });
    // Left out, a drying device goes on drying, and one that is off comes on in the mode it ran.
    expect(decideWorkmode('fridge', 'dry', 'small', { kind: 'targets', germination: false })).toEqual({ workmode: 'dry', base: 'small' });
    expect(decideWorkmode('fridge', 'off', 'breed', { kind: 'targets', germination: false }, 'full')).toEqual({ workmode: 'full', base: 'full' });
  });

  it('ignores the small and full an old plan step carries, and keeps what else a step asks for', () => {
    expect(decideWorkmode('fridge', 'full', null, { kind: 'climate', stage: null, requested: 'small' })).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'full', null, { kind: 'climate', stage: null, requested: 'off' })).toEqual({ workmode: 'off', base: 'full' });
    expect(decideWorkmode('fridge', 'small', null, { kind: 'climate', stage: null, requested: 'breed' })).toEqual({
      workmode: 'breed',
      base: 'breed',
    });
  });

  it('turns the three switches a person has into one work mode, and remembers it while the device is off or drying', () => {
    expect(decideWorkmode('fridge', 'small', null, { kind: 'fields', energySaving: true })).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'off', 'small', { kind: 'fields', energySaving: true })).toEqual({ workmode: 'off', base: 'full' });
    expect(decideWorkmode('fridge', 'dry', 'small', { kind: 'fields', energySaving: true })).toEqual({ workmode: 'dry', base: 'full' });
    expect(decideWorkmode('fridge', 'full', null, { kind: 'fields', mode: 'greenhouse' })).toEqual({ workmode: 'temp', base: 'temp' });
    expect(decideWorkmode('fridge', 'temp', 'temp', { kind: 'fields', mode: 'standard' })).toEqual({ workmode: 'small', base: 'small' });
    // Back from another mode, the energy-saving switch stands where the standard mode last had it.
    expect(decideWorkmode('fridge', 'breed', 'breed', { kind: 'fields', mode: 'standard' }, 'full')).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'temp', 'temp', { kind: 'fields', mode: 'standard' }, 'small')).toEqual({ workmode: 'small', base: 'small' });
    expect(decideWorkmode('fridge', 'full', null, { kind: 'fields', control: false })).toEqual({ workmode: 'off', base: 'full' });
    expect(decideWorkmode('fridge', 'off', 'breed', { kind: 'fields', control: true })).toEqual({ workmode: 'breed', base: 'breed' });
    expect(decideWorkmode('fridge', 'dry', 'full', { kind: 'fields', drying: false })).toEqual({ workmode: 'full', base: 'full' });
    expect(decideWorkmode('fridge', 'off', 'temp', { kind: 'fields', drying: true })).toEqual({ workmode: 'dry', base: 'temp' });
    expect(decideWorkmode('fridge', 'dry', 'small', { kind: 'fields', control: false })).toEqual({ workmode: 'off', base: 'small' });
    // A controller has no back-wall fan; its firmware reads `full` as `small`.
    expect(decideWorkmode('controller', 'small', null, { kind: 'fields', energySaving: true })).toEqual({ workmode: 'small', base: 'small' });
  });

  it('touches nothing that states no work mode', () => {
    expect(decideWorkmode('light', 'small', null, { kind: 'targets' })).toBeNull();
    expect(decideWorkmode('fridge', undefined, null, { kind: 'targets' })).toBeNull();
  });

  it('reads how a device stands in the words the screens use', () => {
    // Nothing chosen about germination is what holds where nobody said: the alarms rest, a humidifier holds.
    const chosen = { germinationChoices: { warnTooHumid: false, humidifierHolds: true } };
    expect(controlOf('fridge', { workmode: 'full' }, null)).toEqual({
      running: true,
      drying: false,
      mode: 'standard',
      energySaving: true,
      ...chosen,
    });
    expect(controlOf('fridge', { workmode: 'off' }, 'temp')).toEqual({
      running: false,
      drying: false,
      mode: 'greenhouse',
      energySaving: false,
      ...chosen,
    });
    expect(controlOf('fridge', { workmode: 'dry' }, 'full')).toEqual({
      running: true,
      drying: true,
      mode: 'standard',
      energySaving: true,
      ...chosen,
    });
    expect(controlOf('controller', { workmode: 'breed' }, null)).toEqual({
      running: true,
      drying: false,
      mode: 'germination',
      energySaving: false,
      ...chosen,
    });
    expect(controlOf('controller', { workmode: 'breed' }, null, null, null, { warnTooHumid: true })?.germinationChoices).toEqual({
      warnTooHumid: true,
      humidifierHolds: true,
    });
    expect(controlOf('plug', { workmode: 'small' }, null)).toBeNull();
    expect(controlOf('fridge', null, null)).toBeNull();
  });
});

describe('what a fridge document is held to', () => {
  it('tunes the dehumidifier from the day humidity: short runs from the target below 55 %, long ones with a band above', () => {
    expect(heldTo('fridge', fridgeDocument({ day: { temperature: 25, humidity: 54 } })).daynight).toMatchObject({
      maxDehumidifySeconds: 900,
      targetHumidityDiff: 0,
      useLongHumidityAvg: 1,
    });
    expect(heldTo('fridge', fridgeDocument({ day: { temperature: 25, humidity: 55 } })).daynight).toMatchObject({
      maxDehumidifySeconds: 2700,
      targetHumidityDiff: 5,
      useLongHumidityAvg: 0,
    });
  });

  it('always glides from night to day, never doses CO2 at sunset, and rests the compressor at least four minutes', () => {
    const held = heldTo(
      'fridge',
      fridgeDocument({ daynight: { day: 0, night: 0, linearChange: 0, minimalDehumidifierOffTime: 60 }, co2: { target: 900, sunsetOff: 0 } }),
    );
    expect(held.daynight).toMatchObject({ linearChange: 1, minimalDehumidifierOffTime: 240 });
    expect(held.co2).toEqual({ target: 900, sunsetOff: 1 });
    expect(heldTo('fridge', fridgeDocument({ daynight: { minimalDehumidifierOffTime: 600 } })).daynight).toMatchObject({
      minimalDehumidifierOffTime: 600,
    });
  });

  it('leaves a controller and a document without those sections as they are', () => {
    const tent = fridgeDocument({ day: { temperature: 25, humidity: 40 }, co2: { target: 900, sunsetOff: 0 } });
    expect(heldTo('controller', tent)).toBe(tent);
    expect(heldTo('fridge', { workmode: 'small' })).toEqual({ workmode: 'small' });
  });

  it('clears a plan step of the work mode and the figures the server writes itself', () => {
    expect(stepSettingsHeld(fridgeDocument(), true)).toEqual({
      day: { temperature: 25, humidity: 60 },
      night: { temperature: 20, humidity: 55 },
      daynight: { day: 21600, night: 64800 },
      co2: { target: 900 },
      lights: { limit: 80 },
    });
    expect(stepSettingsHeld({ workmode: 'dry', co2: { sunsetOff: 1 } }, true)).toEqual({ workmode: 'dry' });
    expect(stepSettingsHeld({ workmode: 'full', co2: { sunsetOff: 1 } }, false)).toEqual({ co2: { sunsetOff: 1 } });
  });
});

describe('a setting changed by name', () => {
  const refusal = (type: string, set: Record<string, number | boolean | string>) => {
    try {
      fieldChangesOf(type, set);
      return null;
    } catch (error) {
      return (error as ProblemException).problem;
    }
  };

  it('is checked against what the type offers, and every field that does not fit is named at once', () => {
    expect(refusal('fridge', { energySaving: 'yes', compressorRest: 120, fanSpeed: 3 })).toMatchObject({
      status: 422,
      code: 'setting_refused',
      errors: [
        { field: 'set.energySaving', code: 'out_of_range' },
        { field: 'set.compressorRest', code: 'out_of_range' },
        { field: 'set.fanSpeed', code: 'unknown_field' },
      ],
    });
    expect(refusal('controller', { energySaving: true })?.errors).toEqual([
      expect.objectContaining({ field: 'set.energySaving', code: 'unknown_field' }),
    ]);
    expect(refusal('fridge', {})?.errors).toEqual([expect.objectContaining({ code: 'required' })]);
  });

  it('writes a figure at its place and keeps every key it was not asked about', async () => {
    await device({ configuration: fridgeDocument({ daynight: { day: 21600, night: 64800, minimalDehumidifierOffTime: 240, foreign: 'kept' } }) });

    await configuration.configure(DEVICE, { compressorRest: 600 }, OWNER);

    const after = await stored();
    expect(after.configuration?.daynight).toMatchObject({ day: 21600, minimalDehumidifierOffTime: 600, foreign: 'kept' });
    expect(documentsOf(published).at(-1)).toEqual(after.configuration);
  });

  it('switches energy saving on as the work mode, says so in the diary, and keeps it while control is off', async () => {
    await device();

    await configuration.configure(DEVICE, { energySaving: true }, OWNER);
    expect((await stored()).configuration?.workmode).toBe('full');

    await configuration.configure(DEVICE, { control: false }, OWNER);
    expect((await stored()).configuration?.workmode).toBe('off');
    expect((await stored()).baseWorkmode).toBe('full');

    await configuration.configure(DEVICE, { control: true }, OWNER);
    expect((await stored()).configuration?.workmode).toBe('full');

    const lines = (await db.entries.find({}).sort({ _id: 1 }).lean()).map(entry => entry.message);
    expect(lines).toEqual([
      { key: 'message-device-configuration-updated', params: ['workmode: small → full', '', 'fridge'] },
      { key: 'message-device-configuration-updated', params: ['workmode: full → off', '', 'fridge'] },
      { key: 'message-device-configuration-updated', params: ['workmode: off → full', '', 'fridge'] },
    ]);
  });

  it('keeps the energy-saving switch through a spell in another operating mode', async () => {
    await device();

    await configuration.configure(DEVICE, { energySaving: true }, OWNER);
    await configuration.configure(DEVICE, { mode: 'greenhouse' }, OWNER);
    await configuration.configure(DEVICE, { mode: 'germination' }, OWNER);
    expect((await stored()).configuration?.workmode).toBe('breed');

    await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
    expect((await stored()).configuration?.workmode).toBe('full');
  });

  /**
   * Germination holds the night's temperature round the clock, so the
   * germination temperature is written there - and going back to the standard
   * left every night after it at 24 °C.
   */
  it('puts the night back that germination wrote over, when the device goes back to another mode by itself', async () => {
    await device(NAMED);

    await configuration.configure(DEVICE, { mode: 'germination' }, OWNER);
    const germinating = await stored();
    expect(germinating.beforeGermination).toEqual({ 'night.temperature': 20, 'night.humidity': 55 });
    expect(
      controlOf('fridge', germinating.configuration, germinating.baseWorkmode, null, germinating.beforeGermination)?.afterGermination,
    ).toMatchObject({
      nightTemperature: 20,
      dayTemperature: null,
    });

    await configuration.replace(DEVICE, fridgeDocument({ workmode: 'breed', night: { temperature: 24, humidity: 55 } }), OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24 } });

    // Switched off and on again, it is still germinating.
    await configuration.configure(DEVICE, { control: false }, OWNER);
    await configuration.configure(DEVICE, { control: true }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24 } });

    await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
    const after = await stored();
    expect(after.configuration).toMatchObject({ workmode: 'small', day: { temperature: 25 }, night: { temperature: 20 } });
    expect(after.beforeGermination).toBeNull();
  });

  /** The display offers a tent controller the greenhouse mode, so the app does too (a report from the field, 2026-12-22). */
  it('offers a tent controller every work mode a fridge has', () => {
    expect(fieldChangesOf('controller', { mode: 'germination' }).intent).toEqual({ kind: 'fields', mode: 'germination', drying: false });
    expect(fieldChangesOf('controller', { mode: 'drying' }).intent).toEqual({ kind: 'fields', drying: true });
    expect(fieldChangesOf('controller', { mode: 'greenhouse' }).intent).toEqual({ kind: 'fields', mode: 'greenhouse', drying: false });
    expect(refusal('controller', { mode: 'greenhouse' })).toBeNull();
  });

  it('dries as a work mode picked by name, and goes back to the mode picked after it with the targets from before', async () => {
    await device();

    await configuration.configure(DEVICE, { mode: 'drying' }, OWNER);
    const drying = await stored();
    expect(drying.configuration?.workmode).toBe('dry');
    expect(controlOf('fridge', drying.configuration, drying.baseWorkmode)).toMatchObject({ running: true, drying: true, mode: 'standard' });

    await configuration.configure(DEVICE, { mode: 'greenhouse' }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'temp', day: { temperature: 25 }, night: { temperature: 20 } });
  });

  it('refuses a device that has never sent its document', async () => {
    await device({ configuration: null });

    await expect(configuration.configure(DEVICE, { control: true }, OWNER)).rejects.toMatchObject({ problem: { code: 'device_sent_no_settings' } });
    expect(published).toEqual([]);
  });
});

describe('every other way a document is written', () => {
  it('switches an off fridge on with the targets, believes the stored mode over the page’s, and tunes from the new humidity', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'off' }), baseWorkmode: 'full' });

    // The page was drawn while the device still ran `small`.
    await configuration.replace(DEVICE, fridgeDocument({ workmode: 'small', day: { temperature: 25, humidity: 50 } }), OWNER);

    const after = (await stored()).configuration!;
    expect(after.workmode).toBe('full');
    expect(after.daynight).toMatchObject({ maxDehumidifySeconds: 900, targetHumidityDiff: 0, useLongHumidityAvg: 1 });
    // What the person moved is written down; what the server tuned from it is not.
    expect((await db.entries.findOne({}).lean())?.message?.params).toEqual(['day.humidity: 60 → 50\nworkmode: off → full', '', 'fridge']);
  });

  it('dries for a drying preset or step, and goes back to the remembered mode for the next', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'full' }) });

    await configuration.applyConfiguration(DEVICE, { day: { temperature: 18, humidity: 58 } }, 'drying');
    expect((await stored()).configuration?.workmode).toBe('dry');

    await configuration.applyConfiguration(DEVICE, { day: { temperature: 25, humidity: 60 } }, 'vegetative');
    expect((await stored()).configuration?.workmode).toBe('full');
  });

  /**
   * "Trocknung beenden" put the work mode back and left the drying room's
   * figures standing: the fridge went on regulating its day and night at 18 °C
   * and 58 %, with the lamp at 0 % and CO2 at 400.
   */
  it('brings back the targets a drying spell put aside when the spell is ended by itself', async () => {
    await device();
    const drying = { day: { temperature: 18, humidity: 58 }, night: { temperature: 18, humidity: 58 }, co2: { target: 400 }, lights: { limit: 0 } };

    await configuration.replace(DEVICE, fridgeDocument(drying), OWNER, true);
    const dried = await stored();
    expect(dried.configuration?.workmode).toBe('dry');
    expect(controlOf('fridge', dried.configuration, dried.baseWorkmode, dried.beforeDrying)?.afterDrying).toEqual({
      dayTemperature: 25,
      dayHumidity: 60,
      nightTemperature: 20,
      nightHumidity: 55,
      co2: 900,
      lightLimit: 80,
    });

    await configuration.configure(DEVICE, { drying: false }, OWNER);

    const after = await stored();
    expect(after.configuration).toMatchObject({
      workmode: 'small',
      day: { temperature: 25, humidity: 60 },
      night: { temperature: 20, humidity: 55 },
      co2: { target: 900 },
      lights: { limit: 80 },
    });
    // Tuned from the day humidity it came back to, as every write is.
    expect(after.configuration?.daynight).toMatchObject({ maxDehumidifySeconds: 2700, targetHumidityDiff: 5 });
    expect(after.beforeDrying).toBeNull();
    expect(controlOf('fridge', after.configuration, after.baseWorkmode, after.beforeDrying)?.afterDrying).toBeUndefined();
  });

  it('brings them back where control is switched off during a spell, and leaves a preset´s own figures where a preset ends it', async () => {
    await device();
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 18, humidity: 58 }, lights: { limit: 0 } }, 'drying');

    await configuration.configure(DEVICE, { control: false }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'off', day: { temperature: 25, humidity: 60 }, lights: { limit: 80 } });

    await configuration.applyConfiguration(DEVICE, { day: { temperature: 18, humidity: 58 }, lights: { limit: 0 } }, 'drying');
    await configuration.replace(DEVICE, fridgeDocument({ day: { temperature: 24, humidity: 70 }, lights: { limit: 40 } }), OWNER, false);
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', day: { temperature: 24, humidity: 70 }, lights: { limit: 40 } });
    expect((await stored()).beforeDrying).toBeNull();
  });

  describe('a drying spell ended at the device´s own menu', () => {
    const BEFORE = {
      day: { temperature: 25, humidity: 60 },
      night: { temperature: 20, humidity: 55 },
      co2: { target: 900 },
      lights: { limit: 80 },
    };
    const DRYING = { day: { temperature: 18, humidity: 58 }, night: { temperature: 18, humidity: 58 }, co2: { target: 400 }, lights: { limit: 0 } };
    /** The menu changes one setting and sends everything it runs. */
    const atMenu = async (change: Record<string, unknown>) =>
      ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...(await stored()).configuration, ...change }));
    const dry = () => configuration.replace(DEVICE, fridgeDocument(DRYING), OWNER, true);

    it('brings back the figures from before it, and sends them to the device', async () => {
      await device();
      await dry();
      published.length = 0;

      await atMenu({ workmode: 'small' });

      expect((await stored()).configuration).toMatchObject({ workmode: 'small', ...BEFORE });
      expect((await stored()).beforeDrying).toBeNull();
      expect(documentsOf(published)).toHaveLength(1);
      expect(documentsOf(published)[0]).toMatchObject({ workmode: 'small', ...BEFORE });

      // What is set there afterwards is the grower's.
      await atMenu({ day: { temperature: 23, humidity: 60 } });
      expect((await stored()).configuration).toMatchObject({ workmode: 'small', day: { temperature: 23, humidity: 60 } });
    });

    it('keeps them through "off" and gives them back when it regulates again, at the menu or from the app', async () => {
      await device({ configuration: fridgeDocument({ workmode: 'full' }) });
      for (const on of [() => atMenu({ workmode: 'full' }), () => configuration.configure(DEVICE, { control: true }, OWNER)]) {
        await dry();
        await atMenu({ workmode: 'off' });
        expect((await stored()).configuration).toMatchObject({ workmode: 'off', ...DRYING });
        await configuration.keepOnClock(DEVICE);

        await on();
        expect((await stored()).configuration).toMatchObject({ workmode: 'full', ...BEFORE });
        expect((await stored()).beforeDrying).toBeNull();
      }
    });

    it('goes on drying at the drying figures after an "off" in between, and still knows the way back', async () => {
      await device();
      await dry();
      await atMenu({ workmode: 'off' });
      await atMenu({ workmode: 'dry' });
      expect((await stored()).configuration).toMatchObject({ workmode: 'dry', ...DRYING });

      await configuration.configure(DEVICE, { drying: false }, OWNER);
      expect((await stored()).configuration).toMatchObject({ workmode: 'small', ...BEFORE });
    });

    it('leaves a figure the same document moved, and a CO2 target the firmware zeroes without a sensor', async () => {
      await device({ type: 'controller' });
      await dry();

      await atMenu({ workmode: 'small', co2: { target: 0 }, night: { temperature: 17, humidity: 58.0000001 } });

      expect((await stored()).configuration).toMatchObject({
        ...BEFORE,
        co2: { target: 0 },
        night: { temperature: 17, humidity: BEFORE.night.humidity },
      });
    });

    it('germinates at the night from before the drying, not at the drying room´s', async () => {
      await device();
      await dry();
      await atMenu({ workmode: 'breed' });

      expect((await stored()).configuration).toMatchObject({ workmode: 'breed', day: BEFORE.day, night: { temperature: 20 }, lights: BEFORE.lights });
      expect((await stored()).beforeGermination).toEqual({ 'night.temperature': 20, 'night.humidity': 55 });
    });

    it('ends one begun there on what held before it, not on an older climate of the record', async () => {
      await device();
      await configuration.replace(DEVICE, fridgeDocument({ day: { temperature: 26, humidity: 62 } }), OWNER);
      await atMenu({ workmode: 'dry' });
      await atMenu({ night: { temperature: 17, humidity: 58 } });

      await configuration.configure(DEVICE, { drying: false }, OWNER);
      expect((await stored()).configuration).toMatchObject({ workmode: 'small', day: { temperature: 26, humidity: 62 }, night: BEFORE.night });
    });

    it('gives nothing back to a device that has left the spell long since', async () => {
      // As it stood before the menu's ending was heard: the standard mode at figures set by hand, the old ones still kept.
      await device({ beforeDrying: { 'day.temperature': 30 }, climateBeforeSpell: { stage: 'flowering', preset: null } });
      await atMenu({ workmode: 'off' });
      await atMenu({ workmode: 'small' });

      expect((await stored()).configuration).toMatchObject({ workmode: 'small', ...BEFORE });
      expect(await stored()).not.toHaveProperty('climateBeforeSpell');
    });
  });

  it('keeps both of two settings written at the same moment', async () => {
    await device();
    await Promise.all([
      configuration.configure(DEVICE, { sunrise: 20 }, OWNER),
      configuration.configure(DEVICE, { sunset: 25 }, OWNER),
      configuration.applyConfiguration(DEVICE, { day: { temperature: 27 } }, null),
    ]);
    expect((await stored()).configuration).toMatchObject({ lights: { limit: 80, sunrise: 20, sunset: 25 }, day: { temperature: 27, humidity: 60 } });
  });

  it('says in the diary that regulation went off or came on, whoever switched it', async () => {
    await device();
    const lines = async () => (await db.entries.find({}).sort({ _id: 1 }).lean()).map(entry => entry.message?.params[0]);
    const upload = async (workmode: string) =>
      ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...(await stored()).configuration, workmode }));

    await configuration.configure(DEVICE, { control: false }, OWNER);
    await upload('small');
    await upload('off');
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 26 } }, 'vegetative');
    // A step sent again, and a mode among those that regulate, say nothing.
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 26 } }, 'vegetative');
    await upload('temp');

    expect(await lines()).toEqual(['workmode: small → off', 'workmode: off → small', 'workmode: small → off', 'workmode: off → small']);
  });

  it('brings back what the record holds from before a spell nothing was kept for, and lights a lamp it left dark', async () => {
    const drying = { day: { temperature: 18, humidity: 58 }, night: { temperature: 18, humidity: 58 }, co2: { target: 400 }, lights: { limit: 0 } };
    await device({ configuration: fridgeDocument({ ...drying, workmode: 'dry' }), baseWorkmode: 'small' });
    const row = (at: string, day: number, humidity: number, co2: number) => ({
      id: `row-${at}`,
      deviceId: DEVICE,
      at: new Date(at),
      targets: { day: { temperature: day, humidity }, night: { temperature: day - 4, humidity: humidity - 5 }, co2 },
    });
    await db.targetChanges.create([row('2026-09-01T10:00:00Z', 26, 62, 900), row('2026-09-20T10:00:00Z', 18, 58, 400)]);
    await db.targetChanges.updateOne({ id: 'row-2026-09-20T10:00:00Z' }, { $set: { 'targets.night': { temperature: 18, humidity: 58 } } });

    await configuration.configure(DEVICE, { drying: false }, OWNER);

    expect((await stored()).configuration).toMatchObject({
      workmode: 'small',
      day: { temperature: 26, humidity: 62 },
      night: { temperature: 22, humidity: 57 },
      co2: { target: 900 },
      lights: { limit: 100 },
    });
  });

  /**
   * Germination is dark and holds one temperature: the night's, round the
   * clock. The stage writes that one and nothing else, so the day, the
   * humidity, the lamp and the CO2 are still there for the seedling after it.
   */
  it('germinates in the dark for a germination preset, and comes back to the light with the next stage´s climate', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'full' }) });

    await configuration.applyConfiguration(DEVICE, presetConfiguration('germination', null, (await stored()).configuration, true)!, 'germination');
    const germinating = await stored();
    // Germination brings its 24 °C and its 75 % (owner's decision G3); the day, the CO2 and the lamp stay for the seedling.
    expect(germinating.configuration).toMatchObject({
      workmode: 'breed',
      day: { temperature: 25, humidity: 60 },
      night: { temperature: 24, humidity: 75 },
      co2: { target: 900 },
      lights: { limit: 80 },
      daynight: { day: 21600, night: 64800 },
    });
    expect(germinating.beforeGermination).toEqual({ 'night.temperature': 20, 'night.humidity': 55 });

    await configuration.applyConfiguration(DEVICE, presetConfiguration('seedling', null, germinating.configuration, true)!, 'seedling');
    const after = await stored();
    expect(after.configuration).toMatchObject({
      workmode: 'full',
      day: { temperature: 24, humidity: 70 },
      night: { temperature: 21, humidity: 65 },
      lights: { limit: 40 },
    });
    expect(after.beforeGermination).toBeNull();
  });

  /**
   * Germination is dark for every lamp of the place (ADR 0007): a lamp module beside the controller has a brightness
   * of its own that no work mode reaches, and burnt on under "Keimung · dunkel".
   */
  it('puts the lamp modules of its place to nothing while it germinates, and gives them their light back after it', async () => {
    const lampDocument = { day: 25200, night: 82800, limit: 70, sunrise: 10, sunset: 10, max_temperature: 35 };
    await device({ configuration: fridgeDocument({ workmode: 'full' }), spaceId: 'tent' });
    await db.devices.create({ id: 'lamp', type: 'light', ownerId: OWNER, spaceId: 'tent', configuration: lampDocument });
    await db.devices.create({ id: 'elsewhere', type: 'light', ownerId: OWNER, spaceId: 'other', configuration: lampDocument });
    const lamp = async (id = 'lamp') => (await db.devices.findOne({ id }).lean<StoredDevice>())!;

    await configuration.applyConfiguration(DEVICE, presetConfiguration('germination', null, (await stored()).configuration, true)!, 'germination');
    expect((await lamp()).configuration).toMatchObject({ limit: 0, day: 25200, night: 82800 });
    expect((await lamp()).limitBeforeDark).toBe(70);
    expect(documentsOf(published).at(-1)).toMatchObject({ limit: 0 });
    expect((await lamp('elsewhere')).configuration).toMatchObject({ limit: 70 });

    // Lit again by hand while it germinates, it is darkened again by the next germination climate.
    await configuration.configure('lamp', { brightness: 50 }, OWNER);
    await configuration.lampsFollow('tent');
    expect((await lamp()).configuration).toMatchObject({ limit: 0 });

    // A lamp that comes into the place goes dark; one that leaves it gets its light back.
    await db.devices.updateOne({ id: 'elsewhere' }, { $set: { spaceId: 'tent' } });
    await configuration.lampsFollow('tent');
    expect((await lamp('elsewhere')).configuration).toMatchObject({ limit: 0 });
    await db.devices.updateOne({ id: 'elsewhere' }, { $set: { spaceId: null } });
    await configuration.lampsFollow(null, ['elsewhere']);
    expect((await lamp('elsewhere')).configuration).toMatchObject({ limit: 70 });
    expect((await lamp('elsewhere')).limitBeforeDark).toBeNull();

    await configuration.applyConfiguration(DEVICE, presetConfiguration('seedling', null, (await stored()).configuration, true)!, 'seedling');
    expect((await lamp()).configuration).toMatchObject({ limit: 70 });
    expect((await lamp()).limitBeforeDark).toBeNull();
  });

  /** Drying is as dark for a lamp module as germination (Chris, 2026-11-15). */
  it('puts the lamp modules of its place to nothing while it dries, and gives them their light back when the drying ends', async () => {
    const lampDocument = { day: 25200, night: 82800, limit: 70, sunrise: 10, sunset: 10, max_temperature: 35 };
    await device({ configuration: fridgeDocument({ workmode: 'full' }), spaceId: 'tent' });
    await db.devices.create({ id: 'lamp', type: 'light', ownerId: OWNER, spaceId: 'tent', configuration: lampDocument });
    const lamp = async () => (await db.devices.findOne({ id: 'lamp' }).lean<StoredDevice>())!;

    await configuration.applyConfiguration(DEVICE, presetConfiguration('drying', null, (await stored()).configuration, true)!, 'drying');
    expect((await stored()).configuration).toMatchObject({ workmode: 'dry' });
    expect((await lamp()).configuration).toMatchObject({ limit: 0 });
    expect((await lamp()).limitBeforeDark).toBe(70);

    await configuration.applyConfiguration(DEVICE, presetConfiguration('flowering', null, (await stored()).configuration, true)!, 'flowering');
    expect((await lamp()).configuration).toMatchObject({ limit: 70 });
    expect((await lamp()).limitBeforeDark).toBeNull();
  });

  /** However it came to (ADR 0007): germination or drying begun at the device's own menu darkens the lamps too. */
  it('puts the lamp modules of its place to nothing when the device germinates or dries by its own menu, and gives the light back after', async () => {
    const lampDocument = { day: 25200, night: 82800, limit: 70, sunrise: 10, sunset: 10, max_temperature: 35 };
    await device({ type: 'controller', configuration: fridgeDocument({ workmode: 'small' }), baseWorkmode: 'small', spaceId: 'tent' });
    await db.devices.create({ id: 'lamp', type: 'light', ownerId: OWNER, spaceId: 'tent', configuration: lampDocument });
    const lamp = async () => (await db.devices.findOne({ id: 'lamp' }).lean<StoredDevice>())!;
    const fromItsMenu = async (workmode: string) =>
      ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...(await stored()).configuration, workmode }));

    await fromItsMenu('breed');
    expect((await lamp()).configuration).toMatchObject({ limit: 0 });
    expect((await lamp()).limitBeforeDark).toBe(70);

    await fromItsMenu('small');
    expect((await lamp()).configuration).toMatchObject({ limit: 70 });
    expect((await lamp()).limitBeforeDark).toBeNull();

    await fromItsMenu('dry');
    expect((await lamp()).configuration).toMatchObject({ limit: 0 });
    await fromItsMenu('small');
    expect((await lamp()).configuration).toMatchObject({ limit: 70 });
  });

  it('brings the night from before germination back where the next stage comes without a climate, and keeps the light on re-sends', async () => {
    await device(NAMED);
    await configuration.applyConfiguration(DEVICE, presetConfiguration('germination', null, (await stored()).configuration, true)!, 'germination');

    await configuration.applyConfiguration(DEVICE, {}, 'seedling');
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', day: { temperature: 25 }, night: { temperature: 20, humidity: 55 } });

    // The plan's hourly re-send of a seedling step leaves the light where it is.
    published.length = 0;
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 24 } }, 'seedling', undefined, null);
    expect((await stored()).configuration?.workmode).toBe('small');
    expect(documentsOf(published).at(-1)).toMatchObject({ workmode: 'small' });
  });

  /**
   * The old app's recipes: a "Germination" step that carries `breed` itself,
   * and every step after it with no stage and - since the small and the full
   * were taken out of steps - no work mode. The next step is the light again,
   * as it was in the old app, and so is a step of the new editor left on "no
   * stage" after a germination step.
   */
  it('comes out of germination with the next plan step that names no stage, and germinates again for one that asks for it', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'full' }) });

    await configuration.applyConfiguration(DEVICE, { workmode: 'breed', night: { temperature: 24 } }, null);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24 } });

    // A step with figures of its own writes a climate, its stage's or none (`applied: null`), as the plan engine sends it.
    await configuration.applyConfiguration(
      DEVICE,
      { day: { temperature: 26 }, night: { temperature: 22 }, lights: { limit: 80 } },
      null,
      undefined,
      null,
    );
    const after = await stored();
    expect(after.configuration).toMatchObject({ workmode: 'full', day: { temperature: 26 }, night: { temperature: 22 }, lights: { limit: 80 } });
    expect(after.beforeGermination).toBeNull();

    // A step of nothing but a light limit brings the night from before germination back with the light.
    await configuration.applyConfiguration(DEVICE, presetConfiguration('germination', null, after.configuration, true)!, 'germination');
    await configuration.applyConfiguration(DEVICE, { lights: { limit: 60 } }, null, undefined, null);
    expect((await stored()).configuration).toMatchObject({ workmode: 'full', night: { temperature: 22 }, lights: { limit: 60 } });

    // And so does a step that names nothing at all, the one "+ Schritt hinzufügen" makes: as "Keimung beenden" does, on the
    // climate it came from - here the one put back by hand.
    await db.devices.updateOne({ id: DEVICE }, { $set: NAMED });
    await configuration.applyConfiguration(DEVICE, presetConfiguration('germination', null, (await stored()).configuration, true)!, 'germination');
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24, humidity: 75 } });
    published.length = 0;
    expect(await configuration.applyConfiguration(DEVICE, {}, null)).toBe(true);
    const lit = await stored();
    expect(lit.configuration).toMatchObject({ workmode: 'full', night: { temperature: 22, humidity: 55 }, lights: { limit: 60 } });
    expect(lit.beforeGermination).toBeNull();
    expect(documentsOf(published).at(-1)).toMatchObject({ workmode: 'full' });
  });

  it('germinates for targets saved for germination, and keeps the figures germination does not hold', async () => {
    await device();

    await configuration.replace(
      DEVICE,
      fridgeDocument({ day: { temperature: 30, humidity: 90 }, night: { temperature: 24, humidity: 55 } }),
      OWNER,
      false,
      true,
    );
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', day: { temperature: 25, humidity: 60 }, night: { temperature: 24 } });

    await configuration.replace(DEVICE, fridgeDocument({ night: { temperature: 21, humidity: 65 } }), OWNER, false, false);
    const after = await stored();
    expect(after.configuration).toMatchObject({ workmode: 'small', night: { temperature: 21, humidity: 65 } });
    expect(after.beforeGermination).toBeNull();
  });

  /**
   * The drying chip under Steuerung ends germination with the save. What the
   * spell puts aside for afterwards is the night from before germination, not
   * germination's 75 %, which "after the drying" announced and the standard
   * mode would have dehumidified to.
   */
  it('keeps the night from before germination for after a drying spell begun out of it, and lets germination go', async () => {
    await device();
    await configuration.configure(DEVICE, { mode: 'germination' }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 20, humidity: 75 } });

    const drying = { day: { temperature: 18, humidity: 58 }, night: { temperature: 18, humidity: 58 }, co2: { target: 400 }, lights: { limit: 0 } };
    await configuration.replace(DEVICE, fridgeDocument({ ...drying, workmode: 'breed' }), OWNER, true, false);
    const dried = await stored();
    expect(dried.configuration?.workmode).toBe('dry');
    expect(dried.beforeGermination).toBeNull();
    expect(dried.beforeDrying).toMatchObject({ 'night.temperature': 20, 'night.humidity': 55 });

    await configuration.configure(DEVICE, { drying: false }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', night: { temperature: 20, humidity: 55 } });
  });

  it('keeps the memory of germination through a drying spell that goes back to germination', async () => {
    await device();
    await configuration.configure(DEVICE, { mode: 'germination' }, OWNER);

    await configuration.configure(DEVICE, { drying: true }, OWNER);
    const dried = await stored();
    expect(dried.configuration?.workmode).toBe('dry');
    expect(dried.beforeGermination).toEqual({ 'night.temperature': 20, 'night.humidity': 55 });
  });

  it('dries for a drying step that carries no figures at all', async () => {
    await device();

    await configuration.applyConfiguration(DEVICE, {}, 'drying');
    expect((await stored()).configuration?.workmode).toBe('dry');
    // Without a stage, an empty step is still no write.
    published.length = 0;
    await configuration.applyConfiguration(DEVICE, {}, null);
    expect(published).toEqual([]);
  });

  it('keeps the energy-saving switch through the hourly re-send of an old step that still says small', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'full' }) });

    await configuration.applyConfiguration(DEVICE, { workmode: 'small', daynight: { maxDehumidifySeconds: 100, linearChange: 0 } }, null);

    const after = (await stored()).configuration!;
    expect(after.workmode).toBe('full');
    expect(after.daynight).toMatchObject({ maxDehumidifySeconds: 2700, linearChange: 1 });
  });

  it('holds what the device uploads, sends the held document back once, and remembers the mode it runs', async () => {
    await device({ baseWorkmode: 'small' });
    const uploaded = fridgeDocument({ workmode: 'full', daynight: { day: 21600, night: 64800, maxDehumidifySeconds: 100, linearChange: 0 } });

    await ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify(uploaded));

    const after = await stored();
    expect(after.baseWorkmode).toBe('full');
    expect(after.configuration?.daynight).toMatchObject({ maxDehumidifySeconds: 2700, targetHumidityDiff: 5, linearChange: 1 });
    expect(documentsOf(published)).toEqual([after.configuration]);

    // The echo of that send is held already, and goes no further.
    await ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify(documentsOf(published)[0]));
    expect(published).toHaveLength(1);

    // Switched off at the device: the mode it goes back to stays the one it ran.
    await ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...documentsOf(published)[0], workmode: 'off' }));
    expect((await stored()).baseWorkmode).toBe('full');
  });
});

/**
 * What germination does about the humidity (owner's decision G2): the grower
 * chooses whether a humidifier socket goes on holding the night's humidity in
 * the dark or rests. The firmware has no switch for it - a humidifier follows
 * the night's humidity in every mode that regulates - so the server rests it
 * by widening the band it switches by until it never switches on, and puts
 * the band back the moment it may hold again. A humidifier that is running
 * when it is rested does not read the band (the firmware's hysteresis), so the
 * device is sent a night humidity of nothing besides, while the server keeps
 * the grower's.
 */
describe('a humidifier while the device germinates', () => {
  const bandOf = (document: Record<string, unknown> | null | undefined) =>
    (document?.daynight as Record<string, unknown> | undefined)?.targetHumidityDiff;

  it('holds the night humidity by default, and rests with the band nothing switches on at where the grower says so', async () => {
    await device();

    await configuration.replace(DEVICE, fridgeDocument({ night: { temperature: 24, humidity: 55 } }), OWNER, false, true);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', daynight: { targetHumidityDiff: 5 } });

    await configuration.configure(DEVICE, { germinationHumidifier: false }, OWNER);
    const resting = await stored();
    expect(bandOf(resting.configuration)).toBe(100);
    // The rest of the tuning is still the fridge's, from the day the device wakes up to.
    expect(resting.configuration?.daynight).toMatchObject({ maxDehumidifySeconds: 2700, useLongHumidityAvg: 0, linearChange: 1 });
    expect(resting.germinationChoices).toEqual({ warnTooHumid: false, humidifierHolds: false });
    // The device is told to aim at nothing, so one that is running stops; the server keeps the 55 %.
    expect(documentsOf(published).at(-1)).toMatchObject({ workmode: 'breed', daynight: { targetHumidityDiff: 100 }, night: { humidity: 0 } });
    expect(resting.configuration).toMatchObject({ night: { temperature: 24, humidity: 55 } });

    // The hourly re-send of a germination step keeps it resting.
    await configuration.applyConfiguration(DEVICE, { night: { temperature: 24 } }, 'germination');
    expect(bandOf((await stored()).configuration)).toBe(100);
    expect(documentsOf(published).at(-1)).toMatchObject({ night: { humidity: 0 } });

    // Changing one's mind brings the band and the humidity back at once.
    await configuration.configure(DEVICE, { germinationHumidifier: true }, OWNER);
    expect(bandOf((await stored()).configuration)).toBe(5);
    expect(documentsOf(published).at(-1)).toMatchObject({ daynight: { targetHumidityDiff: 5 }, night: { temperature: 24, humidity: 55 } });
  });

  it('is put back on the defaults without a line where the device is given up, and so is the band it rested with', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'breed', night: { temperature: 24, humidity: 55 } }) });
    await configuration.configure(DEVICE, { germinationHumidifier: false, germinationWarnTooHumid: true }, OWNER);
    expect(bandOf((await stored()).configuration)).toBe(100);
    await db.entries.deleteMany({});

    await devicesOn(db, accessOn(db), null, configuration).releaseClaim(DEVICE);

    const given = await stored();
    expect(given).toMatchObject({ ownerId: null, germinationChoices: null, configuration: { workmode: 'breed' } });
    expect(bandOf(given.configuration)).toBe(5);
    expect(documentsOf(published).at(-1)).toMatchObject({ daynight: { targetHumidityDiff: 5 }, night: { humidity: 55 } });
    expect(await db.entries.countDocuments({})).toBe(0);
  });

  it('writes the change of a choice into the diary, rather than the band it rests with', async () => {
    await device({ configuration: fridgeDocument({ workmode: 'breed', night: { temperature: 24, humidity: 55 } }) });

    await configuration.configure(DEVICE, { germinationHumidifier: false, germinationWarnTooHumid: true }, OWNER);

    const line = await db.entries.findOne({ 'message.key': 'message-device-configuration-updated' }).lean<{ message: { params: string[] } }>();
    expect(line?.message.params[0].split('\n')).toEqual(['germination.warnTooHumid: false → true', 'germination.humidifierHolds: true → false']);
  });

  it('gives a fridge its tuning back when germination ends, from the day humidity as ever', async () => {
    await device({ ...NAMED, configuration: fridgeDocument({ day: { temperature: 25, humidity: 50 } }) });
    await configuration.applyConfiguration(DEVICE, { night: { temperature: 24 } }, 'germination', { humidifierHolds: false });
    expect(bandOf((await stored()).configuration)).toBe(100);

    await configuration.applyConfiguration(DEVICE, {}, 'seedling');
    const after = await stored();
    expect(after.configuration).toMatchObject({
      workmode: 'small',
      daynight: { maxDehumidifySeconds: 900, targetHumidityDiff: 0, useLongHumidityAvg: 1 },
    });
    // The choice was for that germination: the next one starts from the defaults, which hold - by the fridge's own tuning.
    expect(after.germinationChoices).toBeNull();

    // In germination the fridge is tuned from the night it holds - germination's 75 % - and not from the 50 % of the
    // flowering day it stood on: the humidifier switches five points under it, which the dry tuning's band of 0 did not say.
    await configuration.applyConfiguration(DEVICE, { night: { temperature: 24 } }, 'germination');
    expect((await stored()).configuration).toMatchObject({
      night: { humidity: 75 },
      daynight: { maxDehumidifySeconds: 2700, targetHumidityDiff: 5, useLongHumidityAvg: 0 },
    });
  });

  it('puts back the band a controller had, which its dehumidifier switches by', async () => {
    await device({ type: 'controller', configuration: fridgeDocument({ daynight: { day: 21600, night: 64800, targetHumidityDiff: 7 } }) });

    await configuration.configure(DEVICE, { mode: 'germination', germinationHumidifier: false }, OWNER);
    const resting = await stored();
    expect(resting.configuration).toMatchObject({ workmode: 'breed', daynight: { targetHumidityDiff: 100 } });
    expect(resting.restedHumidityBand).toBe(7);

    await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
    const after = await stored();
    expect(after.configuration).toMatchObject({ workmode: 'small', daynight: { targetHumidityDiff: 7 } });
    expect(after.restedHumidityBand).toBeNull();
  });

  it('keeps the rest through the device´s own upload, and gives the band and the humidity back where the device leaves germination by its menu', async () => {
    await device({
      type: 'controller',
      configuration: fridgeDocument({ workmode: 'breed', daynight: { day: 21600, night: 64800, targetHumidityDiff: 7 } }),
    });
    await configuration.configure(DEVICE, { germinationHumidifier: false }, OWNER);
    // What the device runs, and so what it uploads: the humidity it was sent.
    const sent = documentsOf(published).at(-1)!;
    expect(sent).toMatchObject({ night: { humidity: 0 } });
    published.length = 0;

    await ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify(sent));
    expect((await stored()).configuration).toMatchObject({ daynight: { targetHumidityDiff: 100 }, night: { humidity: 55 } });
    // The echo of what was sent is no change, and is not answered.
    expect(published).toEqual([]);

    // Out of germination at the device itself, the band would keep its dehumidifier off for good.
    await ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...sent, workmode: 'small' }));
    const after = await stored();
    expect(after.configuration).toMatchObject({ workmode: 'small', daynight: { targetHumidityDiff: 7 }, night: { humidity: 55 } });
    expect(after).toMatchObject({ restedHumidityBand: null, germinationChoices: null, beforeGermination: null });
    expect(documentsOf(published).at(-1)).toMatchObject({ workmode: 'small', daynight: { targetHumidityDiff: 7 }, night: { humidity: 55 } });
  });

  it('puts the night back where the device leaves germination by its menu, so the next write from the cloud keeps what is set there after', async () => {
    await device();
    await configuration.configure(DEVICE, { mode: 'germination', germinationHumidifier: false }, OWNER);
    expect((await stored()).beforeGermination).toEqual({ 'night.temperature': 20, 'night.humidity': 55 });
    const sent = documentsOf(published).at(-1)!;

    await ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...sent, workmode: 'small' }));
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', night: { temperature: 20, humidity: 55 } });
    expect((await stored()).beforeGermination).toBeNull();

    // Set on the device afterwards, and kept through a write from the cloud about something else.
    await ingest.handle(
      `/devices/${DEVICE}/configuration`,
      JSON.stringify({ ...(await stored()).configuration, night: { temperature: 19, humidity: 50 } }),
    );
    await configuration.configure(DEVICE, { energySaving: true }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'full', night: { temperature: 19, humidity: 50 } });
  });

  it('writes the humidity germination is saved with, and puts the night from before back afterwards', async () => {
    await device(NAMED);
    // The page prefills germination's 75 % with its chip; the save writes it as the night's.
    await configuration.replace(DEVICE, fridgeDocument({ night: { temperature: 24, humidity: 75 } }), OWNER, false, true);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24, humidity: 75 } });

    // Germination's humidity is the grower's to change under Steuerung, a humidifier or not.
    await configuration.replace(DEVICE, fridgeDocument({ workmode: 'breed', night: { temperature: 24, humidity: 80 } }), OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24, humidity: 80 } });

    await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', night: { temperature: 20, humidity: 55 } });
  });

  it('brings germination its own humidity however it begins, and gives the night from before back however it ends', async () => {
    // The operating mode by name names no humidity: germination brings its 75 % all the same.
    await device({ ...NAMED, configuration: fridgeDocument({ day: { temperature: 25, humidity: 50 }, night: { temperature: 20, humidity: 50 } }) });
    await configuration.configure(DEVICE, { mode: 'germination' }, OWNER);
    const germinating = await stored();
    // The temperature stays the night's until the grower sets another; the humidity is germination's.
    expect(germinating.configuration).toMatchObject({ workmode: 'breed', night: { temperature: 20, humidity: 75 } });
    expect(germinating.beforeGermination).toEqual({ 'night.temperature': 20, 'night.humidity': 50 });
    expect(documentsOf(published).at(-1)).toMatchObject({ night: { humidity: 75 } });

    // Changed by hand in germination, it is kept through the plan's re-sends and the operating mode's switches.
    await configuration.replace(DEVICE, fridgeDocument({ workmode: 'breed', night: { temperature: 23, humidity: 82 } }), OWNER);
    await configuration.applyConfiguration(DEVICE, { night: { temperature: 23 } }, 'germination');
    await configuration.configure(DEVICE, { germinationWarnTooHumid: true }, OWNER);
    expect((await stored()).configuration).toMatchObject({ night: { temperature: 23, humidity: 82 } });

    // Back to the standard, the 50 % the dehumidifier dried to before comes back.
    await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', night: { temperature: 20, humidity: 50 } });

    // A plan step into germination that names a humidity of its own writes that one.
    await configuration.applyConfiguration(DEVICE, { night: { temperature: 24, humidity: 70 } }, 'germination');
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { temperature: 24, humidity: 70 } });
    await configuration.applyConfiguration(DEVICE, { day: { temperature: 25 } }, null);
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', night: { temperature: 20, humidity: 50 } });
  });

  it('does not write germination´s humidity over a device that only comes back on while it germinates', async () => {
    await device({
      configuration: fridgeDocument({ workmode: 'breed', night: { temperature: 24, humidity: 82 } }),
      beforeGermination: { 'night.humidity': 55 },
    });
    await configuration.configure(DEVICE, { control: false }, OWNER);
    await configuration.configure(DEVICE, { control: true }, OWNER);
    expect((await stored()).configuration).toMatchObject({ workmode: 'breed', night: { humidity: 82 } });
  });

  it('puts back only the night figures a step back into the light does not name', async () => {
    await device();
    await configuration.applyConfiguration(DEVICE, { night: { temperature: 24, humidity: 80 } }, 'germination');

    await configuration.applyConfiguration(DEVICE, { night: { temperature: 21 } }, null, undefined, null);
    expect((await stored()).configuration).toMatchObject({ workmode: 'small', night: { temperature: 21, humidity: 55 } });
  });

  it('tells the alarms of every write that leaves the device germinating and of regulation switched off, and of none other', async () => {
    const told: string[] = [];
    const stopped: string[] = [];
    const { mqtt } = recordingMqtt();
    const writer = new DeviceConfigurationService(
      db.devices,
      db.users,
      db.targetChanges,
      new DevicePublisherService(db.devices, mqtt),
      new EntryWriterService(db.entries),
      null,
      {
        get: () => ({
          germinationChanged: async (deviceId: string) => void told.push(deviceId),
          regulationStopped: async (deviceId: string) => void stopped.push(deviceId),
        }),
      } as never,
    );
    await device();

    await writer.configure(DEVICE, { energySaving: true }, OWNER);
    expect(told).toEqual([]);

    await writer.configure(DEVICE, { mode: 'germination' }, OWNER);
    await writer.configure(DEVICE, { germinationWarnTooHumid: true }, OWNER);
    expect(told).toEqual([DEVICE, DEVICE]);

    await writer.configure(DEVICE, { mode: 'standard' }, OWNER);
    expect(told).toHaveLength(2);
    // Germination's choices were for that germination.
    expect((await stored()).germinationChoices).toBeNull();

    expect(stopped).toEqual([]);
    await writer.configure(DEVICE, { control: false }, OWNER);
    await writer.configure(DEVICE, { energySaving: false }, OWNER);
    expect(stopped).toEqual([DEVICE]);
    expect(told).toHaveLength(2);
  });

  it('keeps a choice about germination off any other climate', async () => {
    expect(fieldChangesOf('fridge', { germinationWarnTooHumid: true, germinationHumidifier: false }).intent).toEqual({
      kind: 'fields',
      choices: { warnTooHumid: true, humidifierHolds: false },
    });
    expect(fieldChangesOf('controller', { germinationHumidifier: true }).intent).toEqual({ kind: 'fields', choices: { humidifierHolds: true } });
  });
});
