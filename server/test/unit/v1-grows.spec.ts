import { ExecutionContext } from '@nestjs/common';
import type { EntryKind, EntrySource, GrowUpdate, MediaKind } from '@fg2/shared-types/v1';
import { stageSpansOf } from '@fg2/shared-types/v1-schemas';
import { growthStage } from '@fg2/shared-types/v1-schemas/common.js';
import { Reflector } from '@nestjs/core';
import { AccessGuard } from '@common/v1/access.guard';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext } from '@common/v1/access.types';
import { ProblemException } from '@common/v1/problem';
import { GrowDocument, PhaseDocument, PlacementDocument } from '@database/schemas/v1/grows.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { AppliedPreset, ClimatePresets } from '@modules/v1/grow/climate-presets.port';
import { NOTHING_HIDDEN, growUpTo, serialiseGrow, stagesReachedOf, summaryOf } from '@modules/v1/grow/grow-serialiser';
import { GrowsController } from '@modules/v1/grow/grows.controller';
import { GrowsService } from '@modules/v1/grow/grows.service';
import { PlantsController } from '@modules/v1/grow/plants.controller';
import { admin, demo, session } from './support/callers';
import { accessOn, growsOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';

/**
 * Grows: what the model implies and who is allowed to say it.
 *
 * Two halves, because two things can go wrong. The day counter, the phase a
 * plant stands in and where it stands are worked out in one serialiser that
 * every screen reads through, so they are checked as arithmetic against fixed
 * dates rather than through a route. Who may do what is checked through the real
 * guard on the real handler: a route that forgot to say what it needs would
 * still answer, and that is a hole rather than a wrong number.
 */

const OWNER = 'user-owner';
const MANAGER = 'user-manager';
const MEMBER = 'user-member';
const STRANGER = 'user-stranger';

const ROOM = 'room-1';
const TENT = 'space-tent';
const FRIDGE = 'space-fridge';
const GROW = 'grow-1';
const DEVICE = 'device-1';

const STAGES = growthStage.options;

const STARTED_AT = new Date('2026-05-01T08:00:00.000Z');
const TEN_DAYS_LATER = new Date('2026-05-11T09:00:00.000Z');

const db = useV1TestDatabase();
let access: AccessService;
let grows: GrowsService;
let applied: { spaceId: string; stage: string; preset: string | null }[];

/** Stands in for the space slice, which owns the preset table and writes it to the controllers of a space. */
const presets: ClimatePresets = {
  applyToSpace: async (spaceId, stage, preset): Promise<AppliedPreset[]> => {
    applied.push({ spaceId, stage, preset });
    return [{ deviceId: DEVICE, targets: { day: { temperature: 26, humidity: 65 }, night: { temperature: 22, humidity: 70 }, co2: null } }];
  },
};

const build = (presetsPort: ClimatePresets | null): GrowsService => {
  access = accessOn(db);
  return growsOn(db, access, { presets: presetsPort });
};

/** One tent inside a room, a fridge beside it, a controller in the tent, and the four kinds of caller. */
const world = async (): Promise<void> => {
  await db.spaces.create([
    { id: ROOM, ownerId: OWNER, kind: 'room', name: 'The room', roomId: null },
    { id: TENT, ownerId: OWNER, kind: 'tent', name: 'Tent 1', roomId: ROOM },
    { id: FRIDGE, ownerId: OWNER, kind: 'fridge', name: 'The fridge', roomId: ROOM },
  ]);

  await db.devices.create({
    id: DEVICE,
    type: 'controller',
    ownerId: OWNER,
    spaceId: TENT,
    configuration: { day: { temperature: 24 }, night: { temperature: 20 } },
  });

  await db.memberships.create([
    { id: 'membership-manager', spaceId: ROOM, userId: MANAGER, role: 'can_manage' },
    { id: 'membership-member', spaceId: TENT, userId: MEMBER, role: 'can_log' },
  ]);

  await db.users.create([
    { id: OWNER, email: 'owner@test.invalid', handle: 'owner', passwordHash: 'x' },
    { id: MANAGER, email: 'manager@test.invalid', handle: 'manager', passwordHash: 'x' },
  ]);
};

const plantsOfGrow = (growId = GROW): Promise<PlantDocument[]> => grows.plantsOf(growId);

beforeEach(async () => {
  await db.reset();
  applied = [];
  grows = build(presets);
  await world();
});

// ---------------------------------------------------------------------------
// What the two lists mean
// ---------------------------------------------------------------------------

const phase = (over: Partial<PhaseDocument>): PhaseDocument => ({
  id: 'phase',
  stage: 'vegetative',
  preset: null,
  startedAt: STARTED_AT,
  source: 'human',
  plantIds: null,
  deviceId: null,
  targets: null,
  setBy: OWNER,
  ...over,
});

const placement = (over: Partial<PlacementDocument>): PlacementDocument => ({
  id: 'placement',
  spaceId: TENT,
  startedAt: STARTED_AT,
  endedAt: null,
  plantIds: null,
  ...over,
});

const grown = (over: Partial<GrowDocument>): GrowDocument =>
  ({
    id: GROW,
    ownerId: OWNER,
    name: 'Spring run',
    type: 'photoperiod',
    phases: [],
    placements: [],
    endedAt: null,
    startedAt: STARTED_AT,
    ...over,
  }) as GrowDocument;

const planted = (...ids: string[]): PlantDocument[] => ids.map(id => ({ id }) as PlantDocument);

describe('what a grow´s phases and placements mean', () => {
  it('counts day 1 on the day the first phase started', () => {
    const summary = summaryOf(grown({ phases: [phase({})] }), planted('a'), NOTHING_HIDDEN, null, STARTED_AT);

    expect(summary.dayNumber).toBe(1);
    expect(summary.weekNumber).toBe(1);
    expect(summary.phaseDay).toBe(1);
  });

  it('names the stages a grow started in veg went through, and not the two it never had', () => {
    const flip = new Date('2026-05-06T08:00:00.000Z');
    const grow = grown({
      phases: [
        phase({ id: 'veg' }),
        phase({ id: 'flower', stage: 'flowering', startedAt: flip }),
        phase({ id: 'split', stage: 'drying', startedAt: flip, plantIds: ['a'] }),
      ],
    });

    expect(stagesReachedOf(grow, 'flowering', TEN_DAYS_LATER)).toEqual(['vegetative', 'flowering']);
  });

  it('counts the days that have passed, and the week with them', () => {
    const summary = summaryOf(grown({ phases: [phase({})] }), planted('a'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.dayNumber).toBe(11);
    expect(summary.weekNumber).toBe(2);
  });

  /**
   * A grow written down on one day and put into a stage days later has lived
   * since the first of them: the week cards, the diary's day stamps and the
   * report count from there, and the header above them counts the same days.
   */
  it('counts from the day the grow began, as the week cards beneath it do, even when its first phase came later', () => {
    const later = new Date('2026-05-06T08:00:00.000Z');
    const summary = summaryOf(
      grown({ startedAt: STARTED_AT, phases: [phase({ startedAt: later })] }),
      planted('a'),
      NOTHING_HIDDEN,
      null,
      TEN_DAYS_LATER,
    );

    expect(summary.dayNumber).toBe(11);
    expect(summary.weekNumber).toBe(2);
    expect(summary.phaseDay).toBe(6);
  });

  it('counts the day of the phase in the grow´s own days, the same days the report´s chapters count', () => {
    // The flip was pressed at two in the morning of the ninth, and it is the
    // eleventh: three dates. Counted in 24-hour blocks from the phase's own
    // instant the header and the chapter beneath it state two lengths.
    const flip = new Date('2026-05-09T02:00:00.000Z');
    const grow = grown({ phases: [phase({ id: 'phase-veg' }), phase({ id: 'phase-flower', stage: 'flowering', startedAt: flip })] });

    const summary = summaryOf(grow, planted('a'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);
    const span = stageSpansOf(grow, TEN_DAYS_LATER, null).find(one => one.stage === 'flowering');

    expect(summary.phaseDay).toBe(3);
    expect(span?.dayCount).toBe(3);
  });

  it('counts the day of a split group´s phase the same way, which the home and tent cards draw', () => {
    const flip = new Date('2026-05-09T02:00:00.000Z');
    const split = phase({ id: 'phase-drying', stage: 'drying', startedAt: flip, plantIds: ['c'] });
    const summary = summaryOf(grown({ phases: [phase({ id: 'phase-veg' }), split] }), planted('a', 'b', 'c'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.groups.map(group => ({ stage: group.stage, phaseDay: group.phaseDay }))).toEqual([
      { stage: 'vegetative', phaseDay: 11 },
      { stage: 'drying', phaseDay: 3 },
    ]);
  });

  /** The head said no day for a grow without a phase, nor how long it ran once ended, while its diary counted "Tag 21". */
  it('counts the days from the start before the grow has entered a phase, as its diary does, and no stage', () => {
    const summary = summaryOf(grown({ placements: [placement({})] }), planted('a'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary).toMatchObject({ dayNumber: 11, weekNumber: 2, stage: null, phaseDay: null, isAuto: false, groups: [] });
  });

  it('stops counting on the day the grow ended', () => {
    const endedAt = new Date('2026-05-06T08:00:00.000Z');
    const summary = summaryOf(grown({ phases: [phase({})], endedAt }), planted('a'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.dayNumber).toBe(6);
  });

  /**
   * What a reader whose window closed is told about the grow as a whole. The
   * day counter and the headline are worked out from the phases and the end,
   * so a grow read through a window that closed a month ago would otherwise
   * answer today's day number and a stage entered long after the link was sent.
   */
  describe('a grow read up to an instant', () => {
    const FIVE_DAYS_IN = new Date('2026-05-06T08:00:00.000Z');
    const running = grown({
      phases: [phase({ id: 'phase-veg' }), phase({ id: 'phase-flower', stage: 'flowering', startedAt: new Date('2026-05-09T08:00:00.000Z') })],
      placements: [placement({}), placement({ id: 'placement-fridge', spaceId: 'space-fridge', startedAt: new Date('2026-05-09T08:00:00.000Z') })],
      endedAt: new Date('2026-05-10T08:00:00.000Z'),
    });

    it('stops the day counter and the headline where the window did', () => {
      const whole = summaryOf(running, planted('a'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);
      const seen = summaryOf(growUpTo(running, FIVE_DAYS_IN), planted('a'), NOTHING_HIDDEN, null, FIVE_DAYS_IN);

      expect(whole).toMatchObject({ dayNumber: 10, stage: 'flowering' });
      expect(seen).toMatchObject({ dayNumber: 6, stage: 'vegetative' });
    });

    it('has not ended, because a grow that ended after the window is still running as far as that reader knows', () => {
      expect(growUpTo(running, FIVE_DAYS_IN).endedAt).toBeNull();
      expect(growUpTo(running, TEN_DAYS_LATER).endedAt).toEqual(new Date('2026-05-10T08:00:00.000Z'));
    });

    it('leaves the plants where they stood, not where they were moved to afterwards', () => {
      const seen = summaryOf(growUpTo(running, FIVE_DAYS_IN), planted('a'), NOTHING_HIDDEN, null, FIVE_DAYS_IN);

      expect(seen.locations.map(where => where.spaceId)).toEqual([TENT]);
    });
  });

  it('is auto when a preset or the plan put the grow there, and not when a person did', () => {
    const byPreset = summaryOf(grown({ phases: [phase({ source: 'preset' })] }), planted('a'), NOTHING_HIDDEN, null, STARTED_AT);
    const byHand = summaryOf(grown({ phases: [phase({})] }), planted('a'), NOTHING_HIDDEN, null, STARTED_AT);

    expect(byPreset.isAuto).toBe(true);
    expect(byHand.isAuto).toBe(false);
  });

  it('lists no groups while every plant is in the same phase', () => {
    const summary = summaryOf(grown({ phases: [phase({})] }), planted('a', 'b', 'c'), NOTHING_HIDDEN, null, STARTED_AT);

    expect(summary.groups).toEqual([]);
    expect(summary.stage).toBe('vegetative');
  });

  it('lists every group once a split has scoped one, and takes the headline from the largest', () => {
    const drying = phase({ id: 'phase-drying', stage: 'drying', startedAt: TEN_DAYS_LATER, plantIds: ['c'] });
    const summary = summaryOf(grown({ phases: [phase({ id: 'phase-veg' }), drying] }), planted('a', 'b', 'c'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.stage).toBe('vegetative');
    expect(summary.groups).toEqual([
      { stage: 'vegetative', preset: null, phaseDay: 11, plantIds: ['a', 'b'] },
      { stage: 'drying', preset: null, phaseDay: 1, plantIds: ['c'] },
    ]);
  });

  it('names the plants at its head, whose phases a feed for the whole grow goes by, also where one group is all that is left', () => {
    const flowering = phase({ id: 'phase-flower', stage: 'flowering', startedAt: new Date('2026-05-06T08:00:00.000Z'), plantIds: ['a', 'b'] });
    const grow = grown({ phases: [phase({ id: 'phase-veg' }), flowering] });
    const head = (plants: PlantDocument[], hide = NOTHING_HIDDEN) => summaryOf(grow, plants, hide, null, TEN_DAYS_LATER).headPlantIds;
    const cut = (id: string) => ({ id, status: 'harvested' }) as PlantDocument;
    const standing = (id: string) => ({ id, status: 'active' }) as PlantDocument;

    expect(head(planted('a', 'b', 'c'))).toEqual(['a', 'b']);
    expect(head(planted('a', 'b'))).toEqual(['a', 'b']);
    expect(head([cut('a'), cut('b'), standing('c')])).toEqual(['c']);
    expect(head(planted('a', 'b'), { ...NOTHING_HIDDEN, counts: true })).toEqual([]);
  });

  it('says where each plant stands, from the open placements', () => {
    const moved = placement({ id: 'placement-fridge', spaceId: FRIDGE, startedAt: TEN_DAYS_LATER, plantIds: ['c'] });
    const summary = summaryOf(grown({ placements: [placement({}), moved] }), planted('a', 'b', 'c'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.locations).toEqual([
      { spaceId: TENT, plantIds: ['a', 'b'] },
      { spaceId: FRIDGE, plantIds: ['c'] },
    ]);
  });

  it('still says where a grow with no plants of its own stands', () => {
    const summary = summaryOf(grown({ placements: [placement({})] }), [], NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.locations).toEqual([{ spaceId: TENT, plantIds: [] }]);
  });

  it('forgets a placement that has been closed', () => {
    const left = placement({ endedAt: TEN_DAYS_LATER });
    const summary = summaryOf(grown({ placements: [left] }), planted('a'), NOTHING_HIDDEN, null, TEN_DAYS_LATER);

    expect(summary.locations).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The new-grow sheet
// ---------------------------------------------------------------------------

const started = (over: Record<string, unknown> = {}) =>
  grows.create(session(OWNER), {
    name: 'Spring run #3',
    type: 'photoperiod',
    plants: [
      { strain: 'Amnesia', count: 2 },
      { strain: 'Gelato', count: 1 },
    ],
    spaceId: TENT,
    startedAt: STARTED_AT.toISOString(),
    ...over,
  });

describe('starting a grow', () => {
  it('makes one plant per plant, numbered within its strain', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    expect(plants.map(plant => plant.label)).toEqual(['Amnesia 1', 'Amnesia 2', 'Gelato 1']);
    expect(plants.every(plant => plant.status === 'active')).toBe(true);
  });

  it('stands the grow where the sheet put it', async () => {
    const grow = await started();

    expect(grow.placements).toHaveLength(1);
    expect(grow.placements[0]).toMatchObject({ spaceId: TENT, endedAt: null, plantIds: null });
    expect(grow.summary.locations[0].spaceId).toBe(TENT);
  });

  it('gives a grow with no fixed place a placement all the same', async () => {
    const grow = await started({ spaceId: null });

    expect(grow.placements[0].spaceId).toBeNull();
    expect(grow.summary.locations).toEqual([{ spaceId: null, plantIds: grow.summary.locations[0].plantIds }]);
  });

  it('counts its days from its start before the grow has entered a phase', async () => {
    const grow = await started({ startedAt: new Date().toISOString() });

    expect(grow.summary.dayNumber).toBe(1);
    expect(grow.phases).toEqual([]);
  });

  it('gives the grow an address made from its name', async () => {
    expect((await started()).slug).toBe('spring-run-3');
  });

  it('gives a second grow of the same name an address of its own', async () => {
    const first = await started();
    const second = await started();

    expect(second.slug).not.toBe(first.slug);
    expect(second.slug.startsWith('spring-run-3-')).toBe(true);
  });

  it('starts private, because making it public is a decision of its own', async () => {
    expect((await started()).visibility).toBe('private');
  });

  it('refuses a demo session, which is nobody', async () => {
    await expect(grows.create(demo(), { name: 'A tour´s grow', type: 'photoperiod', plants: [] })).rejects.toThrow(ProblemException);
  });

  it('refuses a space the caller may not manage', async () => {
    await expect(grows.create(session(MEMBER), { name: 'x', type: 'photoperiod', plants: [], spaceId: TENT })).rejects.toThrow(ProblemException);
  });
});

// ---------------------------------------------------------------------------
// Phases and moves
// ---------------------------------------------------------------------------

describe('entering a phase', () => {
  /** The phase is the person's who asked for it: "by itself" is for what a plan or a preset applied to the place did. */
  it('puts the controllers of the space on the preset, and the phase stays the one´s who set it', async () => {
    const grow = await started();
    const written = await grows.addPhase(grow.id, { stage: 'seedling', preset: 'early_seedling' }, OWNER, NOTHING_HIDDEN);

    expect(applied).toEqual([{ spaceId: TENT, stage: 'seedling', preset: 'early_seedling' }]);
    expect(written).toMatchObject({ source: 'human', deviceId: DEVICE, setBy: OWNER });
    expect(written.targets?.day.temperature).toBe(26);
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).summary.isAuto).toBe(false);
    expect(await db.entries.findOne({ growId: grow.id, kind: 'phase' }).lean()).toMatchObject({ source: 'human', authorId: OWNER });
  });

  it("puts the controllers on the stage's own climate when it is asked for without a preset", async () => {
    const grow = await started();
    const written = await grows.addPhase(grow.id, { stage: 'flowering', climate: true }, OWNER, NOTHING_HIDDEN);

    expect(applied).toEqual([{ spaceId: TENT, stage: 'flowering', preset: null }]);
    expect(written).toMatchObject({ stage: 'flowering', preset: null, source: 'human', deviceId: DEVICE, setBy: OWNER });
  });

  /**
   * A phase asked for without a climate is a record: the port to the devices is not called at all, whatever the
   * stage. Drying entered so once put the tent into drying and its light off under a chip that said it stays.
   */
  it.each(STAGES)('writes no device for %s entered as a record, and every device for it entered with its climate', async stage => {
    const grow = await started();
    await grows.addPhase(grow.id, { stage, preset: null }, OWNER, NOTHING_HIDDEN);
    expect(applied).toEqual([]);

    const other = STAGES[(STAGES.indexOf(stage) + 1) % STAGES.length];
    await grows.addPhase(grow.id, { stage: other, climate: false }, OWNER, NOTHING_HIDDEN);
    expect(applied).toEqual([]);

    await grows.addPhase(grow.id, { stage, climate: true }, OWNER, NOTHING_HIDDEN);
    expect(applied).toEqual([{ spaceId: TENT, stage, preset: null }]);
  });

  it('is set by the person who picked it when no preset came with it', async () => {
    const grow = await started();
    const written = await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);

    expect(applied).toEqual([]);
    expect(written).toMatchObject({ source: 'human', setBy: OWNER });
  });

  it('snapshots what the controller runs even when nobody applied a preset', async () => {
    const grow = await started();
    const written = await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);

    expect(written.deviceId).toBe(DEVICE);
    expect(written.targets).toMatchObject({ day: { temperature: 24 }, night: { temperature: 20 } });
  });

  it('writes the phase on the timeline', async () => {
    const grow = await started();
    await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);

    const written = await db.entries.find({ growId: grow.id, kind: 'phase' }).lean();
    expect(written).toHaveLength(1);
  });

  it('appends nothing for the phase the grow already stands in', async () => {
    const grow = await started();
    const first = await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);
    const again = await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);

    expect(again.id).toBe(first.id);
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).phases).toHaveLength(1);
  });

  it('refuses a plant that belongs to another grow', async () => {
    const grow = await started();
    await expect(grows.addPhase(grow.id, { stage: 'drying', plantIds: ['plant-elsewhere'] }, OWNER, NOTHING_HIDDEN)).rejects.toThrow(
      ProblemException,
    );
  });

  it('applies no preset where the grow stands nowhere', async () => {
    const grow = await started({ spaceId: null });
    const written = await grows.addPhase(grow.id, { stage: 'seedling', preset: 'early_seedling' }, OWNER, NOTHING_HIDDEN);

    expect(applied).toEqual([]);
    expect(written).toMatchObject({ source: 'human', deviceId: null, targets: null });
  });
});

describe('moving plants', () => {
  it('closes the placement it replaces and opens the new one', async () => {
    const grow = await started();
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    const moved = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(moved.placements.filter(row => row.endedAt === null)).toHaveLength(1);
    expect(moved.summary.locations.map(row => row.spaceId)).toEqual([FRIDGE]);
  });

  /** Dated back to before the plants came, the stay they leave ended before it began, and nothing could correct it. */
  it('refuses a move, and a split, from before the stay it ends began, and writes nothing', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    const before = new Date(STARTED_AT.getTime() - 60_000).toISOString();

    for (const act of [
      () => grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, startedAt: before }, OWNER, NOTHING_HIDDEN),
      () =>
        grows.split(
          session(OWNER),
          grow.id,
          { plantIds: [plants[0].id], stage: 'drying', spaceId: FRIDGE, startedAt: before },
          OWNER,
          NOTHING_HIDDEN,
        ),
    ]) {
      const refused = await act().then(
        () => null,
        error => error as ProblemException,
      );
      expect(refused?.problem).toMatchObject({ status: 422, code: 'moved_before_it_stood_there', errors: [{ field: 'startedAt' }] });
    }

    const read = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(read.placements).toMatchObject([{ id: grow.placements[0].id, spaceId: TENT, endedAt: null }]);
    expect(read.phases).toEqual(grow.phases);
    expect(await db.entries.countDocuments({ growId: grow.id, kind: 'move' })).toBe(0);
  });

  it('takes a move dated to the very instant the plants came', async () => {
    const grow = await started();

    const moved = await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, startedAt: STARTED_AT.toISOString() }, OWNER, NOTHING_HIDDEN);

    expect(moved.startedAt).toBe(STARTED_AT.toISOString());
  });

  /** Of two moves made at once the later write took the other's stay away and left its line in the diary. */
  it('makes one of two moves made at once and refuses the other, which leaves no line', async () => {
    const grow = await started();
    const [one, other] = await plantsOfGrow(grow.id);

    const both = await Promise.allSettled(
      [one, other].map(plant => grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, plantIds: [plant.id] }, OWNER, NOTHING_HIDDEN)),
    );

    const made = both.flatMap(move => (move.status === 'fulfilled' ? [move.value.id] : []));
    const refused = both.flatMap(move => (move.status === 'rejected' ? [(move.reason as ProblemException).problem.code] : []));
    expect([made.length, refused]).toEqual([1, ['grow_moved_meanwhile']]);
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements.map(row => row.id)).toContain(made[0]);
    const lines = await db.entries.find({ growId: grow.id, kind: 'move' }).lean();
    expect(lines.map(line => line.values)).toMatchObject([{ placementId: made[0] }]);
  });

  it('leaves the plants that did not move where they were', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);

    const moved = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(moved.summary.locations).toEqual([
      { spaceId: TENT, plantIds: [plants[1].id, plants[2].id] },
      { spaceId: FRIDGE, plantIds: [plants[0].id] },
    ]);
  });

  it('writes the move on the timeline', async () => {
    const grow = await started();
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    const written = await db.entries.find({ growId: grow.id, kind: 'move' }).lean();
    expect(written).toHaveLength(1);
    expect(written[0].values).toMatchObject({ kind: 'move', spaceId: FRIDGE, from: 'Tent 1', to: 'The fridge' });
  });

  it('names no place the plants came from where a split stays where it is', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.split(session(OWNER), grow.id, { plantIds: [plants[0].id], stage: 'drying', spaceId: TENT }, OWNER, NOTHING_HIDDEN);

    const [line] = await db.entries.find({ growId: grow.id, kind: 'move' }).lean();
    expect(line.values).toMatchObject({ to: 'Tent 1' });
    expect(line.values).not.toHaveProperty('from');
  });

  /** A move to where the grow stands ended its stay and began it again there, and the diary said it had been put there. */
  it('refuses a move to where the plants already stand, and writes nothing', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    const ALREADY = { status: 409, code: 'grow_already_there' };

    await expect(grows.addPlacement(session(OWNER), grow.id, { spaceId: TENT }, OWNER, NOTHING_HIDDEN)).rejects.toMatchObject({ problem: ALREADY });
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);
    await expect(
      grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN),
    ).rejects.toMatchObject({ problem: ALREADY });

    // The whole grow into the fridge is a move for the two plants still in the tent.
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);
    const read = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect([...new Set(read.summary.locations.map(row => row.spaceId))]).toEqual([FRIDGE]);
    expect(await db.entries.countDocuments({ growId: grow.id, kind: 'move' })).toBe(2);
  });

  it('refuses a space the caller may not manage', async () => {
    const grow = await started();
    await expect(grows.addPlacement(session(MEMBER), grow.id, { spaceId: FRIDGE }, MEMBER, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  /**
   * A grow the migration reconstructed carries no plants at all, and moving one
   * has to close where it was all the same - otherwise it stands in two tents
   * at once, which is what every reader of the placements would then believe.
   */
  it('moves a grow with no plants of its own, and closes where it was', async () => {
    const grow = await started({ plants: [] });
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    const moved = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(moved.placements.filter(row => row.endedAt === null).map(row => row.spaceId)).toEqual([FRIDGE]);
  });
});

// ---------------------------------------------------------------------------
// Corrections
// ---------------------------------------------------------------------------

/**
 * A phase and a placement are each one fact told twice - once in the grow's own
 * list and once as the line that announced it - so what is asserted about every
 * correction is that both moved. A diary still saying the old thing is read as
 * the truth by every week card, which take their stage from the phases and their
 * lines from the diary.
 */
const phaseLineOf = async (growId: string, phaseId: string) => db.entries.findOne({ growId, kind: 'phase', 'values.phaseId': phaseId }).lean();
const moveLineOf = async (growId: string, placementId: string) =>
  db.entries.findOne({ growId, kind: 'move', 'values.placementId': placementId }).lean();

/**
 * A place that has ended - removed or put away, which is one state in the data -
 * takes no plants: a grow started there, moved there, split off into it or
 * corrected into it would stand on no screen. The fridge beside it still takes
 * each of them, so the refusal is the ended place's.
 */
describe('a place that has ended', () => {
  const ENDED = { status: 409, code: 'space_archived', detail: 'That place has ended, and nothing is put into an ended place.' };
  const refused = async (action: () => Promise<unknown>) => {
    await expect(action()).rejects.toMatchObject({ problem: ENDED });
  };

  it('takes no grow: none started there, moved there, split off into it or corrected into it', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    const open = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];
    await db.spaces.updateOne({ id: FRIDGE }, { $set: { archivedAt: new Date() } });

    await refused(() => started({ name: 'Too late', spaceId: FRIDGE }));
    await refused(() => grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN));
    await refused(() => grows.split(session(OWNER), grow.id, { plantIds: [plants[0].id], spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN));
    await refused(() => grows.updatePlacement(session(OWNER), grow.id, open.id, { spaceId: FRIDGE }, NOTHING_HIDDEN));
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).summary.locations.map(row => row.spaceId)).toEqual([TENT]);
    expect(await db.grows.countDocuments({})).toBe(1);

    await db.spaces.updateOne({ id: FRIDGE }, { $set: { archivedAt: null } });
    await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).summary.locations.map(row => row.spaceId)).toEqual([FRIDGE]);
  });

  it('leaves a grow that stands nowhere alone: no place is asked about', async () => {
    await db.spaces.updateOne({ id: TENT }, { $set: { archivedAt: new Date() } });

    expect((await started({ spaceId: null })).placements[0].spaceId).toBeNull();
  });
});

describe('correcting a phase', () => {
  const WRONG_DAY = new Date('2026-05-03T08:00:00.000Z');

  it('moves the stage and the line that announced it together', async () => {
    const grow = await started();
    const entered = await grows.addPhase(grow.id, { stage: 'seedling' }, OWNER, NOTHING_HIDDEN);

    const corrected = await grows.updatePhase(grow.id, entered.id, { stage: 'vegetative' }, NOTHING_HIDDEN);

    expect(corrected.stage).toBe('vegetative');
    expect((await phaseLineOf(grow.id, entered.id))?.values).toMatchObject({ kind: 'phase', stage: 'vegetative' });
  });

  it('leaves who put the grow there alone, because a mistyped date decided nothing', async () => {
    const grow = await started();
    const entered = await grows.addPhase(grow.id, { stage: 'seedling', preset: 'early_seedling' }, OWNER, NOTHING_HIDDEN);
    // As a preset applied to the place writes it: nobody picked the stage.
    await db.grows.updateOne({ id: grow.id, 'phases.id': entered.id }, { $set: { 'phases.$.source': 'preset', 'phases.$.setBy': null } });

    const corrected = await grows.updatePhase(grow.id, entered.id, { startedAt: WRONG_DAY.toISOString() }, NOTHING_HIDDEN);
    expect(corrected).toMatchObject({ source: 'preset', setBy: null, deviceId: DEVICE });
  });

  it('moves the day counter with the date, and the line with it', async () => {
    const grow = await started();
    const entered = await grows.addPhase(grow.id, { stage: 'vegetative', startedAt: WRONG_DAY.toISOString() }, OWNER, NOTHING_HIDDEN);

    await grows.updatePhase(grow.id, entered.id, { startedAt: STARTED_AT.toISOString() }, NOTHING_HIDDEN);

    const read = serialiseGrow(await grows.require(grow.id), await plantsOfGrow(grow.id), NOTHING_HIDDEN, null, null, TEN_DAYS_LATER);
    expect(read.summary.dayNumber).toBe(11);
    expect((await phaseLineOf(grow.id, entered.id))?.occurredAt).toEqual(STARTED_AT);
  });

  it('carries the grow´s start along when the first phase it stood on moves, so every day of the grow moves with it', async () => {
    const grow = await started();
    const first = await grows.addPhase(grow.id, { stage: 'germination', startedAt: STARTED_AT.toISOString() }, OWNER, NOTHING_HIDDEN);
    const twoDaysLater = new Date(STARTED_AT.getTime() + 2 * 86_400_000);

    await grows.updatePhase(grow.id, first.id, { startedAt: twoDaysLater.toISOString() }, NOTHING_HIDDEN);

    const stored = await grows.require(grow.id);
    expect(stored.startedAt).toEqual(twoDaysLater);
    expect(serialiseGrow(stored, await plantsOfGrow(grow.id), NOTHING_HIDDEN, null, null, TEN_DAYS_LATER).summary.dayNumber).toBe(9);
  });

  it('takes the grow´s first place along to an earlier day, and leaves it to a phase entered for the days before', async () => {
    const grow = await started();
    const first = await grows.addPhase(grow.id, { stage: 'seedling', startedAt: STARTED_AT.toISOString() }, OWNER, NOTHING_HIDDEN);
    const placedSince = async () => (await db.grows.findOne({ id: grow.id }).lean())!.placements[0].startedAt;
    const before = new Date(STARTED_AT.getTime() - 2 * 86_400_000);
    await grows.updatePhase(grow.id, first.id, { startedAt: before.toISOString() }, NOTHING_HIDDEN);
    expect(await placedSince()).toEqual(before);

    await grows.updatePhase(grow.id, first.id, { startedAt: STARTED_AT.toISOString() }, NOTHING_HIDDEN);
    await grows.addPhase(grow.id, { stage: 'germination', startedAt: before.toISOString() }, OWNER, NOTHING_HIDDEN);
    expect(await placedSince()).toEqual(before);
  });

  it('leaves a start of its own alone, one that came before every phase', async () => {
    const grow = await started();
    const entered = await grows.addPhase(grow.id, { stage: 'vegetative', startedAt: WRONG_DAY.toISOString() }, OWNER, NOTHING_HIDDEN);

    await grows.updatePhase(grow.id, entered.id, { startedAt: new Date(WRONG_DAY.getTime() + 86_400_000).toISOString() }, NOTHING_HIDDEN);

    expect((await grows.require(grow.id)).startedAt).toEqual(STARTED_AT);
  });

  it('keeps the phases in date order when a correction moves one past another', async () => {
    const grow = await started();
    const first = await grows.addPhase(grow.id, { stage: 'seedling', startedAt: STARTED_AT.toISOString() }, OWNER, NOTHING_HIDDEN);
    await grows.addPhase(grow.id, { stage: 'vegetative', startedAt: WRONG_DAY.toISOString() }, OWNER, NOTHING_HIDDEN);

    await grows.updatePhase(grow.id, first.id, { startedAt: TEN_DAYS_LATER.toISOString() }, NOTHING_HIDDEN);

    const read = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(read.phases.map(row => row.stage)).toEqual(['vegetative', 'seedling']);
    expect(read.summary.stage).toBe('seedling');
  });

  it('refuses a scope with a plant of another grow in it', async () => {
    const grow = await started();
    const entered = await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);

    await expect(grows.updatePhase(grow.id, entered.id, { plantIds: ['plant-elsewhere'] }, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  it('says there is no such phase rather than inventing one', async () => {
    const grow = await started();
    await expect(grows.updatePhase(grow.id, 'no-such-phase', { stage: 'drying' }, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });
});

describe('an autoflower that turns out to be photoperiodic', () => {
  const grid = [3, 4].map(week => ({ week, stage: week < 4 ? ('vegetative' as const) : ('flowering' as const), amounts: [] }));
  const scheme = {
    origin: { type: 'asset' as const, assetId: 'x', version: '1' },
    strength: 1,
    waterEc: null,
    plantType: 'soil',
    edited: false,
    grid,
  };
  const flipAfter = async (from: 'autoflower' | 'photoperiod', body: GrowUpdate) => {
    const grow = await started();
    await grows.update(session(OWNER), grow.id, { type: from, scheme: { ...scheme, flipWeek: null } }, NOTHING_HIDDEN);
    return (await grows.update(session(OWNER), grow.id, body, NOTHING_HIDDEN)).scheme?.flipWeek;
  };

  it('takes the flip of its grid, so that its scheme follows it into flower', async () => {
    expect(await flipAfter('autoflower', { type: 'photoperiod' })).toBe(4);
  });

  it('keeps "none" where it was photoperiodic already, and what a scheme sent along says', async () => {
    expect(await flipAfter('photoperiod', { type: 'photoperiod', name: 'Renamed' })).toBeNull();
    expect(await flipAfter('autoflower', { type: 'photoperiod', scheme: { ...scheme, flipWeek: 3 } })).toBe(3);
  });
});

describe('moving a grow´s start', () => {
  const A_WEEK_EARLIER = new Date(STARTED_AT.getTime() - 7 * 86_400_000);

  it('moves the first phase and its line with it, so the report´s first chapter begins where the days do', async () => {
    const grow = await started();
    const first = await grows.addPhase(grow.id, { stage: 'vegetative', startedAt: STARTED_AT.toISOString() }, OWNER, NOTHING_HIDDEN);

    await grows.update(session(OWNER), grow.id, { startedAt: A_WEEK_EARLIER.toISOString() }, NOTHING_HIDDEN);

    const stored = await grows.require(grow.id);
    expect(stored.startedAt).toEqual(A_WEEK_EARLIER);
    expect(stored.phases.map(phase => phase.startedAt)).toEqual([A_WEEK_EARLIER]);
    expect((await phaseLineOf(grow.id, first.id))?.occurredAt).toEqual(A_WEEK_EARLIER);
    // The grow stood where it stands from its first day on, too.
    expect(stored.placements.map(placement => placement.startedAt)).toEqual([A_WEEK_EARLIER]);
    expect(serialiseGrow(stored, await plantsOfGrow(grow.id), NOTHING_HIDDEN, null, null, TEN_DAYS_LATER).summary).toMatchObject({
      dayNumber: 18,
      phaseDay: 18,
    });
  });

  it('leaves a phase that began later where it is', async () => {
    const grow = await started();
    const later = new Date(STARTED_AT.getTime() + 3 * 86_400_000);
    await grows.addPhase(grow.id, { stage: 'vegetative', startedAt: later.toISOString() }, OWNER, NOTHING_HIDDEN);

    await grows.update(session(OWNER), grow.id, { startedAt: A_WEEK_EARLIER.toISOString() }, NOTHING_HIDDEN);

    expect((await grows.require(grow.id)).phases.map(phase => phase.startedAt)).toEqual([later]);
  });
});

describe('what a grow measures', () => {
  const ec = { key: 'ec', name: 'EC', unit: 'mS/cm', perPlant: false, targetMin: 50, targetMax: 10, chart: true };
  const runoff = { ...ec, key: 'runoff', name: 'ec' };

  /** The list is sent whole: refused for what was stored before, a switch of any other measurement could not be saved. */
  it('leaves a list stored with a target running downwards and one name twice open to every other change', async () => {
    const grow = await started();
    await db.grows.updateOne({ id: grow.id }, { $set: { measurements: [ec, runoff] } });

    const changed = await grows.update(session(OWNER), grow.id, { measurements: [{ ...ec, chart: false }, runoff] }, NOTHING_HIDDEN);
    expect(changed.measurements[0].chart).toBe(false);

    await expect(grows.update(session(OWNER), grow.id, { measurements: [{ ...ec, targetMin: 60 }, runoff] }, NOTHING_HIDDEN)).rejects.toThrow(
      'A target runs',
    );
    const third = { ...ec, key: 'third', targetMin: null };
    await expect(grows.update(session(OWNER), grow.id, { measurements: [ec, runoff, third] }, NOTHING_HIDDEN)).rejects.toThrow('cannot share a name');
  });
});

describe('a grow´s first phase, written a moment after the grow', () => {
  it('begins with the grow, so the two stand on one instant and move with each other', async () => {
    const made = await grows.create(session(OWNER), {
      name: 'Just sown',
      type: 'photoperiod',
      spaceId: TENT,
      plants: [{ strain: 'Amnesia', count: 1 }],
    });

    const first = await grows.addPhase(made.id, { stage: 'vegetative', startedAt: new Date(Date.now() + 500).toISOString() }, OWNER, NOTHING_HIDDEN);

    expect(first.startedAt).toBe(made.startedAt);
    // A week earlier, as the moment's pop-up moves a start: the phase goes with it.
    const earlier = new Date(Date.parse(made.startedAt) - 7 * 86_400_000);
    await grows.update(session(OWNER), made.id, { startedAt: earlier.toISOString() }, NOTHING_HIDDEN);
    expect((await grows.require(made.id)).phases.map(phase => phase.startedAt)).toEqual([earlier]);
  });

  it('keeps its own instant where it is entered later than a clock may differ', async () => {
    const grow = await started();
    const later = new Date(STARTED_AT.getTime() + 2 * 3600 * 1000);

    const first = await grows.addPhase(grow.id, { stage: 'vegetative', startedAt: later.toISOString() }, OWNER, NOTHING_HIDDEN);

    expect(first.startedAt).toBe(later.toISOString());
  });
});

describe('an instant from a clock a little ahead', () => {
  it('is recorded as now, so that a read ending at now holds what was just written', async () => {
    const grow = await started();
    const ahead = new Date(Date.now() + 5_000);

    const entered = await grows.addPhase(grow.id, { stage: 'flowering', startedAt: ahead.toISOString() }, OWNER, NOTHING_HIDDEN);

    expect(Date.parse(entered.startedAt)).toBeLessThanOrEqual(Date.now());
  });
});

describe('taking a phase back', () => {
  it('removes the line that announced it', async () => {
    const grow = await started();
    const entered = await grows.addPhase(grow.id, { stage: 'vegetative' }, OWNER, NOTHING_HIDDEN);

    await grows.removePhase(grow.id, entered.id);

    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).phases).toEqual([]);
    expect(await phaseLineOf(grow.id, entered.id)).toBeNull();
  });

  it('gives the day counter back to the phase that is left', async () => {
    const grow = await started();
    const tooEarly = await grows.addPhase(grow.id, { stage: 'germination', startedAt: STARTED_AT.toISOString() }, OWNER, NOTHING_HIDDEN);
    await grows.addPhase(grow.id, { stage: 'seedling', startedAt: new Date('2026-05-06T08:00:00.000Z').toISOString() }, OWNER, NOTHING_HIDDEN);

    await grows.removePhase(grow.id, tooEarly.id);

    const read = serialiseGrow(await grows.require(grow.id), await plantsOfGrow(grow.id), NOTHING_HIDDEN, null, null, TEN_DAYS_LATER);
    expect(read.summary.dayNumber).toBe(6);
  });

  it('says there is no such phase', async () => {
    const grow = await started();
    await expect(grows.removePhase(grow.id, 'no-such-phase')).rejects.toThrow(ProblemException);
  });
});

describe('correcting a placement', () => {
  it('closes one that was left open, on the day the plants really left', async () => {
    const grow = await started();
    const open = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];

    const closed = await grows.updatePlacement(session(OWNER), grow.id, open.id, { endedAt: TEN_DAYS_LATER.toISOString() }, NOTHING_HIDDEN);

    expect(closed.endedAt).toBe(TEN_DAYS_LATER.toISOString());
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).summary.locations).toEqual([]);
  });

  it('moves the line that announced the move with it', async () => {
    const grow = await started();
    const moved = await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    await grows.updatePlacement(session(OWNER), grow.id, moved.id, { spaceId: null }, NOTHING_HIDDEN);

    const line = await moveLineOf(grow.id, moved.id);
    expect(line?.values).toMatchObject({ kind: 'move', spaceId: null, from: 'Tent 1', to: null });
    expect(line?.spaceId).toBeNull();
  });

  it('refuses a start from before the grow began', async () => {
    const grow = await started();
    const startedAt = new Date(STARTED_AT.getTime() - 60_000).toISOString();

    const refused = await grows.updatePlacement(session(OWNER), grow.id, grow.placements[0].id, { startedAt }, NOTHING_HIDDEN).then(
      () => null,
      error => error as ProblemException,
    );

    expect(refused?.problem).toMatchObject({ status: 422, code: 'before_the_grow_began', errors: [{ field: 'startedAt' }] });
  });

  it('refuses an end that comes before the start', async () => {
    const grow = await started();
    const open = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];

    await expect(
      grows.updatePlacement(
        session(OWNER),
        grow.id,
        open.id,
        { startedAt: TEN_DAYS_LATER.toISOString(), endedAt: STARTED_AT.toISOString() },
        NOTHING_HIDDEN,
      ),
    ).rejects.toThrow(ProblemException);
  });

  it('refuses a space the caller may not manage', async () => {
    const grow = await started();
    const open = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];

    await expect(grows.updatePlacement(session(MEMBER), grow.id, open.id, { spaceId: FRIDGE }, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });
});

describe('a harvest', () => {
  /** It ended the grow before it began: no day number, and a diary without a single day. */
  it('is not taken from before the grow began', async () => {
    const grow = await started();
    const harvestedAt = new Date(STARTED_AT.getTime() - 60_000).toISOString();

    const refused = await grows.harvest(grow.id, { harvestedAt }, OWNER, NOTHING_HIDDEN).then(
      () => null,
      error => error as ProblemException,
    );

    expect(refused?.problem).toMatchObject({ status: 422, code: 'before_the_grow_began', errors: [{ field: 'harvestedAt' }] });
    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).endedAt).toBeNull();
    expect((await plantsOfGrow(grow.id)).every(plant => plant.status === 'active')).toBe(true);
    expect(await db.entries.countDocuments({ growId: grow.id, kind: 'harvest' })).toBe(0);
  });
});

describe('taking a move back', () => {
  it('removes the placement and the line that announced it', async () => {
    const grow = await started();
    const moved = await grows.addPlacement(
      session(OWNER),
      grow.id,
      { spaceId: FRIDGE, plantIds: (await plantsOfGrow(grow.id)).slice(0, 1).map(plant => plant.id) },
      OWNER,
      NOTHING_HIDDEN,
    );

    await grows.removePlacement(grow.id, moved.id);

    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements.map(row => row.id)).not.toContain(moved.id);
    expect(await moveLineOf(grow.id, moved.id)).toBeNull();
  });

  it('refuses the only placement that says where the grow is', async () => {
    const grow = await started();
    const open = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];

    await expect(grows.removePlacement(grow.id, open.id)).rejects.toThrow(ProblemException);
  });

  it('puts the grow back where it stood when its newest stay is taken back', async () => {
    const grow = await started();
    const first = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];
    const moved = await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    await grows.removePlacement(grow.id, moved.id);

    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements).toMatchObject([
      { id: first.id, spaceId: TENT, endedAt: null, plantIds: null },
    ]);
  });

  it('folds the plants that did not go back into the stay they stood in', async () => {
    const grow = await started();
    const first = (await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements[0];
    const one = (await plantsOfGrow(grow.id)).slice(0, 1).map(plant => plant.id);
    const moved = await grows.addPlacement(session(OWNER), grow.id, { spaceId: FRIDGE, plantIds: one }, OWNER, NOTHING_HIDDEN);

    await grows.removePlacement(grow.id, moved.id);

    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).placements).toMatchObject([
      { id: first.id, spaceId: TENT, endedAt: null, plantIds: null },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Harvests and splits
// ---------------------------------------------------------------------------

describe('harvesting', () => {
  it('cuts every plant that is still standing and ends the grow', async () => {
    const grow = await started();
    await grows.addPhase(grow.id, { stage: 'flowering' }, OWNER, NOTHING_HIDDEN);

    const cut = await grows.harvest(grow.id, { harvestedAt: TEN_DAYS_LATER.toISOString() }, OWNER, NOTHING_HIDDEN);

    expect(cut.plants).toHaveLength(3);
    expect(cut.plants.every(plant => plant.status === 'harvested')).toBe(true);
    expect((await grows.require(grow.id)).endedAt).toEqual(TEN_DAYS_LATER);
  });

  it('leaves the grow running while some of its plants stay up', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    const cut = await grows.harvest(grow.id, { plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);

    expect(cut.plants.map(plant => plant.id)).toEqual([plants[0].id]);
    expect((await grows.require(grow.id)).endedAt).toBeNull();
  });

  it('ends the grow once the last of them comes down', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    await grows.harvest(grow.id, { plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);
    expect((await grows.require(grow.id)).endedAt).toBeNull();

    await grows.harvest(grow.id, { plantIds: [plants[1].id, plants[2].id] }, OWNER, NOTHING_HIDDEN);
    expect((await grows.require(grow.id)).endedAt).not.toBeNull();
  });

  it('shares the weight out so that the plants add up to exactly what was typed in', async () => {
    const grow = await started();
    const cut = await grows.harvest(grow.id, { wetWeightG: 800, dryWeightG: 181 }, OWNER, NOTHING_HIDDEN);

    const total = (weights: (number | null)[]): number => weights.reduce<number>((sum, weight) => sum + (weight ?? 0), 0);
    expect(total(cut.plants.map(plant => plant.harvest?.wetWeightG ?? null))).toBeCloseTo(800, 5);
    expect(total(cut.plants.map(plant => plant.harvest?.dryWeightG ?? null))).toBeCloseTo(181, 5);
  });

  it('writes the harvest on the timeline with the totals, not with a plant´s share', async () => {
    const grow = await started();
    const cut = await grows.harvest(grow.id, { wetWeightG: 800, dryWeightG: 181 }, OWNER, NOTHING_HIDDEN);

    const line = await db.entries.findOne({ id: cut.entryId }).lean();
    expect(line?.values).toMatchObject({ kind: 'harvest', wetWeightG: 800, dryWeightG: 181 });
    expect(line?.plantIds).toHaveLength(3);
    expect(line?.spaceId).toBe(TENT);
  });

  /** Every page's yield is read from the harvest lines, so a weight corrected on a plant moves its line by as much. */
  it('moves the harvest line by what a plant´s weight was corrected by on the plant', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    const cut = await grows.harvest(grow.id, { plantIds: [plants[0].id, plants[1].id], wetWeightG: 100, dryWeightG: null }, OWNER, NOTHING_HIDDEN);

    await grows.updatePlant(
      plants[0].id,
      { harvest: { harvestedAt: cut.plants[0].harvest!.harvestedAt, wetWeightG: 60, dryWeightG: 12 } },
      NOTHING_HIDDEN,
    );

    const line = await db.entries.findOne({ id: cut.entryId }).lean();
    expect(line?.values).toMatchObject({ kind: 'harvest', wetWeightG: 110, dryWeightG: 12 });
  });

  it('refuses a plant that has already come down, so the report cannot count it twice', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.harvest(grow.id, { plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);

    await expect(grows.harvest(grow.id, { plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  it('refuses a grow with nothing left to cut', async () => {
    const grow = await started();
    await grows.harvest(grow.id, {}, OWNER, NOTHING_HIDDEN);

    await expect(grows.harvest(grow.id, {}, OWNER, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  it('refuses a plant that belongs to another grow', async () => {
    const grow = await started();
    await expect(grows.harvest(grow.id, { plantIds: ['plant-elsewhere'] }, OWNER, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  /** A grow's reminders end with it, as a place's do: "Gelato düngen" stood under Rhythmen after Gelato's harvest. */
  it('rests the grow´s reminders when it ends, by the last plant or by hand, wakes them when it is reopened, and leaves a place´s', async () => {
    const reminder = (id: string, subject: { type: 'grow' | 'space'; id: string }) => ({
      id,
      createdAt: TEN_DAYS_LATER,
      subject,
      kind: 'feed' as const,
      label: id,
      everyDays: 3,
      onceAt: null,
      assigneeId: null,
      defaults: null,
      createdBy: OWNER,
    });
    const harvested = await started();
    const byHand = await started();
    await db.reminders.create([
      reminder('of-the-harvested', { type: 'grow', id: harvested.id }),
      reminder('of-the-one-ended-by-hand', { type: 'grow', id: byHand.id }),
      reminder('of-the-place', { type: 'space', id: TENT }),
    ]);
    const plants = await plantsOfGrow(harvested.id);

    const resting = async () => Object.fromEntries((await db.reminders.find({}).lean()).map(one => [one.id, one.restingSince ?? null]));

    await grows.harvest(harvested.id, { plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);
    expect((await resting())['of-the-harvested']).toBeNull();
    await grows.harvest(harvested.id, { plantIds: [plants[1].id, plants[2].id], harvestedAt: TEN_DAYS_LATER.toISOString() }, OWNER, NOTHING_HIDDEN);
    await grows.update(session(OWNER), byHand.id, { endedAt: TEN_DAYS_LATER.toISOString() }, NOTHING_HIDDEN);

    expect(await resting()).toEqual({ 'of-the-harvested': TEN_DAYS_LATER, 'of-the-one-ended-by-hand': TEN_DAYS_LATER, 'of-the-place': null });

    await grows.update(session(OWNER), byHand.id, { endedAt: null }, NOTHING_HIDDEN);
    expect((await resting())['of-the-one-ended-by-hand']).toBeNull();
    expect((await db.reminders.findOne({ id: 'of-the-one-ended-by-hand' }).lean())?.resumedAt).toEqual(expect.any(Date));
  });

  it('hands back no weights to a reader they are hidden from', async () => {
    const grow = await started();
    const cut = await grows.harvest(grow.id, { wetWeightG: 800, dryWeightG: 181 }, OWNER, { weights: true, counts: false, authors: true });

    expect(cut.plants.every(plant => plant.harvest?.wetWeightG === null && plant.harvest?.dryWeightG === null)).toBe(true);
  });
});

describe('splitting a grow', () => {
  it('gives the plants a phase and a place of their own and leaves the rest where they were', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.addPhase(grow.id, { stage: 'flowering' }, OWNER, NOTHING_HIDDEN);

    const split = await grows.split(session(OWNER), grow.id, { plantIds: [plants[0].id], stage: 'drying', spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    expect(split.phase).toMatchObject({ stage: 'drying', plantIds: [plants[0].id] });
    expect(split.placement).toMatchObject({ spaceId: FRIDGE, plantIds: [plants[0].id] });

    const read = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(read.summary.stage).toBe('flowering');
    expect(read.summary.groups.map(group => group.stage)).toEqual(['flowering', 'drying']);
    expect(read.summary.locations).toEqual([
      { spaceId: TENT, plantIds: [plants[1].id, plants[2].id] },
      { spaceId: FRIDGE, plantIds: [plants[0].id] },
    ]);
  });

  it('reads the phase from where the plants have gone, not from where they were', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    const split = await grows.split(
      session(OWNER),
      grow.id,
      { plantIds: [plants[0].id], stage: 'drying', preset: 'slow_dry', spaceId: FRIDGE },
      OWNER,
      NOTHING_HIDDEN,
    );

    expect(applied).toEqual([{ spaceId: FRIDGE, stage: 'drying', preset: 'slow_dry' }]);
    expect(split.phase).toMatchObject({ source: 'human', setBy: OWNER });
  });

  it('gives them a phase alone where no space was named', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    const split = await grows.split(session(OWNER), grow.id, { plantIds: [plants[0].id], stage: 'drying' }, OWNER, NOTHING_HIDDEN);

    expect(split.placement).toBeNull();
    expect(split.phase?.stage).toBe('drying');
  });

  it('refuses a split that gives them neither', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    await expect(grows.split(session(OWNER), grow.id, { plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  it('refuses a plant that belongs to another grow', async () => {
    const grow = await started();
    await expect(grows.split(session(OWNER), grow.id, { plantIds: ['plant-elsewhere'], stage: 'drying' }, OWNER, NOTHING_HIDDEN)).rejects.toThrow(
      ProblemException,
    );
  });

  it('refuses a space the caller may not manage', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);

    await expect(grows.split(session(MEMBER), grow.id, { plantIds: [plants[0].id], spaceId: FRIDGE }, MEMBER, NOTHING_HIDDEN)).rejects.toThrow(
      ProblemException,
    );
  });
});

describe('plants', () => {
  it('takes the next free number of the strain when no label is given', async () => {
    const grow = await started();
    const added = await grows.addPlant(grow.id, { strain: 'Amnesia' }, NOTHING_HIDDEN);

    expect(added.label).toBe('Amnesia 3');
  });

  /**
   * Counting the strain's plants put a plant added after a deletion into a name still taken: OG Kush 1, 2 and 3, the
   * 2 deleted, and the new one was a second "OG Kush 3" in the harvest sheet and the diary.
   */
  it('numbers a plant past the highest number in use, never into a name still taken', async () => {
    const grow = await started();
    const third = await grows.addPlant(grow.id, { strain: 'Amnesia' }, NOTHING_HIDDEN);
    await grows.removePlant((await plantsOfGrow(grow.id)).find(plant => plant.label === 'Amnesia 2')!.id);

    expect((await grows.addPlant(grow.id, { strain: 'Amnesia' }, NOTHING_HIDDEN)).label).toBe('Amnesia 4');
    expect(third.label).toBe('Amnesia 3');

    // A name given by hand that the next number would take is passed over.
    await grows.addPlant(grow.id, { strain: 'Amnesia', label: 'amnesia 5' }, NOTHING_HIDDEN);
    expect((await grows.addPlant(grow.id, { strain: 'Amnesia' }, NOTHING_HIDDEN)).label).toBe('Amnesia 6');
  });

  it('records what a plant weighed, days after it was cut', async () => {
    const grow = await started();
    const plant = (await plantsOfGrow(grow.id))[0];

    const harvested = await grows.updatePlant(
      plant.id,
      { status: 'harvested', harvest: { harvestedAt: TEN_DAYS_LATER.toISOString(), wetWeightG: 120, dryWeightG: null } },
      NOTHING_HIDDEN,
    );

    expect(harvested).toMatchObject({ status: 'harvested', harvest: { wetWeightG: 120, dryWeightG: null } });
  });

  it('goes with the grow when the grow is deleted', async () => {
    const grow = await started();
    await grows.remove(grow.id);

    expect(await plantsOfGrow(grow.id)).toEqual([]);
    await expect(grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).rejects.toThrow(ProblemException);
  });

  /**
   * A deleted grow left its diary behind, and the lines that also named its place went on standing on that place's
   * Start. What a device or a plan wrote there is the place's record and stays, just no longer the grow's.
   */
  it('takes its diary, photos, followers and saved charts along, and leaves the place its own lines', async () => {
    const grow = await started();
    const other = await started({ name: 'Autumn run' });
    const [plant] = await plantsOfGrow(grow.id);
    const at = TEN_DAYS_LATER;
    const line = (id: string, growId: string, kind: EntryKind, source: EntrySource, rest: Record<string, unknown> = {}) => ({
      id,
      growId,
      spaceId: TENT,
      kind,
      source,
      occurredAt: at,
      values: { kind },
      ...rest,
    });
    await db.entries.create([
      line('note', grow.id, 'note', 'human', { mediaIds: ['photo', 'still'] }),
      line('preset-phase', grow.id, 'phase', 'preset'),
      line('plan-phase', grow.id, 'phase', 'plan'),
      line('harvest', grow.id, 'harvest', 'human'),
      line('reading', grow.id, 'measurement', 'device', { deviceId: DEVICE, plantIds: [plant.id] }),
      line('plan-step', grow.id, 'plan', 'plan', { deviceId: DEVICE }),
      line('alarm', null as unknown as string, 'alarm', 'alarm'),
      line('other-note', other.id, 'note', 'human'),
    ]);
    const picture = (id: string, kind: MediaKind, rest: Record<string, unknown>) => ({
      id,
      kind,
      mime: 'image/jpeg',
      bytes: 1,
      capturedAt: at,
      ...rest,
    });
    await db.media.create([
      picture('photo', 'photo', { growId: grow.id, uploadedBy: OWNER }),
      picture('still', 'still', { cameraId: 'camera-1', spaceId: TENT }),
      picture('other-photo', 'photo', { growId: other.id, uploadedBy: OWNER }),
    ]);
    await db.follows.create([
      { id: 'follow', userId: STRANGER, growId: grow.id },
      { id: 'other-follow', userId: STRANGER, growId: other.id },
    ]);
    const chart = (id: string, growId: string | null) => ({
      id,
      ownerId: MEMBER,
      name: id,
      definition: { growId, deviceIds: [DEVICE], span: { kind: 'grow' as const }, intervalSeconds: 3600 },
    });
    await db.chartViews.create([chart('of-the-grow', grow.id), chart('of-the-tent', null)]);
    await db.plans.create({ id: 'plan', deviceId: DEVICE, name: 'Plan', growId: grow.id });

    await grows.remove(grow.id);

    expect(await db.entries.countDocuments({ growId: grow.id })).toBe(0);
    const entries = await db.entries
      .find({ id: { $in: ['note', 'preset-phase', 'plan-phase', 'harvest', 'reading', 'plan-step', 'alarm', 'other-note'] } })
      .sort({ id: 1 })
      .lean();
    expect(entries.map(entry => [entry.id, entry.growId, entry.plantIds])).toEqual([
      ['alarm', null, []],
      ['other-note', other.id, []],
      ['plan-step', null, []],
      ['reading', null, []],
    ]);
    expect((await db.media.find().lean()).map(media => media.id).sort()).toEqual(['other-photo', 'still']);
    expect((await db.follows.find().lean()).map(follow => follow.id)).toEqual(['other-follow']);
    expect((await db.chartViews.find().lean()).map(view => view.id)).toEqual(['of-the-tent']);
    expect(await db.plans.findOne({ id: 'plan' }).lean()).toMatchObject({ growId: null });
    expect(await plantsOfGrow(other.id)).not.toEqual([]);
  });

  /**
   * A phase and a placement each state a set of plants, so a plant that is gone
   * has to leave both: an id in one of them that names no plant is a plant the
   * grow still says it has, which the summary would put somewhere and the count
   * would include.
   */
  it('leaves the scopes that named it when it is removed', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.split(session(OWNER), grow.id, { plantIds: [plants[0].id, plants[1].id], stage: 'drying', spaceId: FRIDGE }, OWNER, NOTHING_HIDDEN);

    await grows.removePlant(plants[0].id);

    const read = await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN);
    expect(read.phases.flatMap(row => row.plantIds ?? [])).toEqual([plants[1].id]);
    expect(read.placements.flatMap(row => row.plantIds ?? [])).not.toContain(plants[0].id);
    expect(read.summary.locations.flatMap(where => where.plantIds)).not.toContain(plants[0].id);
  });

  /**
   * "Pflanze löschen" after a harvest, or the undo of "Neue Pflanze", left a nameless "Geerntet" line in the diary
   * that nothing could correct: the plant's harvest goes with it, and a harvest of several keeps the others - with
   * its typed amounts as they were, which is what the scale said (Chris, 2026-11-14).
   */
  it('takes its harvest out of the diary with it, and keeps the rest of a harvest of several as it was typed', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.harvest(grow.id, { plantIds: [plants[0].id], wetWeightG: 60, dryWeightG: 12.5 }, OWNER, NOTHING_HIDDEN);
    await grows.harvest(grow.id, { plantIds: [plants[1].id, plants[2].id], wetWeightG: 200, dryWeightG: 41 }, OWNER, NOTHING_HIDDEN);

    await grows.removePlant(plants[0].id);
    await grows.removePlant(plants[1].id);

    const lines = await db.entries.find({ growId: grow.id, kind: 'harvest' }).lean();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ plantIds: [plants[2].id], values: { kind: 'harvest', wetWeightG: 200, dryWeightG: 41 } });
  });

  it('takes a scope that was only that plant away with it', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.addPhase(grow.id, { stage: 'drying', plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);

    await grows.removePlant(plants[0].id);

    expect((await grows.read(session(OWNER), grow.id, NOTHING_HIDDEN)).phases).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// What a reader who is not one of the household is told
// ---------------------------------------------------------------------------

describe('what is left out for a stranger', () => {
  const hidden = { weights: true, counts: true, authors: true };

  it('hides the weights', async () => {
    const grow = await started();
    const plant = (await plantsOfGrow(grow.id))[0];
    await grows.updatePlant(plant.id, { harvest: { harvestedAt: TEN_DAYS_LATER.toISOString(), wetWeightG: 120, dryWeightG: 30 } }, NOTHING_HIDDEN);

    const page = await grows.listPlants(grow.id, { weights: true, counts: false, authors: true });
    expect(page.items[0].harvest).toMatchObject({ wetWeightG: null, dryWeightG: null });
  });

  it('answers no plants at all where the count is hidden, rather than a shorter list', async () => {
    const grow = await started();

    expect((await grows.listPlants(grow.id, hidden)).items).toEqual([]);
  });

  it('empties the scopes that would state the count again', async () => {
    const grow = await started();
    const plants = await plantsOfGrow(grow.id);
    await grows.addPhase(grow.id, { stage: 'drying', plantIds: [plants[0].id] }, OWNER, NOTHING_HIDDEN);

    const read = await grows.read(session(OWNER), grow.id, hidden);
    expect(read.phases[0].plantIds).toEqual([]);
    expect(read.summary.locations.every(row => row.plantIds.length === 0)).toBe(true);
  });

  it('tells the owner everything', async () => {
    const grow = await started();

    expect((await grows.listPlants(grow.id, NOTHING_HIDDEN)).items).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

describe('the grows a caller is shown', () => {
  beforeEach(() => started());

  it.each([
    ['its owner', 1, OWNER],
    ['somebody who may manage the room it stands in', 1, MANAGER],
    ['somebody who may log in the tent', 1, MEMBER],
    ['a stranger', 0, STRANGER],
  ])('shows %s %i of them', async (_who, count, userId) => {
    expect((await grows.list(session(userId), {})).items).toHaveLength(count);
  });

  /**
   * The office does not widen this list either: it feeds the grow list and the
   * diary's subjects, both of which are the reader's own. An administrator
   * opens one named grow through `access()`, where being the office is the
   * whole point.
   */
  it('shows an administrator their own grows and none of a stranger´s', async () => {
    await db.grows.create({
      id: 'grow-theirs',
      ownerId: STRANGER,
      name: 'Theirs',
      type: 'photoperiod',
      slug: 'theirs',
      startedAt: STARTED_AT,
      updatedAt: STARTED_AT,
    });

    const listed = (await grows.list(admin(OWNER), {})).items.map(grow => grow.id);

    expect(listed).not.toContain('grow-theirs');
    expect(listed).toHaveLength(1);
  });

  it('shows a demo session the demo account´s grows and no others', async () => {
    expect((await grows.list(demo(), {})).items).toHaveLength(0);
    expect((await grows.list(demo(OWNER), {})).items).toHaveLength(1);
  });

  it('lists a demo session somebody else´s grow only while it runs in a place of the demo account', async () => {
    await db.spaces.updateOne({ id: TENT }, { ownerId: 'user-tour' });
    expect((await grows.list(demo('user-tour'), {})).items).toHaveLength(1);

    await db.grows.updateMany({}, { endedAt: new Date('2026-06-01T00:00:00.000Z') });
    expect((await grows.list(demo('user-tour'), {})).items).toHaveLength(0);
  });

  it('shows the demo no time a grow spent in a place that is not the demo account´s', async () => {
    const grow = (await db.grows.findOne({}).lean())!;
    const stay = (id: string, spaceId: string | null) => ({ id, spaceId, startedAt: STARTED_AT, endedAt: null, plantIds: null });
    await db.spaces.create({ id: 'space-neighbour', ownerId: STRANGER, kind: 'tent', name: 'Next door' });
    await db.grows.updateOne({ id: grow.id }, { placements: [stay('own', TENT), stay('theirs', 'space-neighbour'), stay('nowhere', null)] });

    const shown = async (ctx: AccessContext) =>
      (await grows.requireFor(grow.id, await access.require(ctx, subjectRef('grow', grow.id), 'view'))).placements.map(one => one.id);

    expect(await shown(demo(OWNER))).toEqual(['own', 'nowhere']);
    expect(await shown(session(OWNER))).toEqual(['own', 'theirs', 'nowhere']);
  });

  it('filters by the space a grow stands in', async () => {
    expect((await grows.list(session(OWNER), {}, TENT)).items).toHaveLength(1);
    expect((await grows.list(session(OWNER), {}, FRIDGE)).items).toHaveLength(0);
  });

  it('widens that to every grow the space has ever held when asked, and only when asked', async () => {
    await db.grows.updateOne({}, { $set: { 'placements.0.endedAt': new Date('2026-06-01T08:00:00.000Z') } });

    // Harvesting closes the placement, and with it the only route by which the
    // Charts view can offer a finished run of the tent to lay under this one.
    expect((await grows.list(session(OWNER), {}, TENT)).items).toHaveLength(0);
    expect((await grows.list(session(OWNER), {}, TENT, true)).items).toHaveLength(1);
    // Still only the tent it stood in, and still only what the caller may see.
    expect((await grows.list(session(OWNER), {}, FRIDGE, true)).items).toHaveLength(0);
    expect((await grows.list(session(STRANGER), {}, TENT, true)).items).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The access matrix
// ---------------------------------------------------------------------------

/**
 * Every route that names its subject in the path, asked of every kind of
 * caller - through the guard that decides it, on the handler the router would
 * have called. A route that forgot to declare what it needs lets everybody
 * through here, which is the mistake worth catching: a wrong need is a bug, a
 * missing one is a hole.
 */
const ROUTES = {
  'GET /grows/{id}': GrowsController.prototype.read,
  'PATCH /grows/{id}': GrowsController.prototype.update,
  'DELETE /grows/{id}': GrowsController.prototype.remove,
  'GET /grows/{id}/plants': GrowsController.prototype.plants,
  'POST /grows/{id}/plants': GrowsController.prototype.addPlant,
  'POST /grows/{id}/phases': GrowsController.prototype.addPhase,
  'PATCH /grows/{id}/phases/{phaseId}': GrowsController.prototype.updatePhase,
  'DELETE /grows/{id}/phases/{phaseId}': GrowsController.prototype.removePhase,
  'POST /grows/{id}/placements': GrowsController.prototype.addPlacement,
  'PATCH /grows/{id}/placements/{placementId}': GrowsController.prototype.updatePlacement,
  'DELETE /grows/{id}/placements/{placementId}': GrowsController.prototype.removePlacement,
  'POST /grows/{id}/harvests': GrowsController.prototype.harvest,
  'POST /grows/{id}/splits': GrowsController.prototype.split,
  'PATCH /plants/{id}': PlantsController.prototype.update,
  'DELETE /plants/{id}': PlantsController.prototype.remove,
} as const;

const READS = ['GET /grows/{id}', 'GET /grows/{id}/plants'];
const EVERYTHING = Object.keys(ROUTES);
const NOTHING: string[] = [];

const contextFor = (handler: unknown, controller: object, id: string, ctx: AccessContext): ExecutionContext =>
  ({
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => controller.constructor,
    switchToHttp: () => ({
      getRequest: () => ({
        params: { id },
        headers: {},
        query: {},
        auth: { userId: ctx.userId, isAdmin: ctx.isAdmin, isDemo: ctx.isDemo, demoOwnerId: ctx.demoOwnerId },
      }),
    }),
  }) as unknown as ExecutionContext;

const allowedRoutes = async (ctx: AccessContext, plantId: string): Promise<string[]> => {
  const guard = new AccessGuard(new Reflector(), access);
  const allowed: string[] = [];

  for (const [route, handler] of Object.entries(ROUTES)) {
    const controller = route.includes('/plants/{id}') ? PlantsController.prototype : GrowsController.prototype;
    try {
      await guard.canActivate(contextFor(handler, controller, route.includes('/plants/{id}') ? plantId : GROW, ctx));
      allowed.push(route);
    } catch (error) {
      if (!(error instanceof ProblemException)) throw error;
    }
  }

  return allowed;
};

describe('who may do what to a grow', () => {
  let plantId: string;

  beforeEach(async () => {
    await db.grows.create({
      id: GROW,
      ownerId: OWNER,
      name: 'The grow',
      type: 'photoperiod',
      slug: 'the-grow',
      placements: [{ id: 'placement-1', spaceId: TENT, startedAt: STARTED_AT, endedAt: null, plantIds: null }],
      startedAt: STARTED_AT,
    });

    const plant = await db.plants.create({ id: 'plant-1', growId: GROW, strain: 'Amnesia', label: 'Amnesia 1' });
    plantId = plant.id;
  });

  it('lets the owner do all of it', async () => {
    expect(await allowedRoutes(session(OWNER), plantId)).toEqual(EVERYTHING);
  });

  it('lets somebody who may manage do everything but delete the grow', async () => {
    expect(await allowedRoutes(session(MANAGER), plantId)).toEqual(EVERYTHING.filter(route => route !== 'DELETE /grows/{id}'));
  });

  it('lets somebody who may log read it and change nothing', async () => {
    expect(await allowedRoutes(session(MEMBER), plantId)).toEqual(READS);
  });

  it('tells a stranger nothing', async () => {
    expect(await allowedRoutes(session(STRANGER), plantId)).toEqual(NOTHING);
  });

  it('tells a demo session nothing about a grow that is not part of the tour', async () => {
    expect(await allowedRoutes(demo(), plantId)).toEqual(NOTHING);
  });

  it('lets a demo session read a grow that is part of the tour, and write none of it', async () => {
    expect(await allowedRoutes(demo(OWNER), plantId)).toEqual(READS);
  });

  it('says a grow a caller may not see is not there, rather than that they may not see it', async () => {
    const refusal = await allowedRefusal(session(STRANGER), GrowsController.prototype.read);

    expect(refusal.problem.status).toBe(404);
    expect(refusal.problem.code).toBe('grow_not_found');
  });

  it('admits a grow exists to somebody who may read it but not change it', async () => {
    const refusal = await allowedRefusal(session(MEMBER), GrowsController.prototype.update);

    expect(refusal.problem.status).toBe(403);
    expect(refusal.problem.code).toBe('insufficient_access');
  });
});

const allowedRefusal = async (ctx: AccessContext, handler: unknown): Promise<ProblemException> => {
  const guard = new AccessGuard(new Reflector(), access);

  try {
    await guard.canActivate(contextFor(handler, GrowsController.prototype, GROW, ctx));
  } catch (error) {
    return error as ProblemException;
  }

  throw new Error('The request was allowed.');
};
