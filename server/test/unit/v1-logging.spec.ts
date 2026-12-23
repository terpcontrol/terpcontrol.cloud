import type { GrowthStage, PlanStep } from '@fg2/shared-types/v1';
import { MAINTENANCE_VISIT_SECONDS, dosesFor } from '@fg2/shared-types/v1-schemas';
import { EntryWriterService, UNDO_WINDOW_SECONDS } from '@common/v1/entry-writer.service';
import { NamesService } from '@common/v1/names.service';
import { ProblemException } from '@common/v1/problem';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { MailService } from '@modules/mail/mail.service';
import { PhaseWriterService } from '@modules/v1/phase/phase-writer.service';
import { StageAlarms } from '@modules/v1/phase/stage-alarms.port';
import { EntryWritesService } from '@modules/v1/diary/entry-writes.service';
import { MaintenancePort } from '@modules/v1/diary/maintenance.port';
import { TaskCompletionsService } from '@modules/v1/diary/task-completions.service';
import { planTaskId } from '@modules/v1/diary/task-ids';
import { PlanProgressService } from '@modules/v1/plan/plan-progress.service';
import { PlanService } from '@modules/v1/plan/plan.service';
import { demo, session, visitor } from './support/callers';
import { accessOn, growsOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';

/**
 * Writing the diary.
 *
 * The world is the one the access spec uses - a tent in a room, a grow standing
 * in it with a feeding scheme, a controller, a member who may log and one who
 * may manage - plus a stranger with a tent of their own, so that "may write
 * here" and "may write anywhere" are two different questions.
 *
 * What is asserted is who may write against what, the window an author has to
 * take a line back, that a backdated line lands where it belongs, and the one
 * kind with arithmetic in it.
 */

const OWNER = 'user-owner';
const MANAGER = 'user-manager';
const LOGGER = 'user-logger';
const STRANGER = 'user-stranger';

const ROOM = 'room-1';
const SPACE = 'space-1';
const GROW = 'grow-1';
const PLANT = 'plant-1';
const DEVICE = 'device-1';

const ELSEWHERE = 'space-elsewhere';
const OTHER_GROW = 'grow-elsewhere';

const LINK = 'token-grow';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Day 1 of the grow. Chosen so that "now" falls in its week 5, which is what the feed sheet was drawn on. */
const STARTED_AT = new Date(Date.now() - 34 * DAY_MS);
const IN_WEEK_THREE = new Date(STARTED_AT.getTime() + 15 * DAY_MS);

/** Biobizz as the client ships it, cut to what week 3 and week 5 need. */
const GRID = [
  { week: 3, stage: 'vegetative' as const, amounts: [{ productKey: 'bio_grow', name: 'Bio·Grow', value: 2, unit: 'ml/l' }] },
  {
    week: 5,
    stage: 'flowering' as const,
    amounts: [
      { productKey: 'bio_bloom', name: 'Bio·Bloom', value: 2, unit: 'ml/l' },
      { productKey: 'top_max', name: 'Top·Max', value: 1, unit: 'ml/l' },
      { productKey: 'bio_grow', name: 'Bio·Grow', value: null, unit: 'ml/l' },
    ],
  },
];

const db = useV1TestDatabase();
let entries: EntryWritesService;
let completions: TaskCompletionsService;
let plans: PlanService;
let quietened: { deviceId: string; forSeconds: number }[];

const problem = async (act: Promise<unknown>): Promise<{ status: number; code: string }> => {
  try {
    await act;
  } catch (error) {
    if (error instanceof ProblemException) return { status: error.problem.status, code: error.problem.code };
    throw error;
  }

  throw new Error('That was allowed, and should not have been.');
};

const phase = (id: string, stage: GrowthStage, day: number, plantIds: string[] | null = null) => ({
  id,
  stage,
  startedAt: new Date(STARTED_AT.getTime() + (day - 1) * DAY_MS),
  source: 'human' as const,
  plantIds,
  deviceId: DEVICE,
  setBy: OWNER,
});

const seed = async (): Promise<void> => {
  await db.spaces.create([
    { id: ROOM, ownerId: OWNER, kind: 'room', name: 'The room', roomId: null },
    { id: SPACE, ownerId: OWNER, kind: 'tent', name: 'The tent', roomId: ROOM },
    { id: ELSEWHERE, ownerId: STRANGER, kind: 'tent', name: 'Somebody else’s tent', roomId: null },
  ]);

  await db.grows.create([
    {
      id: GROW,
      ownerId: OWNER,
      name: 'Spring run',
      type: 'photoperiod',
      slug: 'spring-run',
      startedAt: STARTED_AT,
      phases: [phase('phase-1', 'vegetative', 1), phase('phase-2', 'flowering', 22)],
      placements: [{ id: 'placement-1', spaceId: SPACE, startedAt: STARTED_AT, endedAt: null, plantIds: null }],
      scheme: {
        origin: { type: 'asset', assetId: 'biobizz', version: '2026-01' },
        strength: 1,
        waterEc: null,
        plantType: 'soil',
        flipWeek: 4,
        edited: false,
        grid: GRID,
      },
    },
    {
      id: OTHER_GROW,
      ownerId: STRANGER,
      name: 'Not yours',
      type: 'photoperiod',
      slug: 'not-yours',
      startedAt: STARTED_AT,
      placements: [{ id: 'placement-2', spaceId: ELSEWHERE, startedAt: STARTED_AT, endedAt: null, plantIds: null }],
    },
  ]);

  await db.plants.create({ id: PLANT, growId: GROW, strain: 'Amnesia', label: 'Amnesia 1' });
  await db.devices.create({ id: DEVICE, type: 'controller', ownerId: OWNER, spaceId: SPACE });

  await db.memberships.create([
    { id: 'membership-manager', spaceId: ROOM, userId: MANAGER, role: 'can_manage' },
    { id: 'membership-logger', spaceId: SPACE, userId: LOGGER, role: 'can_log' },
  ]);

  await db.shareLinks.create({
    id: 'link-1',
    token: LINK,
    kind: 'view',
    subject: { type: 'grow', id: GROW },
    includeCameras: true,
    createdBy: OWNER,
  });

  await db.users.create({ id: OWNER, email: 'owner@example.invalid', passwordHash: 'x', handle: 'owner' });
};

beforeEach(async () => {
  await db.reset();
  quietened = [];

  const access = accessOn(db);
  const maintenance: MaintenancePort = {
    startMaintenance: async (deviceId, forSeconds) => void quietened.push({ deviceId, forSeconds }),
  };

  entries = new EntryWritesService(
    db.entries,
    db.grows,
    db.plants,
    db.devices,
    db.reminders,
    db.users,
    access,
    new EntryWriterService(db.entries),
    maintenance,
    db.spaces,
    growsOn(db, access),
  );

  const alarms: StageAlarms = {
    applyStage: async () => undefined,
    followClimate: async () => undefined,
    dropStage: async () => undefined,
    leaveClimate: async () => undefined,
    leaveSpell: async () => undefined,
    climateHere: async () => null,
    stageOf: async () => null,
  };
  const mail = { send: async () => undefined } as unknown as MailService;
  const phases = new PhaseWriterService(db.grows, new EntryWriterService(db.entries), db.entries, db.devices, db.spaces, db.memberships, alarms);
  plans = new PlanService(
    db.plans,
    db.devices,
    new PlanProgressService(
      db.plans,
      db.devices,
      db.users,
      new EntryWriterService(db.entries),
      phases,
      mail,
      null,
      new NamesService(db.spaces, db.devices, db.cameras, db.users),
    ),
  );

  completions = new TaskCompletionsService(db.reminders, db.entries, access, entries, plans);

  await seed();
});

describe('who may write a line, and against what', () => {
  const aNote = { kind: 'note' as const, growId: GROW, values: { kind: 'note' as const }, text: 'Topped the two in front.' };

  it('lets the owner write', async () => {
    expect((await entries.create(session(OWNER), aNote)).authorId).toBe(OWNER);
  });

  it('lets a member who may log write', async () => {
    expect((await entries.create(session(LOGGER), aNote)).authorId).toBe(LOGGER);
  });

  it('lets a member who may manage write', async () => {
    expect((await entries.create(session(MANAGER), aNote)).authorId).toBe(MANAGER);
  });

  it('tells a stranger the grow is not there', async () => {
    expect(await problem(entries.create(session(STRANGER), aNote))).toEqual({ status: 404, code: 'grow_not_found' });
    expect(await db.entries.countDocuments()).toBe(0);
  });

  it('refuses a demo session, which is a tour and not an account', async () => {
    expect((await problem(entries.create(demo(), aNote))).status).toBe(403);
  });

  it('never lets a share link write, however much of the grow it may read', async () => {
    expect((await problem(entries.create(visitor(LINK), aNote))).status).toBe(401);
    expect(await db.entries.countDocuments()).toBe(0);
  });

  /**
   * The one that a primary subject would have let through: every reference is
   * decided about, so naming a tent you may log in beside a grow you may not
   * does not buy you the grow.
   */
  it('decides about every reference on the line, not about one of them', async () => {
    const acrossTwo = { ...aNote, growId: OTHER_GROW, spaceId: SPACE };

    expect(await problem(entries.create(session(OWNER), acrossTwo))).toEqual({ status: 404, code: 'grow_not_found' });
    expect(await problem(entries.create(session(STRANGER), { ...aNote, growId: OTHER_GROW, spaceId: SPACE }))).toEqual({
      status: 404,
      code: 'space_not_found',
    });
  });

  it('refuses a line that is about nothing at all', async () => {
    expect(await problem(entries.create(session(OWNER), { kind: 'note', values: { kind: 'note' } }))).toEqual({
      status: 400,
      code: 'entry_about_nothing',
    });
  });

  /**
   * A place that has ended is on no screen, so a line somebody writes about it
   * is refused - written new or moved there. The grow that stood in it is
   * still written to, a line already on the place stays correctable, and what
   * a machine records goes through the writer and is not asked.
   */
  it('takes no line about a place that has ended, from a person', async () => {
    const onThePlace = { kind: 'note' as const, spaceId: SPACE, values: { kind: 'note' as const }, text: 'Wiped the walls.' };
    const kept = await entries.create(session(OWNER), onThePlace);
    const onTheGrow = await entries.create(session(OWNER), aNote);
    await db.spaces.updateOne({ id: SPACE }, { $set: { archivedAt: new Date() } });
    const ended = { status: 409, code: 'space_archived' };

    expect(await problem(entries.create(session(OWNER), onThePlace))).toEqual(ended);
    expect(await problem(entries.update(session(OWNER), onTheGrow.id, { spaceId: SPACE }))).toEqual(ended);
    expect(await db.entries.countDocuments()).toBe(2);

    expect((await entries.update(session(OWNER), kept.id, { text: 'Wiped the walls and the floor.' })).text).toBe('Wiped the walls and the floor.');
    expect((await entries.create(session(OWNER), aNote)).growId).toBe(GROW);
    const logged = await new EntryWriterService(db.entries).write({
      source: 'device',
      authorId: null,
      spaceId: SPACE,
      deviceId: DEVICE,
      values: { kind: 'system' },
    });
    expect(logged.spaceId).toBe(SPACE);
  });

  it('writes against named plants, and finds their grow from them', async () => {
    const entry = await entries.create(session(LOGGER), { kind: 'training', plantIds: [PLANT], values: { kind: 'training' } });

    expect(entry.plantIds).toEqual([PLANT]);
    expect(entry.growId).toBe(GROW);
  });
});

describe('the undo window', () => {
  const later = (seconds: number) => new Date(Date.now() + seconds * 1000);

  const written = () => entries.create(session(LOGGER), { kind: 'water', growId: GROW, values: { kind: 'water', litres: 2 } });

  it('gives the author an instant to take it back by', async () => {
    const entry = await written();

    expect(Date.parse(entry.undoUntil!) - Date.parse(entry.createdAt)).toBe(UNDO_WINDOW_SECONDS * 1000);
  });

  it('lets the author take their own line back inside it', async () => {
    const entry = await written();
    await entries.remove(session(LOGGER), entry.id);

    expect(await db.entries.countDocuments()).toBe(0);
  });

  it('is the author´s alone: nobody else undoes it for them', async () => {
    const entry = await written();

    // The owner and the manager may still remove it - they manage the tent - but
    // a stranger is told there is no such line.
    expect(await problem(entries.remove(session(STRANGER), entry.id))).toEqual({ status: 404, code: 'entry_not_found' });
  });

  it('closes, after which removing a line takes managing the place it was written in', async () => {
    const entry = await written();
    const afterwards = later(UNDO_WINDOW_SECONDS + 1);

    expect(await problem(entries.remove(session(LOGGER), entry.id, afterwards))).toEqual({ status: 403, code: 'insufficient_access' });

    await entries.remove(session(MANAGER), entry.id, afterwards);
    expect(await db.entries.countDocuments()).toBe(0);
  });

  it('leaves editing one´s own line open, and somebody else´s to a manager', async () => {
    const entry = await written();

    expect((await entries.update(session(LOGGER), entry.id, { text: 'Two litres, not three.' })).text).toBe('Two litres, not three.');
    expect((await entries.update(session(MANAGER), entry.id, { text: 'Corrected.' })).text).toBe('Corrected.');
    expect((await problem(entries.update(session(STRANGER), entry.id, { text: 'Mine now.' }))).status).toBe(404);
  });

  it('takes back the phase or the move together with the line that announced it, for whoever may', async () => {
    const at = new Date(Date.now() - DAY_MS);
    const line = (values: EntryDocument['values'], id: string): EntryDocument =>
      ({ id, kind: values.kind, source: 'human', authorId: LOGGER, growId: GROW, occurredAt: at, values }) as EntryDocument;
    await db.grows.updateOne(
      { id: GROW },
      {
        $push: {
          phases: { id: 'phase-2', stage: 'flowering', startedAt: at, source: 'human', plantIds: null, deviceId: null, setBy: OWNER },
          placements: { id: 'placement-moved', spaceId: null, startedAt: at, endedAt: null, plantIds: null },
        },
      },
    );
    await db.grows.updateOne({ id: GROW }, { $set: { 'placements.0.endedAt': at } });
    await db.entries.insertMany([
      line({ kind: 'phase', phaseId: 'phase-2', stage: 'flowering', preset: null }, 'line-phase'),
      line({ kind: 'move', placementId: 'placement-moved', spaceId: null, to: null }, 'line-move'),
      // Of a phase that is gone already, only the line is left to take back.
      line({ kind: 'phase', phaseId: 'phase-gone', stage: 'drying', preset: null }, 'line-gone'),
    ]);

    await db.entries.updateMany({}, { $set: { undoUntil: later(60) } });
    expect(await problem(entries.remove(session(LOGGER), 'line-phase'))).toEqual({ status: 403, code: 'insufficient_access' });

    for (const id of ['line-phase', 'line-move', 'line-gone']) await entries.remove(session(OWNER), id, later(120));

    const grow = await db.grows.findOne({ id: GROW }).lean();
    expect(grow?.phases.map(phase => phase.id)).toEqual(['phase-1']);
    expect(grow?.placements).toMatchObject([{ id: 'placement-1', endedAt: null }]);
    expect(await db.entries.countDocuments()).toBe(0);
  });

  it('keeps an entry the kind it is', async () => {
    const entry = await written();

    expect((await problem(entries.update(session(LOGGER), entry.id, { values: { kind: 'note' } }))).code).toBe('kind_mismatch');
  });
});

describe('when a line says it happened', () => {
  it('records the moment it happened and the moment it was written down, separately', async () => {
    const occurredAt = new Date(Date.now() - 3 * DAY_MS);
    const entry = await entries.create(session(OWNER), {
      kind: 'note',
      growId: GROW,
      occurredAt: occurredAt.toISOString(),
      values: { kind: 'note' },
    });

    expect(entry.occurredAt).toBe(occurredAt.toISOString());
    expect(Date.parse(entry.createdAt)).toBeGreaterThan(occurredAt.getTime());
  });

  it('lands a backdated line where it belongs on the timeline, not at the top', async () => {
    const older = await entries.create(session(OWNER), {
      kind: 'note',
      growId: GROW,
      occurredAt: new Date(Date.now() - 5 * DAY_MS).toISOString(),
      values: { kind: 'note' },
    });
    const newer = await entries.create(session(OWNER), { kind: 'note', growId: GROW, values: { kind: 'note' } });

    const byTime = await db.entries.find({ growId: GROW }).sort({ occurredAt: -1 }).lean();
    expect(byTime.map(row => row.id)).toEqual([newer.id, older.id]);
  });

  it('refuses a line dated in the future, which is a mistyped year and not a diary', async () => {
    const tomorrow = new Date(Date.now() + DAY_MS).toISOString();

    expect(await problem(entries.create(session(OWNER), { kind: 'note', growId: GROW, occurredAt: tomorrow, values: { kind: 'note' } }))).toEqual({
      status: 400,
      code: 'occurred_in_the_future',
    });
  });

  it('records a line stamped by a clock a little ahead as now: a read that ends at now holds it at once', async () => {
    const ahead = new Date(Date.now() + 2_000).toISOString();

    const entry = await entries.create(session(OWNER), { kind: 'note', growId: GROW, occurredAt: ahead, values: { kind: 'note' } });

    expect(Date.parse(entry.occurredAt)).toBeLessThanOrEqual(Date.now());
  });
});

describe('a harvest dated anew or taken back', () => {
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS);
  const [first, last] = [at(6), at(2)];

  /** Two plants cut one after the other; the second was the last, so the grow ended with it and its reminders rest since. */
  beforeEach(async () => {
    await db.plants.updateOne({ id: PLANT }, { $set: { status: 'harvested', harvest: { harvestedAt: first, wetWeightG: null, dryWeightG: null } } });
    await db.plants.create({
      id: 'plant-last',
      growId: GROW,
      strain: 'Amnesia',
      label: 'Amnesia 2',
      status: 'harvested',
      harvest: { harvestedAt: last, wetWeightG: null, dryWeightG: null },
    });
    await db.grows.updateOne({ id: GROW }, { $set: { endedAt: last } });
    await db.reminders.create({
      id: 'reminder-rests',
      subject: { type: 'grow', id: GROW },
      kind: 'water',
      label: 'Water',
      everyDays: 2,
      createdBy: OWNER,
      restingSince: last,
    });
    const values = { kind: 'harvest' as const, wetWeightG: null, dryWeightG: null };
    await db.entries.create([
      { id: 'cut-first', kind: 'harvest', source: 'human', authorId: OWNER, growId: GROW, plantIds: [PLANT], occurredAt: first, values },
      { id: 'cut-last', kind: 'harvest', source: 'human', authorId: OWNER, growId: GROW, plantIds: ['plant-last'], occurredAt: last, values },
    ]);
  });

  const cutOn = async (id: string) => (await db.plants.findOne({ id }).lean())?.harvest?.harvestedAt;

  it('takes its plants along, and the end of the grow it ended with the reminders that rest since', async () => {
    const earlier = at(4);
    await entries.update(session(OWNER), 'cut-last', { occurredAt: earlier.toISOString() });

    expect(await cutOn('plant-last')).toEqual(earlier);
    expect(await cutOn(PLANT)).toEqual(first);
    expect((await db.grows.findOne({ id: GROW }).lean())?.endedAt).toEqual(earlier);
    expect((await db.reminders.findOne({ id: 'reminder-rests' }).lean())?.restingSince).toEqual(earlier);
  });

  it('ends the grow with the harvest that is the last one now', async () => {
    await entries.update(session(OWNER), 'cut-last', { occurredAt: at(8).toISOString() });

    expect((await db.grows.findOne({ id: GROW }).lean())?.endedAt).toEqual(first);
  });

  it('leaves the end alone where another harvest was the last', async () => {
    const earlier = at(7);
    await entries.update(session(OWNER), 'cut-first', { occurredAt: earlier.toISOString() });

    expect(await cutOn(PLANT)).toEqual(earlier);
    expect((await db.grows.findOne({ id: GROW }).lean())?.endedAt).toEqual(last);
  });

  it('takes managing the grow, whose plants and end it moves', async () => {
    await db.entries.updateOne({ id: 'cut-last' }, { $set: { authorId: LOGGER } });

    expect(await problem(entries.update(session(LOGGER), 'cut-last', { occurredAt: at(4).toISOString() }))).toEqual({
      status: 403,
      code: 'insufficient_access',
    });
    expect((await db.entries.findOne({ id: 'cut-last' }).lean())?.occurredAt).toEqual(last);
    expect((await db.grows.findOne({ id: GROW }).lean())?.endedAt).toEqual(last);
    // What it says of the harvest is still its author's to correct.
    expect((await entries.update(session(LOGGER), 'cut-last', { text: 'Dense.' })).text).toBe('Dense.');
  });

  it('stands its plants up again with the line taken back, and leaves a grow it did not end where it is', async () => {
    await entries.remove(session(OWNER), 'cut-first');

    expect(await db.plants.findOne({ id: PLANT }).lean()).toMatchObject({ status: 'active', harvest: null });
    expect(await cutOn('plant-last')).toEqual(last);
    expect((await db.grows.findOne({ id: GROW }).lean())?.endedAt).toEqual(last);
    expect(await db.entries.exists({ id: 'cut-first' })).toBeNull();
  });

  it('runs the grow on, and its reminders with it, once the line of the harvest that ended it is taken back', async () => {
    await entries.remove(session(OWNER), 'cut-last');

    expect(await db.plants.findOne({ id: 'plant-last' }).lean()).toMatchObject({ status: 'active', harvest: null });
    expect(await cutOn(PLANT)).toEqual(first);
    expect((await db.grows.findOne({ id: GROW }).lean())?.endedAt).toBeNull();
    expect((await db.reminders.findOne({ id: 'reminder-rests' }).lean())?.restingSince ?? null).toBeNull();
  });

  it('is taken back by nobody who may only write in the diary', async () => {
    await db.entries.updateOne({ id: 'cut-last' }, { $set: { authorId: LOGGER, undoUntil: new Date(Date.now() + 60_000) } });

    expect(await problem(entries.remove(session(LOGGER), 'cut-last'))).toEqual({ status: 403, code: 'insufficient_access' });
    expect(await cutOn('plant-last')).toEqual(last);
    expect(await db.entries.exists({ id: 'cut-last' })).not.toBeNull();
  });

  it('is refused from before the grow began, and leaves the line as it was', async () => {
    const before = new Date(STARTED_AT.getTime() - 60_000).toISOString();

    expect(await problem(entries.update(session(OWNER), 'cut-last', { occurredAt: before }))).toEqual({ status: 422, code: 'before_the_grow_began' });
    expect((await db.entries.findOne({ id: 'cut-last' }).lean())?.occurredAt).toEqual(last);
  });
});

describe('a feed, which is the one with arithmetic in it', () => {
  it('reads the doses off the grow´s grid at the week it is now', async () => {
    const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 4 } });

    expect(entry.values).toEqual({
      kind: 'feed',
      litres: 4,
      schemeWeek: 5,
      doses: [
        { productKey: 'bio_bloom', name: 'Bio·Bloom', amount: 8, unit: 'ml' },
        { productKey: 'top_max', name: 'Top·Max', amount: 4, unit: 'ml' },
      ],
      readings: [],
    });
  });

  it('resolves a backdated feed at the week it happened in', async () => {
    const entry = await entries.create(session(OWNER), {
      kind: 'feed',
      growId: GROW,
      occurredAt: IN_WEEK_THREE.toISOString(),
      values: { kind: 'feed', litres: 3 },
    });

    expect(entry.values).toMatchObject({ schemeWeek: 3, doses: [{ productKey: 'bio_grow', amount: 6, unit: 'ml' }] });
  });

  /** The grid flips in week 4; the grow is in its fifth week and has not. */
  it('holds the last week before the flip while the grow does not flower', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { phases: [phase('phase-1', 'vegetative', 1)] } });
    const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 3 } });

    expect(entry.values).toMatchObject({ schemeWeek: 3, doses: [{ productKey: 'bio_grow', amount: 6, unit: 'ml' }] });
  });

  it('leaves a feed as it was written when the flip is entered afterwards for a day before it', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { phases: [phase('phase-1', 'vegetative', 1)] } });
    const before = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 3 } });
    await db.grows.updateOne({ id: GROW }, { $push: { phases: phase('phase-2', 'flowering', 22) } });
    const after = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 3 } });

    expect((await db.entries.findOne({ id: before.id }).lean())!.values).toEqual(before.values);
    expect(after.values).toMatchObject({ schemeWeek: 5 });
  });

  it('goes by the plants a feed names, and in a split grow by those it is headed by', async () => {
    await db.plants.create([
      { id: 'plant-2', growId: GROW, strain: 'Gelato', label: 'Gelato 1' },
      { id: 'plant-3', growId: GROW, strain: 'Gelato', label: 'Gelato 2' },
    ]);
    await db.grows.updateOne(
      { id: GROW },
      { $set: { phases: [phase('phase-1', 'vegetative', 1), phase('phase-2', 'flowering', 22, ['plant-2', 'plant-3'])] } },
    );
    const weekFor = async (plantIds: string[]) => {
      const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, plantIds, values: { kind: 'feed', litres: 3 } });
      return entry.values.kind === 'feed' && entry.values.schemeWeek;
    };

    expect(await weekFor([PLANT])).toBe(3);
    expect(await weekFor(['plant-2'])).toBe(5);
    expect(await weekFor([])).toBe(5);
  });

  /** Two of three flipped on day 22; the grow stays in flower when the third is gone, however it went. */
  it.each([
    ['taken out of the grow', () => db.plants.deleteOne({ id: PLANT })],
    ['cut', () => db.plants.updateOne({ id: PLANT }, { $set: { status: 'harvested' } })],
    [
      'moved away',
      () =>
        db.grows.updateOne(
          { id: GROW },
          { $push: { placements: { id: 'placement-3', spaceId: null, startedAt: new Date(), endedAt: null, plantIds: [PLANT] } } },
        ),
    ],
  ])('goes on feeding a split grow in flower once the plant left in veg is %s', async (_, leaves) => {
    await db.plants.create([
      { id: 'plant-2', growId: GROW, strain: 'Gelato', label: 'Gelato 1' },
      { id: 'plant-3', growId: GROW, strain: 'Gelato', label: 'Gelato 2' },
    ]);
    await db.grows.updateOne(
      { id: GROW },
      { $set: { phases: [phase('phase-1', 'vegetative', 1), phase('phase-2', 'flowering', 22, ['plant-2', 'plant-3'])] } },
    );
    await leaves();
    const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 3 } });

    expect(entry.values).toMatchObject({ schemeWeek: 5 });
  });

  it('writes the week and the doses the sheet showed where it says them', async () => {
    const doses = [{ productKey: 'bio_grow', name: 'Bio·Grow', amount: 8, unit: 'ml' }];
    const entry = await entries.create(session(OWNER), {
      kind: 'feed',
      growId: GROW,
      values: { kind: 'feed', litres: 4, schemeWeek: 3, doses },
    });

    expect(entry.values).toMatchObject({ schemeWeek: 3, doses });
  });

  it('stores what was actually given when the doses were edited', async () => {
    const given = [{ productKey: 'bio_bloom', name: 'Bio·Bloom', amount: 6, unit: 'ml' }];
    const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 4, doses: given } });

    expect(entry.values).toMatchObject({ doses: given, schemeWeek: 5 });
  });

  /** The whole point of storing them resolved: the line reads the same afterwards. */
  it('leaves a line alone when the scheme it came from is edited later', async () => {
    const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 4 } });
    await db.grows.updateOne({ id: GROW }, { $set: { 'scheme.grid': [] } });

    expect((await db.entries.findOne({ id: entry.id }).lean())!.values).toEqual(entry.values);
  });

  it('doses nothing for a grow that feeds without a scheme', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { scheme: null } });
    const entry = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed', litres: 4 } });

    expect(entry.values).toMatchObject({ litres: 4, schemeWeek: null, doses: [] });
  });

  it('gives a person two decimals rather than seventeen', () => {
    const week = { week: 1, stage: null, amounts: [{ productKey: 'x', name: 'X', value: 0.1, unit: 'ml/l' }] };

    expect(dosesFor(week, 3)).toEqual([{ productKey: 'x', name: 'X', amount: 0.3, unit: 'ml' }]);
  });
});

describe('a quarter of an hour in the tent', () => {
  it('writes the line and quietens every device standing there', async () => {
    await db.devices.create({ id: 'device-2', type: 'plug', ownerId: OWNER, spaceId: SPACE });

    const entry = await entries.create(session(LOGGER), { kind: 'visit', growId: GROW, values: { kind: 'visit' } });

    expect(entry.kind).toBe('visit');
    expect(quietened).toEqual([
      { deviceId: DEVICE, forSeconds: MAINTENANCE_VISIT_SECONDS },
      { deviceId: 'device-2', forSeconds: MAINTENANCE_VISIT_SECONDS },
    ]);
  });

  it('follows the grow to the tent it stands in now, without being told which', async () => {
    const entry = await entries.create(session(OWNER), { kind: 'visit', growId: GROW, values: { kind: 'visit' } });

    expect(entry.spaceId).toBeNull();
    expect(quietened.map(one => one.deviceId)).toEqual([DEVICE]);
  });

  it('quietens nothing for a visit to a grow that stands nowhere', async () => {
    await db.grows.updateOne({ id: GROW }, { $set: { placements: [] } });
    await entries.create(session(OWNER), { kind: 'visit', growId: GROW, values: { kind: 'visit' } });

    expect(quietened).toEqual([]);
  });
});

describe('ticking a task off', () => {
  const aReminder = (over: Record<string, unknown> = {}) =>
    db.reminders.create({
      id: 'reminder-1',
      subject: { type: 'grow', id: GROW },
      kind: 'feed',
      label: 'Feed the tent',
      everyDays: 3,
      onceAt: null,
      assigneeId: null,
      defaults: { kind: 'feed', litres: 4 },
      createdBy: OWNER,
      ...over,
    });

  it('writes the entry the task implies, with the task´s defaults, and links the two', async () => {
    await aReminder();
    const entry = await completions.complete(session(LOGGER), 'reminder-1:2026-09-18', {});

    expect(entry).toMatchObject({ kind: 'feed', growId: GROW, taskId: 'reminder-1:2026-09-18', authorId: LOGGER });
    expect(entry.values).toMatchObject({ litres: 4, schemeWeek: 5 });
  });

  it('takes the caller´s own values over the task´s where they gave any', async () => {
    await aReminder();
    const entry = await completions.complete(session(OWNER), 'reminder-1', { values: { kind: 'feed', litres: 10 } });

    expect(entry.values).toMatchObject({ litres: 10 });
  });

  it('says what a chore was, because a chore has nothing else to record', async () => {
    await aReminder({ kind: 'chore', label: 'Clean the filter', defaults: null });
    const entry = await completions.complete(session(OWNER), 'reminder-1', {});

    expect(entry).toMatchObject({ kind: 'note', text: 'Clean the filter' });
  });

  it('is refused to a stranger, who is told there is no such task', async () => {
    await aReminder();

    expect(await problem(completions.complete(session(STRANGER), 'reminder-1', {}))).toEqual({ status: 404, code: 'grow_not_found' });
  });

  it('is nothing at all when no reminder derives it', async () => {
    expect(await problem(completions.complete(session(OWNER), 'reminder-nobody-has', {}))).toEqual({ status: 404, code: 'task_not_found' });
  });

  it('is done once, however often the card was tapped', async () => {
    await aReminder();
    await completions.complete(session(OWNER), 'reminder-1', {});

    expect(await problem(completions.complete(session(OWNER), 'reminder-1', {}))).toEqual({ status: 409, code: 'task_done_already' });
    expect(await db.entries.countDocuments({ taskId: 'reminder-1' })).toBe(1);
  });

  it('is due again once the line that ticked it off has been taken back', async () => {
    await aReminder();
    const entry = await completions.complete(session(OWNER), 'reminder-1', {});
    await entries.remove(session(OWNER), entry.id);

    await expect(completions.complete(session(OWNER), 'reminder-1', {})).resolves.toMatchObject({ taskId: 'reminder-1' });
  });

  /**
   * Watering through the Log button is watering: the task of that kind due on
   * the grow is closed by the line, the rhythm counts on from it, and taking
   * the line back opens the task again. What is days away is left alone.
   */
  it('is closed by a watering or a feed written by hand, when one is due', async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    await aReminder({ kind: 'water', label: 'Water', createdAt: new Date(now - 3 * day - 60_000), defaults: null });
    await db.reminders.create({
      id: 'reminder-far',
      subject: { type: 'space', id: SPACE },
      kind: 'feed',
      label: 'Feed',
      everyDays: 7,
      onceAt: null,
      assigneeId: null,
      createdBy: OWNER,
      createdAt: new Date(now),
    });

    const watered = await entries.create(session(OWNER), { kind: 'water', growId: GROW, values: { kind: 'water', litres: 2 } });
    expect(watered.taskId).toMatch(/^reminder-1:\d+$/);

    const fed = await entries.create(session(OWNER), { kind: 'feed', growId: GROW, values: { kind: 'feed' } });
    expect(fed.taskId).toBeNull();

    const note = await entries.create(session(OWNER), { kind: 'note', growId: GROW, values: { kind: 'note' }, text: 'Watered' });
    expect(note.taskId).toBeNull();

    // Watered again a minute later: the next one is three days off.
    const again = await entries.create(session(OWNER), { kind: 'water', growId: GROW, values: { kind: 'water' } });
    expect(again.taskId).toBeNull();

    await entries.remove(session(OWNER), again.id);
    await entries.remove(session(OWNER), watered.id);
    const back = await entries.create(session(OWNER), { kind: 'water', growId: GROW, values: { kind: 'water' } });
    expect(back.taskId).toBe(watered.taskId);
  });

  /** Naming a task on a line of one's own ticks it off, so it asks what ticking it off asks. */
  it('is not closed by a line of somebody who may not tick it off, written or corrected', async () => {
    await aReminder({ kind: 'water', label: 'Water', defaults: null });
    const line = { kind: 'water' as const, growId: OTHER_GROW, values: { kind: 'water' as const } };

    expect(await problem(entries.create(session(STRANGER), { ...line, taskId: 'reminder-1:1' }))).toEqual({ status: 404, code: 'grow_not_found' });
    expect(await problem(entries.create(session(STRANGER), { ...line, taskId: planTaskId(DEVICE, 0, null) }))).toEqual({
      status: 404,
      code: 'device_not_found',
    });

    const own = await entries.create(session(STRANGER), line);
    expect(await problem(entries.update(session(STRANGER), own.id, { taskId: 'reminder-1:1' }))).toEqual({ status: 404, code: 'grow_not_found' });
    expect(await db.entries.countDocuments({ taskId: { $ne: null } })).toBe(0);
  });

  it('leaves a corrected line without the task where another line closed it already', async () => {
    await aReminder({ kind: 'water', label: 'Water', defaults: null, createdAt: new Date() });
    const water = { kind: 'water' as const, growId: GROW, values: { kind: 'water' as const } };
    await entries.create(session(OWNER), { ...water, taskId: 'reminder-1:1' });
    const second = await entries.create(session(OWNER), water);

    expect(await entries.update(session(OWNER), second.id, { taskId: 'reminder-1:1', text: 'Twice today' })).toMatchObject({
      taskId: null,
      text: 'Twice today',
    });
    expect(await db.entries.findOne({ id: second.id }).lean()).toMatchObject({ taskId: null, text: 'Twice today' });
  });

  it('is not closed by a line about something else, nor by one naming a task nobody derives', async () => {
    await db.grows.create({ id: 'grow-second', ownerId: OWNER, name: 'Second', type: 'photoperiod', slug: 'second', startedAt: STARTED_AT });
    await aReminder({ kind: 'water', label: 'Water', defaults: null });
    const water = { kind: 'water' as const, values: { kind: 'water' as const } };

    expect((await entries.create(session(OWNER), { ...water, growId: 'grow-second', taskId: 'reminder-1:1' })).taskId).toBeNull();
    expect((await entries.create(session(OWNER), { ...water, growId: GROW, taskId: 'anything-at-all' })).taskId).toBeNull();
  });

  it.each([SPACE, ROOM])('is closed by a line on the grow standing in the place or room it is about (%s)', async about => {
    await aReminder({ kind: 'water', label: 'Water', defaults: null, subject: { type: 'space', id: about } });

    const line = { kind: 'water' as const, growId: GROW, taskId: 'reminder-1:1', values: { kind: 'water' as const } };
    expect((await entries.create(session(OWNER), line)).taskId).toBe('reminder-1:1');
  });

  it('is a plan step´s only for somebody who may manage the device', async () => {
    const line = { kind: 'note' as const, growId: GROW, taskId: planTaskId(DEVICE, 0, null), values: { kind: 'note' as const }, text: 'Done' };

    expect((await problem(entries.create(session(LOGGER), line))).status).toBe(403);
    expect((await entries.create(session(MANAGER), line)).taskId).toBe(line.taskId);
  });

  it('stays on a line whose reminder is gone, which can still be corrected', async () => {
    await aReminder({ kind: 'water', label: 'Water', defaults: null });
    const line = await entries.create(session(OWNER), { kind: 'water', growId: GROW, taskId: 'reminder-1:1', values: { kind: 'water' } });
    await db.reminders.deleteMany({});

    expect(await entries.update(session(OWNER), line.id, { taskId: 'reminder-1:1', text: 'Evening' })).toMatchObject({ taskId: 'reminder-1:1' });
  });

  it('is not closed, nor a device quietened, by a line on a grow in a place its keeper has left', async () => {
    await db.grows.updateOne({ id: OTHER_GROW }, { $set: { 'placements.0.spaceId': SPACE, 'placements.0.seenUntil': new Date() } });
    await aReminder({ subject: { type: 'space', id: SPACE }, kind: 'water', defaults: null, createdAt: new Date(Date.now() - 4 * 24 * 3600 * 1000) });

    const watered = await entries.create(session(STRANGER), { kind: 'water', growId: OTHER_GROW, values: { kind: 'water' } });
    await entries.create(session(STRANGER), { kind: 'visit', growId: OTHER_GROW, values: { kind: 'visit' } });

    expect(watered.taskId).toBeNull();
    expect(quietened).toEqual([]);
  });

  /** A task's "Eintragen" names the task its line closes; ticked by somebody else meanwhile, the watering still stands. */
  it('closes the task a line names, and writes the line though the task was closed meanwhile', async () => {
    await aReminder({ kind: 'water', label: 'Water', defaults: null });

    const named = await entries.create(session(OWNER), { kind: 'water', growId: GROW, taskId: 'reminder-1:1', values: { kind: 'water', litres: 2 } });
    expect(named.taskId).toBe('reminder-1:1');

    const late = await entries.create(session(LOGGER), { kind: 'water', growId: GROW, taskId: 'reminder-1:1', values: { kind: 'water', litres: 1 } });
    expect(late).toMatchObject({ taskId: null, values: { litres: 1 } });
  });

  it('tells a stranger there is no such task before it tells them what is due there', async () => {
    await aReminder();
    await completions.complete(session(OWNER), 'reminder-1', {});

    expect(await problem(completions.complete(session(STRANGER), 'reminder-1', {}))).toEqual({ status: 404, code: 'grow_not_found' });
  });
});

describe('ticking a plan step off', () => {
  const step = (partial: Partial<PlanStep> & Pick<PlanStep, 'id' | 'name'>): PlanStep => ({
    stage: null,
    preset: null,
    duration: { value: 1, unit: 'days' },
    settings: {},
    lightHours: null,
    waitForConfirmation: false,
    confirmationMessage: null,
    germinationChoices: null,
    ...partial,
  });

  const aWaitingPlan = () =>
    db.plans.create({
      id: 'plan-1',
      deviceId: DEVICE,
      templateId: null,
      name: 'The plan',
      steps: [step({ id: 'a', name: 'Soak', waitForConfirmation: true }), step({ id: 'b', name: 'Veg' })],
      loop: false,
      notify: { mode: 'off', email: null, writeEntries: true },
      // Started two days ago, so the one-day step has run out and is waiting.
      state: { status: 'running', activeStepIndex: 0, stepStartedAt: new Date(Date.now() - 2 * DAY_MS), pausedElapsedMs: 0 },
    });

  it('confirms the step and writes the line that says who did', async () => {
    await aWaitingPlan();
    const entry = await completions.complete(session(MANAGER), planTaskId(DEVICE, 0, null), {});

    expect(entry).toMatchObject({ kind: 'note', deviceId: DEVICE, taskId: planTaskId(DEVICE, 0, null), text: 'Soak' });
    expect((await plans.forDevice(DEVICE))!.state.activeStepIndex).toBe(1);
  });

  /**
   * The one task that is not a line somebody writes. Ticking it ends the step,
   * starts the next one and leaves that step's targets for the controller, which
   * is what `POST /devices/{id}/plan/transitions` is guarded by - so the same
   * act asked for through a card is held to the same need, and somebody who may
   * write in the diary is not somebody who may move the plan.
   */
  it('is a transition in the shape of a task, so a member who may only log is refused and the plan stays put', async () => {
    await aWaitingPlan();

    expect(await problem(completions.complete(session(LOGGER), planTaskId(DEVICE, 0, null), {}))).toEqual({
      status: 403,
      code: 'insufficient_access',
    });

    expect((await plans.forDevice(DEVICE))!.state.activeStepIndex).toBe(0);
    expect(await db.entries.countDocuments({ taskId: planTaskId(DEVICE, 0, null) })).toBe(0);
  });

  it('leaves the plan on its step when the line would be refused', async () => {
    await aWaitingPlan();

    for (const body of [
      { values: { kind: 'nonsense' } },
      { occurredAt: new Date(Date.now() + 48 * 3600 * 1000).toISOString() },
      { plantIds: ['no-such-plant'] },
    ]) {
      expect((await problem(completions.complete(session(OWNER), planTaskId(DEVICE, 0, null), body))).status).toBeGreaterThanOrEqual(400);
      expect((await plans.forDevice(DEVICE))!.state.activeStepIndex).toBe(0);
    }
    expect(await db.entries.countDocuments()).toBe(0);
  });

  it('moves nobody else´s plan on, and is refused before it would have', async () => {
    await aWaitingPlan();

    expect(await problem(completions.complete(session(STRANGER), planTaskId(DEVICE, 0, null), {}))).toEqual({
      status: 404,
      code: 'device_not_found',
    });
    expect((await plans.forDevice(DEVICE))!.state.activeStepIndex).toBe(0);
  });

  it('says so rather than leaving a line behind when the plan has moved on already', async () => {
    await aWaitingPlan();

    expect(await problem(completions.complete(session(OWNER), planTaskId(DEVICE, 1, null), {}))).toEqual({ status: 409, code: 'task_moved_on' });
    expect(await db.entries.countDocuments()).toBe(0);
  });
});
