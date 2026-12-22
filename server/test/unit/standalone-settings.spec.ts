import { ProblemException } from '@common/v1/problem';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { fieldChangesOf } from '@modules/device-protocol/configuration-fields';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { settingConflict } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { Published, deviceStackOn } from './support/device-stack';
import { useV1TestDatabase } from './support/v1-database';

/**
 * The settings of the stand-alone modules, changed by name: what a smart socket
 * switches by and at, its timer and its protections; what an AIR fan's speed
 * follows; when a LIGHT is on. And the one setting that spans two devices - the
 * AIR fan a socket slows while it doses CO2 - which the server keeps in step
 * with the socket on every write.
 */

const OWNER = 'user-1';
const PLUG = 'sim-plug-1';
const FAN = 'sim-fan-1';
const OTHER_FAN = 'sim-fan-2';
const HOUR = 3600;

const db = useV1TestDatabase();
let published: Published[];
let configuration: DeviceConfigurationService;

const plugDocument = (over: Record<string, unknown> = {}) => ({
  workmode: 'heater',
  usedaynight: false,
  daynight: { day: 6 * HOUR, night: 22 * HOUR },
  timer: { timeframes: [] },
  heater: { day: { on: 22, off: 25 }, night: { on: 20, off: 23 } },
  co2: { mode: 'const', period: 60, duration: 10, on: 600, off: 1000 },
  limits: { overtemperature: { enabled: false, limit: 30, hysteresis: 1 } },
  fan: '',
  ...over,
});

const fanDocument = (over: Record<string, unknown> = {}) => ({
  mode: 0,
  min_speed: 30,
  day: { temperature: 25, humidity: 60, fixed_speed: 70, max_speed: 100 },
  night: { temperature: 21, humidity: 55, fixed_speed: 40, max_speed: 60 },
  ...over,
});

const make = (id: string, type: string, document: Record<string, unknown>, fields: Partial<StoredDevice> = {}) =>
  db.devices.create({ id, type, ownerId: OWNER, configuration: document, ...fields });

const stored = async (id: string) => (await db.devices.findOne({ id }).lean<StoredDevice>())!;

/** What went out, with each document read back. */
const sent = () => published.map(one => ({ topic: one.topic, message: JSON.parse(one.message) as Record<string, unknown> }));

const refusal = (type: string, set: Parameters<typeof fieldChangesOf>[1]) => {
  try {
    fieldChangesOf(type, set);
    return null;
  } catch (error) {
    return (error as ProblemException).problem;
  }
};

beforeEach(async () => {
  await db.reset();
  ({ published, configuration } = deviceStackOn(db));
});

describe('a smart socket', () => {
  it('turns a work mode, the switch points, the day and the timer into its own document', () => {
    expect(
      fieldChangesOf('plug', {
        plugMode: 'cooler',
        dayNight: true,
        dayFrom: 5 * HOUR,
        coolerNightOff: 21.5,
        timerWindows: [{ ontime: 10 * HOUR, duration: 15 }],
      }).figures,
    ).toEqual([
      ['workmode', 'cooler'],
      ['usedaynight', 1],
      ['daynight.day', 5 * HOUR],
      ['cooler.night.off', 21.5],
      ['timer.timeframes', [{ ontime: 10 * HOUR, duration: 15 }]],
    ]);
  });

  it('refuses a mode it has not got, a point out of range, and a timer the firmware could not hold', () => {
    const windows = Array.from({ length: 9 }, (_, index) => ({ ontime: index * HOUR, duration: 10 }));

    expect(refusal('plug', { plugMode: 'light', heaterDayOn: 60, co2Every: 0, timerWindows: windows })?.errors.map(error => error.field)).toEqual([
      'set.plugMode',
      'set.heaterDayOn',
      'set.co2Every',
      'set.timerWindows',
    ]);
    expect(refusal('plug', { timerWindows: [{ ontime: 0, duration: 0 }] })?.errors).toEqual([expect.objectContaining({ field: 'set.timerWindows' })]);
    // Another type's names are not a plug's.
    expect(refusal('plug', { fanMode: 'fixed' })?.errors).toEqual([expect.objectContaining({ code: 'unknown_field' })]);
  });

  it('writes what was changed and keeps every key it was not asked about, the fan it slows among them', async () => {
    const coupled = JSON.stringify({ device_id: FAN, speed: 30 });
    await make(PLUG, 'plug', plugDocument({ fan: coupled, mqttcontrol: false }));

    await configuration.configure(PLUG, { plugMode: 'timer', timerWindows: [{ ontime: 8 * HOUR, duration: 30 }], overheatOff: true }, OWNER);

    const after = (await stored(PLUG)).configuration!;
    expect(after).toMatchObject({
      workmode: 'timer',
      timer: { timeframes: [{ ontime: 8 * HOUR, duration: 30 }] },
      limits: { overtemperature: { enabled: 1, limit: 30, hysteresis: 1 } },
      heater: { day: { on: 22, off: 25 } },
      fan: coupled,
      mqttcontrol: false,
    });
    expect(sent().find(one => one.topic.includes(PLUG))?.message).toEqual(after);
  });

  it('refuses a CO2 window as long as its period, by the figure that stands as much as by the one sent', async () => {
    await make(PLUG, 'plug', plugDocument({ co2: { mode: 'periodic', period: 60, duration: 10, on: 600, off: 1000 } }));

    await expect(configuration.configure(PLUG, { co2Every: 5 }, OWNER)).rejects.toMatchObject({ problem: { status: 422, code: 'co2_never_pauses' } });
    await expect(configuration.configure(PLUG, { co2Every: 10 }, OWNER)).rejects.toMatchObject({ problem: { code: 'co2_never_pauses' } });
    expect(sent()).toEqual([]);

    await configuration.configure(PLUG, { co2Every: 11 }, OWNER);
    expect((await stored(PLUG)).configuration).toMatchObject({ co2: { period: 11, duration: 10 } });
  });

  it('refuses two temperature limits that would keep the socket off for good, once both are on', async () => {
    const limits = {
      overtemperature: { enabled: true, limit: 30, hysteresis: 1 },
      undertemperature: { enabled: 0, limit: 10, hysteresis: 1 },
    };
    await make(PLUG, 'plug', plugDocument({ limits }));

    // While one of them is off, the other may stand anywhere.
    await configuration.configure(PLUG, { overheatAt: 9 }, OWNER);
    await expect(configuration.configure(PLUG, { coldOff: true }, OWNER)).rejects.toMatchObject({
      problem: { status: 422, code: 'protections_never_release' },
    });

    // Two degrees between them and a gap of one: each lets go before the other sets.
    await configuration.configure(PLUG, { overheatAt: 12, coldOff: true }, OWNER);
    await configuration.configure(PLUG, { coldBack: 2 }, OWNER);
    await expect(configuration.configure(PLUG, { overheatBack: 2 }, OWNER)).rejects.toMatchObject({ problem: { code: 'protections_never_release' } });
  });

  /** The two latches of `checkLimits` in the firmware (`plug.cpp`), walked from hot to cold and back: whether a socket once off ever comes on again. */
  const comesBack = (warm: number, cooler: number, cold: number, warmer: number): boolean => {
    let tooWarm = false;
    let tooCold = false;
    let tripped = false;
    const down = Array.from({ length: 321 }, (_, step) => 65 - step * 0.25);
    for (const temperature of [...down, ...down.reverse()]) {
      if (temperature > warm) tooWarm = true;
      else if (temperature < warm - cooler) tooWarm = false;
      if (temperature < cold) tooCold = true;
      else if (temperature > cold + warmer) tooCold = false;
      if (tooWarm || tooCold) tripped = true;
      else if (tripped) return true;
    }
    return false;
  };

  it('refuses exactly the temperature limits a socket never comes back from', () => {
    const refused = (warm: number, cooler: number, cold: number, warmer: number) => {
      const figures: Record<string, unknown> = { overheatOff: 1, coldOff: 1, overheatAt: warm, overheatBack: cooler, coldAt: cold, coldBack: warmer };
      return settingConflict(['overheatAt'], name => figures[name]) !== null;
    };
    expect(refused(28, 5, 18, 5)).toBe(false);
    expect(refused(26, 2, 23, 1)).toBe(false);
    expect(refused(26, 2, 24, 2)).toBe(true);
    expect(refused(9, 1, 10, 1)).toBe(true);

    const wrong: number[][] = [];
    const gaps = [0.5, 1, 1.5, 2, 3, 5, 10];
    for (const warm of [5, 12, 20, 24, 24.5, 26, 30, 50])
      for (const apart of [-3, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3, 5, 9.5, 10, 10.5, 15])
        for (const cooler of gaps)
          for (const warmer of gaps)
            if (refused(warm, cooler, warm - apart, warmer) === comesBack(warm, cooler, warm - apart, warmer))
              wrong.push([warm, cooler, warm - apart, warmer]);
    expect(wrong).toEqual([]);
  });

  it('keeps a contradiction that already stands from nothing but the figures it is about', async () => {
    await make(PLUG, 'plug', plugDocument({ co2: { mode: 'periodic', period: 5, duration: 10, on: 600, off: 1000 } }));

    await configuration.configure(PLUG, { co2On: 700 }, OWNER);
    await configuration.configure(PLUG, { co2Dosing: 'const' }, OWNER);
    expect((await stored(PLUG)).configuration).toMatchObject({ co2: { mode: 'const', on: 700, period: 5, duration: 10 } });
  });
});

describe('an AIR fan and a LIGHT', () => {
  it('keeps a fan’s mode as the number its firmware reads, and its speeds where they are', () => {
    expect(fieldChangesOf('fan', { fanMode: 'humidity', mostNight: 50, least: 20 }).figures).toEqual([
      ['mode', 2],
      ['night.max_speed', 50],
      ['min_speed', 20],
    ]);
    expect(refusal('fan', { fanMode: 'auto' })?.errors).toEqual([expect.objectContaining({ field: 'set.fanMode', code: 'out_of_range' })]);
  });

  it('keeps a lamp’s times, brightness, ramps and protection at the top of its document', () => {
    expect(fieldChangesOf('light', { lightsOn: 7 * HOUR, lightsOff: 19 * HOUR, brightness: 80, sunrise: 30, overheatAt: 32 }).figures).toEqual([
      ['day', 7 * HOUR],
      ['night', 19 * HOUR],
      ['limit', 80],
      ['sunrise', 30],
      ['max_temperature', 32],
    ]);
  });
});

describe('the fan a socket slows while it doses CO2', () => {
  const periodic = (over: Record<string, unknown> = {}) =>
    plugDocument({ workmode: 'co2', usedaynight: true, co2: { mode: 'periodic', period: 60, duration: 10, on: 600, off: 1000 }, ...over });

  it('gives the fan the socket’s windows and day, and names the fan in the socket', async () => {
    await make(PLUG, 'plug', periodic());
    await make(FAN, 'fan', fanDocument());

    await configuration.coupleCo2Fan(PLUG, { fanId: FAN, speed: 30 });

    expect(JSON.parse((await stored(PLUG)).configuration!.fan as string)).toEqual({ device_id: FAN, speed: 30 });
    expect((await stored(FAN)).configuration!.co2inject).toEqual({
      device_id: PLUG,
      speed: 30,
      usedaynight: 1,
      day: 6 * HOUR,
      night: 22 * HOUR,
      period: 60,
      duration: 10,
    });
    // The fan's own settings are kept, and the fan is sent its document.
    expect((await stored(FAN)).configuration).toMatchObject({ mode: 0, min_speed: 30 });
    expect(published.some(one => one.topic.includes(FAN))).toBe(true);
  });

  it('keeps the fan in step when the socket’s windows change, and tells it to stop while the socket does not dose in windows', async () => {
    await make(PLUG, 'plug', periodic({ fan: JSON.stringify({ device_id: FAN, speed: 40 }) }));
    await make(FAN, 'fan', fanDocument());

    await configuration.configure(PLUG, { co2Every: 30, co2For: 5 }, OWNER);
    expect((await stored(FAN)).configuration!.co2inject).toMatchObject({ device_id: PLUG, speed: 40, period: 30, duration: 5 });

    await configuration.configure(PLUG, { co2Dosing: 'const' }, OWNER);
    expect((await stored(FAN)).configuration!.co2inject).toEqual({});
  });

  it('lets the old fan go when another is chosen or none, and refuses what is not a socket and a fan', async () => {
    await make(PLUG, 'plug', periodic());
    await make(FAN, 'fan', fanDocument());
    await make(OTHER_FAN, 'fan', fanDocument());
    await make('sim-light-1', 'light', { day: 0, night: 0 });

    await configuration.coupleCo2Fan(PLUG, { fanId: FAN, speed: 30 });
    await configuration.coupleCo2Fan(PLUG, { fanId: OTHER_FAN, speed: 50 });
    expect((await stored(FAN)).configuration!.co2inject).toEqual({});
    expect((await stored(OTHER_FAN)).configuration!.co2inject).toMatchObject({ device_id: PLUG, speed: 50 });

    await configuration.coupleCo2Fan(PLUG, null);
    expect((await stored(OTHER_FAN)).configuration!.co2inject).toEqual({});
    expect(JSON.parse((await stored(PLUG)).configuration!.fan as string)).toMatchObject({ device_id: 'none' });

    await expect(configuration.coupleCo2Fan(PLUG, { fanId: 'sim-light-1', speed: 30 })).rejects.toMatchObject({ problem: { code: 'not_a_fan' } });
    await expect(configuration.coupleCo2Fan(FAN, { fanId: OTHER_FAN, speed: 30 })).rejects.toMatchObject({ problem: { code: 'not_a_plug' } });
  });

  it('does not fail the socket’s own write over a fan that is gone', async () => {
    await make(PLUG, 'plug', periodic({ fan: JSON.stringify({ device_id: 'sim-fan-gone', speed: 30 }) }));

    await expect(configuration.configure(PLUG, { co2Every: 45 }, OWNER)).resolves.toBe(true);
    expect((await stored(PLUG)).configuration).toMatchObject({ co2: { period: 45 } });
  });
});
