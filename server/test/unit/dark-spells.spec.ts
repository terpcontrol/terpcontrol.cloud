import type { GrowthStage } from '@fg2/shared-types/v1';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { AlarmRuleService } from '@modules/alarm/alarm-rule.service';
import { StageAlarmsService } from '@modules/alarm/stage-alarms.service';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { DeviceIngestService } from '@modules/device-protocol/device-ingest.service';
import { STAGE_ALARMS } from '@modules/v1/phase/stage-alarms.port';
import { presetConfiguration } from '@modules/v1/space/climate-presets';
import { ClimatePresetsService } from '@modules/v1/space/climate-presets.service';
import { Published, deviceStackOn, documentsOf } from './support/device-stack';
import { useV1TestDatabase } from './support/v1-database';

/**
 * Drying and germination, begun and ended in the app or at the device's own menu, one after the other or alone: what
 * the device holds afterwards, its climate's name and its place's thresholds are what they were before.
 */

const DEVICE = 'controller-1';
const OWNER = 'user-1';
const TENT = 'tent-1';

const db = useV1TestDatabase();
let alarms: StageAlarmsService;
let published: Published[];
let configuration: DeviceConfigurationService;
let ingest: DeviceIngestService;

const HELD = {
  workmode: 'small',
  day: { temperature: 26.1, humidity: 62 },
  night: { temperature: 22.1, humidity: 58 },
  daynight: { day: 21600, night: 0, maxDehumidifySeconds: 2700, targetHumidityDiff: 5, useLongHumidityAvg: 0 },
  co2: { target: 900 },
  lights: { limit: 80, sunrise: 15, sunset: 15 },
};

const stored = async (id = DEVICE) => (await db.devices.findOne({ id }).lean<StoredDevice>())!;

const controller = (over: Partial<StoredDevice> = {}) =>
  db.devices.create({
    id: DEVICE,
    type: 'controller',
    ownerId: OWNER,
    spaceId: TENT,
    configuration: HELD,
    baseWorkmode: 'small',
    state: { hardware: { co2: 'on' } },
    ...over,
  } as never);

const NAMED = { appliedClimate: { stage: 'vegetative' as const, preset: null } };

/** The firmware keeps its figures in single precision. */
const asFloats = (value: unknown): unknown =>
  typeof value === 'number'
    ? Math.fround(value)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, asFloats(one)]))
      : value;

/** The device's menu changes one setting and uploads everything the device runs. */
const atMenu = async (change: Record<string, unknown>) =>
  ingest.handle(`/devices/${DEVICE}/configuration`, JSON.stringify({ ...(asFloats((await stored()).configuration) as object), ...change }));

/** The same change made while the device was offline: it comes with the next fetch, dated later than the cloud's copy. */
const atMenuOffline = async (change: Record<string, unknown>) => {
  await db.devices.updateOne({ id: DEVICE }, { $set: { configurationChangedAt: new Date(Date.now() - 3600_000) } });
  const running = { ...(asFloats((await stored()).configuration) as object), ...change };
  await ingest.handle(`/devices/${DEVICE}/fetch`, JSON.stringify({ firmware_id: 'build-1', configuration: running, configuration_age: 60 }));
};

/** A climate picked under Steuerung: the targets are saved whole, under its name. */
const picked = async (stage: GrowthStage) => {
  const current = (await stored()).configuration!;
  await configuration.replace(
    DEVICE,
    { ...current, ...presetConfiguration(stage, null, current, true) },
    OWNER,
    stage === 'drying',
    stage === 'germination',
    undefined,
    {
      stage,
      preset: null,
    },
  );
};

const rulesOf = async (deviceId = DEVICE) =>
  [...new Set((await db.alarmRules.find({ deviceId, origin: 'preset' }).lean()).map(rule => rule.presetId))].sort();

const heldNow = async () => {
  const { configuration: now, appliedClimate, beforeDrying, beforeGermination, climateBeforeSpell } = await stored();
  const rounded = (value: unknown) => JSON.parse(JSON.stringify(value), (_, one) => (typeof one === 'number' ? Math.round(one * 10) / 10 : one));
  return {
    figures: rounded({ workmode: now!.workmode, day: now!.day, night: now!.night, co2: now!.co2, limit: (now!.lights as { limit: number }).limit }),
    band: (now!.daynight as { targetHumidityDiff: number }).targetHumidityDiff,
    climate: appliedClimate ?? null,
    rules: await rulesOf(),
    putAside: [beforeDrying ?? null, beforeGermination ?? null, climateBeforeSpell],
  };
};

const restarted = () => {
  ({ published, configuration, ingest } = deviceStackOn(db, null, { [STAGE_ALARMS]: alarms }));
};

beforeEach(async () => {
  await db.reset();
  alarms = new StageAlarmsService(db.alarmRules, new AlarmRuleService(db.alarmRules, db.alerts), db.devices);
  restarted();
});

const BEGUN: Record<string, () => Promise<unknown>> = {
  'drying picked': () => picked('drying'),
  'drying switched on': () => configuration.configure(DEVICE, { drying: true }, OWNER),
  'drying at the menu': () => atMenu({ workmode: 'dry' }),
  'germination picked': () => picked('germination'),
  'germination at the menu': () => atMenu({ workmode: 'breed' }),
  'drying, then germination picked': async () => {
    await picked('drying');
    await picked('germination');
  },
  'drying picked, then germination at the menu': async () => {
    await picked('drying');
    await atMenu({ workmode: 'breed' });
  },
  'germination, then drying picked': async () => {
    await picked('germination');
    await picked('drying');
  },
  'germination picked, then drying at the menu': async () => {
    await picked('germination');
    await atMenu({ workmode: 'dry' });
  },
};

const ENDED: Record<string, () => Promise<unknown>> = {
  'at the menu': () => atMenu({ workmode: 'small' }),
  'at the menu while offline': () => atMenuOffline({ workmode: 'small' }),
  'in the app': async () => {
    const dries = (await stored()).configuration!.workmode === 'dry';
    await configuration.configure(DEVICE, dries ? { drying: false } : { mode: 'standard' }, OWNER);
    // Germination begun, dried in between: "Trocknung beenden" goes back to it.
    if ((await stored()).configuration!.workmode === 'breed') await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
  },
};

describe('a dark spell leaves the device as it found it', () => {
  for (const [begun, begin] of Object.entries(BEGUN))
    for (const [ended, end] of Object.entries(ENDED)) {
      it(`${begun}, ended ${ended}`, async () => {
        await controller(NAMED);
        await alarms.followClimate(DEVICE, 'vegetative', null);
        const before = await heldNow();

        await begin();
        await end();

        expect(await heldNow()).toEqual(before);
      });
    }

  /** A germination with no named climate before it ends on "Sämling · mit Licht" in the app, whose figures are its own. */
  for (const [begun, begin] of Object.entries(BEGUN)) {
    it(`${begun}, with a climate of the grower's own, ended at the menu`, async () => {
      await controller();
      const before = await heldNow();

      await begin();
      await atMenu({ workmode: 'off' });
      restarted();
      await atMenu({ workmode: 'small' });

      const after = await heldNow();
      expect(after.figures).toEqual(before.figures);
      expect(after.band).toBe(before.band);
      expect(after.climate).toBeNull();
      expect(after.rules.filter(rule => rule === 'drying' || rule === 'germination')).toEqual([]);
    });
  }

  /** "Keimung beenden" is offered while the device is off, and what it says comes back then comes back with it. */
  for (const [off, switchOff] of Object.entries({
    'in the app': () => configuration.configure(DEVICE, { control: false }, OWNER),
    'at the menu': () => atMenu({ workmode: 'off' }),
  }))
    for (const [on, switchOn] of Object.entries({
      'in the app': () => configuration.configure(DEVICE, { control: true }, OWNER),
      'at the menu': () => atMenu({ workmode: 'small' }),
    })) {
      it(`germination ended while switched off ${off}, switched on again ${on}`, async () => {
        await controller(NAMED);
        await alarms.followClimate(DEVICE, 'vegetative', null);
        const before = await heldNow();

        await picked('germination');
        await switchOff();
        await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
        expect(await heldNow()).toEqual({ ...before, figures: { ...before.figures, workmode: 'off' } });

        await switchOn();
        expect(await heldNow()).toEqual(before);
      });
    }

  it('ends a germination on the grower´s own climate while switched off without leaving its thresholds behind', async () => {
    await controller();
    const before = await heldNow();

    await picked('germination');
    await atMenu({ workmode: 'off' });
    await configuration.configure(DEVICE, { mode: 'standard' }, OWNER);
    await atMenu({ workmode: 'small' });

    expect(await heldNow()).toEqual(before);
  });

  it('comes back from drying and germination with the light a step or a phase leaves out', async () => {
    for (const next of [
      () => configuration.applyConfiguration(DEVICE, {}, 'seedling'),
      () => configuration.applyConfiguration(DEVICE, { day: { temperature: 24 } }, 'vegetative'),
    ]) {
      await db.reset();
      await controller(NAMED);
      await picked('drying');
      await picked('germination');

      await next();

      expect((await stored()).configuration).toMatchObject({
        workmode: 'small',
        day: { humidity: 62 },
        night: HELD.night,
        co2: HELD.co2,
        lights: HELD.lights,
      });
    }
  });

  /** What dried goes into jars: nothing in the place needs the light of before. */
  it('stays as the drying left it for a curing step', async () => {
    await controller(NAMED);
    await picked('drying');
    await configuration.applyConfiguration(DEVICE, {}, 'curing');

    expect((await stored()).configuration).toMatchObject({ workmode: 'small', day: { temperature: 18 }, lights: { limit: 0 } });
  });
});

describe('a drying tried at the menu', () => {
  it('deletes no rule of the stage, one changed by hand and one of another device in the place included', async () => {
    await controller();
    await controller({ id: 'controller-2' });
    await alarms.followClimate(DEVICE, 'flowering', null);
    await db.alarmRules.updateOne({ deviceId: DEVICE }, { $set: { enabled: false } });
    const before = await db.alarmRules.find({}).sort({ id: 1 }).lean();
    expect(before.length).toBeGreaterThan(0);

    await atMenu({ workmode: 'dry' });
    await atMenu({ workmode: 'small' });

    expect(await db.alarmRules.find({}).sort({ id: 1 }).lean()).toEqual(before);
  });
});

describe('the lamps and fans beside it', () => {
  const beside = (id: string, type: string, over: Record<string, unknown>) =>
    db.devices.create({ id, type, ownerId: OWNER, spaceId: TENT, configuration: over } as never);

  it('stay dark while a drying spell is switched off at the menu', async () => {
    await controller(NAMED);
    await beside('lamp-1', 'light', { day: 21600, night: 0, limit: 70 });
    const limit = async () => (await stored('lamp-1')).configuration!.limit;

    await picked('drying');
    expect(await limit()).toBe(0);
    await atMenu({ workmode: 'off' });
    expect(await limit()).toBe(0);
    await atMenu({ workmode: 'dry' });
    expect(await limit()).toBe(0);
    await atMenu({ workmode: 'small' });
    expect(await limit()).toBe(70);
  });

  const FAN = { day: { temperature: 27, humidity: 60 }, night: { temperature: 21, humidity: 61 }, fan: { min: 20 } };
  const presets = () => new ClimatePresetsService(db.devices, configuration);

  it('get the fan´s climate from before back, however the drying ends', async () => {
    for (const end of [ENDED['at the menu'], ENDED['in the app']]) {
      await db.reset();
      await controller(NAMED);
      await beside('fan-1', 'fan', FAN);

      await presets().applyToSpace(TENT, 'drying', null);
      expect((await stored('fan-1')).configuration).toMatchObject({ day: { temperature: 18, humidity: 58 } });
      await end();

      expect((await stored('fan-1')).configuration).toMatchObject(FAN);
      expect((await stored('fan-1')).beforeDrying).toBeNull();
    }
  });

  it('leave the fan what it was given or set to since', async () => {
    await controller(NAMED);
    await beside('fan-1', 'fan', FAN);

    await presets().applyToSpace(TENT, 'drying', null);
    await configuration.replace('fan-1', { ...(await stored('fan-1')).configuration, day: { temperature: 19, humidity: 58 } }, OWNER);
    await atMenu({ workmode: 'small' });
    expect((await stored('fan-1')).configuration).toMatchObject({ day: { temperature: 19, humidity: 58 } });

    await presets().applyToSpace(TENT, 'drying', null);
    await presets().applyToSpace(TENT, 'flowering', null);
    const flowering = presetConfiguration('flowering', null, FAN, false)!;
    expect((await stored('fan-1')).configuration).toMatchObject({ day: flowering.day, night: flowering.night });
  });
});

describe('the cloud´s own send, heard on the topic a device uploads on', () => {
  const heard = (one: Published) => ingest.handle(one.topic, one.message);

  it('ends no spell, whenever it arrives and whichever server sent it', async () => {
    await controller(NAMED);
    await configuration.configure(DEVICE, { sunrise: 20 }, OWNER);
    await picked('drying');
    const [setting, drying] = [...published];
    restarted();

    await heard(setting);
    expect((await stored()).configuration).toMatchObject({ workmode: 'dry' });
    await heard(drying);

    expect((await stored()).configuration).toMatchObject({ workmode: 'dry', night: { temperature: 18 }, lights: { limit: 0 } });
    expect((await stored()).beforeDrying).toMatchObject({ 'lights.limit': 80 });
  });

  it('is told apart from the same document uploaded by the device, which ends it', async () => {
    await controller(NAMED);
    await configuration.configure(DEVICE, { sunrise: 20 }, OWNER);
    await picked('drying');

    await ingest.handle(published[0].topic, JSON.stringify(JSON.parse(published[0].message)));

    expect((await stored()).configuration).toMatchObject({ workmode: 'small', lights: { limit: 80 } });
  });

  it('is answered with what is stored where the device was changed by hand just before it arrived, and with nothing otherwise', async () => {
    await controller(NAMED);
    await configuration.configure(DEVICE, { sunrise: 20 }, OWNER);
    const [setting] = published.splice(0);
    await heard(setting);
    expect(published).toEqual([]);

    // Set at the display while the send was under way: the device then takes the send, which is the older.
    await atMenu({ day: { temperature: 24, humidity: 62 } });
    published.length = 0;
    await heard(setting);
    expect(documentsOf(published)).toMatchObject([{ day: { temperature: 24 } }]);

    // A newer one is on its way already.
    published.length = 0;
    await configuration.configure(DEVICE, { sunrise: 25 }, OWNER);
    published.length = 0;
    await heard(setting);
    expect(published).toEqual([]);
  });

  /** Read before a save and sent after it, the older settings went out last. */
  it('answers a fetch with what a save still being written leaves', async () => {
    await controller(NAMED);
    let go = () => {};
    const busy = configuration.inTurn(DEVICE, () => new Promise<void>(resolve => (go = resolve)));
    const saved = configuration.configure(DEVICE, { sunrise: 20 }, OWNER);
    const answered = ingest.handle(`/devices/${DEVICE}/fetch`, JSON.stringify({ firmware_id: 'any' }));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(published).toEqual([]);

    go();
    await Promise.all([busy, saved, answered]);

    const sent = documentsOf(published.filter(one => one.topic.endsWith('/configuration')));
    expect(sent.at(-1)).toMatchObject({ lights: { sunrise: 20 } });
  });
});
