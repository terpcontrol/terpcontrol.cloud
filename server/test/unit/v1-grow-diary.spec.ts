import { jest } from '@jest/globals';
import type { DeviceSeries, GrowDiaryDay, GrowDiaryPage, GrowPicturesPage, Metric, OutputMetric, SeriesPoint } from '@fg2/shared-types/v1';
import { growDayAt, stageWeekOf } from '@fg2/shared-types/v1-schemas';
import { AccessService } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { DataService, DeviceHistory } from '@modules/data/data.service';
import { diaryWeeksOf } from '@modules/v1/diary/grow-calendar';
import { GrowClimateService } from '@modules/v1/diary/grow-climate.service';
import { switchedOnAgain } from '@modules/v1/diary/diary-entries';
import { type DiaryQuery, GrowDiaryService } from '@modules/v1/diary/grow-diary.service';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { anonymous, session, visitor } from './support/callers';
import { accessOn, growsOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';
import { movedOn, standingIn } from './support/placed';

/**
 * A grow's diary, day by day.
 *
 * What is asserted is what nobody can see wrong in the data: which date a
 * line is filed under, which day of the grow a date is, when a day's share
 * inside its targets is a number and when it is nothing, and what a reader
 * from outside is not handed.
 *
 * The world is a Berlin grower's tent in November - an hour ahead of UTC -
 * with a controller, a camera and a grow begun on a Monday at three in the
 * afternoon. "Now" is ten on the Thursday of the week after: the eleventh
 * date of the grow, and by the grow's own twenty-four-hour count still its
 * tenth day.
 */

const OWNER = 'user-owner';
const TENT = 'space-tent';
const SPARE_TENT = 'space-spare';
const CONTROLLER = 'device-controller';
const SPARE_CONTROLLER = 'device-spare';
const CAMERA = 'camera-1';
const GROW = 'grow-autumn';

const ORIGIN = new Date('2026-11-02T14:00:00.000Z');
const NOW = new Date('2026-11-12T09:00:00.000Z');

const STEP_SECONDS = 300;
const HOUR_MS = 3600 * 1000;

/** An instant on the Berlin clock of a November date. */
const berlin = (day: number, clock: string): Date => new Date(`2026-11-${String(day).padStart(2, '0')}T${clock}:00.000+01:00`);

const db = useV1TestDatabase();
let access: AccessService;
let diary: GrowDiaryService;

/** What the store holds: readings by instant and device, null for a window nothing was heard in. */
let measured: (at: Date, deviceId: string) => { temperature: number | null; humidity: number | null };
let readWindows: ({ deviceId: string } & FakeRequest)[];
/** How often the raw samples of the store were read. */
let rawReads: number;

/** The hours of the Berlin clock the lamp is lit between: six in the morning to six in the evening unless a test says otherwise. */
let lamp: { from: number; until: number };

/** From when on the device wrote nothing; null is a device that reports to the end of every read. */
let silentFrom: Date | null;

const lit = (at: number): boolean => {
  const hour = new Date(at + HOUR_MS).getUTCHours();
  return hour >= lamp.from && hour < lamp.until;
};

interface FakeRequest {
  startsAt: Date;
  endsAt: Date;
  metrics: readonly Metric[];
  outputs?: readonly OutputMetric[];
}

/** A sample a minute: what the store's windows are the means of. */
const SAMPLE_MS = 60 * 1000;

/** The instants the device sampled at over a stretch. */
const sampledIn = (startsAt: number, endsAt: number): number[] => {
  const first = Math.ceil(startsAt / SAMPLE_MS) * SAMPLE_MS;
  return Array.from({ length: Math.max(0, Math.ceil((endsAt - first) / SAMPLE_MS)) }, (_, index) => first + index * SAMPLE_MS);
};

const sampleOf = (metric: Metric, at: number, deviceId: string): number | null =>
  metric === 'temperature' ? measured(new Date(at), deviceId).temperature : metric === 'humidity' ? measured(new Date(at), deviceId).humidity : null;

/** The store's windows over a read: aligned to the step, each stamped at its end. */
const windowsIn = (request: FakeRequest): number[] => {
  const step = STEP_SECONDS * 1000;
  const first = Math.floor(request.startsAt.getTime() / step) * step;
  return Array.from({ length: Math.ceil((request.endsAt.getTime() - first) / step) }, (_, index) => first + index * step);
};

const fakeData = {
  history: async (deviceId: string, request: FakeRequest): Promise<DeviceHistory> => {
    readWindows.push({ deviceId, ...request });
    const windows = windowsIn(request);
    const points = (value: (startsAt: number) => number | null): SeriesPoint[] =>
      windows.map(startsAt => ({ measuredAt: new Date(startsAt + STEP_SECONDS * 1000).toISOString(), value: value(startsAt) }));
    const meanOf = (metric: Metric, startsAt: number): number | null => {
      const values = sampledIn(startsAt, startsAt + STEP_SECONDS * 1000).flatMap(at => sampleOf(metric, at, deviceId) ?? []);
      return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
    };

    return {
      series: {
        deviceId,
        startsAt: request.startsAt.toISOString(),
        endsAt: request.endsAt.toISOString(),
        stepSeconds: STEP_SECONDS,
        metrics: request.metrics.map(metric => ({
          metric,
          points: points(startsAt => meanOf(metric, startsAt)),
        })),
        outputs: (request.outputs ?? []).map(output => ({ output, points: points(startsAt => (lit(startsAt) ? 100 : 0)) })),
      } as DeviceSeries,
      // The state the read opens in, then every switching after it.
      outputs: (request.outputs ?? []).map(output => ({
        output,
        switchings: windows.flatMap((startsAt, index) =>
          index === 0 || lit(startsAt) !== lit(windows[index - 1]) ? [{ at: new Date(startsAt).toISOString(), on: lit(startsAt) }] : [],
        ),
      })),
      lastSampleAt: (silentFrom && silentFrom < request.endsAt ? silentFrom : request.endsAt).toISOString(),
    };
  },
  rawSamples: async (deviceId: string, metrics: readonly Metric[], stretches: readonly { startsAt: Date; endsAt: Date }[]) => {
    rawReads += 1;
    return new Map(
      metrics.map(metric => [
        metric,
        stretches.flatMap(stretch =>
          sampledIn(stretch.startsAt.getTime(), stretch.endsAt.getTime()).flatMap(at => {
            const value = sampleOf(metric, at, deviceId);
            return value === null ? [] : [{ measuredAt: new Date(at).toISOString(), value }];
          }),
        ),
      ]),
    );
  },
} as unknown as DataService;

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

const machine = (id: string, key: string, occurredAt: Date, over: Partial<EntryDocument> = {}): EntryDocument =>
  entry({
    id,
    kind: 'system',
    source: 'device',
    authorId: null,
    spaceId: TENT,
    deviceId: CONTROLLER,
    occurredAt,
    message: { key, params: [] },
    values: { kind: 'system' },
    ...over,
  });

const TARGETS = { day: { temperature: 25, humidity: 55 }, night: { temperature: 20, humidity: 56 }, co2: null };

const still = (id: string, capturedAt: Date, lamp: boolean | null = true) => ({
  id,
  kind: 'still' as const,
  mime: 'image/jpeg',
  bytes: 1,
  cameraId: CAMERA,
  capturedAt,
  lit: lamp,
});

const world = async (): Promise<void> => {
  await db.users.create({ id: OWNER, email: 'owner@test.invalid', handle: 'owner', passwordHash: 'x', preferences: { timezone: 'Europe/Berlin' } });
  await db.spaces.create([
    { id: TENT, ownerId: OWNER, kind: 'tent', name: 'Tent', roomId: null },
    { id: SPARE_TENT, ownerId: OWNER, kind: 'tent', name: 'Spare', roomId: null },
  ]);
  await db.devices.create([
    {
      id: CONTROLLER,
      type: 'controller',
      ownerId: OWNER,
      ...standingIn(TENT),
      configuration: { day: { temperature: 25 }, night: { temperature: 20 } },
    },
    {
      id: SPARE_CONTROLLER,
      type: 'controller',
      ownerId: OWNER,
      ...standingIn(SPARE_TENT),
      configuration: { day: { temperature: 25 }, night: { temperature: 20 } },
    },
  ]);
  await db.cameras.create({ id: CAMERA, ownerId: OWNER, kind: 'terpcam_controller', deviceId: CONTROLLER, spaceId: TENT, name: 'Cam' });
  // What the controller aimed at is on record from noon of the fourth date on.
  await db.targetChanges.create({ id: 'change-1', deviceId: CONTROLLER, at: berlin(5, '12:00'), targets: TARGETS, cycle: null });

  await db.grows.create({
    id: GROW,
    ownerId: OWNER,
    name: 'Autumn run',
    type: 'photoperiod',
    phases: [
      {
        id: 'phase-veg',
        stage: 'vegetative',
        preset: null,
        startedAt: ORIGIN,
        source: 'human',
        plantIds: null,
        deviceId: CONTROLLER,
        targets: TARGETS,
        setBy: OWNER,
      },
      {
        id: 'phase-flower',
        stage: 'flowering',
        preset: null,
        startedAt: berlin(10, '09:00'),
        source: 'human',
        plantIds: null,
        deviceId: CONTROLLER,
        targets: TARGETS,
        setBy: OWNER,
      },
    ],
    placements: [{ id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: null, plantIds: null }],
    slug: 'autumn-run',
    startedAt: ORIGIN,
    endedAt: null,
  });

  await db.entries.create([
    entry({
      id: 'watered-this-morning',
      growId: GROW,
      kind: 'water',
      occurredAt: berlin(12, '08:12'),
      values: { kind: 'water', litres: 1.5, readings: [] },
    }),
    entry({ id: 'note-last-night', growId: GROW, occurredAt: berlin(11, '21:40'), text: 'Smells good' }),
    // What a device logs about itself is its own record, not the grow's diary.
    machine('booted', 'message-device-booted', berlin(11, '06:00')),
    machine('firmware', 'message-device-firmware-update', berlin(11, '07:00')),
    // Somebody put the tent into maintenance for fifteen minutes and ended it after four.
    machine('maintenance-on', 'message-maintenance-mode-activated-remote', berlin(11, '10:00'), {
      message: { key: 'message-maintenance-mode-activated-remote', params: ['15'] },
    }),
    machine('maintenance-off', 'message-maintenance-mode-activated-remote', berlin(11, '10:04'), {
      message: { key: 'message-maintenance-mode-activated-remote', params: ['0'] },
    }),
    // And once at the device, where nobody ended it: it was over when its minutes were.
    machine('maintenance-left', 'message-maintenance-mode-activated', berlin(10, '17:00'), {
      message: { key: 'message-maintenance-mode-activated', params: ['30'] },
    }),
    // Maintenance of a tent the grow never stood in.
    machine('maintenance-elsewhere', 'message-maintenance-mode-activated', berlin(11, '08:00'), {
      spaceId: SPARE_TENT,
      deviceId: SPARE_CONTROLLER,
      message: { key: 'message-maintenance-mode-activated', params: ['15'] },
    }),
    // Written to the grow for a moment before the date it began on.
    entry({ id: 'note-too-early', growId: GROW, occurredAt: berlin(1, '18:00'), text: 'Seeds arrived' }),
    entry({
      id: 'plan-step',
      kind: 'plan',
      source: 'plan',
      authorId: null,
      growId: GROW,
      spaceId: TENT,
      occurredAt: berlin(10, '09:00'),
      message: { key: 'message-recipe-advanced', params: ['2'] },
      values: { kind: 'plan', planId: 'plan-1', stepIndex: 1, transition: null },
    }),
    // The plan's line about another grow sharing the tent is that grow's.
    entry({
      id: 'plan-step-of-another',
      kind: 'plan',
      source: 'plan',
      authorId: null,
      growId: 'grow-other',
      spaceId: TENT,
      occurredAt: berlin(10, '09:30'),
      message: { key: 'message-recipe-advanced', params: ['2'] },
      values: { kind: 'plan', planId: 'plan-2', stepIndex: 1, transition: null },
    }),
  ]);

  await db.media.create([
    still('still-11-morning', berlin(11, '09:00')),
    still('still-11-midday', berlin(11, '13:10')),
    still('still-12-early', berlin(12, '08:00')),
    still('still-12-newest-lit', berlin(12, '09:30')),
    still('still-12-dark', berlin(12, '09:50'), false),
    {
      id: 'film-week',
      kind: 'timelapse',
      mime: 'video/mp4',
      bytes: 1,
      cameraId: CAMERA,
      window: 'week',
      capturedAt: berlin(9, '00:00'),
      endsAt: berlin(16, '00:00'),
      lengthSeconds: 20,
      filmedIn: [TENT],
    },
  ]);
};

beforeEach(async () => {
  await db.reset();
  readWindows = [];
  rawReads = 0;
  lamp = { from: 6, until: 18 };
  silentFrom = null;
  measured = at => ({ temperature: lit(at.getTime()) ? 25 : 20, humidity: 55 });
  access = accessOn(db);
  diary = new GrowDiaryService(
    db.entries,
    db.cameras,
    db.media,
    db.users,
    db.targetChanges,
    growsOn(db, access),
    new GrowClimateService(db.devices, db.targetChanges, fakeData),
  );
  await world();
});

const grantFor = async (ctx: AccessContext): Promise<Grant> => {
  const grant = await access.access(ctx, { type: 'grow', id: GROW }, 'view');
  if (!grant) throw new Error('refused');

  return grant;
};

const read = async (ctx: AccessContext = session(OWNER), query: DiaryQuery = {}): Promise<GrowDiaryPage> =>
  diary.page(GROW, await grantFor(ctx), query, NOW);

const picturesOf = async (ctx: AccessContext = session(OWNER), query: DiaryQuery = {}): Promise<GrowPicturesPage> =>
  diary.pictures(GROW, await grantFor(ctx), query, NOW);

const dayOf = (page: GrowDiaryPage, dayNumber: number): GrowDiaryDay => {
  const day = page.items.flatMap(week => week.days).find(one => one.dayNumber === dayNumber);
  if (!day) throw new Error(`no day ${dayNumber}`);

  return day;
};

describe('the days of a diary', () => {
  it('are the dates of the owner´s calendar, numbered from the date the grow began on, newest first', async () => {
    const page = await read();

    expect(page.items.map(week => [week.weekNumber, week.dayFrom, week.dayTo])).toEqual([
      [2, 8, 14],
      [1, 1, 7],
    ]);
    expect(page.items[0].days.map(day => [day.dayNumber, day.date])).toEqual([
      [11, '2026-11-12'],
      [10, '2026-11-11'],
      [9, '2026-11-10'],
      [8, '2026-11-09'],
    ]);
    expect(page.items[1].days.map(day => day.dayNumber)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    // Midnight to midnight in Berlin; the day still running ends now.
    expect(dayOf(page, 10)).toMatchObject({ startsAt: '2026-11-10T23:00:00.000Z', endsAt: '2026-11-11T23:00:00.000Z' });
    expect(dayOf(page, 11)).toMatchObject({ startsAt: '2026-11-11T23:00:00.000Z', endsAt: NOW.toISOString() });
  });

  it('file this morning´s line under today, whatever hour the grow began at', async () => {
    // The grow began at three in the afternoon ten days ago; counted in dates this morning is its eleventh day.
    expect(growDayAt(ORIGIN, NOW, 'Europe/Berlin')).toBe(11);
    // In the first hour after midnight too, on every date after the clocks changed.
    expect(growDayAt(new Date('2026-03-20T15:00:00.000Z'), new Date('2026-03-31T22:30:00.000Z'), 'Europe/Berlin')).toBe(13);

    const page = await read();

    expect(dayOf(page, 11).entries.map(line => line.id)).toEqual(['watered-this-morning']);
    expect(dayOf(page, 10).entries.map(line => line.id)).toEqual(['note-last-night']);
  });

  it('keep what was dated to before the grow began for the end of the last page, without a day', async () => {
    const first = await read(session(OWNER), { limit: 1 });
    expect(first.earlier).toEqual([]);

    const last = await read(session(OWNER), { limit: 1, cursor: first.nextCursor! });
    expect(last.earlier.map(line => line.id)).toEqual(['note-too-early']);
    expect(last.items.flatMap(week => week.days.flatMap(day => day.entries.map(line => line.id)))).not.toContain('note-too-early');
  });

  it('are those of one chapter alone where only its days are asked for, page by page', async () => {
    const page = await read(session(OWNER), { dayFrom: 4, dayTo: 9 });

    // The weeks keep their numbers and are named by the days of them that are the chapter's.
    expect(page.items.map(week => [week.weekNumber, week.dayFrom, week.dayTo, week.days.map(day => day.dayNumber)])).toEqual([
      [2, 8, 9, [9, 8]],
      [1, 4, 7, [7, 6, 5, 4]],
    ]);
    // What came before the grow began belongs to its first days, not to a chapter from day 4.
    expect(page.earlier).toEqual([]);
    expect((await read(session(OWNER), { dayFrom: 1, dayTo: 3 })).earlier.map(line => line.id)).toEqual(['note-too-early']);

    const first = await picturesOf(session(OWNER), { dayFrom: 4, dayTo: 9, limit: 1 });
    const second = await picturesOf(session(OWNER), { dayFrom: 4, dayTo: 9, limit: 1, cursor: first.nextCursor! });
    expect([first, second].flatMap(one => one.items.flatMap(week => week.days.map(day => day.dayNumber)))).toEqual([9, 8, 7, 6, 5, 4]);
    expect(second.nextCursor).toBeNull();

    // A chapter still running has no last day, and one past the grow's end holds nothing.
    expect((await read(session(OWNER), { dayFrom: 10 })).items.flatMap(week => week.days.map(day => day.dayNumber))).toEqual([11, 10]);
    expect((await read(session(OWNER), { dayFrom: 40 })).items).toEqual([]);
  });

  it('name a week after the stage it lay in, and that stage´s own week', async () => {
    const page = await read();

    expect(page.items.map(week => [week.stage, week.stageWeek])).toEqual([
      ['flowering', 1],
      ['vegetative', 1],
    ]);
  });

  /** The week still running is named after today's stage; the days the diary folds of it are named by their own. */
  it('say each day´s stage at its middle and that stage´s week then', async () => {
    const page = await read();

    expect(page.items[0].days.map(day => [day.dayNumber, day.phase?.stage, day.phase?.stageWeek])).toEqual([
      [11, 'flowering', 1],
      [10, 'flowering', 1],
      [9, 'flowering', 1],
      [8, 'vegetative', 2],
    ]);
  });

  /**
   * A stage's week is counted from the stage's own start, as a grower counts:
   * on the thirteenth day of flowering it is in its second week, whichever day
   * of the grow's own week it began on.
   */
  it('count a stage´s week from its own first day: days 1 to 7 are week 1', () => {
    const flowering = berlin(10, '09:00');
    const first = growDayAt(ORIGIN, flowering, 'Europe/Berlin');

    expect([0, 6, 7, 12, 13, 14].map(after => stageWeekOf(ORIGIN, flowering, first + after, 'Europe/Berlin'))).toEqual([1, 1, 2, 2, 2, 3]);
    // A day before the stage began is counted as its first week, never a week 0.
    expect(stageWeekOf(ORIGIN, flowering, first - 3, 'Europe/Berlin')).toBe(1);
  });

  it('come a few weeks at a time', async () => {
    const first = await read(session(OWNER), { limit: 1 });
    expect(first.items.map(week => week.weekNumber)).toEqual([2]);
    expect(first.nextCursor).not.toBeNull();

    const second = await read(session(OWNER), { limit: 1, cursor: first.nextCursor! });
    expect(second.items.map(week => week.weekNumber)).toEqual([1]);
    expect(second.nextCursor).toBeNull();
    // One read of the store per week and controller, and none of a tent the grow never stood in.
    expect(readWindows.map(window => window.deviceId)).toEqual([CONTROLLER, CONTROLLER]);
  });
});

describe('an ended grow', () => {
  /**
   * The harvest that ends a grow is dated to the instant it ended, and the last day ended there: read up to that
   * instant and not through it, the diary left out the line that ended it.
   */
  it('ends its diary with the harvest that ended it', async () => {
    const END = berlin(11, '13:49');
    await db.grows.updateOne({ id: GROW }, { $set: { endedAt: END } });
    await db.entries.create(
      entry({ id: 'harvested', growId: GROW, kind: 'harvest', occurredAt: END, values: { kind: 'harvest', wetWeightG: 45, dryWeightG: 9 } }),
    );

    const page = await read();

    expect(page.items[0].days[0]).toMatchObject({ dayNumber: 10, endsAt: END.toISOString() });
    // The evening's note was written after the end, and is not the grow's.
    expect(dayOf(page, 10).entries.map(line => line.id)).toEqual(['harvested']);
  });
});

describe('the calendar a diary is told in', () => {
  it('counts the date the clocks go back on once, twenty-five hours long', () => {
    // Berlin leaves summer time on 25 October 2026.
    const weeks = diaryWeeksOf(new Date('2026-10-20T13:00:00.000Z'), new Date('2026-10-27T09:00:00.000Z'), 'Europe/Berlin');
    const days = weeks.flatMap(week => week.days);

    expect(days.map(day => day.date)).toEqual([
      '2026-10-20',
      '2026-10-21',
      '2026-10-22',
      '2026-10-23',
      '2026-10-24',
      '2026-10-25',
      '2026-10-26',
      '2026-10-27',
    ]);
    expect(days.map(day => day.dayNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(days[5]).toMatchObject({ startsAt: new Date('2026-10-24T22:00:00.000Z'), endsAt: new Date('2026-10-25T23:00:00.000Z') });
    expect(weeks.map(week => [week.weekNumber, week.days.length])).toEqual([
      [1, 7],
      [2, 1],
    ]);
  });

  it('is the calendar of UTC for an owner who never chose a zone', () => {
    const [week] = diaryWeeksOf(new Date('2026-11-02T23:30:00.000Z'), new Date('2026-11-03T00:30:00.000Z'), null);

    expect(week.days.map(day => day.date)).toEqual(['2026-11-02', '2026-11-03']);
  });
});

describe('what a day says about its climate', () => {
  it('states the means and the share inside what the device aimed at', async () => {
    const day = dayOf(await read(), 10);

    expect(day.climate).toEqual({ temperature: 22.5, humidity: 55, inBandFraction: 1 });
  });

  it('counts a stretch outside the band against the share and names it', async () => {
    measured = at => ({
      temperature: lit(at.getTime()) ? 25 : 20,
      humidity: at >= berlin(10, '20:00') && at < berlin(10, '20:30') ? 70 : 55,
    });

    const day = dayOf(await read(), 9);

    expect(day.climate?.inBandFraction).toBeCloseTo(282 / 288, 3);
    expect(day.events.filter(event => event.kind === 'excursion')).toEqual([
      {
        kind: 'excursion',
        at: berlin(10, '20:00').toISOString(),
        endedAt: berlin(10, '20:30').toISOString(),
        metric: 'humidity',
        above: true,
        extremeValue: 70,
      },
    ]);
  });

  it('dates a stretch outside the band by its samples, not by the windows they were averaged into', async () => {
    // Too warm and too damp from the sample at 17:08 to the one at 17:26. The window from 17:05 averaged too
    // warm, its humidity still inside the band; the one from 17:25 averaged inside both.
    measured = at => {
      const out = at >= berlin(10, '17:08') && at < berlin(10, '17:26');
      return { temperature: out ? 30 : lit(at.getTime()) ? 25 : 20, humidity: out ? 62 : 55 };
    };

    const stretch = { at: berlin(10, '17:08').toISOString(), endedAt: berlin(10, '17:26').toISOString(), above: true };
    expect(dayOf(await read(), 9).events.filter(event => event.kind === 'excursion')).toEqual([
      { kind: 'excursion', ...stretch, metric: 'temperature', extremeValue: 30 },
      { kind: 'excursion', ...stretch, metric: 'humidity', extremeValue: 62 },
    ]);
  });

  /** Back at 09:29:44 already too warm, the card read "09:25 Temperatur 22 Min zu hoch": the edge of the window. */
  it('starts a stretch that a device came back into from a silence at its first sample back', async () => {
    measured = at =>
      at >= berlin(10, '17:00') && at < berlin(10, '17:32')
        ? { temperature: null, humidity: null }
        : { temperature: at >= berlin(10, '17:32') && at < berlin(10, '17:50') ? 30 : lit(at.getTime()) ? 25 : 20, humidity: 55 };

    expect(dayOf(await read(), 9).events.filter(event => event.kind === 'excursion')).toEqual([
      {
        kind: 'excursion',
        at: berlin(10, '17:32').toISOString(),
        endedAt: berlin(10, '17:50').toISOString(),
        metric: 'temperature',
        above: true,
        extremeValue: 30,
      },
    ]);
  });

  /** Two, three and a half and three and a half minutes too warm, six in band between them, read as one run of 22. */
  it('tells runs with minutes in band between them apart, each with its own extreme', async () => {
    const runs: [string, string, number][] = [
      ['17:08', '17:11', 40],
      ['17:18', '17:22', 41],
      ['17:28', '17:32', 42],
    ];
    measured = at => {
      const run = runs.find(([from, until]) => at >= berlin(10, from) && at < berlin(10, until));
      return { temperature: run ? run[2] : lit(at.getTime()) ? 25 : 20, humidity: 55 };
    };

    expect(dayOf(await read(), 9).events.filter(event => event.kind === 'excursion')).toEqual(
      runs.map(([from, until, extremeValue]) => ({
        kind: 'excursion',
        at: berlin(10, from).toISOString(),
        endedAt: berlin(10, until).toISOString(),
        metric: 'temperature',
        above: true,
        extremeValue,
      })),
    );
  });

  /** Each run once walked every sample of the week: a humidity on its band's edge held the server for nine seconds. */
  it('looks at a run´s own samples, not at every sample of the week for each run', async () => {
    // Out of the band for ten minutes of every half hour.
    measured = at => ({ temperature: lit(at.getTime()) ? 25 : 20, humidity: at.getUTCMinutes() % 30 < 10 ? 70 : 55 });
    let held = 0;
    let looked = 0;
    const raw = fakeData.rawSamples.bind(fakeData);
    const counting = jest.spyOn(fakeData, 'rawSamples').mockImplementation(async (...asked) => {
      const samples = await raw(...asked);
      held += samples.get('humidity')?.length ?? 0;
      return new Map(
        [...samples].map(([metric, points]) => [
          metric,
          points.map(({ measuredAt, value }) => ({
            value,
            get measuredAt() {
              looked += 1;
              return measuredAt;
            },
          })),
        ]),
      );
    });

    const runs = (await read()).items.flatMap(week => week.days.flatMap(day => day.events.filter(event => event.kind === 'excursion')));
    counting.mockRestore();

    expect(runs.length).toBeGreaterThan(200);
    expect(held).toBeGreaterThan(5000);
    expect(looked).toBeLessThan(held * 5);
  });

  it('says nothing of a day from before the record of what was aimed at', async () => {
    const page = await read();

    // The record begins at noon of the fourth date: the days before it are stated, not graded.
    expect(dayOf(page, 3).climate).toEqual({ temperature: 22.5, humidity: 55, inBandFraction: null });
    // From noon on is half the day, and that half is judged.
    expect(dayOf(page, 4).climate?.inBandFraction).toBe(1);
  });

  it('does not grade a day by the one good hour that was heard of it', async () => {
    measured = at =>
      at >= berlin(11, '00:00') && at < berlin(12, '00:00') && !(at >= berlin(11, '10:00') && at < berlin(11, '12:00'))
        ? { temperature: null, humidity: null }
        : { temperature: lit(at.getTime()) ? 25 : 20, humidity: 55 };

    expect(dayOf(await read(), 10).climate).toEqual({ temperature: 25, humidity: 55, inBandFraction: null });
  });

  it('is nothing at all where nothing measured', async () => {
    measured = () => ({ temperature: null, humidity: null });

    expect(dayOf(await read(), 10).climate).toBeNull();
  });

  it('keeps a controller for the days it stood in the tent, though it has left since', async () => {
    // Taken out of the tent at the start of the grow's ninth day, and standing nowhere now.
    await db.devices.updateOne(
      { id: CONTROLLER },
      { $set: { spaceId: null, placements: [{ spaceId: TENT, startedAt: new Date(0), endedAt: berlin(10, '00:00') }] } },
    );
    const page = await read();

    expect(dayOf(page, 8).climate).toMatchObject({ temperature: 22.5, humidity: 55 });
    expect(dayOf(page, 9).climate).toBeNull();
    expect(dayOf(page, 10).climate).toBeNull();
  });

  it('says nothing of the days before a controller came from another place', async () => {
    await db.devices.updateOne(
      { id: CONTROLLER },
      {
        $set: {
          placements: [
            { spaceId: 'another-place', startedAt: new Date(0), endedAt: berlin(10, '00:00') },
            { spaceId: TENT, startedAt: berlin(10, '00:00'), endedAt: null },
          ],
        },
      },
    );
    const page = await read();

    expect(dayOf(page, 8).climate).toBeNull();
    expect(dayOf(page, 9).climate).toMatchObject({ temperature: 22.5, humidity: 55 });
  });

  it('takes each place only for the hours the grow stood there', async () => {
    // Moved to the spare tent at 15:04 on its tenth day and back at 15:15; the spare tent was ten degrees all day.
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: berlin(11, '15:04'), plantIds: null },
            { id: 'placement-2', spaceId: SPARE_TENT, startedAt: berlin(11, '15:04'), endedAt: berlin(11, '15:15'), plantIds: null },
            { id: 'placement-3', spaceId: TENT, startedAt: berlin(11, '15:15'), endedAt: null, plantIds: null },
          ],
        },
      },
    );
    measured = (at, deviceId) => ({ temperature: deviceId === SPARE_CONTROLLER ? 10 : lit(at.getTime()) ? 25 : 20, humidity: 55 });
    const page = await read();

    // 141 windows lit at 25 °C and 144 dark at 20 °C in the tent, three of ten in the spare tent.
    expect(dayOf(page, 10).climate).toMatchObject({ temperature: 22.3, humidity: 55 });
    expect(dayOf(page, 9).climate).toMatchObject({ temperature: 22.5, humidity: 55 });
  });

  describe('where one controller replaced another', () => {
    const CAME = berlin(10, '20:07');

    beforeEach(async () => {
      await db.devices.updateOne(
        { id: CONTROLLER },
        { $set: { spaceId: null, placements: [{ spaceId: TENT, startedAt: new Date(0), endedAt: CAME }] } },
      );
      await db.devices.updateOne(
        { id: SPARE_CONTROLLER },
        {
          $set: {
            name: 'Controller B',
            spaceId: TENT,
            placements: [
              { spaceId: SPARE_TENT, startedAt: new Date(0), endedAt: CAME },
              { spaceId: TENT, startedAt: CAME, endedAt: null },
            ],
          },
        },
      );
      await db.targetChanges.create({ id: 'change-spare', deviceId: SPARE_CONTROLLER, at: new Date(0), targets: TARGETS, cycle: null });
    });

    it('says so on the day it happened, with the device that took over - and to nobody from outside', async () => {
      await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });
      const page = await read();
      const changes = (day: GrowDiaryDay) => day.events.filter(event => event.kind === 'device');

      expect(changes(dayOf(page, 9))).toEqual([{ kind: 'device', at: CAME.toISOString(), name: 'Controller B', type: 'controller' }]);
      expect(page.items.flatMap(week => week.days).flatMap(changes)).toHaveLength(1);
      expect((await read(anonymous)).items.flatMap(week => week.days).flatMap(day => day.events)).toEqual([]);
    });

    it('dates a stretch outside the band no earlier than its device came', async () => {
      // Too humid from two minutes before the new controller came: its first window began before it stood here.
      await db.devices.deleteOne({ id: CONTROLLER });
      measured = at => ({ temperature: lit(at.getTime()) ? 25 : 20, humidity: at >= berlin(10, '20:05') && at < berlin(10, '20:35') ? 70 : 55 });

      expect(dayOf(await read(), 9).events.filter(event => event.kind === 'excursion')).toMatchObject([
        { at: CAME.toISOString(), endedAt: berlin(10, '20:35').toISOString(), metric: 'humidity' },
      ]);
    });
  });
});

describe('what the devices did', () => {
  it('is the lamp coming on and going off', async () => {
    const page = await read();

    expect(dayOf(page, 10).events.filter(event => event.kind === 'light')).toEqual([
      { kind: 'light', at: berlin(11, '06:00').toISOString(), on: true, still: false },
      { kind: 'light', at: berlin(11, '18:00').toISOString(), on: false, still: false },
    ]);
    // Today the lamp has come on and not gone off yet: it is still lit.
    expect(dayOf(page, 11).events).toEqual([{ kind: 'light', at: berlin(12, '06:00').toISOString(), on: true, still: true }]);
  });

  it('gives a lit stretch that has not ended no end', async () => {
    // Lit from six in the evening to midnight: a date opens with the lamp going off and closes with it on.
    lamp = { from: 18, until: 24 };

    // The off of the morning is no end of the evening's stretch, and a day that is over says nothing of now.
    expect(dayOf(await read(), 10).events.filter(event => event.kind === 'light')).toEqual([
      { kind: 'light', at: berlin(11, '00:00').toISOString(), on: false, still: false },
      { kind: 'light', at: berlin(11, '18:00').toISOString(), on: true, still: false },
    ]);
  });

  it('says nothing of the lamp for the time after its device fell silent', async () => {
    silentFrom = berlin(12, '07:00');

    // It came on at six. Whether it is lit three hours after the last word of the device, nobody knows.
    expect(dayOf(await read(), 11).events).toEqual([{ kind: 'light', at: berlin(12, '06:00').toISOString(), on: true, still: false }]);
  });

  it('is a lamp coming on at midnight too, on the day a week of the diary begins', async () => {
    lamp = { from: 0, until: 12 };

    // The eighth date opens the second week, and with it a read of the store of its own.
    expect(dayOf(await read(), 8).events).toEqual([
      { kind: 'light', at: berlin(9, '00:00').toISOString(), on: true, still: false },
      { kind: 'light', at: berlin(9, '12:00').toISOString(), on: false, still: false },
    ]);
  });

  it('is the plan´s steps for this grow and the builds its devices took, and nothing else a device logs about itself', async () => {
    const update = (id: string, occurredAt: Date, over: Partial<EntryDocument> = {}) =>
      machine(id, 'message-firmware-update-complete-with-ids', occurredAt, {
        message: { key: 'message-firmware-update-complete-with-ids', params: ['3b7a9d1-old -> 9c1e2f4-new'] },
        ...over,
      });
    await db.entries.create([
      update('updated', berlin(11, '07:05')),
      // The update of a tent the grow never stood in is not its.
      update('updated-elsewhere', berlin(11, '07:05'), { spaceId: SPARE_TENT, deviceId: SPARE_CONTROLLER }),
      // One finished in the middle of a maintenance, which it does not end.
      update('updated-in-maintenance', berlin(11, '10:02')),
    ]);
    const page = await read();
    const machines = page.items.flatMap(week => week.days.flatMap(day => day.entries.filter(line => line.source !== 'human').map(line => line.id)));

    expect(machines).toEqual(['updated-in-maintenance', 'updated', 'plan-step']);
    expect(page.items.flatMap(week => week.days.flatMap(day => day.events.filter(event => event.kind === 'maintenance')))).toContainEqual({
      kind: 'maintenance',
      at: berlin(11, '10:00').toISOString(),
      endedAt: berlin(11, '10:04').toISOString(),
    });
  });

  /**
   * An alarm happens in a place and is every grow's standing there: a second grow started beside this one took the
   * place's "too humid" and its end out of this diary.
   */
  it('is the alarms of the place while the grow stood there, whichever grow a line names or none', async () => {
    const alarm = (id: string, occurredAt: Date, over: Partial<EntryDocument> = {}) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        spaceId: TENT,
        deviceId: CONTROLLER,
        occurredAt,
        values: { kind: 'alarm' },
        ...over,
      });
    await db.entries.create([
      alarm('humid-raised', berlin(11, '12:28'), { growId: 'grow-second', message: { key: 'message-alarm-triggered', params: ['Too humid'] } }),
      alarm('humid-over', berlin(11, '17:07'), { growId: null, message: { key: 'message-alarm-resolved', params: ['Too humid'] } }),
      alarm('humid-elsewhere', berlin(11, '15:00'), { spaceId: SPARE_TENT, deviceId: SPARE_CONTROLLER }),
      alarm('humid-before', berlin(1, '15:00')),
    ]);

    const lines = dayOf(await read(), 10).entries.filter(line => line.kind === 'alarm');

    expect(lines.map(line => line.id)).toEqual(['humid-over', 'humid-raised']);
  });
});

/**
 * "19:44 Gerät offline" in the diary and "Gerät offline · c10 Probecontroller" in Verlauf of one line: a lamp module
 * stood beside the controller that day and was given up since. A line names its device among those of its day.
 */
describe('the devices a day´s lines are named among', () => {
  const LAMP = 'device-lamp';

  beforeEach(async () => {
    // Twenty minutes in the tent on the eleventh, from the spare tent and back.
    await db.devices.create({
      id: LAMP,
      type: 'light',
      ownerId: OWNER,
      spaceId: SPARE_TENT,
      placements: [
        { spaceId: SPARE_TENT, startedAt: new Date(0), endedAt: berlin(11, '10:00') },
        { spaceId: TENT, startedAt: berlin(11, '10:00'), endedAt: berlin(11, '10:20') },
        { spaceId: SPARE_TENT, startedAt: berlin(11, '10:20'), endedAt: null },
      ],
      configuration: null,
    });
  });

  it('are the devices that stood where the grow stood that day, called as the place calls them', async () => {
    const page = await read();

    expect([...(dayOf(page, 10).deviceIds ?? [])].sort()).toEqual([CONTROLLER, LAMP]);
    expect(dayOf(page, 9).deviceIds).toEqual([CONTROLLER]);
    expect(page.devices).toEqual(expect.arrayContaining([{ deviceId: LAMP, name: null, type: 'light' }]));
  });

  it('are not told a reader from outside', async () => {
    await db.shareLinks.create({
      id: 'share-devices',
      token: 'devices-token',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: null, endsAt: null },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });
    const page = await read(visitor('devices-token'));

    expect(dayOf(page, 10).deviceIds).toBeUndefined();
    expect(page.devices).toEqual([]);
  });
});

describe('maintenance', () => {
  const maintenanceOf = (day: GrowDiaryDay) => day.events.filter(event => event.kind === 'maintenance');

  it('is one stretch from when somebody switched it on to when it was switched off', async () => {
    expect(maintenanceOf(dayOf(await read(), 10))).toEqual([
      { kind: 'maintenance', at: berlin(11, '10:00').toISOString(), endedAt: berlin(11, '10:04').toISOString() },
    ]);
  });

  it('is over when its minutes are, where nobody ended it', async () => {
    expect(maintenanceOf(dayOf(await read(), 9))).toEqual([
      { kind: 'maintenance', at: berlin(10, '17:00').toISOString(), endedAt: berlin(10, '17:30').toISOString() },
    ]);
  });

  it('is one stretch for every device of the place that wrote it, and still going while its minutes are', async () => {
    await db.entries.create([
      machine('on-controller', 'message-maintenance-mode-activated-remote', berlin(12, '09:50'), {
        message: { key: 'message-maintenance-mode-activated-remote', params: ['15'] },
      }),
      machine('on-plug', 'message-maintenance-mode-activated-remote', new Date(berlin(12, '09:50').getTime() + 2000), {
        deviceId: 'device-plug',
        message: { key: 'message-maintenance-mode-activated-remote', params: ['15'] },
      }),
    ]);

    expect(maintenanceOf(dayOf(await read(), 11))).toEqual([{ kind: 'maintenance', at: berlin(12, '09:50').toISOString(), endedAt: null }]);
  });
});

/**
 * Regulation switched off and on again wrote a settings line ("workmode: small → off") that no day told: the
 * critic's incident of a tent left to itself had no cause in its diary. It is one stretch, as maintenance is.
 */
describe('regulation switched off', () => {
  const switched = (id: string, at: Date, line: string, over: Partial<EntryDocument> = {}) =>
    machine(id, 'message-device-configuration-updated', at, {
      message: { key: 'message-device-configuration-updated', params: [line, '', 'controller'] },
      ...over,
    });
  const offOf = (day: GrowDiaryDay) => day.events.filter(event => event.kind === 'controlOff');

  it('is one stretch from the save that switched it off to the one that switched it on, and nothing of the other figures', async () => {
    await db.entries.create([
      switched('off', berlin(12, '09:00'), 'day.temperature: 25 → 24\nworkmode: small → off'),
      switched('figures', berlin(12, '09:05'), 'day.temperature: 24 → 23'),
      switched('on', berlin(12, '09:12'), 'workmode: off → small'),
    ]);
    const day = dayOf(await read(), 11);

    expect(offOf(day)).toEqual([{ kind: 'controlOff', at: berlin(12, '09:00').toISOString(), endedAt: berlin(12, '09:12').toISOString() }]);
    // The save's lines are the device's record, not the diary's.
    expect(day.entries.map(line => line.id)).not.toEqual(expect.arrayContaining(['off', 'figures', 'on']));
  });

  it('runs on where nobody switched it on, and is one stretch for two devices of the place switched off together', async () => {
    await db.entries.create([
      switched('off-controller', berlin(12, '09:30'), 'workmode: full → off'),
      switched('off-plug', new Date(berlin(12, '09:30').getTime() + 2000), 'workmode: small → off', { deviceId: 'device-plug' }),
      switched('on-plug', berlin(12, '09:40'), 'workmode: off → small', { deviceId: 'device-plug' }),
    ]);

    expect(offOf(dayOf(await read(), 11))).toEqual([{ kind: 'controlOff', at: berlin(12, '09:30').toISOString(), endedAt: null }]);
  });

  /** Two pages of the diary: off before either of them began, on again on the newer one. */
  it('is told on every day it ran over, whichever page the switching stands on, and is "on" only of the day still running', async () => {
    await db.entries.create([
      switched('off-early', berlin(4, '12:00'), 'workmode: small → off'),
      switched('on-late', berlin(11, '08:00'), 'workmode: off → small'),
      switched('off-today', berlin(12, '08:00'), 'workmode: small → off'),
    ]);
    const newer = await read(session(OWNER), { limit: 1 });
    const older = await read(session(OWNER), { limit: 1, cursor: newer.nextCursor! });
    const whole = (day: number) => [{ kind: 'controlOff', at: berlin(day, '00:00').toISOString(), endedAt: berlin(day + 1, '00:00').toISOString() }];

    expect(offOf(dayOf(older, 3))).toEqual([{ kind: 'controlOff', at: berlin(4, '12:00').toISOString(), endedAt: berlin(5, '00:00').toISOString() }]);
    expect(offOf(dayOf(older, 5))).toEqual(whole(6));
    expect(offOf(dayOf(newer, 9))).toEqual(whole(10));
    expect(offOf(dayOf(newer, 10))).toEqual([
      { kind: 'controlOff', at: berlin(11, '00:00').toISOString(), endedAt: berlin(11, '08:00').toISOString() },
    ]);
    expect(offOf(dayOf(newer, 11))).toEqual([{ kind: 'controlOff', at: berlin(12, '08:00').toISOString(), endedAt: null }]);
  });

  it('is told for the time the grow stood there', async () => {
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: berlin(11, '12:00'), plantIds: null },
            { id: 'placement-2', spaceId: SPARE_TENT, startedAt: berlin(11, '12:00'), endedAt: null, plantIds: null },
          ],
        },
      },
    );
    await db.entries.create([
      switched('off-here', berlin(11, '10:00'), 'workmode: small → off'),
      // Off in the other tent long before the grow came, and on again while it stood there.
      switched('off-there', berlin(3, '10:00'), 'workmode: small → off', { spaceId: SPARE_TENT, deviceId: SPARE_CONTROLLER }),
      switched('on-there', berlin(11, '15:00'), 'workmode: off → small', { spaceId: SPARE_TENT, deviceId: SPARE_CONTROLLER }),
    ]);
    const page = await read();

    expect(offOf(dayOf(page, 9))).toEqual([]);
    expect(offOf(dayOf(page, 10))).toEqual([
      { kind: 'controlOff', at: berlin(11, '10:00').toISOString(), endedAt: berlin(11, '15:00').toISOString() },
    ]);
    expect(offOf(dayOf(page, 11))).toEqual([]);
  });

  /** A phase, a plan step or the device's menu switched it on without a line; the record of its targets says when. */
  it('ends where the device´s record says it regulated again, where no line says so', async () => {
    const cycle = { day: 21600, night: 64800, sunrise: 15, sunset: 15, glides: false };
    await db.targetChanges.create([
      { id: 'cycle-off', deviceId: CONTROLLER, at: berlin(12, '08:00'), targets: TARGETS, cycle: { ...cycle, workmode: 'off' } },
      { id: 'cycle-moved', deviceId: CONTROLLER, at: berlin(12, '08:10'), targets: TARGETS, cycle: { ...cycle, day: 25200, workmode: 'off' } },
      { id: 'cycle-on', deviceId: CONTROLLER, at: berlin(12, '08:20'), targets: TARGETS, cycle: { ...cycle, workmode: 'small' } },
    ]);
    await db.entries.create([
      switched('off-unended', berlin(12, '08:00'), 'workmode: small → off'),
      switched('off-again', berlin(12, '09:00'), 'workmode: small → off'),
    ]);

    expect(offOf(dayOf(await read(), 11))).toEqual([
      { kind: 'controlOff', at: berlin(12, '08:00').toISOString(), endedAt: berlin(12, '08:20').toISOString() },
      { kind: 'controlOff', at: berlin(12, '09:00').toISOString(), endedAt: null },
    ]);
  });

  it('is not told to a reader whose time ends before it was switched on again', async () => {
    const cycle = { day: 21600, night: 64800, sunrise: 15, sunset: 15, glides: false };
    await db.targetChanges.create({
      id: 'cycle-on',
      deviceId: CONTROLLER,
      at: berlin(12, '08:20'),
      targets: TARGETS,
      cycle: { ...cycle, workmode: 'small' },
    });
    await db.entries.create(switched('off-unended', berlin(12, '08:00'), 'workmode: small → off'));
    const lines = await db.entries.find({ id: 'off-unended' }).lean();
    const until = async (endsAt: Date | null) => [...(await switchedOnAgain(db.targetChanges, lines, { startsAt: null, endsAt })).values()];

    expect(await until(null)).toEqual([berlin(12, '08:20')]);
    expect(await until(berlin(12, '08:20'))).toEqual([berlin(12, '08:20')]);
    expect(await until(berlin(12, '08:10'))).toEqual([]);
  });
});

describe('the pictures of a diary', () => {
  it('are the still nearest midday, and today the newest one taken in the light', async () => {
    const page = await read();

    expect(dayOf(page, 10).still).toEqual({ mediaId: 'still-11-midday', cameraId: CAMERA, capturedAt: berlin(11, '13:10').toISOString() });
    expect(dayOf(page, 11).still?.mediaId).toBe('still-12-newest-lit');
    expect(dayOf(page, 9).still).toBeNull();
  });

  it('stay in the diary of the place a camera has left since, and what it took elsewhere is none of its days', async () => {
    await db.cameras.updateOne({ id: CAMERA }, { $set: movedOn(TENT, berlin(12, '00:00'), 'somewhere-else') });
    const page = await read();

    expect(dayOf(page, 10).still?.mediaId).toBe('still-11-midday');
    expect(dayOf(page, 11).still).toBeNull();
    expect(page.items[0].film?.mediaId).toBe('film-week');

    await db.cameras.updateOne({ id: CAMERA }, { $set: movedOn('somewhere-else', berlin(12, '00:00'), TENT) });
    await db.media.updateOne({ id: 'film-week' }, { $set: { filmedIn: ['somewhere-else'] } });
    const since = await read();

    expect([dayOf(since, 10).still, dayOf(since, 11).still?.mediaId, since.items[0].film]).toEqual([null, 'still-12-newest-lit', null]);
  });

  it('show a day the camera never saw lit by a dark picture once it is over, and the day still running by none yet', async () => {
    await db.media.deleteMany({ kind: 'still' });
    await db.media.create([still('still-10-dark', berlin(10, '13:00'), false), still('still-12-dark', berlin(12, '09:50'), false)]);

    const page = await read();

    expect(dayOf(page, 9).still?.mediaId).toBe('still-10-dark');
    // Today's lamp may yet come on: a black frame says less than no picture.
    expect(dayOf(page, 11).still).toBeNull();
  });

  it('name the week film by the days it covers', async () => {
    const page = await read();

    expect(page.items[0].film).toEqual({ mediaId: 'film-week', dayFrom: 8, dayTo: 11, lengthSeconds: 20 });
    expect(page.items[1].film).toBeNull();
  });

  it('give a film cut across two weeks to the one most of it lies in, named by its days there', async () => {
    // Thursday to Thursday: three dates of the first week and four of the second.
    await db.media.updateOne({ id: 'film-week' }, { $set: { capturedAt: berlin(6, '00:00'), endsAt: berlin(13, '00:00') } });
    const page = await read();

    expect(page.items[0].film).toEqual({ mediaId: 'film-week', dayFrom: 8, dayTo: 11, lengthSeconds: 20 });
    expect(page.items[1].film).toBeNull();
  });

  it('tell a week the grow moved in by the film that shows more of it, however long the other plays', async () => {
    const moved = berlin(10, '00:00');
    const [stay] = (await db.grows.findOne({ id: GROW }).lean())!.placements;
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { ...stay, endedAt: moved },
            { ...stay, id: 'placement-spare', spaceId: SPARE_TENT, startedAt: moved },
          ],
        },
      },
    );
    await db.cameras.create({ id: 'camera-2', ownerId: OWNER, kind: 'rtsp', spaceId: SPARE_TENT, name: 'Cam 2' });
    const own = (await db.media.findOne({ id: 'film-week' }, { _id: 0 }).lean())!;
    await db.media.create([
      // Made again after pictures of it were deleted, which cuts it more closely.
      { ...own, id: 'film-before', endsAt: moved, spanEndsAt: moved, lengthSeconds: 60 },
      {
        ...own,
        id: 'film-after',
        cameraId: 'camera-2',
        filmedIn: [SPARE_TENT],
        capturedAt: moved,
        endsAt: NOW,
        spanEndsAt: own.endsAt,
        lengthSeconds: 10,
      },
    ]);

    expect((await read()).items[0].film).toEqual({ mediaId: 'film-after', dayFrom: 9, dayTo: 11, lengthSeconds: 10 });
  });

  it('offer no film that is over before it has begun', async () => {
    await db.media.updateOne({ id: 'film-week' }, { $set: { lengthSeconds: 1 } });

    expect((await read()).items.map(week => week.film)).toEqual([null, null]);
  });
});

describe('the pictures of a page', () => {
  /** A photo somebody took, a line without one, and a picture of the camera somebody kept in the diary. */
  const pictured = () =>
    db.entries.create([
      entry({ id: 'photo-of-day-10', growId: GROW, occurredAt: berlin(11, '09:00'), text: 'Topped', mediaIds: ['photo-1'] }),
      entry({ id: 'plain-note', growId: GROW, occurredAt: berlin(11, '10:00'), text: 'Watered' }),
      entry({ id: 'kept-camera-shot', growId: GROW, cameraId: CAMERA, occurredAt: berlin(11, '11:00'), mediaIds: ['camera-shot'] }),
    ]);

  /** What the diary's own page says of the same pictures. */
  const picturesIn = (page: GrowDiaryPage): GrowPicturesPage => ({
    nextCursor: page.nextCursor,
    items: page.items.map(({ weekNumber, dayFrom, dayTo, stage, preset, stageWeek, film, days }) => ({
      weekNumber,
      dayFrom,
      dayTo,
      stage,
      preset,
      stageWeek,
      film,
      days: days.map(({ date, dayNumber, still, entries }) => ({
        date,
        dayNumber,
        still,
        entries: entries.filter(line => line.mediaIds.length > 0),
      })),
    })),
  });

  it('are the weeks, stills, films and picture lines of the diary, without a read of the store', async () => {
    await pictured();
    const page = await read();
    readWindows = [];
    rawReads = 0;

    const pictures = await picturesOf();

    expect(readWindows).toEqual([]);
    expect(rawReads).toBe(0);
    expect(pictures).toEqual(picturesIn(page));
    const day10 = pictures.items.flatMap(week => week.days).find(day => day.dayNumber === 10)!;
    expect(day10.entries.map(line => line.id)).toEqual(['kept-camera-shot', 'photo-of-day-10']);
  });

  it('come as many weeks at a time as the diary', async () => {
    const first = await picturesOf(session(OWNER), { limit: 1 });
    expect(first.items.map(week => week.weekNumber)).toEqual([2]);

    const next = await picturesOf(session(OWNER), { limit: 1, cursor: first.nextCursor! });
    expect(next.items.map(week => week.weekNumber)).toEqual([1]);
    expect(next.nextCursor).toBeNull();
  });

  it('show a link without cameras what its diary shows, and no picture of the camera´s own', async () => {
    await pictured();
    await db.shareLinks.create({
      id: 'share-1',
      token: 'two-days',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: berlin(10, '00:00'), endsAt: berlin(11, '13:00') },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });

    const pictures = await picturesOf(visitor('two-days'));
    const days = pictures.items.flatMap(week => week.days);

    expect(pictures).toEqual(picturesIn(await read(visitor('two-days'))));
    expect(days.map(day => day.dayNumber)).toEqual([10, 9]);
    expect(days.map(day => day.still)).toEqual([null, null]);
    expect(pictures.items.map(week => week.film)).toEqual([null]);
    // Nor which camera took what somebody kept of it.
    expect(JSON.stringify(pictures)).not.toMatch(/camera-1|still-|film-/);
  });
});

describe('a reader from outside', () => {
  beforeEach(async () => {
    await db.shareLinks.create({
      id: 'share-1',
      token: 'two-days',
      kind: 'view',
      subject: { type: 'grow', id: GROW },
      range: { startsAt: berlin(10, '00:00'), endsAt: berlin(11, '13:00') },
      includeCameras: false,
      createdBy: OWNER,
      expiresAt: null,
      revokedAt: null,
    });
  });

  it('is answered the days of the window, and each only as far as the window reaches', async () => {
    const page = await read(visitor('two-days'));

    expect(page.items.flatMap(week => week.days.map(day => day.dayNumber))).toEqual([10, 9]);
    expect(dayOf(page, 10).endsAt).toBe(berlin(11, '13:00').toISOString());
  });

  /** What a tent's devices and rules wrote into the grow's own diary inside the link's window, beside a note somebody wrote. */
  const aBusyDay = () =>
    db.entries.create([
      entry({ id: 'note-in-window', growId: GROW, occurredAt: berlin(11, '09:00'), text: 'Topped' }),
      entry({
        id: 'alarm-in-window',
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        growId: GROW,
        spaceId: TENT,
        alertId: 'alert-1',
        severity: 'warning',
        occurredAt: berlin(11, '10:00'),
        message: { key: 'message-alarm-triggered', params: ['Too humid (humidity), value=71, upper threshold=65, lower threshold=n/a'] },
        values: { kind: 'alarm' },
      }),
    ]);

  it('is answered what people wrote and nothing a device or an alarm did, through a link onto the grow', async () => {
    await aBusyDay();

    const page = await read(visitor('two-days'));

    expect(page.items.flatMap(week => week.days.flatMap(day => day.entries.map(line => line.id)))).toEqual(['note-in-window']);
    expect(JSON.stringify(page)).not.toMatch(/alarm|alert-1|Too humid/);
    // Whoever keeps the place reads both.
    expect(dayOf(await read(), 10).entries.map(line => line.id)).toEqual(['note-last-night', 'alarm-in-window', 'note-in-window']);
  });

  it('is answered the same on the grow´s public page', async () => {
    await aBusyDay();
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });

    const page = await read(anonymous);

    expect(dayOf(page, 10).entries.map(line => line.id)).toEqual(['note-last-night', 'note-in-window']);
    expect(page.items.flatMap(week => week.days.flatMap(day => day.events))).toEqual([]);
    expect(JSON.stringify(page)).not.toMatch(/alarm|alert-1|Too humid|plan-step|maintenance/);
  });

  it('is told neither what the machines wrote nor that a camera exists', async () => {
    const page = await read(visitor('two-days'));
    const days = page.items.flatMap(week => week.days);

    expect(days.flatMap(day => day.entries.map(line => line.id))).toEqual([]);
    // Nor what the devices did, nor how well they kept to their targets: only how the day was.
    expect(days.map(day => day.events)).toEqual([[], []]);
    expect(days.map(day => day.climate?.inBandFraction)).toEqual([null, null]);
    expect(days[1].climate?.temperature).not.toBeNull();
    expect(page.earlier).toEqual([]);
    expect(days.map(day => day.still)).toEqual([null, null]);
    expect(page.items.map(week => week.film)).toEqual([null]);
    expect(page.people).toEqual([]);
  });

  it('is read the means of its days and nothing more, and told the same ones as the owner', async () => {
    // Out of the band every half hour: what the owner's page reads the raw samples of.
    measured = at => ({ temperature: lit(at.getTime()) ? 25 : 20, humidity: at.getUTCMinutes() % 30 < 10 ? 70 : 55 });
    await db.grows.updateOne({ id: GROW }, { $set: { visibility: 'public' } });
    const meansOf = (page: GrowDiaryPage) =>
      page.items.flatMap(week => week.days.map(day => [day.dayNumber, day.climate?.temperature, day.climate?.humidity]));
    const owners = meansOf(await read());
    expect(rawReads).toBeGreaterThan(0);
    readWindows = [];
    rawReads = 0;

    const page = await read(anonymous);

    expect(meansOf(page)).toEqual(owners);
    expect(rawReads).toBe(0);
    expect(readWindows.map(({ metrics, outputs }) => ({ metrics, outputs }))).toEqual(
      page.items.map(() => ({ metrics: ['temperature', 'humidity'], outputs: [] })),
    );
  });
});
