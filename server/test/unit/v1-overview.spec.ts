import type { DeviceSeries, Metric, OutputMetric, SeriesPoint, Setpoints } from '@fg2/shared-types/v1';
import { spaceOverview } from '@fg2/shared-types/v1-schemas';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { DataService, LiveReading } from '@modules/data/data.service';
import { verdictOf } from '@modules/v1/overview/climate-verdict';
import { OverviewService } from '@modules/v1/overview/overview.service';
import { SpaceLiveService } from '@modules/v1/space/space-live.service';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { PhaseDocument } from '@database/schemas/v1/grows.schema';
import { demo, session, visitor } from './support/callers';
import { movedOn } from './support/placed';
import { accessOn, spacesOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';

/**
 * The tent page's landing tab.
 *
 * Two things are asserted here. The verdict is arithmetic over a window of
 * points and is asserted as arithmetic: the share of the time inside the band,
 * the runs that left it, day and night judged against their own targets, and how
 * often each actuator came on. Everything else is the read model - what the page
 * says, and who is allowed to be told it - which is asserted through `access()`
 * exactly as the route reaches it, because the answer a share link gets is the
 * part most easily got wrong.
 *
 * The world is a room with a tent in it, a controller and a plug in the tent, a
 * camera, two grows standing there and one that has moved out, a member, a
 * stranger, and a link that was given out for one week of it.
 */

const OWNER = 'user-owner';
const MEMBER = 'user-member';
const STRANGER = 'user-stranger';

const ROOM = 'room-1';
const TENT = 'tent-1';
const CONTROLLER = 'device-controller';
const PLUG = 'device-plug';
const CAMERA = 'camera-1';
const QUIET_CAMERA = 'camera-2';
const GROW = 'grow-spring';
const SECOND_GROW = 'grow-autumn';

const NOW = new Date('2026-06-10T12:00:00.000Z');
const STARTED_AT = new Date('2026-05-08T08:00:00.000Z');
const PLACED_AT = new Date('2026-05-29T08:00:00.000Z');

/** The owner grows in Berlin, so "today" starts at 22:00 UTC the evening before. */
const TIMEZONE = 'Europe/Berlin';

const db = useV1TestDatabase();
let access: AccessService;
let overview: OverviewService;
let readings: Record<string, LiveReading>;
let series: DeviceSeries | null;
let co2Since: SeriesPoint[];
let co2Asked: { startsAt: Date; endsAt: Date; stepSeconds?: number }[];

const at = (secondsAgo: number): string => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();

const reading = (values: Record<string, [number, number]>, isDay: boolean | null = true): LiveReading => ({
  metrics: Object.fromEntries(
    Object.entries(values).map(([name, [value, secondsAgo]]) => [
      name,
      { value, measuredAt: at(secondsAgo), state: secondsAgo < 120 ? 'live' : 'stale' },
    ]),
  ),
  outputs: {},
  isDay,
  lightOn: isDay,
});

const fakeData = {
  live: async (deviceId: string) => readings[deviceId] ?? { metrics: {}, outputs: {}, isDay: null, lightOn: null },
  series: async () => series,
  points: async (_deviceId: string, _metric: string, window: { startsAt: Date; endsAt: Date; stepSeconds?: number }) => {
    co2Asked.push(window);
    return co2Since;
  },
} as unknown as DataService;

const build = (): OverviewService => {
  access = accessOn(db);
  const places = spacesOn(db, access);

  return new OverviewService(
    db.grows,
    db.plants,
    db.cameras,
    db.entries,
    db.media,
    db.alerts,
    db.alarmRules,
    db.users,
    places,
    new SpaceLiveService(db.devices, db.cameras, fakeData),
    fakeData,
    db.targetChanges,
    accessOn(db),
  );
};

/** Exactly what the route does: the guard decides, and the answer is built from what it decided. */
const readAs = async (ctx: AccessContext) => {
  const grant: Grant = await access.require(ctx, subjectRef('space', TENT), 'view');
  return overview.read(grant, TENT, NOW);
};

const entry = (over: Partial<EntryDocument>): EntryDocument =>
  ({
    id: `entry-${Math.random()}`,
    createdAt: NOW,
    kind: 'note',
    occurredAt: NOW,
    source: 'human',
    authorId: OWNER,
    growId: null,
    spaceId: null,
    deviceId: null,
    plantIds: [],
    cameraId: null,
    taskId: null,
    alertId: null,
    severity: null,
    text: null,
    message: null,
    values: { kind: 'note' },
    mediaIds: [],
    undoUntil: null,
    ...over,
  }) as EntryDocument;

const still = (id: string, cameraId: string, capturedAt: string) => ({
  id,
  kind: 'still' as const,
  mime: 'image/jpeg',
  bytes: 1000,
  cameraId,
  capturedAt: new Date(capturedAt),
});

const phase: PhaseDocument = {
  id: 'phase-1',
  stage: 'flowering',
  preset: 'late_flowering',
  startedAt: STARTED_AT,
  source: 'preset',
  plantIds: null,
  deviceId: CONTROLLER,
  targets: null,
  setBy: null,
};

const world = async (): Promise<void> => {
  await db.users.create([
    { id: OWNER, email: 'owner@test.invalid', handle: 'owner', passwordHash: 'x', preferences: { timezone: TIMEZONE } },
    { id: MEMBER, email: 'member@test.invalid', handle: 'mia', passwordHash: 'x' },
    { id: STRANGER, email: 'stranger@test.invalid', handle: 'greenthumb', passwordHash: 'x' },
  ]);

  await db.spaces.create([
    { id: ROOM, ownerId: OWNER, kind: 'room', name: 'The room', roomId: null },
    { id: TENT, ownerId: OWNER, kind: 'tent', name: 'Tent 1', roomId: ROOM },
  ]);
  await db.memberships.create({ id: 'membership-member', spaceId: TENT, userId: MEMBER, role: 'can_log' });

  await db.devices.create([
    {
      id: CONTROLLER,
      type: 'controller',
      ownerId: OWNER,
      spaceId: TENT,
      configuration: { day: { temperature: 25, humidity: 50 }, night: { temperature: 20, humidity: 55 } },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    { id: PLUG, type: 'plug', ownerId: OWNER, spaceId: TENT, configuration: null, createdAt: new Date('2026-01-02T00:00:00.000Z') },
  ]);
  co2Since = [];
  co2Asked = [];
  readings = {
    [CONTROLLER]: reading({ temperature: [25.1, 20], humidity: [55, 20], co2: [1010, 20] }),
    // The plug's thermometer reported later, and aims at nothing.
    [PLUG]: reading({ temperature: [25.4, 5] }, null),
  };

  await db.cameras.create([
    { id: CAMERA, ownerId: OWNER, kind: 'terpcam_controller', deviceId: CONTROLLER, spaceId: TENT, name: 'Cam 1', state: { lastStillAt: NOW } },
    { id: QUIET_CAMERA, ownerId: OWNER, kind: 'rtsp', spaceId: TENT, name: 'Cam 2', state: { lastStillAt: new Date('2026-06-01T09:00:00.000Z') } },
  ]);
  await db.media.create([
    // Before midnight in Berlin, so yesterday's.
    still('still-yesterday', CAMERA, '2026-06-09T21:00:00.000Z'),
    still('still-01', CAMERA, '2026-06-09T23:00:00.000Z'),
    // The same two-hour slot as the one before it, so only the last is shown.
    still('still-01b', CAMERA, '2026-06-09T23:30:00.000Z'),
    still('still-05', CAMERA, '2026-06-10T03:00:00.000Z'),
    still('still-13', CAMERA, '2026-06-10T11:00:00.000Z'),
  ]);

  await db.grows.create([
    {
      id: GROW,
      ownerId: OWNER,
      name: 'Spring run #3',
      type: 'photoperiod',
      phases: [phase],
      placements: [
        { id: 'placement-elsewhere', spaceId: 'tent-2', startedAt: STARTED_AT, endedAt: PLACED_AT, plantIds: null },
        { id: 'placement-here', spaceId: TENT, startedAt: PLACED_AT, endedAt: null, plantIds: null },
      ],
      // What this grow calls the readings its lines carry, which is the only
      // place the name and the unit of a key exist.
      measurements: [{ key: 'height', name: 'Height', unit: 'cm', perPlant: false, targetMin: null, targetMax: 90, chart: true }],
      slug: 'spring-run-3',
      startedAt: STARTED_AT,
      endedAt: null,
    },
    {
      id: SECOND_GROW,
      ownerId: OWNER,
      name: 'Autumn starters',
      type: 'autoflower',
      phases: [{ ...phase, id: 'phase-2', stage: 'seedling', preset: null, source: 'human', setBy: OWNER, startedAt: PLACED_AT }],
      placements: [{ id: 'placement-second', spaceId: TENT, startedAt: PLACED_AT, endedAt: null, plantIds: null }],
      slug: 'autumn-starters',
      startedAt: PLACED_AT,
      endedAt: null,
    },
    {
      id: 'grow-moved-out',
      ownerId: OWNER,
      name: 'Last winter',
      type: 'photoperiod',
      phases: [{ ...phase, id: 'phase-3' }],
      placements: [{ id: 'placement-closed', spaceId: TENT, startedAt: STARTED_AT, endedAt: PLACED_AT, plantIds: null }],
      slug: 'last-winter',
      startedAt: STARTED_AT,
      endedAt: null,
    },
  ]);
  await db.plants.create([
    { id: 'plant-1', growId: GROW, strain: 'Amnesia', label: 'Amnesia 1', status: 'active', createdAt: STARTED_AT },
    { id: 'plant-2', growId: GROW, strain: 'Amnesia', label: 'Amnesia 2', status: 'active', createdAt: STARTED_AT },
    { id: 'plant-3', growId: GROW, strain: 'Gelato', label: 'Gelato 1', status: 'active', createdAt: new Date(STARTED_AT.getTime() + 1) },
  ]);

  await db.entries.create([
    entry({ id: 'entry-old', growId: GROW, occurredAt: new Date('2026-05-30T12:00:00.000Z'), text: 'Topped' }),
    entry({ id: 'entry-new', growId: GROW, authorId: MEMBER, occurredAt: new Date('2026-06-09T19:40:00.000Z'), text: 'Defoliated lower fan leaves' }),
    entry({
      id: 'entry-space',
      spaceId: TENT,
      source: 'device',
      authorId: null,
      deviceId: CONTROLLER,
      occurredAt: new Date('2026-06-10T06:00:00.000Z'),
    }),
  ]);
};

beforeEach(async () => {
  await db.reset();
  series = null;
  overview = build();
  await world();
});

describe('what the tent reads right now', () => {
  it('answers the shape the contract describes, field for field', async () => {
    series = {
      deviceId: CONTROLLER,
      startsAt: new Date(NOW.getTime() - 3600 * 1000).toISOString(),
      endsAt: NOW.toISOString(),
      stepSeconds: 600,
      metrics: [{ metric: 'temperature', points: [{ measuredAt: NOW.toISOString(), value: 25.1 }] }],
      outputs: [{ output: 'light', points: [{ measuredAt: NOW.toISOString(), value: 1 }] }],
    };

    expect(spaceOverview.safeParse(await readAs(session(OWNER))).error?.issues ?? []).toEqual([]);
  });

  it('answers the live half the way `/live` answers it: the newest value, the target from the device that holds one', async () => {
    const page = await readAs(session(OWNER));

    expect(page).toMatchObject({ spaceId: TENT, name: 'Tent 1', kind: 'tent', roomId: ROOM, deviceIds: [CONTROLLER, PLUG] });
    expect(page.values.map(value => [value.metric, value.value, value.state])).toEqual([
      ['temperature', 25.4, 'live'],
      ['humidity', 55, 'live'],
      ['co2', 1010, 'live'],
    ]);
    expect(page.setpoints).toEqual([
      { metric: 'temperature', value: 25, band: 1 },
      { metric: 'humidity', value: 50, band: 5 },
    ]);
  });

  describe('CO2 a closed tent breathed up overnight', () => {
    // The controller keeps the firmware's schedule, light from 06:00 to 22:00 UTC: CO2 has a band from 07:00, an hour after the switch.
    const co2At = (value: number | null): SeriesPoint => ({ measuredAt: NOW.toISOString(), value });

    beforeEach(async () => {
      await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.co2': { target: 1000 }, 'configuration.workmode': 'temp' } });
      readings[CONTROLLER] = reading({ temperature: [25.1, 20], humidity: [55, 20], co2: [1700, 20] });
    });

    it('is not too high while nothing since the band began has come down to it, read through the verdict´s windows', async () => {
      co2Since = [co2At(1800), co2At(null), co2At(1500), co2At(1700)];
      const page = await readAs(session(OWNER));

      expect(page.setpoints.find(one => one.metric === 'co2')).toEqual({ metric: 'co2', value: 1000, band: 200, fromTheNight: true });
      expect(co2Asked).toEqual([{ startsAt: new Date('2026-06-10T07:00:00.000Z'), endsAt: NOW, stepSeconds: 120 }]);
    });

    it('is too high again once it came down to the band and rose after', async () => {
      co2Since = [co2At(1500), co2At(1200), co2At(1700)];

      expect((await readAs(session(OWNER))).setpoints.find(one => one.metric === 'co2')).toEqual({ metric: 'co2', value: 1000, band: 200 });
    });

    it('asks nothing of the morning where the card would not call CO2 too high', async () => {
      readings[CONTROLLER] = reading({ temperature: [25.1, 20], humidity: [55, 20], co2: [1150, 20] });
      await readAs(session(OWNER));
      readings[CONTROLLER] = reading({ temperature: [25.1, 20], humidity: [55, 20], co2: [600, 20] });
      await readAs(session(OWNER));

      expect(co2Asked).toEqual([]);
    });
  });

  it('judges the tent only by what its work mode holds: nothing while off, the night alone while drying or germinating', async () => {
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.co2': { target: 900 }, 'configuration.workmode': 'off' } });
    expect((await readAs(session(OWNER))).setpoints).toEqual([]);

    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.workmode': 'temp' } });
    expect((await readAs(session(OWNER))).setpoints.map(one => one.metric)).toEqual(['temperature', 'co2']);

    // The device still says it is day: drying knows none, so the night's figures are what it holds.
    await db.devices.updateOne(
      { id: CONTROLLER },
      { $set: { 'configuration.workmode': 'dry', 'configuration.night': { temperature: 18, humidity: 58 } } },
    );
    expect((await readAs(session(OWNER))).setpoints).toEqual([
      { metric: 'temperature', value: 18, band: 1 },
      { metric: 'humidity', value: 58, band: 5 },
    ]);

    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.workmode': 'breed' } });
    expect((await readAs(session(OWNER))).setpoints).toEqual([{ metric: 'temperature', value: 18, band: 1 }]);
  });

  it('drops the CO2 target at night, which is when nothing is aiming at one', async () => {
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.co2': { target: 900 } } });

    // The configuration holds one CO2 target and fills both halves of the cycle
    // from it, faithfully; a controller raises CO2 only while the lamp is on.
    // Saying "in band" against it at three in the morning contradicted the
    // Timeline panel two taps away, which draws no night band for it at all.
    expect((await readAs(session(OWNER))).setpoints.map(one => one.metric)).toEqual(['temperature', 'humidity', 'co2']);

    // Night is the controller's schedule: lit 20:00-08:00 UTC, noon is its night.
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.daynight': { day: 20 * 3600, night: 8 * 3600 } } });
    expect((await readAs(session(OWNER))).setpoints.map(one => one.metric)).toEqual(['temperature', 'humidity']);
  });

  /**
   * The controller compares its clock with its schedule and holds the day's
   * figures between on and off, whatever the lamp does. A lamp held off at noon,
   * or set to 0 %, had the cloud judge the tent against its night while the
   * heater worked towards the day.
   */
  it('aims at the day´s figures through the day even while the lamp is dark', async () => {
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.daynight': { day: 6 * 3600, night: 18 * 3600 } } });
    readings[CONTROLLER] = reading({ temperature: [25.1, 20], humidity: [50, 20] }, null);

    expect((await readAs(session(OWNER))).setpoints).toEqual([
      { metric: 'temperature', value: 25, band: 1 },
      { metric: 'humidity', value: 50, band: 5 },
    ]);
  });

  /**
   * A controller keeps a CO2 target in its document whether or not an SCD was
   * ever fitted, and the firmware forces the target to zero without one. The
   * tent's targets line read "CO2 1200" over a fridge whose Manual targets tab
   * said the row needed a sensor, so the figure is dropped where the device has
   * said there is nothing to measure it against.
   */
  it('drops the CO2 target where the device reports no sensor for it', async () => {
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'configuration.co2': { target: 1200 } } });
    expect((await readAs(session(OWNER))).setpoints.map(one => one.metric)).toEqual(['temperature', 'humidity', 'co2']);

    await db.devices.updateOne({ id: CONTROLLER }, { $set: { state: { hardware: { co2: 'off' } } } });
    const page = await readAs(session(OWNER));

    expect(page.setpoints.map(one => one.metric)).toEqual(['temperature', 'humidity']);
    expect(page.targets!.day.map(one => one.metric)).toEqual(['temperature', 'humidity']);
    expect(page.targets!.night.map(one => one.metric)).toEqual(['temperature', 'humidity']);
  });

  it('states both halves of the cycle, which is what the header says and the verdict judges against', async () => {
    const page = await readAs(session(OWNER));

    expect(page.targets).toEqual({
      day: [
        { metric: 'temperature', value: 25, band: 1 },
        { metric: 'humidity', value: 50, band: 5 },
      ],
      night: [
        { metric: 'temperature', value: 20, band: 1 },
        { metric: 'humidity', value: 55, band: 5 },
      ],
    });
  });

  it('answers each climate of the place on its own: its readings, what it aims at and its verdict', async () => {
    await db.devices.create({
      id: 'device-fridge-module',
      type: 'fridge',
      ownerId: OWNER,
      spaceId: TENT,
      configuration: { day: { temperature: 21, humidity: 60 }, night: { temperature: 18, humidity: 60 } },
      createdAt: new Date('2026-01-03T00:00:00.000Z'),
    });
    readings['device-fridge-module'] = reading({ temperature: [20.6, 10], humidity: [61, 10] });

    const page = await readAs(session(OWNER));

    expect(page.climates.map(climate => climate.deviceId)).toEqual([CONTROLLER, 'device-fridge-module']);
    expect(page.climates[0]).toMatchObject({ targets: page.targets, verdict: page.verdict });
    expect(page.climates[1].values.map(value => [value.metric, value.value])).toEqual([
      ['temperature', 20.6],
      ['humidity', 61],
    ]);
    expect(page.climates[1].setpoints).toEqual([
      { metric: 'temperature', value: 21, band: 1 },
      { metric: 'humidity', value: 60, band: 5 },
    ]);
    expect(page.climates[1].targets?.day).toEqual([
      { metric: 'temperature', value: 21, band: 1 },
      { metric: 'humidity', value: 60, band: 5 },
    ]);
  });

  it('answers no climate where nothing here holds targets', async () => {
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { configuration: null } });
    expect((await readAs(session(OWNER))).climates).toEqual([]);
  });

  it('has no targets where nothing in the space holds one', async () => {
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { configuration: null } });

    const page = await readAs(session(OWNER));
    expect(page.targets).toBeNull();
    expect(page.verdict).toMatchObject({ deviceId: null, rating: null, inBandFraction: null, metrics: [], actuators: [] });
  });
});

describe('what grows here', () => {
  it('lists every grow standing here and not the one that moved out, newest first', async () => {
    const page = await readAs(session(OWNER));

    expect(page.grows.map(grow => grow.growId)).toEqual([SECOND_GROW, GROW]);
  });

  it('says of a split grow what its plants standing here are in, not the rest of it elsewhere', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { 'placements.1.plantIds': ['plant-1'] } });
    await db.grows.updateOne(
      { id: GROW },
      {
        $push: {
          placements: { id: 'placement-fridge', spaceId: 'tent-2', startedAt: PLACED_AT, endedAt: null, plantIds: ['plant-2', 'plant-3'] },
          phases: { ...phase, id: 'phase-drying', stage: 'drying', preset: null, startedAt: PLACED_AT, plantIds: ['plant-2', 'plant-3'] },
        },
      },
    );

    const here = (await readAs(session(OWNER))).grows.find(grow => grow.growId === GROW);

    expect(here).toMatchObject({ stage: phase.stage, plantCount: 1, standingCount: 1, strains: ['Amnesia'], stageGroups: [] });
  });

  /**
   * The latest lines under the cards carry readings of these grows' own
   * measurements, and a key is not a name: the wording travels with the answer
   * so the tent says what the week card the reading was written on says.
   */
  it('says what each grow here calls its readings, and nothing else about them', async () => {
    const page = await readAs(session(OWNER));

    expect(page.readingNames).toContainEqual({ growId: GROW, readings: [{ key: 'height', name: 'Height', unit: 'cm' }] });
    expect(JSON.stringify(page.readingNames)).not.toContain('targetMax');
  });

  it('counts the days of the grow and the days it has stood in this tent', async () => {
    const page = await readAs(session(OWNER));
    const grow = page.grows.find(one => one.growId === GROW);

    expect(grow).toMatchObject({
      name: 'Spring run #3',
      dayNumber: 34,
      weekNumber: 5,
      stage: 'flowering',
      preset: 'late_flowering',
      isAuto: true,
      plantCount: 3,
      strains: ['Amnesia', 'Gelato'],
      placedOnDay: 22,
      placedAt: PLACED_AT.toISOString(),
    });
  });

  it('hides the plant count from a reader the owner hides counts from', async () => {
    await db.users.updateOne({ id: OWNER }, { $set: { privacy: { hideWeights: true, hideCounts: true } } });

    const page = await readAs(demo(OWNER));
    expect(page.grows.map(grow => grow.plantCount)).toEqual([null, null]);
  });

  /**
   * The tour is shown an account as its keeper sees it. Without the devices a
   * place on the demo´s Start had no hardware, while the device list - which
   * the tour reads anyway - showed it.
   */
  it('names the devices here to the demo tour', async () => {
    const page = await readAs(demo(OWNER));
    expect(page).toMatchObject({ roomId: ROOM, deviceIds: [CONTROLLER, PLUG] });
    expect(page.climates.map(climate => climate.deviceId)).toEqual([CONTROLLER]);
  });
});

describe('the day´s pictures', () => {
  it('spans the day in the tent´s own time zone rather than answering the last few minutes of it', async () => {
    const page = await readAs(session(OWNER));
    const cam = page.cameras.find(camera => camera.cameraId === CAMERA);

    expect(cam?.name).toBe('Cam 1');
    expect(cam?.stills.map(picture => picture.mediaId)).toEqual(['still-01b', 'still-05', 'still-13']);
  });

  /**
   * Every slot but one is over by the time the page is read, and either end of a
   * finished slot would do. The slot the day is still inside is the one that
   * matters: keeping its first picture left a strip headed "today" showing one
   * up to two hours old while the home card drew the current one.
   */
  it('shows the newest picture of the slot the day is still inside', async () => {
    await db.media.create([still('still-13b', CAMERA, '2026-06-10T11:45:00.000Z')]);

    const page = await readAs(session(OWNER));
    const cam = page.cameras.find(camera => camera.cameraId === CAMERA);

    expect(cam?.stills.at(-1)).toEqual({ mediaId: 'still-13b', capturedAt: '2026-06-10T11:45:00.000Z' });
  });

  it('shows of a camera that came here today what it took since, and nothing of one that has left', async () => {
    await db.cameras.updateOne({ id: CAMERA }, { $set: movedOn('tent-before', new Date('2026-06-10T10:00:00.000Z'), TENT) });
    await db.cameras.updateOne({ id: QUIET_CAMERA }, { $set: movedOn('tent-before', new Date('2026-06-10T10:00:00.000Z'), TENT) });
    const page = await readAs(session(OWNER));

    expect(page.cameras.find(camera => camera.cameraId === CAMERA)?.stills.map(one => one.mediaId)).toEqual(['still-13']);
    expect(page.cameras.find(camera => camera.cameraId === QUIET_CAMERA)).toMatchObject({ lastStillAt: null, stills: [] });

    await db.cameras.updateOne({ id: CAMERA }, { $set: movedOn(TENT, new Date('2026-06-10T10:00:00.000Z'), 'tent-after') });
    expect((await readAs(session(OWNER))).cameras.map(camera => camera.cameraId)).toEqual([QUIET_CAMERA]);
  });

  it('says when a camera that took nothing today last delivered', async () => {
    const page = await readAs(session(OWNER));
    const quiet = page.cameras.find(camera => camera.cameraId === QUIET_CAMERA);

    expect(quiet).toEqual({ cameraId: QUIET_CAMERA, name: 'Cam 2', lastStillAt: '2026-06-01T09:00:00.000Z', stills: [], litStill: null });
  });

  /**
   * A tent lit by night is dark in every hour its grower looks at it by day.
   * Where the newest picture was taken with the light off, the place is also
   * answered the newest one taken with it on.
   */
  it('answers the newest picture taken in the light where the newest was taken in the dark', async () => {
    const lit = await readAs(session(OWNER));
    expect(lit.cameras.find(camera => camera.cameraId === CAMERA)?.litStill).toBeNull();

    await db.media.create([
      { ...still('still-11-lit', CAMERA, '2026-06-10T11:20:00.000Z'), lit: true },
      { ...still('still-11-dark', CAMERA, '2026-06-10T11:50:00.000Z'), lit: false },
    ]);

    const dark = await readAs(session(OWNER));
    expect(dark.cameras.find(camera => camera.cameraId === CAMERA)?.litStill).toEqual({
      mediaId: 'still-11-lit',
      capturedAt: '2026-06-10T11:20:00.000Z',
    });
  });

  /**
   * A place dark for weeks - a fridge drying - was shown by its last picture in
   * the light. The strip ends on the newest picture, lamp on or off, and the
   * screens show that one (Chris, 2026-11-30).
   */
  it('ends the strip on the newest picture, taken in the dark or not', async () => {
    await db.media.create([
      { ...still('still-11-lit', CAMERA, '2026-06-10T11:20:00.000Z'), lit: true },
      { ...still('still-11-dark', CAMERA, '2026-06-10T11:50:00.000Z'), lit: false },
    ]);

    const cam = (await readAs(session(OWNER))).cameras.find(camera => camera.cameraId === CAMERA);
    expect(cam?.stills.at(-1)).toEqual({ mediaId: 'still-11-dark', capturedAt: '2026-06-10T11:50:00.000Z' });
  });
});

describe('what was last written', () => {
  const machine = (id: string, at: string, over: Partial<EntryDocument>): EntryDocument =>
    entry({ id, source: 'device', authorId: null, spaceId: TENT, deviceId: CONTROLLER, occurredAt: new Date(at), ...over });
  const maintenance = (id: string, at: string, minutes: number): EntryDocument =>
    machine(id, at, {
      kind: 'system',
      message: { key: 'message-maintenance-mode-activated', params: [String(minutes)] },
      values: { kind: 'system' },
    });

  it('is the tail of the diary: the lines a day of it would show, and maintenance as the one stretch it was', async () => {
    await db.entries.create([
      maintenance('maintenance-on', '2026-06-10T08:00:00.000Z', 30),
      maintenance('maintenance-off', '2026-06-10T08:10:00.000Z', 0),
      machine('rebooted', '2026-06-10T09:00:00.000Z', {
        kind: 'system',
        message: { key: 'message-device-booted', params: [] },
        values: { kind: 'system' },
      }),
      machine('plan-step', '2026-06-10T10:00:00.000Z', {
        kind: 'plan',
        source: 'plan',
        deviceId: null,
        values: { kind: 'plan', planId: 'plan-1', stepIndex: 1, transition: null },
      }),
    ]);

    const page = await readAs(session(OWNER));

    // The plan's step is a line; the restart is the device's own record; maintenance is no line at all.
    expect(page.entries.map(line => line.id)).toEqual(['plan-step', 'entry-space', 'entry-new', 'entry-old']);
    expect(page.events).toEqual([{ kind: 'maintenance', at: '2026-06-10T08:00:00.000Z', endedAt: '2026-06-10T08:10:00.000Z' }]);
  });

  it('tells regulation switched off and on as the one stretch it was, beside maintenance', async () => {
    await db.entries.create([
      machine('off', '2026-06-10T09:00:00.000Z', {
        kind: 'system',
        message: { key: 'message-device-configuration-updated', params: ['workmode: small → off', '', 'controller'] },
        values: { kind: 'system' },
      }),
      machine('on', '2026-06-10T09:12:00.000Z', {
        kind: 'system',
        message: { key: 'message-device-configuration-updated', params: ['workmode: off → small', '', 'controller'] },
        values: { kind: 'system' },
      }),
    ]);

    const page = await readAs(session(OWNER));
    expect(page.entries.map(line => line.id)).not.toContain('off');
    expect(page.events).toEqual([{ kind: 'controlOff', at: '2026-06-10T09:00:00.000Z', endedAt: '2026-06-10T09:12:00.000Z' }]);
  });

  /**
   * Start counts an alarm's repeats as the day's card of the diary does, so the tail carries every firing of an alarm
   * among its newest lines - of that rule on that device, not another's of the same name -, not only those the newest
   * happened to hold.
   */
  it('carries the other firings of an alarm among the newest lines, of its rule and device alone', async () => {
    const fired = (id: string, at: string, deviceId = CONTROLLER) =>
      machine(id, at, {
        kind: 'alarm',
        source: 'alarm',
        deviceId,
        message: { key: 'message-alarm-triggered', params: ['Too hot (temperature), value=31.2, upper threshold=28, lower threshold=n/a'] },
        values: { kind: 'alarm' },
      });
    const notes = Array.from({ length: 8 }, (_, index) =>
      entry({ id: `note-${index}`, growId: GROW, occurredAt: new Date(`2026-06-10T11:${String(10 + index).padStart(2, '0')}:00.000Z`) }),
    );
    await db.entries.create([
      ...notes.slice(0, 7),
      fired('newest', '2026-06-10T11:30:00.000Z'),
      ...Array.from({ length: 30 }, (_, index) =>
        fired(`older-${index}`, `2026-06-10T0${Math.floor(index / 6)}:${String((index % 6) * 10).padStart(2, '0')}:00.000Z`),
      ),
      fired('elsewhere', '2026-06-10T09:00:00.000Z', 'device-other'),
    ]);

    const ids = (await readAs(session(OWNER))).entries.map(line => line.id);

    expect(ids).toContain('newest');
    expect(ids.filter(id => id.startsWith('older-'))).toHaveLength(30);
    expect(ids).not.toContain('elsewhere');
  });

  /**
   * A member's Zuletzt left a lamp's line unnamed once the lamp had gone to another place: the member's list of
   * devices does not hold it. The answer says what the devices its lines name are called there, as Verlauf's does.
   */
  it('says what the devices its lines name are called, one that has left the place too', async () => {
    await db.devices.create({ id: 'device-lamp', type: 'light', name: 'c8 Lampe', ownerId: OWNER, spaceId: 'space-elsewhere', configuration: null });
    await db.entries.create(
      machine('lamp-silent', '2026-06-10T11:00:00.000Z', {
        kind: 'alarm',
        source: 'alarm',
        deviceId: 'device-lamp',
        message: { key: 'message-alarm-triggered', params: ['Device offline, last heard 11 min ago'] },
        values: { kind: 'alarm' },
      }),
    );

    expect((await readAs(session(MEMBER))).devices).toEqual(expect.arrayContaining([{ deviceId: 'device-lamp', name: 'c8 Lampe', type: 'light' }]));
  });

  it('leaves a maintenance still on without an end', async () => {
    await db.entries.create(maintenance('maintenance-on', '2026-06-10T11:50:00.000Z', 30));

    expect((await readAs(session(OWNER))).events).toEqual([{ kind: 'maintenance', at: '2026-06-10T11:50:00.000Z', endedAt: null }]);
  });
});

describe('who may read it', () => {
  const linkFor = async (over: Record<string, unknown>): Promise<string> => {
    await db.shareLinks.create({
      id: 'link-1',
      token: 'secret-token',
      kind: 'view',
      subject: { type: 'space', id: TENT },
      range: { startsAt: new Date('2026-05-25T00:00:00.000Z'), endsAt: new Date('2026-06-08T00:00:00.000Z') },
      includeCameras: true,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
      ...over,
    });
    return 'secret-token';
  };

  it('is read by a member of the tent', async () => {
    expect((await readAs(session(MEMBER))).spaceId).toBe(TENT);
  });

  /** The owner's own card says "Every plant harvested"; the link's reader was told a stage of plants long cut. */
  it('tells a reader without the counts that every plant is cut, from the day it was within the window', async () => {
    const token = await linkFor({});
    const cutOn = (harvestedAt: Date) =>
      db.plants.updateMany({ growId: GROW }, { $set: { status: 'harvested', harvest: { harvestedAt, wetWeightG: null, dryWeightG: null } } });
    const card = async () => (await readAs(visitor(token))).grows.find(grow => grow.growId === GROW);

    await cutOn(new Date('2026-06-07T00:00:00.000Z'));
    expect(await card()).toMatchObject({ allCut: true, plantCount: null, standingCount: null });

    await cutOn(new Date('2026-06-08T12:00:00.000Z'));
    expect(await card()).toMatchObject({ allCut: false });
  });

  it('is not there at all for somebody with nothing to do with the tent', async () => {
    await expect(readAs(session(STRANGER))).rejects.toMatchObject({ problem: { status: 404, code: 'space_not_found' } });
  });

  it('answers a link onto the place what people wrote there, and nothing a device or an alarm did', async () => {
    await db.entries.create([
      entry({
        id: 'entry-alarm',
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        spaceId: TENT,
        growId: GROW,
        alertId: 'alert-1',
        severity: 'warning',
        occurredAt: new Date('2026-06-05T10:00:00.000Z'),
        message: { key: 'message-alarm-triggered', params: ['Too humid (humidity), value=71'] },
        values: { kind: 'alarm' },
      }),
      entry({
        id: 'entry-rebooted',
        kind: 'system',
        source: 'device',
        authorId: null,
        spaceId: TENT,
        deviceId: CONTROLLER,
        occurredAt: new Date('2026-06-05T11:00:00.000Z'),
        message: { key: 'message-device-booted', params: [] },
        values: { kind: 'system' },
      }),
    ]);

    const theirs = await readAs(visitor(await linkFor({})));

    expect(theirs.entries.map(line => line.id)).toEqual(['entry-old']);
    expect(JSON.stringify(theirs.entries)).not.toMatch(/alarm|alert-1|booted/);
    expect(theirs.devices).toEqual([]);
    expect(theirs.events).toEqual([]);
    // Whoever keeps the tent reads the alarm; what a device logs about itself is no line of a diary for them either.
    const keepers = (await readAs(session(OWNER))).entries.map(line => line.id);
    expect(keepers).toContain('entry-alarm');
    expect(keepers).not.toContain('entry-rebooted');
  });

  it('answers a link only what its window covers', async () => {
    const token = await linkFor({});
    const page = await readAs(visitor(token));

    // The week the link was given out for: the older entry, and neither the one
    // written after it nor the day's pictures, which are outside it.
    expect(page.entries.map(line => line.id)).toEqual(['entry-old']);
    expect(page.cameras.flatMap(camera => camera.stills)).toEqual([]);
    expect(page.verdict.endsAt).toBe('2026-06-08T00:00:00.000Z');
  });

  it('answers a link that does not include pictures no cameras at all', async () => {
    const token = await linkFor({ includeCameras: false, range: { startsAt: null, endsAt: null } });

    expect((await readAs(visitor(token))).cameras).toEqual([]);
  });

  /**
   * A window that has closed has no "now" in it. What the tent reads this
   * minute, what its controller is aiming for and when its camera last fired
   * are all dated after the window - and the verdict and the entries beside
   * them have been clamped since the page was written, so answering the live
   * half was the rule applied unevenly inside one method.
   */
  it('answers a link with a closed window the tent as it was, and nothing of the tent as it is', async () => {
    const page = await readAs(visitor(await linkFor({})));

    expect(page.values).toEqual([]);
    expect(page.setpoints).toEqual([]);
    expect(page.targets).toBeNull();
    expect(page.cameras.every(camera => camera.lastStillAt === null)).toBe(true);
    // 25.4 is the plug's temperature this minute and 1010 the CO2; neither is
    // a fact about the fortnight the link was made for.
    expect(JSON.stringify(page)).not.toContain('25.4');
    expect(JSON.stringify(page)).not.toContain('1010');
  });

  it('answers a link with no end the tent as it is, which is what sharing a running grow means', async () => {
    const token = await linkFor({ range: { startsAt: null, endsAt: null } });
    const page = await readAs(visitor(token));

    expect(page.values.map(value => value.metric)).toEqual(['temperature', 'humidity', 'co2']);
    expect(page.targets).not.toBeNull();
    expect(page.cameras.some(camera => camera.lastStillAt !== null)).toBe(true);
  });

  it('lists the grows that stood here during the window rather than the ones standing here now', async () => {
    await db.grows.create({
      id: 'grow-arrived-later',
      ownerId: OWNER,
      name: 'Moved in last week',
      type: 'autoflower',
      phases: [{ ...phase, id: 'phase-4', startedAt: new Date('2026-06-09T08:00:00.000Z') }],
      placements: [{ id: 'placement-later', spaceId: TENT, startedAt: new Date('2026-06-09T08:00:00.000Z'), endedAt: null, plantIds: null }],
      slug: 'moved-in-last-week',
      startedAt: new Date('2026-06-09T08:00:00.000Z'),
      endedAt: null,
    });

    const mine = await readAs(session(OWNER));
    const theirs = await readAs(visitor(await linkFor({})));

    expect(mine.grows.map(grow => grow.growId)).toContain('grow-arrived-later');
    // Not its name, not its strains, not that it exists.
    expect(theirs.grows.map(grow => grow.growId)).not.toContain('grow-arrived-later');
    expect(JSON.stringify(theirs)).not.toContain('Moved in last week');
    // The grow that stood here during the window and has since moved on is
    // what the link was sent to show.
    expect(theirs.grows.map(grow => grow.growId)).toContain('grow-moved-out');
  });

  it('counts the days of a grow up to the end of the window rather than up to today', async () => {
    const mine = await readAs(session(OWNER));
    const theirs = await readAs(visitor(await linkFor({})));

    expect(mine.grows.find(grow => grow.growId === GROW)?.dayNumber).toBe(34);
    // The window closed two hours into 8 June where the owner lives, two dates before today.
    expect(theirs.grows.find(grow => grow.growId === GROW)?.dayNumber).toBe(32);
  });

  it('names no device and no room to somebody who was sent a link', async () => {
    const mine = await readAs(session(OWNER));
    const theirs = await readAs(visitor(await linkFor({})));

    expect(mine).toMatchObject({ roomId: ROOM, deviceIds: [CONTROLLER, PLUG] });
    expect(theirs).toMatchObject({ roomId: null, deviceIds: null });
    expect(theirs.verdict.deviceId).toBeNull();
    expect(theirs.climates.map(climate => [climate.deviceId, climate.verdict.deviceId])).toEqual([[null, null]]);
    expect(JSON.stringify(theirs)).not.toContain(CONTROLLER);
    expect(JSON.stringify(theirs)).not.toContain(PLUG);
    expect(JSON.stringify(theirs)).not.toContain(ROOM);
  });

  /**
   * Every other path takes the quiet direction when it cannot read the owner's
   * settings; this one used to take the loud one, and an admin deleting a user
   * row leaves their grows standing, so it was reachable.
   */
  it('hides everything where the owner´s settings cannot be read at all', async () => {
    // An owner who shows the counts, so that what the missing row hides is not what the setting hides.
    await db.users.updateOne({ id: OWNER }, { $set: { privacy: { hideWeights: false, hideCounts: false } } });
    const token = await linkFor({});
    const known = await readAs(visitor(token));
    expect(known.grows.map(grow => grow.plantCount)).not.toContain(null);

    await db.users.deleteOne({ id: OWNER });

    const unknown = await readAs(visitor(token));
    expect(unknown.grows.every(grow => grow.plantCount === null)).toBe(true);
    expect(unknown.grows.every(grow => grow.stageGroups.every(group => group.plantCount === null))).toBe(true);
  });

  /** A line about some plants names them on a link too - by the names the grow gives them, which are the count stated by name. */
  it('names the grows´ plants to whoever keeps the tent, and to a link whatever the counts switch says', async () => {
    const labels = [
      { id: 'plant-1', growId: GROW, label: 'Amnesia 1' },
      { id: 'plant-2', growId: GROW, label: 'Amnesia 2' },
      { id: 'plant-3', growId: GROW, label: 'Gelato 1' },
    ];
    expect((await readAs(session(OWNER))).plants).toEqual(labels);

    const token = await linkFor({});
    // The counts are hidden by default, and the switch hides how many there are, not their names.
    expect((await readAs(visitor(token))).plants).toEqual(labels);
    expect((await readAs(visitor(token))).grows.every(grow => grow.plantCount === null)).toBe(true);
  });
});

describe('the 24 h verdict', () => {
  const STEP = 600;
  const START = new Date('2026-06-10T10:00:00.000Z');

  const points = (values: (number | null)[], stepSeconds: number): SeriesPoint[] =>
    values.map((value, index) => ({ measuredAt: new Date(START.getTime() + index * stepSeconds * 1000).toISOString(), value }));

  const seriesOf = (
    metrics: Partial<Record<Metric, (number | null)[]>>,
    outputs: Partial<Record<OutputMetric, (number | null)[]>>,
    stepSeconds = STEP,
  ): DeviceSeries => ({
    deviceId: CONTROLLER,
    startsAt: START.toISOString(),
    endsAt: new Date(START.getTime() + 12 * stepSeconds * 1000).toISOString(),
    stepSeconds,
    metrics: Object.entries(metrics).map(([name, values]) => ({ metric: name as Metric, points: points(values, stepSeconds) })),
    outputs: Object.entries(outputs).map(([name, values]) => ({ output: name as OutputMetric, points: points(values, stepSeconds) })),
  });

  const targets: Setpoints = { day: { temperature: 25, humidity: 50 }, night: { temperature: 20, humidity: 55 }, active: 'day' };
  const window = { startsAt: START, endsAt: new Date(START.getTime() + 12 * STEP * 1000) };

  /** Six windows lit and six dark; the night runs two windows three degrees over its own target. */
  const day = [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0];
  const temperature = [25, 25, 25, 25, 25, 25, 20, 20, 23, 23, 20, 20];
  const humidity = [50, 50, 50, 50, 50, 50, 55, 55, 55, 55, 55, 55];

  it('tells day from night by the light and holds each half against its own band', () => {
    const verdict = verdictOf(seriesOf({ temperature, humidity }, { light: day }), targets, window);
    const warm = verdict.metrics.find(row => row.metric === 'temperature');

    expect(warm).toMatchObject({
      rating: 'watch',
      dayBand: { low: 24, high: 26 },
      nightBand: { low: 19, high: 21 },
      minValue: 20,
      maxValue: 25,
      inBandSeconds: 10 * STEP,
      outOfBandSeconds: 2 * STEP,
    });
    // 23 °C is in the day's band and out of the night's, which is the whole point.
    expect(verdict.metrics.find(row => row.metric === 'humidity')).toMatchObject({ rating: 'good', outOfBandSeconds: 0 });
  });

  it('names the run that left the band, with its side, its extreme and when it ran', () => {
    const verdict = verdictOf(seriesOf({ temperature }, { light: day }), targets, window);

    expect(verdict.metrics[0].excursions).toEqual([
      {
        startedAt: '2026-06-10T11:20:00.000Z',
        endedAt: '2026-06-10T11:30:00.000Z',
        above: true,
        extremeValue: 23,
      },
    ]);
  });

  it('leaves an excursion open that had not ended when the window did', () => {
    const verdict = verdictOf(seriesOf({ temperature: [25, 25, 25, 25, 25, 25, 20, 20, 20, 20, 23, 23] }, { light: day }), targets, window);

    expect(verdict.metrics[0].excursions).toEqual([expect.objectContaining({ endedAt: null, above: true })]);
  });

  it('does not name a blip the controller´s own hysteresis makes, but still counts its time', () => {
    const blip = seriesOf({ temperature: [25, 25, 28, 25, 25, 25, 25, 25, 25, 25, 25, 25] }, { light: Array(12).fill(1) }, 120);
    const verdict = verdictOf(blip, targets, window);

    expect(verdict.metrics[0].excursions).toEqual([]);
    expect(verdict.metrics[0].outOfBandSeconds).toBe(120);
  });

  it('says the share of the time the tent held its band, and the worst of the metrics as the headline', () => {
    const verdict = verdictOf(seriesOf({ temperature, humidity }, { light: day }), targets, window);

    expect(verdict.rating).toBe('watch');
    // Ten of the twelve windows had every metric in band.
    expect(verdict.inBandFraction).toBeCloseTo(10 / 12, 5);
    expect(verdict).toMatchObject({ deviceId: CONTROLLER, forSeconds: 12 * STEP, stepSeconds: STEP });
  });

  it('counts a window in band only when every metric judged in it was, not the metrics´ pooled seconds', () => {
    const hot = Array(12).fill(28);
    const dry = Array(12).fill(20);
    const co2 = Array(12).fill(800);
    const steered: Setpoints = { day: { temperature: 25, humidity: 50, co2: 800 }, night: { temperature: 25, humidity: 50 }, active: 'day' };
    const verdict = verdictOf(seriesOf({ temperature: hot, humidity: dry, co2 }, { light: Array(12).fill(1) }), steered, window);

    expect(verdict.metrics.find(row => row.metric === 'co2')).toMatchObject({ outOfBandSeconds: 0 });
    expect(verdict.inBandFraction).toBe(0);
  });

  it('counts how often each actuator came on, and says nothing about one the device never wrote', () => {
    const verdict = verdictOf(
      seriesOf({ temperature }, { light: day, dehumidifier: [0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0], heater: Array(12).fill(null) }),
      targets,
      window,
    );

    expect(verdict.actuators).toEqual([
      { output: 'light', runCount: 1, forSeconds: 6 * STEP },
      { output: 'dehumidifier', runCount: 2, forSeconds: 3 * STEP },
    ]);
  });

  it('falls back to the half the device says it is in where nothing drives a light', () => {
    const verdict = verdictOf(seriesOf({ temperature }, {}), { ...targets, active: 'night' }, window);

    // Judged as night throughout: the six windows at 25 °C are then the excursion.
    expect(verdict.metrics[0]).toMatchObject({ outOfBandSeconds: 8 * STEP, inBandSeconds: 4 * STEP });
  });

  it('holds CO2 against a band only while the light is on, because that is the only time a controller raises it', () => {
    const co2 = [1100, 1100, 1100, 1100, 1100, 1100, 450, 450, 450, 450, 450, 450];
    const verdict = verdictOf(seriesOf({ co2 }, { light: day }), { ...targets, day: { co2: 1100 }, night: {} }, window);

    expect(verdict.metrics[0]).toMatchObject({ metric: 'co2', dayBand: { low: 900, high: 1300 }, nightBand: null, outOfBandSeconds: 0 });
    // Unless it is set to dose at night as well: a dark tent at 450 ppm is then a miss.
    const nightly = verdictOf(seriesOf({ co2 }, { light: day }), { ...targets, day: { co2: 1100 }, night: { co2: 1100 } }, window);
    expect(nightly.metrics[0]).toMatchObject({ metric: 'co2', nightBand: { low: 900, high: 1300 }, outOfBandSeconds: 6 * STEP });
  });

  describe('the CO2 a closed tent breathed up overnight', () => {
    // Three windows dark, then the light: CO2 has no band at night and 800-1200 by day.
    const morning = [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1];
    const steered: Setpoints = { day: { co2: 1000 }, night: {}, active: 'day' };
    const co2Of = (co2: number[], light = morning) => verdictOf(seriesOf({ co2 }, { light }), steered, window).metrics[0];

    it('does not call the morning surplus too high, but a rise after CO2 first came down to its band', () => {
      const row = co2Of([1700, 1700, 1800, 1700, 1500, 1300, 1100, 1000, 1000, 1400, 1400, 1400]);

      expect(row).toMatchObject({ outOfBandSeconds: 3 * STEP, inBandSeconds: 3 * STEP });
      expect(row.excursions).toEqual([{ startedAt: '2026-06-10T11:30:00.000Z', endedAt: null, above: true, extremeValue: 1400 }]);
    });

    it('still calls a morning below the band too low', () => {
      const row = co2Of([450, 450, 450, 600, 600, 900, 1000, 1000, 1000, 1000, 1000, 1000]);

      expect(row).toMatchObject({ outOfBandSeconds: 2 * STEP });
      expect(row.excursions).toEqual([expect.objectContaining({ above: false, extremeValue: 600 })]);
    });

    it('never calls it too high on a day it does not come down to its band', () => {
      const row = co2Of(Array(12).fill(1700));

      expect(row).toMatchObject({ outOfBandSeconds: 0, inBandSeconds: 0, excursions: [] });
    });

    it('judges a series that starts inside the day as ever, since it cannot tell where that day began', () => {
      const row = co2Of(Array(12).fill(1700), Array(12).fill(1));

      expect(row).toMatchObject({ outOfBandSeconds: 12 * STEP });
    });
  });

  describe('a device that does not fill every window', () => {
    // Five minutes of silence is still a device that is there; the age at which
    // a value counts as offline is where a gap becomes an absence.
    const sparse = (values: (number | null)[], light: (number | null)[]) => seriesOf({ temperature: values }, { light }, 120);
    const lit = (length: number) => Array(length).fill(1);

    it('carries a run across the windows a sparse device leaves empty', () => {
      const verdict = verdictOf(sparse([28, 28, null, null, null, null, 28, 28, 25, 25, 25, 25], lit(12)), targets, window);

      expect(verdict.metrics[0].excursions).toEqual([
        expect.objectContaining({ startedAt: '2026-06-10T10:00:00.000Z', endedAt: '2026-06-10T10:14:00.000Z' }),
      ]);
    });

    it('ends a run where the device was away for longer than a value stays fresh', () => {
      const away = [28, 28, 28, 28, 28, null, null, null, null, null, null, 28, 28, 28, 28, 28];
      const verdict = verdictOf(sparse(away, lit(away.length)), targets, window);

      expect(verdict.metrics[0].excursions).toHaveLength(2);
    });

    it('keeps an output on until a reading says otherwise, so a count is not one per sample', () => {
      const lamp = [90, null, null, null, null, null, null, null, 90, null, 0, null];
      const verdict = verdictOf(sparse(Array(12).fill(25), lamp), targets, window);

      expect(verdict.actuators).toEqual([{ output: 'light', runCount: 1, forSeconds: 2 * 120 }]);
    });

    it('reads the light across the gaps rather than calling every empty window night', () => {
      const verdict = verdictOf(sparse(Array(12).fill(25), [null, null, 1, null, null, null, 1, null, null, null, 1, null]), targets, window);

      expect(verdict.metrics[0]).toMatchObject({ rating: 'good', outOfBandSeconds: 0 });
    });
  });

  it('carries the window as a line, so the panel needs no read of its own', () => {
    const verdict = verdictOf(seriesOf({ temperature }, { light: day }), targets, window);

    expect(verdict.trend).toMatchObject({ metric: 'temperature', stepSeconds: STEP });
    expect(verdict.trend?.points).toHaveLength(12);
  });

  it('is empty where there is nothing to read it from, rather than a verdict nobody can stand behind', () => {
    expect(verdictOf(null, null, window)).toMatchObject({ deviceId: null, rating: null, inBandFraction: null, metrics: [], trend: null });
  });
});
