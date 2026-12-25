import type { DeviceSeries, GrowthStage, Metric, OutputMetric, SeriesPoint } from '@fg2/shared-types/v1';
import { AccessService } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { ProblemException } from '@common/v1/problem';
import { DataService, DeviceHistory } from '@modules/data/data.service';
import { EntriesService } from '@modules/v1/diary/entries.service';
import { GrowClimateService } from '@modules/v1/diary/grow-climate.service';
import { GrowChaptersService } from '@modules/v1/diary/grow-chapters.service';
import { GrowReportService } from '@modules/v1/diary/report.service';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { anonymous, session, visitor } from './support/callers';
import { accessOn, growsOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';
import { standingIn } from './support/placed';

/**
 * Reading the diary: the timeline, and the report that tells a grow as
 * chapters. The diary by the day has a suite of its own (`v1-grow-diary`).
 *
 * Three things can go wrong and each is checked on its own. The arithmetic - a
 * chapter's day range, the day and night averages, the hours of light - is
 * checked against fixed dates and canned points, because nobody can see a day
 * counted wrongly in the data.
 * Who may read what is checked through `access()` for every kind of caller,
 * because a list that decided per row is how a second page hands out somebody
 * else's tent. And what is hidden is checked through the serialiser, because a
 * weight stripped from the grow screen and not from the timeline is still out.
 *
 * The world is one tent with a controller and a camera, a grow that has been
 * through three phases, a second grow in a second tent that nothing here should
 * ever reach, and the four kinds of caller.
 */

const OWNER = 'user-owner';
const MEMBER = 'user-member';
const STRANGER = 'user-stranger';

const TENT = 'space-tent';
const OTHER_TENT = 'space-other';
const CONTROLLER = 'device-controller';
const PLUG = 'device-plug';
const CAMERA = 'camera-1';
const GROW = 'grow-spring';
const OTHER_GROW = 'grow-other';
const PLANT = 'plant-1';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Day 1 begins here, so day 34 is 10 June and week 5 is days 29 to 35 - the grow the screens were drawn from. */
const ORIGIN = new Date('2026-05-08T08:00:00.000Z');
const NOW = new Date('2026-06-10T12:00:00.000Z');

const onDay = (dayNumber: number, hours = 10): Date => new Date(ORIGIN.getTime() + (dayNumber - 1) * DAY_MS + hours * 3600 * 1000);

const db = useV1TestDatabase();
let entries: EntriesService;
let report: GrowReportService;
let chapters: GrowChaptersService;
let access: AccessService;

/** What the fake store answers with. A test that cares about the climate replaces it. */
let canned: (deviceId: string, startsAt: Date, endsAt: Date) => { temperature: number; humidity: number; co2: number | null };

/** Which devices were read, and over which windows: the cost of an answer is part of what is asserted. */
let readWindows: { deviceId: string; startsAt: Date; endsAt: Date }[];

const STEP_SECONDS = 900;
const WINDOWS_PER_DAY = DAY_MS / 1000 / STEP_SECONDS;

interface FakeRequest {
  startsAt: Date;
  endsAt: Date;
  metrics: readonly Metric[];
  outputs?: readonly OutputMetric[];
}

/** Which windows a stretch is made of, and which half of the cycle each of them is in. */
const windowsIn = (request: FakeRequest): { startsAt: number; isDay: boolean }[] => {
  const count = Math.max(0, Math.round((request.endsAt.getTime() - request.startsAt.getTime()) / 1000 / STEP_SECONDS));

  return Array.from({ length: count }, (_, index) => ({
    startsAt: request.startsAt.getTime() + index * STEP_SECONDS * 1000,
    isDay: index % WINDOWS_PER_DAY < WINDOWS_PER_DAY / 2,
  }));
};

/**
 * A controller that runs twelve hours of light a day: the first half of every
 * day lit and the second dark, measured every fifteen minutes. That is what
 * makes the day and the night halves of the answer two different figures.
 *
 * The two answers are stamped the way the store stamps them: an aggregated
 * window carries the instant it ends at, and a switching the instant its state
 * began. Whatever reads them has to lay one over the other, so a fake that
 * stamped both alike would hide the one mistake worth making here.
 */
const fakeData = {
  series: async (deviceId: string, request: FakeRequest) => {
    readWindows.push({ deviceId, startsAt: request.startsAt, endsAt: request.endsAt });

    const points = (value: (isDay: boolean) => number | null): SeriesPoint[] =>
      windowsIn(request).map(window => ({
        measuredAt: new Date(window.startsAt + STEP_SECONDS * 1000).toISOString(),
        value: value(window.isDay),
      }));

    const reading = canned(deviceId, request.startsAt, request.endsAt);

    return {
      deviceId,
      startsAt: request.startsAt.toISOString(),
      endsAt: request.endsAt.toISOString(),
      stepSeconds: STEP_SECONDS,
      metrics: request.metrics.map(metric => ({
        metric,
        points: points(isDay => {
          if (metric === 'temperature') return isDay ? reading.temperature : reading.temperature - 4.4;
          if (metric === 'humidity') return reading.humidity;
          return metric === 'co2' ? reading.co2 : null;
        }),
      })),
      outputs: (request.outputs ?? []).map(output => ({ output, points: points(isDay => (isDay ? 1 : 0)) })),
    } as DeviceSeries;
  },

  history: async (deviceId: string, request: FakeRequest): Promise<DeviceHistory> => ({
    series: await fakeData.series(deviceId, request),
    outputs: (request.outputs ?? []).map(output => ({
      output,
      switchings: windowsIn(request).flatMap((window, index, all) =>
        index === 0 || window.isDay !== all[index - 1].isDay ? [{ at: new Date(window.startsAt).toISOString(), on: window.isDay }] : [],
      ),
    })),
    // What the store answers for when the device last spoke; the fake is heard
    // to the end of the window it was asked about.
    lastSampleAt: new Date(request.endsAt).toISOString(),
  }),
} as unknown as DataService;

const build = (): void => {
  access = accessOn(db);
  const grows = growsOn(db, access);
  const climate = new GrowClimateService(db.devices, db.targetChanges, fakeData);

  entries = new EntriesService(db.entries, db.devices, access, grows);
  chapters = new GrowChaptersService(db.entries, db.cameras, db.media, grows);
  report = new GrowReportService(db.entries, db.users, grows, climate, chapters);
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

const phase = (id: string, stage: GrowthStage, dayNumber: number, over: Record<string, unknown> = {}) => ({
  id,
  stage,
  preset: null,
  startedAt: onDay(dayNumber, 0),
  source: 'human' as const,
  plantIds: null,
  deviceId: CONTROLLER,
  targets: { day: { temperature: 25, humidity: 55 }, night: { temperature: 20, humidity: 56 }, co2: null },
  setBy: OWNER,
  ...over,
});

const world = async (): Promise<void> => {
  await db.users.create([
    { id: OWNER, email: 'owner@test.invalid', handle: 'owner', passwordHash: 'x' },
    { id: MEMBER, email: 'member@test.invalid', handle: 'mia', passwordHash: 'x' },
    { id: STRANGER, email: 'stranger@test.invalid', handle: 'greenthumb', passwordHash: 'x' },
  ]);

  await db.spaces.create([
    { id: TENT, ownerId: OWNER, kind: 'tent', name: 'Tent 1', roomId: null },
    { id: OTHER_TENT, ownerId: STRANGER, kind: 'tent', name: 'Someone else', roomId: null },
  ]);
  await db.memberships.create({ id: 'membership-1', spaceId: TENT, userId: MEMBER, role: 'can_log' });

  await db.devices.create([
    {
      id: CONTROLLER,
      type: 'controller',
      ownerId: OWNER,
      ...standingIn(TENT),
      configuration: { day: { temperature: 25 }, night: { temperature: 20 } },
    },
    // A plug measures and steers nothing, so it is not read for a week's climate.
    { id: PLUG, type: 'plug', ownerId: OWNER, ...standingIn(TENT), configuration: null },
  ]);
  await db.cameras.create({ id: CAMERA, ownerId: OWNER, kind: 'terpcam_controller', deviceId: CONTROLLER, spaceId: TENT, name: 'Cam 1' });

  await db.grows.create([
    {
      id: GROW,
      ownerId: OWNER,
      name: 'Spring run #3',
      type: 'photoperiod',
      phases: [phase('phase-seedling', 'seedling', 1), phase('phase-veg', 'vegetative', 8), phase('phase-flower', 'flowering', 23)],
      placements: [{ id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: null, plantIds: null }],
      scheme: {
        origin: { type: 'asset', assetId: 'biobizz', version: '1' },
        strength: 1,
        waterEc: null,
        plantType: 'soil',
        flipWeek: 4,
        edited: false,
        grid: [{ week: 5, stage: 'flowering', amounts: [{ productKey: 'bio-bloom', name: 'Bio·Bloom', value: 2, unit: 'ml/l' }] }],
      },
      measurements: [
        { key: 'height', name: 'Height', unit: 'cm', perPlant: false, targetMin: null, targetMax: null, chart: true },
        { key: 'ph', name: 'pH', unit: '', perPlant: false, targetMin: null, targetMax: null, chart: true },
      ],
      slug: 'spring-run-3',
      startedAt: ORIGIN,
      endedAt: null,
    },
    {
      id: OTHER_GROW,
      ownerId: STRANGER,
      name: 'Not yours',
      type: 'photoperiod',
      phases: [phase('phase-other', 'vegetative', 1, { deviceId: null })],
      placements: [{ id: 'placement-2', spaceId: OTHER_TENT, startedAt: ORIGIN, endedAt: null, plantIds: null }],
      slug: 'not-yours',
      startedAt: ORIGIN,
      endedAt: null,
    },
  ]);
  await db.plants.create([
    { id: PLANT, growId: GROW, strain: 'Amnesia', label: 'Amnesia 1', status: 'active', createdAt: ORIGIN },
    { id: 'plant-2', growId: GROW, strain: 'Gelato', label: 'Gelato 1', status: 'active', createdAt: new Date(ORIGIN.getTime() + 1) },
  ]);

  await db.entries.create([
    // Week 5: what the card draws.
    entry({ id: 'entry-defoliated', growId: GROW, kind: 'training', occurredAt: onDay(33), text: 'Defoliated lower fan leaves' }),
    entry({
      id: 'entry-watered',
      growId: GROW,
      kind: 'water',
      authorId: MEMBER,
      occurredAt: onDay(32),
      values: { kind: 'water', litres: 4, readings: [{ key: 'height', value: 58, plantId: null }] },
    }),
    entry({ id: 'entry-note-5', growId: GROW, occurredAt: onDay(31), text: 'Smells good' }),
    entry({
      id: 'entry-fed',
      growId: GROW,
      kind: 'feed',
      occurredAt: onDay(30),
      values: { kind: 'feed', litres: 4, schemeWeek: 5, doses: [], readings: [] },
    }),
    // A device's own line, which the diary does not show by default.
    entry({
      id: 'entry-booted',
      growId: GROW,
      spaceId: TENT,
      deviceId: CONTROLLER,
      kind: 'system',
      source: 'device',
      authorId: null,
      occurredAt: onDay(30),
    }),
    // Week 4: the reading this week's height is measured against.
    entry({
      id: 'entry-measured',
      growId: GROW,
      kind: 'measurement',
      occurredAt: onDay(25),
      plantIds: [PLANT],
      values: { kind: 'measurement', readings: [{ key: 'height', value: 52, plantId: PLANT }] },
    }),
    // Week 2, in the vegetative phase.
    entry({ id: 'entry-topped', growId: GROW, kind: 'training', occurredAt: onDay(12), text: 'Topped' }),
    entry({ id: 'entry-watered-veg', growId: GROW, kind: 'water', occurredAt: onDay(10), values: { kind: 'water', litres: 3, readings: [] } }),
    // In the tent but not of the grow: a line of the space itself and one of a device standing in it.
    entry({ id: 'entry-space', spaceId: TENT, kind: 'note', occurredAt: onDay(29), text: 'Wiped the walls' }),
    entry({ id: 'entry-device', deviceId: PLUG, kind: 'system', source: 'device', authorId: null, occurredAt: onDay(28) }),
    // Somebody else's tent entirely.
    entry({ id: 'entry-stranger', growId: OTHER_GROW, spaceId: OTHER_TENT, kind: 'note', occurredAt: onDay(33), text: 'Not yours' }),
  ]);
};

beforeEach(async () => {
  await db.reset();
  readWindows = [];
  canned = () => ({ temperature: 25, humidity: 54, co2: null });
  build();
  await world();
});

const grantFor = async (ctx: AccessContext, growId = GROW): Promise<Grant> => {
  const grant = await access.access(ctx, { type: 'grow', id: growId }, 'view');
  if (!grant) throw new Error('refused');

  return grant;
};

// ---------------------------------------------------------------------------
// The timeline
// ---------------------------------------------------------------------------

describe('the timeline', () => {
  it('is about exactly one thing, and refuses to be about none or several', async () => {
    await expect(entries.list(session(OWNER), {})).rejects.toThrow(ProblemException);
    await expect(entries.list(session(OWNER), { growId: GROW, spaceId: TENT })).rejects.toThrow(ProblemException);
  });

  it('answers a grow´s diary newest first, a device´s line included', async () => {
    const page = await entries.list(session(OWNER), { growId: GROW });

    expect(page.items.map(line => line.id)).toEqual([
      'entry-defoliated',
      'entry-watered',
      'entry-note-5',
      'entry-fed',
      'entry-booted',
      'entry-measured',
      'entry-topped',
      'entry-watered-veg',
    ]);
  });

  it('takes the lines of the devices standing in a space into the space´s own', async () => {
    const page = await entries.list(session(OWNER), { spaceId: TENT });

    expect(page.items.map(line => line.id)).toEqual(['entry-booted', 'entry-space', 'entry-device']);
  });

  it('answers one device´s log and one plant´s history', async () => {
    expect((await entries.list(session(OWNER), { deviceId: PLUG })).items.map(line => line.id)).toEqual(['entry-device']);
    expect((await entries.list(session(OWNER), { plantId: PLANT })).items.map(line => line.id)).toEqual(['entry-measured']);
  });

  it('begins at the claim of hardware somebody held before, in its own log, in its place´s and by a line´s id', async () => {
    const claimedAt = onDay(20);
    await db.devices.updateOne({ id: PLUG }, { $set: { 'state.claimedAt': claimedAt, 'state.readsFrom': claimedAt } });
    await db.entries.create([
      entry({ id: 'entry-theirs', deviceId: PLUG, kind: 'system', source: 'device', authorId: null, occurredAt: onDay(19) }),
      entry({ id: 'entry-in-their-tent', deviceId: PLUG, spaceId: OTHER_TENT, kind: 'system', source: 'device', occurredAt: onDay(18) }),
      entry({ id: 'entry-at-the-claim', deviceId: PLUG, kind: 'system', source: 'device', authorId: null, occurredAt: claimedAt }),
    ]);

    for (const reader of [OWNER, MEMBER]) {
      const log = await entries.list(session(reader), { deviceId: PLUG });
      const place = await entries.list(session(reader), { spaceId: TENT });

      expect(log.items.map(line => line.id)).toEqual(['entry-device', 'entry-at-the-claim']);
      expect(place.items.map(line => line.id)).toEqual(['entry-booted', 'entry-space', 'entry-device', 'entry-at-the-claim']);
      await expect(entries.read(session(reader), 'entry-theirs')).rejects.toMatchObject({ problem: { status: 404 } });
      expect((await entries.read(session(reader), 'entry-at-the-claim')).id).toBe('entry-at-the-claim');
    }
  });

  it('keeps the lines a first holder´s device wrote before they added it', async () => {
    await db.devices.updateOne({ id: PLUG }, { $set: { 'state.claimedAt': onDay(29), 'state.readsFrom': null, placements: [] } });

    expect((await entries.list(session(OWNER), { deviceId: PLUG })).items.map(line => line.id)).toEqual(['entry-device']);
    expect((await entries.read(session(OWNER), 'entry-device')).id).toBe('entry-device');
  });

  it('filters by kind, and refuses a kind that is not one', async () => {
    const page = await entries.list(session(OWNER), { growId: GROW, kinds: 'water,feed' });

    expect(page.items.map(line => line.id)).toEqual(['entry-watered', 'entry-fed', 'entry-watered-veg']);
    await expect(entries.list(session(OWNER), { growId: GROW, kinds: 'gardening' })).rejects.toThrow(ProblemException);
  });

  it('narrows to the range asked for, both ends inside', async () => {
    const page = await entries.list(session(OWNER), { growId: GROW, startsAt: onDay(30).toISOString(), endsAt: onDay(32).toISOString() });

    expect(page.items.map(line => line.id)).toEqual(['entry-watered', 'entry-note-5', 'entry-fed', 'entry-booted']);
  });

  it('continues after the cursor it handed out rather than starting again', async () => {
    const first = await entries.list(session(OWNER), { growId: GROW, limit: 3 });
    const second = await entries.list(session(OWNER), { growId: GROW, limit: 3, cursor: first.nextCursor ?? undefined });

    expect(first.items.map(line => line.id)).toEqual(['entry-defoliated', 'entry-watered', 'entry-note-5']);
    expect(second.items.map(line => line.id)).toEqual(['entry-fed', 'entry-booted', 'entry-measured']);
  });

  /**
   * The rule a second page is where it breaks: the scope of a space is an `$or`
   * and so is the cursor, and merging them would let the cursor replace the
   * scope - which reads right on the first page and hands out everything on the
   * second.
   */
  it('keeps a second page of a space inside that space', async () => {
    const first = await entries.list(session(OWNER), { spaceId: TENT, limit: 1 });
    const second = await entries.list(session(OWNER), { spaceId: TENT, limit: 10, cursor: first.nextCursor ?? undefined });

    expect(second.items.map(line => line.id)).toEqual(['entry-space', 'entry-device']);
    expect(second.items.map(line => line.id)).not.toContain('entry-stranger');
  });
});

describe('who may read a timeline', () => {
  it('answers the owner and a member of the space it stands in', async () => {
    expect((await entries.list(session(OWNER), { growId: GROW })).items.length).toBeGreaterThan(0);
    expect((await entries.list(session(MEMBER), { growId: GROW })).items.length).toBeGreaterThan(0);
  });

  it('tells a stranger there is no such grow rather than refusing them', async () => {
    await expect(entries.list(session(STRANGER), { growId: GROW })).rejects.toMatchObject({ problem: { status: 404 } });
    await expect(entries.list(anonymous, { growId: GROW })).rejects.toMatchObject({ problem: { status: 404 } });
  });

  it('answers a public grow to anybody, for as long as it ran', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public', endedAt: onDay(30, 0) } });

    const page = await entries.list(anonymous, { growId: GROW });

    // The grow ended on day 30, and a public read reaches no further.
    expect(page.items.map(line => line.id)).toEqual(['entry-measured', 'entry-topped', 'entry-watered-veg']);
  });

  it('clamps a share link to the window it was made with, whatever is asked for', async () => {
    await db.shareLinks.create({
      id: 'share-1',
      token: 'the-token',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: onDay(29, 0), endsAt: onDay(32, 0) },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    const reader = visitor('the-token');
    const page = await entries.list(reader, { growId: GROW, startsAt: ORIGIN.toISOString() });

    // What people wrote in the window. The line the controller wrote when it restarted is whoever keeps the tent's.
    expect(page.items.map(line => line.id)).toEqual(['entry-note-5', 'entry-fed']);
    await expect(entries.read(reader, 'entry-booted')).rejects.toMatchObject({ problem: { status: 404, code: 'entry_not_found' } });
    expect((await entries.read(reader, 'entry-fed')).id).toBe('entry-fed');
  });

  it('does not point a link that carries no pictures at the camera a line was about', async () => {
    await db.entries.create(entry({ id: 'entry-cam', growId: GROW, cameraId: CAMERA, occurredAt: onDay(30, 1) }));
    await db.shareLinks.create({
      id: 'share-2',
      token: 'no-pictures',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: null, endsAt: null },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    const seen = await entries.list({ ...anonymous, shareToken: 'no-pictures' }, { growId: GROW });
    const own = await entries.list(session(OWNER), { growId: GROW });

    expect(seen.items.find(line => line.id === 'entry-cam')?.cameraId).toBeNull();
    expect(own.items.find(line => line.id === 'entry-cam')?.cameraId).toBe(CAMERA);
  });

  it('strips the weights from a reader the owner hides them from, and names the plants all the same', async () => {
    await db.users.updateOne({ id: OWNER }, { $set: { privacy: { hideWeights: true, hideCounts: true } } });
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });
    await db.entries.create(
      entry({
        id: 'entry-harvest',
        growId: GROW,
        kind: 'harvest',
        plantIds: [PLANT],
        occurredAt: onDay(34),
        values: { kind: 'harvest', wetWeightG: 480, dryWeightG: 96 },
      }),
    );

    const seen = (await entries.list(anonymous, { growId: GROW })).items.find(line => line.id === 'entry-harvest');
    const own = (await entries.list(session(OWNER), { growId: GROW })).items.find(line => line.id === 'entry-harvest');

    // The counts switch hides how many plants there are, not which one a line is about.
    expect(seen).toMatchObject({ plantIds: [PLANT], values: { kind: 'harvest', wetWeightG: null, dryWeightG: null } });
    expect(own).toMatchObject({ plantIds: [PLANT], values: { kind: 'harvest', wetWeightG: 480, dryWeightG: 96 } });
  });

  it('names the plant a reading is of where the owner hides the counts, as the line names its plants', async () => {
    await db.users.updateOne({ id: OWNER }, { $set: { privacy: { hideWeights: false, hideCounts: true } } });
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });

    const seen = (await entries.list(anonymous, { growId: GROW })).items.find(line => line.id === 'entry-measured');

    expect(seen).toMatchObject({ plantIds: [PLANT], values: { kind: 'measurement', readings: [{ key: 'height', value: 52, plantId: PLANT }] } });
  });

  it('does not spell out to a reader from outside which places a move went between', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });
    await db.entries.create(
      entry({
        id: 'entry-moved',
        growId: GROW,
        kind: 'move',
        occurredAt: onDay(20),
        values: { kind: 'move', placementId: 'placement-2', spaceId: null, from: 'Cellar tent', to: null },
      }),
    );

    const seen = (await entries.list(anonymous, { growId: GROW })).items.find(line => line.id === 'entry-moved');
    const own = (await entries.list(session(OWNER), { growId: GROW })).items.find(line => line.id === 'entry-moved');

    expect(seen?.values).toEqual({ kind: 'move', placementId: 'placement-2', spaceId: null });
    expect(own?.values).toMatchObject({ from: 'Cellar tent', to: null });
  });

  /**
   * A grant reaches the grow and not each of its lines, so a link that was sent
   * one fortnight of a diary would otherwise hand out every other line of it
   * one id at a time - and the list next door has clamped since it was written.
   */
  it('is not there line by line either, where the line falls outside the window', async () => {
    await db.shareLinks.create({
      id: 'share-one-line',
      token: 'one-fortnight',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: onDay(29, 0), endsAt: onDay(32, 0) },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    const reader = visitor('one-fortnight');

    expect((await entries.read(reader, 'entry-note-5')).id).toBe('entry-note-5');
    // Day 33 and day 12 are both this grow's and neither is inside the window.
    await expect(entries.read(reader, 'entry-defoliated')).rejects.toThrow(ProblemException);
    await expect(entries.read(reader, 'entry-topped')).rejects.toThrow(ProblemException);
    // The owner reads every one of them.
    expect((await entries.read(session(OWNER), 'entry-defoliated')).id).toBe('entry-defoliated');
  });
});

// ---------------------------------------------------------------------------
// The week cards
// ---------------------------------------------------------------------------

describe('the report', () => {
  it('is one chapter per phase of the whole grow, newest first, with its day range', async () => {
    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.phases.map(chapter => [chapter.stage, chapter.dayFrom, chapter.dayTo])).toEqual([
      ['flowering', 23, null],
      ['vegetative', 8, 22],
      ['seedling', 1, 7],
    ]);
    expect(answer.phases[0].dayCount).toBe(12);
    expect(answer.dayCount).toBe(34);
  });

  it('gives the chapters day ranges that tile the grow, whatever hour of the day a phase began at', async () => {
    // A phase begins at whatever minute somebody pressed the button. A chapter
    // that ended on the day the next one started counted that day twice, and
    // six phases then added up to five days more than the grow they belonged to.
    await db.grows.updateOne({ id: GROW }, { $set: { 'phases.1.startedAt': onDay(8, -1), 'phases.2.startedAt': onDay(23, -1) } });

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.phases.map(chapter => [chapter.dayFrom, chapter.dayTo])).toEqual([
      [23, null],
      [8, 22],
      [1, 7],
    ]);
    expect(answer.phases.reduce((sum, chapter) => sum + chapter.dayCount, 0)).toBe(answer.dayCount);
  });

  /** "Tag 8 bis 22" counted what was done on day 23 before the hour the grow went into flower. */
  it('counts in a chapter what was done on its days, whatever hour of the day its phase began at', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { 'phases.2.startedAt': onDay(23, 6) } });
    const water = (id: string, at: Date) => entry({ id, growId: GROW, kind: 'water', occurredAt: at, values: { kind: 'water', litres: 1 } as never });
    await db.entries.create([water('morning-of-23', onDay(23, 2)), water('evening-of-23', onDay(23, 8)), water('evening-of-22', onDay(22, 8))]);

    const [flowering, vegetative] = (await report.read(GROW, await grantFor(session(OWNER)), NOW)).phases;

    expect([flowering.dayFrom, vegetative.dayTo]).toEqual([23, 22]);
    // The world waters once in each of the two chapters itself.
    expect([flowering.waterCount, vegetative.waterCount]).toEqual([3, 2]);
  });

  /** The diary keeps such a line under "before the start"; the first chapter counted it on day 1. */
  it('counts in no chapter what was done before the grow began', async () => {
    const before = entry({ id: 'before', growId: GROW, kind: 'water', occurredAt: onDay(-4, 8), values: { kind: 'water', litres: 1 } as never });
    const read = async () => (await report.read(GROW, await grantFor(session(OWNER)), NOW)).phases.map(chapter => chapter.waterCount);
    const counted = await read();
    await db.entries.create(before);

    expect(await read()).toEqual(counted);
  });

  it('divides the lines of a day two phases began on at the hour the second did, and counts none twice', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { 'phases.1.startedAt': onDay(23, 2), 'phases.2.startedAt': onDay(23, 6) } });
    const water = (id: string, at: Date) => entry({ id, growId: GROW, kind: 'water', occurredAt: at, values: { kind: 'water', litres: 1 } as never });
    await db.entries.create([water('morning', onDay(23, 1)), water('noon', onDay(23, 4)), water('evening', onDay(23, 8))]);

    const { phases } = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(phases.map(chapter => [chapter.stage, chapter.waterCount])).toEqual([
      ['flowering', 2],
      ['vegetative', 2],
      ['seedling', 1],
    ]);
  });

  /**
   * A split is what some of the plants did, not the grow: it is a chapter of its own beside the grow's, which still
   * add up to the grow's days. Left out, the Bericht of a grow split into flowering said only "Veg".
   */
  it('tells a split as a chapter of its own, beside the grow´s chapters that still add up to its days', async () => {
    await db.grows.updateOne({ id: GROW }, { $push: { phases: { ...phase('phase-drying', 'drying', 30), plantIds: [PLANT] } } });

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.phases.map(chapter => chapter.stage)).toEqual(['drying', 'flowering', 'vegetative', 'seedling']);
    expect(answer.phases[0]).toMatchObject({ phaseId: 'phase-drying', endedAt: null, dayTo: null });
    const own = answer.phases.filter(chapter => chapter.phaseId !== 'phase-drying');
    expect(own.reduce((sum, chapter) => sum + chapter.dayCount, 0)).toBe(answer.dayCount);
  });

  it('says how much of a phase sat inside the band its targets set', async () => {
    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    // 25 by day against a target of 25 and 20.6 by night against 20, both
    // inside `TARGET_BAND`, and the humidity inside it in either half.
    expect(answer.phases[0].inBandPercent).toBe(100);

    canned = () => ({ temperature: 29, humidity: 54, co2: null });
    const hot = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    // Four degrees over by day and four and a half over by night: neither half is in.
    expect(hot.phases[0].inBandPercent).toBe(0);

    // The nights alone out of band is neither figure.
    canned = () => ({ temperature: 25, humidity: 70, co2: null });
    const humid = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(humid.phases[0].inBandPercent).toBe(0);
  });

  it('takes a place the plants stood in for an hour for that hour, not for the whole phase', async () => {
    // Moved on day 30 into a second tent, ten degrees colder, for half an hour - whose controller has run all along.
    await db.spaces.create({ id: 'space-cellar', ownerId: OWNER, kind: 'tent', name: 'Cellar', roomId: null });
    await db.devices.create({
      id: 'device-cellar',
      type: 'controller',
      ownerId: OWNER,
      ...standingIn('space-cellar'),
      configuration: { day: { temperature: 25 }, night: { temperature: 20 } },
    });
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: onDay(30, 2), plantIds: null },
            { id: 'placement-3', spaceId: 'space-cellar', startedAt: onDay(30, 2), endedAt: onDay(30, 2.5), plantIds: null },
            { id: 'placement-4', spaceId: TENT, startedAt: onDay(30, 2.5), endedAt: null, plantIds: null },
          ],
        },
      },
    );
    canned = deviceId => ({ temperature: deviceId === 'device-cellar' ? 15 : 25, humidity: 55, co2: null });

    const [flowering] = (await report.read(GROW, await grantFor(session(OWNER)), NOW)).phases;

    expect(flowering.spaceIds).toEqual([TENT, 'space-cellar']);
    expect(flowering.climate.find(row => row.metric === 'temperature')?.dayAverage).toBeGreaterThan(24.9);
  });

  it('grades no phase that recorded no band, rather than against what the controller runs today', async () => {
    // Every phase of a migrated grow carries `targets: null`, and the fridge
    // they stood in is set for whatever is growing in it now. Judging a
    // January seedling week against a September flowering setpoint states a
    // verdict about how a tent was kept that is really about a number changed
    // last week, so such a phase says how it was kept and nothing about how
    // well.
    await db.grows.updateOne({ id: GROW }, { $set: { 'phases.$[each].targets': null } }, { arrayFilters: [{ 'each.id': { $exists: true } }] });

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.phases.map(chapter => chapter.inBandPercent)).toEqual([null, null, null]);
    // What it was kept at is still answered: only the grade goes.
    expect(answer.phases[0].climate.length).toBeGreaterThan(0);
  });

  it('grades no stage that is not steered, however the phase was recorded', async () => {
    // Curing happens in a jar. The app's own phase sheet says so when the stage
    // is picked, and a phase entered by hand still snapshots the tent it was
    // entered from - so without this a grow would be marked down for keeping
    // its jars off a flowering band.
    await db.grows.updateOne({ id: GROW }, { $push: { phases: phase('phase-curing', 'curing', 30) } });

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);
    const curing = answer.phases.find(chapter => chapter.stage === 'curing');

    expect(curing?.inBandPercent).toBeNull();
    expect(answer.phases.find(chapter => chapter.stage === 'flowering')?.inBandPercent).toBe(100);
  });

  it('counts what was done to the plants in each chapter and carries the training itself', async () => {
    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);
    const [flowering, vegetative] = answer.phases;

    expect({ waterCount: flowering.waterCount, feedCount: flowering.feedCount }).toEqual({ waterCount: 1, feedCount: 1 });
    expect(flowering.training.map(line => line.text)).toEqual(['Defoliated lower fan leaves']);
    expect(vegetative.training.map(line => line.text)).toEqual(['Topped']);
  });

  it('says where the plants stood and shows the still nearest the middle of the chapter', async () => {
    await db.media.create({ id: 'still-cover', kind: 'still', mime: 'image/jpeg', bytes: 1, cameraId: CAMERA, capturedAt: onDay(28, 4) });

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.phases[0].spaceIds).toEqual([TENT]);
    expect(answer.phases[0].coverMediaId).toBe('still-cover');
  });

  it('covers a chapter the camera saw only in the dark with a photo written into it', async () => {
    await db.media.create({ id: 'still-dark', kind: 'still', mime: 'image/jpeg', bytes: 1, cameraId: CAMERA, capturedAt: onDay(28, 4), lit: false });
    const chapter = (await report.read(GROW, await grantFor(session(OWNER)), NOW)).phases[0];
    await db.entries.create({
      id: 'entry-photo',
      kind: 'photo',
      source: 'human',
      authorId: OWNER,
      growId: GROW,
      occurredAt: new Date(chapter.startedAt),
      mediaIds: ['photo-phone'],
      values: { kind: 'photo' },
    });

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.phases[0].coverMediaId).toBe('photo-phone');
  });

  it('says where the plants stood only to somebody who keeps them', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });

    const seen = await report.read(GROW, await grantFor(anonymous), NOW);

    expect(seen.phases.every(chapter => chapter.spaceIds === null)).toBe(true);
    expect(JSON.stringify(seen)).not.toContain(TENT);
  });

  it('covers a chapter with nothing where the link was not made to carry pictures', async () => {
    await db.media.create({ id: 'still-cover', kind: 'still', mime: 'image/jpeg', bytes: 1, cameraId: CAMERA, capturedAt: onDay(28, 4) });
    await db.shareLinks.create({
      id: 'share-report',
      token: 'report-no-pictures',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: null, endsAt: null },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    const seen = await report.read(GROW, await grantFor({ ...anonymous, shareToken: 'report-no-pictures' }), NOW);

    expect(seen.phases.every(chapter => chapter.coverMediaId === null)).toBe(true);
    expect(JSON.stringify(seen)).not.toContain('still-cover');
  });

  it('covers a chapter with a picture from inside the window and never from beyond it', async () => {
    await db.media.create([
      { id: 'still-inside', kind: 'still', mime: 'image/jpeg', bytes: 1, cameraId: CAMERA, capturedAt: onDay(26, 2) },
      { id: 'still-beyond', kind: 'still', mime: 'image/jpeg', bytes: 1, cameraId: CAMERA, capturedAt: onDay(28, 21.5) },
    ]);
    await db.shareLinks.create({
      id: 'share-report-window',
      token: 'report-until-day-28',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: null, endsAt: onDay(28, 12) },
      includeCameras: true,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    // Each reader's cover is the still nearest the middle of the chapter as far
    // as they can see it. The owner's flowering chapter runs to today and its
    // middle falls late on day 28; through a link that closes at midday on day
    // 28 the same chapter is five days long and its middle is late on day 25, so
    // the two of them are covered by different pictures and a reader is never
    // handed one from outside their window to stand for their own weeks.
    const own = await report.read(GROW, await grantFor(session(OWNER)), NOW);
    const seen = await report.read(GROW, await grantFor({ ...anonymous, shareToken: 'report-until-day-28' }), NOW);

    expect(own.phases[0].coverMediaId).toBe('still-beyond');
    expect(seen.phases[0].coverMediaId).toBe('still-inside');
    expect(JSON.stringify(seen)).not.toContain('still-beyond');
  });

  it('counts the whole grow above the chapters, the device´s lines left out', async () => {
    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.totals).toEqual({ entryCount: 7, waterCount: 2, feedCount: 1, photoCount: 0 });
  });

  it('counts the grower´s entries only: an alarm´s line is told by the diary and is no entry', async () => {
    await db.entries.create([
      entry({ id: 'entry-alarm', growId: GROW, kind: 'alarm', source: 'alarm', authorId: null, occurredAt: onDay(30), values: { kind: 'alarm' } }),
    ]);

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.totals.entryCount).toBe(7);
  });

  it('counts the pictures the diary carries, whatever kind of line is carrying them', async () => {
    await db.entries.create([
      entry({ id: 'entry-two-shots', growId: GROW, kind: 'note', occurredAt: onDay(31), text: 'The two in front', mediaIds: ['shot-a', 'shot-b'] }),
      entry({
        id: 'entry-watered-shot',
        growId: GROW,
        kind: 'water',
        occurredAt: onDay(30),
        values: { kind: 'water', litres: 2, readings: [] },
        mediaIds: ['shot-c'],
      }),
    ]);

    const answer = await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(answer.totals.photoCount).toBe(3);
    expect(answer.totals.entryCount).toBe(9);
  });

  it('leaves a camera´s own picture out of the count for a reader who was not given the cameras', async () => {
    await db.entries.create(
      entry({
        id: 'entry-still-logged',
        growId: GROW,
        kind: 'photo',
        cameraId: CAMERA,
        occurredAt: onDay(31),
        values: { kind: 'photo' },
        mediaIds: ['still-logged'],
      }),
    );
    await db.shareLinks.create({
      id: 'share-report-counts',
      token: 'report-counts-no-pictures',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: null, endsAt: null },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    const own = await report.read(GROW, await grantFor(session(OWNER)), NOW);
    const seen = await report.read(GROW, await grantFor({ ...anonymous, shareToken: 'report-counts-no-pictures' }), NOW);

    expect(own.totals.photoCount).toBe(1);
    expect(seen.totals.photoCount).toBe(0);
  });

  /** A harvest as the route writes it: the plants it cut with their shares, and its line with the totals typed in. */
  const harvested = async (
    plantIds: string[],
    day: number,
    wet: number,
    dry: number,
    shares = plantIds.map(() => [wet / plantIds.length, dry / plantIds.length]),
  ) => {
    for (const [index, plantId] of plantIds.entries()) {
      await db.plants.updateOne(
        { id: plantId },
        { $set: { status: 'harvested', harvest: { harvestedAt: onDay(day), wetWeightG: shares[index][0], dryWeightG: shares[index][1] } } },
      );
    }
    await db.entries.create(
      entry({ growId: GROW, kind: 'harvest', plantIds, occurredAt: onDay(day), values: { kind: 'harvest', wetWeightG: wet, dryWeightG: dry } }),
    );
  };

  it('adds the harvest up and strips the weights from a reader the owner hides them from', async () => {
    await harvested([PLANT], 34, 480, 96);
    await db.users.updateOne({ id: OWNER }, { $set: { privacy: { hideWeights: true, hideCounts: true } } });
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });

    const own = await report.read(GROW, await grantFor(session(OWNER)), NOW);
    const seen = await report.read(GROW, await grantFor(anonymous), NOW);

    expect(own.harvest).toMatchObject({ wetWeightG: 480, dryWeightG: 96 });
    expect(own.plantCount).toBe(2);
    expect(seen.harvest).toMatchObject({ harvestedAt: onDay(34).toISOString(), wetWeightG: null, dryWeightG: null });
    expect(seen.plantCount).toBeNull();
  });

  it('names the plants a harvest is of while another still grows, and is the grow´s once the last one is cut', async () => {
    await harvested([PLANT], 34, 480, 96);
    expect((await report.read(GROW, await grantFor(session(OWNER)), NOW)).harvest).toMatchObject({ plantIds: [PLANT], wetWeightG: 480 });

    await harvested(['plant-2'], 35, 20, 4);
    expect((await report.read(GROW, await grantFor(session(OWNER)), NOW)).harvest).toMatchObject({ plantIds: [], wetWeightG: 500, dryWeightG: 100 });
  });

  /**
   * One yield everywhere: what was typed into the harvests' lines. A plant deleted from a harvest of several took its
   * share off the plants' records while the line kept what the scale said, and the Bericht read 95 g over a diary of
   * 145 g.
   */
  it('states what the harvests´ lines were typed with, whatever became of the plants a weight was shared over', async () => {
    // Weighed with a plant deleted since: the line names only the one left, and that one holds half of the weight.
    await harvested([PLANT], 34, 100, 22, [[50, 11]]);
    await harvested(['plant-2'], 35, 45, 9);

    expect((await report.read(GROW, await grantFor(session(OWNER)), NOW)).harvest).toMatchObject({ wetWeightG: 145, dryWeightG: 31 });
  });

  it('reads one window per chapter rather than one per week', async () => {
    await report.read(GROW, await grantFor(session(OWNER)), NOW);

    expect(readWindows).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// The chapters
// ---------------------------------------------------------------------------

describe('the chapters a diary is entered by', () => {
  const film = (id: string, window: 'week' | 'phase' | 'grow', from: Date, to: Date, over: Record<string, unknown> = {}) => ({
    id,
    kind: 'timelapse' as const,
    mime: 'video/mp4',
    bytes: 1,
    cameraId: CAMERA,
    window,
    capturedAt: from,
    endsAt: to,
    lengthSeconds: 20,
    filmedIn: [TENT],
    ...over,
  });
  /** The film of a grow's part of a week, which the timelapse builder marks by where that part ends. */
  const part = (id: string, from: Date, to: Date, over: Record<string, unknown> = {}) => film(id, 'week', from, to, { spanEndsAt: to, ...over });
  const still = (id: string, dayNumber: number) => ({
    id,
    kind: 'still' as const,
    mime: 'image/jpeg',
    bytes: 1,
    cameraId: CAMERA,
    capturedAt: onDay(dayNumber, 4),
  });
  const all = async (ctx: AccessContext = session(OWNER)) => chapters.read(GROW, await grantFor(ctx), NOW);
  const read = async (ctx?: AccessContext) => (await all(ctx)).items;
  const linked = async (range: { startsAt: Date | null; endsAt: Date | null }, includeCameras = true): Promise<AccessContext> => {
    await db.shareLinks.create({
      id: 'share-chapters',
      token: 'chapters',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range,
      includeCameras,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });
    return { ...anonymous, shareToken: 'chapters' };
  };

  it('are its phases, oldest first, and read nothing of the measurement store', async () => {
    const read1 = await read();

    expect(read1.map(chapter => [chapter.phaseId, chapter.stage, chapter.dayFrom, chapter.dayTo, chapter.split])).toEqual([
      ['phase-seedling', 'seedling', 1, 7, null],
      ['phase-veg', 'vegetative', 8, 22, null],
      ['phase-flower', 'flowering', 23, null, null],
    ]);
    expect(readWindows).toEqual([]);
  });

  it('are told under the still nearest their middle, else a photo, else any still of them', async () => {
    await db.media.create([still('still-first', 1), still('still-veg-middle', 15), still('still-veg-late', 21)]);

    const [seedling, vegetative, flowering] = await read();
    expect([seedling.coverMediaId, vegetative.coverMediaId, flowering.coverMediaId]).toEqual(['still-first', 'still-veg-middle', null]);

    await db.entries.create(entry({ id: 'entry-photo', growId: GROW, kind: 'photo', occurredAt: onDay(2), mediaIds: ['photo-phone'] }));
    expect((await read())[0].coverMediaId).toBe('photo-phone');
  });

  it('play the week films most of whose days are theirs, and a phase shorter than one the film that shows the most of it', async () => {
    // Cut at midnight, as the timelapse builder cuts them; the grow began at eight.
    await db.media.create([
      film('film-1', 'week', onDay(4, -8), onDay(11, -8)),
      film('film-2', 'week', onDay(11, -8), onDay(18, -8)),
      film('film-3', 'week', onDay(18, -8), onDay(25, -8)),
      film('film-4', 'week', onDay(25, -8), onDay(32, -8)),
      film('film-blink', 'week', onDay(32, -8), onDay(39, -8), { lengthSeconds: 1 }),
    ]);

    const played = (await read()).map(chapter => chapter.films.map(one => [one.mediaId, one.dayFrom, one.dayTo]));
    expect(played).toEqual([
      [['film-1', 4, 10]],
      [
        ['film-2', 11, 17],
        ['film-3', 18, 24],
      ],
      [['film-4', 25, 31]],
    ]);
  });

  it('play the film made of the phase first, and only the weeks it does not reach after it', async () => {
    await db.media.create([
      film('film-phase', 'phase', onDay(8, 0), onDay(18, 0)),
      film('film-phase-in-the-making', 'phase', onDay(23, 0), onDay(30, 0), { render: { status: 'queued', framesPerSecond: 30, watermark: false } }),
      film('film-2', 'week', onDay(11, 0), onDay(18, 0)),
      film('film-3', 'week', onDay(18, 0), onDay(25, 0)),
    ]);

    const [, vegetative, flowering] = await read();
    expect(vegetative.films.map(one => one.mediaId)).toEqual(['film-phase', 'film-3']);
    expect(flowering.films.map(one => one.mediaId)).toEqual(['film-3']);
  });

  it('play the film kept of a phase instead of the weeks, which begin and end elsewhere', async () => {
    const keptOf = (id: string, from: Date, to: Date, over: Record<string, unknown> = {}) => film(id, 'phase', from, to, { spanEndsAt: to, ...over });
    const phases = await db.grows.findOne({ id: GROW }).lean();
    const [seedling, veg, flower] = phases!.phases.map(one => one.startedAt);
    await db.media.create([
      film('week-1', 'week', onDay(4, -8), onDay(11, -8)),
      film('week-2', 'week', onDay(11, -8), onDay(18, -8)),
      film('week-3', 'week', onDay(18, -8), onDay(25, -8)),
      film('week-4', 'week', onDay(25, -8), onDay(32, -8)),
      keptOf('of-the-first', seedling, new Date(veg.getTime() - 1)),
      keptOf('of-the-second', veg, new Date(flower.getTime() - 1)),
      // Another grow's phase beside this one, and one that began in the phase before.
      keptOf('of-another', onDay(10), onDay(14)),
      keptOf('from-before', onDay(5), onDay(12)),
      film('asked-for-early', 'phase', veg, onDay(12, 0)),
      // Still going, and made some hours before the week's.
      keptOf('of-the-third', flower, onDay(31, -8), { spanEndsAt: new Date(8.64e15) }),
    ]);

    const played = async () => (await read()).map(chapter => chapter.films.map(one => one.mediaId));
    expect(await played()).toEqual([['of-the-first'], ['of-the-second'], ['of-the-third']]);

    // One somebody had made is played while it shows as much.
    await db.media.updateOne({ id: 'asked-for-early' }, { $set: { endsAt: new Date(flower.getTime() - 60 * 60 * 1000) } });
    expect((await played())[1]).toEqual(['asked-for-early']);

    // A day more of the weeks is told by them.
    await db.media.updateOne({ id: 'of-the-third' }, { $set: { endsAt: onDay(26, 0) } });
    expect((await played())[2]).toEqual(['of-the-third', 'week-4']);
  });

  it('leave out the first hours of a phase another grow beside this one began, and the last ones of a camera that came as the phase ended', async () => {
    const keptOf = (id: string, from: Date, to: Date) => film(id, 'phase', from, to, { spanEndsAt: new Date(8.64e15) });
    const flower = (await db.grows.findOne({ id: GROW }).lean())!.phases[2].startedAt;
    await db.media.create([
      keptOf('own', flower, onDay(34, 0)),
      keptOf('of-a-neighbour', onDay(34, 1), onDay(34, 6)),
      film('too-late', 'phase', onDay(8, 1), onDay(8, 5), { spanEndsAt: onDay(8, 5) }),
    ]);
    await db.grows.updateOne({ id: GROW, 'phases.id': 'phase-veg' }, { $set: { 'phases.$.startedAt': onDay(8, 6) } });

    const [seedling, , flowering] = await read();
    expect(seedling.films).toEqual([]);
    expect(flowering.films.map(one => one.mediaId)).toEqual(['own']);
  });

  it('play the film of the camera that watched the whole phase, not of one hung up at its end', async () => {
    await db.cameras.create({ id: 'camera-2', ownerId: OWNER, kind: 'rtsp', spaceId: TENT, name: 'Cam 2' });
    const [, veg, flower] = (await db.grows.findOne({ id: GROW }).lean())!.phases;
    const to = (seconds: number) => new Date(flower.startedAt.getTime() - 60_000 + seconds * 1000);
    await db.media.create([
      film('whole', 'phase', veg.startedAt, to(0), { spanEndsAt: flower.startedAt, framesFrom: veg.startedAt }),
      film('the-end', 'phase', veg.startedAt, to(30), { spanEndsAt: flower.startedAt, framesFrom: onDay(20, 12), cameraId: 'camera-2' }),
    ]);
    expect((await read())[1].films.map(one => one.mediaId)).toEqual(['whole']);

    // Of two asked for the same way, also where the short one ends later.
    await db.media.updateMany({ window: 'phase' }, { $set: { spanEndsAt: null } });
    expect((await read())[1].films.map(one => one.mediaId)).toEqual(['whole']);

    await db.media.deleteOne({ id: 'whole' });
    expect((await read())[1].films).toEqual([expect.objectContaining({ mediaId: 'the-end', dayFrom: 20 })]);
  });

  it('play the film kept of a phase rather than one asked for that runs on into the next', async () => {
    const [, veg] = (await db.grows.findOne({ id: GROW }).lean())!.phases;
    const next = (await db.grows.findOne({ id: GROW }).lean())!.phases[2].startedAt;
    await db.media.create([
      film('kept', 'phase', veg.startedAt, new Date(next.getTime() - 60_000), { spanEndsAt: next }),
      film('asked-for', 'phase', veg.startedAt, new Date(next.getTime() + 5 * 24 * 60 * 60 * 1000)),
    ]);

    expect((await read())[1].films.map(one => one.mediaId)).toEqual(['kept']);
  });

  it('tell the whole grow by the film kept of it, but one somebody had made while that shows as much, and by none that leaves days out', async () => {
    const { startedAt, phases } = (await db.grows.findOne({ id: GROW }).lean())!;
    const [, veg, flower] = phases.map(one => one.startedAt);
    const going = new Date(8.64e15);
    const told = async (ctx?: AccessContext) => (await all(ctx)).films.map(one => [one.mediaId, one.dayFrom, one.dayTo]);
    await db.media.create([
      film('of-the-first', 'phase', startedAt, new Date(veg.getTime() - 1), { spanEndsAt: veg }),
      film('of-the-second', 'phase', veg, new Date(flower.getTime() - 1), { spanEndsAt: flower }),
      film('of-the-third', 'phase', flower, onDay(31, -8), { spanEndsAt: going }),
    ]);
    // Without one, those of the phases are the grow's.
    expect(await told()).toEqual([]);

    // One still going that is behind, and one of another grow that stood beside this one.
    await db.media.create([
      film('whole', 'grow', startedAt, onDay(20), { spanEndsAt: going }),
      film('of-a-neighbour', 'grow', onDay(3), onDay(25), { spanEndsAt: onDay(25) }),
    ]);
    expect(await told()).toEqual([]);

    await db.media.updateOne({ id: 'whole' }, { $set: { endsAt: onDay(31, -8) } });
    expect(await told()).toEqual([['whole', 1, 30]]);
    // A stranger too, and a link for a part of the grow not.
    expect(await told(await linked({ startsAt: null, endsAt: null }))).toEqual([['whole', 1, 30]]);
    await db.shareLinks.updateOne({ id: 'share-chapters' }, { $set: { range: { startsAt: veg, endsAt: onDay(26) } } });
    expect(await told({ ...anonymous, shareToken: 'chapters' })).toEqual([]);

    await db.media.create([film('asked-for', 'grow', startedAt, onDay(12))]);
    await db.grows.updateOne({ id: GROW }, { $set: { filmMediaId: 'asked-for' } });
    expect(await told()).toEqual([['whole', 1, 30]]);
    await db.media.updateOne({ id: 'asked-for' }, { $set: { endsAt: onDay(30) } });
    expect(await told()).toEqual([['asked-for', 1, 30]]);
    // Nothing else is there: the one somebody had made is played, however short.
    await db.media.deleteOne({ id: 'whole' });
    await db.media.updateOne({ id: 'asked-for' }, { $set: { endsAt: onDay(12) } });
    expect(await told()).toEqual([['asked-for', 1, 12]]);
  });

  it('tell nobody the film of another grow as this one´s, that was in the place before it or stayed on after it', async () => {
    const { startedAt } = (await db.grows.findOne({ id: GROW }).lean())!;
    const ended = onDay(28);
    await db.grows.updateOne({ id: GROW }, { $set: { endedAt: ended, 'placements.0.endedAt': ended } });
    const beside = film('of-a-neighbour', 'grow', onDay(2), onDay(31, -8), { spanEndsAt: new Date(8.64e15) });
    await db.media.create([film('own', 'grow', startedAt, ended, { spanEndsAt: ended }), beside]);
    expect((await all()).films.map(one => one.mediaId)).toEqual(['own']);

    // Come at the same instant, and there still.
    await db.media.updateOne({ id: 'of-a-neighbour' }, { $set: { capturedAt: startedAt } });
    expect((await all()).films.map(one => one.mediaId)).toEqual(['own']);
    await db.media.updateOne({ id: 'of-a-neighbour' }, { $set: { capturedAt: onDay(2) } });

    // Come to a tent where another stood already.
    const came = onDay(20);
    await db.grows.updateOne({ id: GROW }, { $set: { placements: [{ id: 'one', spaceId: TENT, startedAt: came, endedAt: ended, plantIds: null }] } });
    await db.media.deleteMany({ id: 'own' });
    await db.media.updateOne({ id: 'of-a-neighbour' }, { $set: { endsAt: onDay(27), spanEndsAt: onDay(27) } });
    expect((await all()).films).toEqual([]);
  });

  it('tell the film of a grow whose end was put back until it is made again, and one that runs past a split, to a stranger too', async () => {
    const { startedAt } = (await db.grows.findOne({ id: GROW }).lean())!;
    const split = onDay(20);
    await db.media.create([film('whole', 'grow', startedAt, onDay(31, -8), { spanEndsAt: new Date(8.64e15) })]);
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'one', spaceId: TENT, startedAt, endedAt: split, plantIds: null },
            { id: 'gone', spaceId: 'space-elsewhere', startedAt: split, endedAt: null, plantIds: ['a-plant'] },
            { id: 'stayed', spaceId: TENT, startedAt: split, endedAt: null, plantIds: ['another-plant'] },
          ],
        },
      },
    );
    const told = async (ctx?: AccessContext) => (await all(ctx)).films.map(one => one.mediaId);
    expect(await told()).toEqual(['whole']);
    expect(await told(await linked({ startsAt: null, endsAt: null }))).toEqual(['whole']);

    await db.grows.updateOne({ id: GROW }, { $set: { endedAt: onDay(29) } });
    expect(await told()).toEqual(['whole']);
    // It shows the place after the grow.
    expect(await told({ ...anonymous, shareToken: 'chapters' })).toEqual([]);
  });

  it('tell the whole grow by the films of its places, one after the other, and by none while one of them is missing', async () => {
    const moved = onDay(20);
    await db.spaces.create({ id: 'space-dry', ownerId: OWNER, kind: 'tent', name: 'Dry' });
    await db.cameras.create({ id: 'camera-dry', ownerId: OWNER, kind: 'rtsp', spaceId: 'space-dry', name: 'Cam' });
    const { startedAt } = (await db.grows.findOne({ id: GROW }).lean())!;
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'one', spaceId: TENT, startedAt, endedAt: moved, plantIds: null },
            { id: 'two', spaceId: 'space-dry', startedAt: moved, endedAt: null, plantIds: null },
          ],
        },
      },
    );
    const there = { cameraId: 'camera-dry', filmedIn: ['space-dry'] };
    await db.media.create([
      film('week-there', 'week', onDay(24, -8), onDay(31, -8), there),
      film('first', 'grow', startedAt, moved, { spanEndsAt: moved }),
    ]);
    expect((await all()).films).toEqual([]);

    await db.media.create([film('second', 'grow', moved, onDay(31, -8), { spanEndsAt: new Date(8.64e15), ...there })]);
    expect((await all()).films.map(one => one.mediaId)).toEqual(['first', 'second']);
  });

  it('play a stranger the film kept of a phase, which lies inside the grow´s stay', async () => {
    const { startedAt, phases } = (await db.grows.findOne({ id: GROW }).lean())!;
    const veg = phases[1].startedAt;
    await db.media.create([
      film('week-1', 'week', onDay(-1, -8), onDay(6, -8)),
      film('of-the-first', 'phase', startedAt, new Date(veg.getTime() - 1), { spanEndsAt: veg }),
    ]);

    const seen = await read(await linked({ startsAt: null, endsAt: null }));
    expect(seen[0].films.map(one => [one.mediaId, one.dayFrom, one.dayTo])).toEqual([['of-the-first', 1, 7]]);
  });

  it('play one film a week where two cameras watched: the camera´s that has more of them', async () => {
    await db.cameras.create({ id: 'camera-2', ownerId: OWNER, kind: 'terpcam_controller', deviceId: CONTROLLER, spaceId: TENT, name: 'Cam 2' });
    await db.media.create([
      film('film-one', 'week', onDay(8, 0), onDay(15, 0)),
      film('film-two-a', 'week', onDay(8, 0), onDay(15, 0), { cameraId: 'camera-2' }),
      film('film-two-b', 'week', onDay(15, 0), onDay(22, 0), { cameraId: 'camera-2' }),
    ]);

    expect((await read())[1].films.map(one => one.mediaId)).toEqual(['film-two-a', 'film-two-b']);
  });

  it('say of a split that it is one, over the chapters of the whole grow', async () => {
    await db.grows.updateOne({ id: GROW }, { $push: { phases: phase('phase-split', 'drying', 30, { plantIds: [PLANT] }) } });

    expect((await read()).map(chapter => [chapter.phaseId, chapter.split])).toEqual([
      ['phase-seedling', null],
      ['phase-veg', null],
      ['phase-flower', null],
      ['phase-split', { plantCount: 1 }],
    ]);
  });

  it('are held inside a link´s window: its phases, its pictures and its films', async () => {
    await db.media.create([
      still('still-before', 9),
      still('still-inside', 18),
      still('still-after', 26),
      film('film-before', 'week', onDay(8, 0), onDay(15, 0)),
      film('film-inside', 'week', onDay(15, 0), onDay(22, 0)),
      film('film-across', 'week', onDay(20, 0), onDay(27, 0)),
    ]);

    const seen = await read(await linked({ startsAt: onDay(14, 0), endsAt: onDay(22, 12) }));

    // Cut to the window at both its ends.
    expect(seen.map(chapter => [chapter.phaseId, chapter.dayFrom, chapter.dayTo])).toEqual([['phase-veg', 14, 22]]);
    expect(seen[0].coverMediaId).toBe('still-inside');
    expect(seen[0].films.map(one => one.mediaId)).toEqual(['film-inside']);
  });

  it('play the grow´s first week from its start where that film is there, and the week´s own where it is not', async () => {
    const week = film('film-week', 'week', onDay(-1, -8), onDay(6, -8));
    await db.media.create([week]);
    expect((await read())[0].films.map(one => one.mediaId)).toEqual(['film-week']);

    const grow = (await db.grows.findOne({ id: GROW }))!;
    await db.media.create([film('film-of-the-grow', 'week', grow.startedAt, onDay(6, -8), { lengthSeconds: 12 })]);
    expect((await read())[0].films).toEqual([{ mediaId: 'film-of-the-grow', dayFrom: 1, dayTo: 5, lengthSeconds: 12 }]);

    const stranger = await linked({ startsAt: null, endsAt: null });
    expect((await read(stranger))[0].films.map(one => one.mediaId)).toEqual(['film-of-the-grow']);
  });

  it('play the grow´s last week up to its end, and to a stranger never the week´s own', async () => {
    const end = onDay(27, 0);
    await db.grows.updateOne({ id: GROW }, { $set: { endedAt: end } });
    await db.media.create([film('film-week', 'week', onDay(25, -8), onDay(32, -8))]);
    const stranger = await linked({ startsAt: null, endsAt: null });
    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-week']);
    expect((await read(stranger))[2].films).toEqual([]);

    await db.media.create([part('film-of-the-grow', onDay(25, -8), new Date(end.getTime() - 60_000), { lengthSeconds: 8 })]);
    const told = [{ mediaId: 'film-of-the-grow', dayFrom: 25, dayTo: 27, lengthSeconds: 8 }];
    expect((await read())[2].films).toEqual(told);
    expect((await read(stranger))[2].films).toEqual(told);
  });

  it('play the week a grow moved in from both places, in place of the weeks´ own', async () => {
    const moved = onDay(28, -8);
    await db.spaces.create({ id: 'space-cellar', ownerId: OWNER, kind: 'tent', name: 'Cellar' });
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: moved, plantIds: null },
            { id: 'placement-3', spaceId: 'space-cellar', startedAt: moved, endedAt: null, plantIds: null },
          ],
        },
      },
    );
    await db.cameras.create({
      id: 'camera-2',
      ownerId: OWNER,
      kind: 'terpcam_controller',
      deviceId: CONTROLLER,
      spaceId: 'space-cellar',
      name: 'Cam 2',
    });
    const there = { cameraId: 'camera-2', filmedIn: ['space-cellar'] };
    await db.media.create([
      film('film-week', 'week', onDay(25, -8), onDay(32, -8)),
      film('film-week-there', 'week', onDay(25, -8), onDay(32, -8), there),
      part('film-before', onDay(25, -8), onDay(27.9, -8)),
      part('film-after', moved, onDay(32, -8), there),
    ]);

    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-before', 'film-after']);

    // Without the part of the place it left, the week is told by the one that shows more days of the grow.
    await db.media.updateOne({ id: 'film-before' }, { $set: { lengthSeconds: 1 } });
    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-after']);
    const later = onDay(30, -8);
    await db.grows.updateOne({ id: GROW }, { $set: { 'placements.0.endedAt': later, 'placements.1.startedAt': later } });
    await db.media.updateOne({ id: 'film-after' }, { $set: { capturedAt: later } });
    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-week']);

    // Too short there to be watched, the week of a tent the grow had almost left is still no film of it.
    await db.grows.updateOne({ id: GROW }, { $set: { 'placements.0.endedAt': onDay(25, 0), 'placements.1.startedAt': onDay(25, 0) } });
    await db.media.updateOne({ id: 'film-after' }, { $set: { capturedAt: onDay(25, 0) } });
    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-after']);
  });

  it('play a part of less than a day beside the week next to it, which shows nothing of it', async () => {
    // Day 1 is a Sunday here, as the weeks are cut.
    const { startedAt } = (await db.grows.findOne({ id: GROW }))!;
    await db.media.create([
      film('film-week-0', 'week', onDay(-5, -8), onDay(2, -8)),
      part('film-first-day', startedAt, onDay(2, -8), { lengthSeconds: 3 }),
      film('film-week-1', 'week', onDay(2, -8), onDay(9, -8)),
    ]);
    expect((await read())[0].films.map(one => one.mediaId)).toEqual(['film-first-day', 'film-week-1']);

    await db.media.deleteMany({});
    await db.grows.updateOne({ id: GROW }, { $set: { endedAt: onDay(25, 10) } });
    await db.media.create([
      film('film-week-3', 'week', onDay(18, -8), onDay(25, -8)),
      part('film-last-day', onDay(25, -8), onDay(25, 10), { lengthSeconds: 3 }),
      film('film-week-4', 'week', onDay(25, -8), onDay(32, -8)),
    ]);
    expect((await read()).slice(1).map(chapter => chapter.films.map(one => one.mediaId))).toEqual([['film-week-3'], ['film-last-day']]);
  });

  it('leave out the part of another grow in the same place, and keep the week´s own where part of the plants stayed', async () => {
    await db.media.create([film('film-week', 'week', onDay(25, -8), onDay(32, -8)), part('film-of-another', onDay(27, 0), onDay(32, -8))]);
    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-week']);

    const split = onDay(28, -8);
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: split, plantIds: null },
            { id: 'placement-3', spaceId: TENT, startedAt: split, endedAt: null, plantIds: [PLANT] },
          ],
        },
      },
    );
    await db.media.create([part('film-until-then', onDay(25, -8), split), part('film-from-then', split, onDay(32, -8))]);
    expect((await read())[2].films.map(one => one.mediaId)).toEqual(['film-week']);

    // In the week it began, those parts tell all of it, and the days before it stay out.
    const began = onDay(26, 0);
    await db.grows.updateOne(
      { id: GROW },
      { $set: { startedAt: began, 'placements.0.startedAt': began, phases: [phase('phase-veg', 'vegetative', 26)] } },
    );
    await db.media.updateOne({ id: 'film-until-then' }, { $set: { capturedAt: began } });
    await db.media.deleteOne({ id: 'film-of-another' });
    expect((await read())[0].films.map(one => one.mediaId)).toEqual(['film-until-then', 'film-from-then']);
  });

  it('keep the week´s own film beside one of the phase, and one that goes on past the week', async () => {
    const { startedAt } = (await db.grows.findOne({ id: GROW }))!;
    const ofThePhase = film('film-phase', 'phase', startedAt, onDay(2, 0));
    await db.media.create([film('film-week', 'week', onDay(-1, -8), onDay(6, -8)), ofThePhase]);
    expect((await read())[0].films.map(one => one.mediaId)).toEqual(['film-week', 'film-phase']);

    // From before weeks began on Mondays: it reaches days the film from the start does not.
    await db.media.deleteMany({});
    await db.media.create([film('film-old', 'week', onDay(-1, -8), onDay(6, -8)), film('film-of-the-grow', 'week', startedAt, onDay(3, -8))]);
    expect((await read())[0].films.map(one => one.mediaId)).toEqual(['film-old']);
  });

  it('play the film of a phase that was begun before the grow', async () => {
    const { startedAt } = (await db.grows.findOne({ id: GROW }))!;
    const early = onDay(-1, -8);
    await db.grows.updateOne({ id: GROW }, { $push: { phases: { ...phase('phase-early', 'germination', 1), startedAt: early } } });
    await db.grows.updateOne({ id: GROW, 'phases.id': 'phase-seedling' }, { $set: { 'phases.$.startedAt': onDay(3, -8) } });
    await db.media.create([film('film-phase', 'phase', early, onDay(3, -8)), film('film-of-the-grow', 'week', startedAt, onDay(4, -8))]);

    const begun = (await read()).find(chapter => chapter.phaseId === 'phase-early');
    expect(begun?.films.map(one => one.mediaId)).toContain('film-phase');
  });

  it('are none, over no days, through a window that begins only after the grow is told', async () => {
    const early = await report.read(GROW, await grantFor(await linked({ startsAt: onDay(60, -8), endsAt: null })), NOW);

    expect(early).toMatchObject({ dayCount: 0, phases: [] });
  });

  it('leave out a phase that has no day left in a window that begins as the next does', async () => {
    const seen = await read(await linked({ startsAt: onDay(8, -8), endsAt: null }));

    expect(seen.map(chapter => [chapter.phaseId, chapter.dayFrom])).toEqual([
      ['phase-veg', 8],
      ['phase-flower', 23],
    ]);
  });

  it('show no picture and no film through a link that carries no cameras', async () => {
    await db.media.create([still('still-veg', 15), film('film-veg', 'week', onDay(8, 0), onDay(15, 0))]);

    const seen = await read(await linked({ startsAt: null, endsAt: null }, false));

    expect(seen).toHaveLength(3);
    expect(seen.every(chapter => chapter.coverMediaId === null && chapter.films.length === 0)).toBe(true);
  });

  it('are the report´s too, with the same pictures', async () => {
    await db.media.create([still('still-veg', 15), film('film-veg', 'week', onDay(8, 0), onDay(15, 0))]);

    const told = (await report.read(GROW, await grantFor(session(OWNER)), NOW)).phases.find(chapter => chapter.phaseId === 'phase-veg');
    const entered = (await read()).find(chapter => chapter.phaseId === 'phase-veg');

    expect(told?.films).toEqual(entered?.films);
    expect(told?.coverMediaId).toBe('still-veg');
  });
});
