import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { z } from 'zod';
import type { Entry, GrowDayEvent, GrowDiaryDay, GrowDiaryPage, GrowDiaryWeek, GrowPicturesPage } from '@fg2/shared-types/v1';
import { growDayAt, growDayUpTo, growOriginOf, stageWeekOf } from '@fg2/shared-types/v1-schemas';
import { AccessRange, Grant, isOutsider } from '@common/v1/access.types';
import { everStoodIn } from '@common/v1/camera-placements';
import { pageOf } from '@common/v1/pages';
import { peopleNamed, peopleOf } from '@common/v1/people';
import { Span, clampRange, closedBefore, overlapsRange, seenOf, withinRange } from '@common/v1/range';
import { pageQuery } from '@common/v1/validation';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { StoredTargetChange } from '@database/schemas/v1/target-changes.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { spacesDuring } from '../grow/grow-places';
import { Redaction } from '../grow/grow-serialiser';
import { GrowsService } from '../grow/grows.service';
import { dayClimateOf } from './day-climate';
import {
  DIARY_KINDS,
  EDGE_LINES,
  STILL_RUNNING,
  TOLD_AS_STRETCHES,
  TOLD_OF_MACHINES,
  linesOfGrow,
  mergedRuns,
  serialiseDiaryEntry,
  stretchEvent,
  switchedOnAgain,
  toldOf,
  writtenFor,
} from './diary-entries';
import { DayStill, SHORTEST_FILM_SECONDS, WeekFilm, endOfFilm, middleOfFilm, stillsOfDays, viewsOf, weekFilmsOf } from './diary-pictures';
import {
  DiaryDay,
  DiaryWeek,
  dateStartOf,
  diaryWeeksOf,
  headlinePhaseAt,
  horizonOf,
  linesOf,
  middayOf,
  weeksAfter,
  weeksBetween,
} from './grow-calendar';
import { GrowClimateService, RecordedController } from './grow-climate.service';
import type { DeviceChange } from '../timeline/place-history';

/**
 * A grow's diary as it writes itself: a card per day, a week of them at a time.
 *
 * Nothing of a day is stored. Its picture is the cameras', its climate and
 * what the devices did are read from the measurement store, and its lines are
 * the entries dated to it - so a day reads the same whether or not anybody
 * typed anything, and a correction of the record corrects the diary.
 *
 * **What a page costs.** Once: the grow and its owner, the grow's lines and
 * the plan's over the page, the cameras and the controllers where it stood,
 * the week films, each controller's target record and the people named. Per
 * week and controller one history read of the store - and, where its readings
 * left their band, one of the raw samples around those runs - and per page one read of
 * the stills around every day's midday plus two per day that had none there.
 * The weeks' reads run side by side.
 *
 * The pictures of a page (`pictures`) are the same weeks for the same reader
 * with only the lines, the films and the stills: no read of the store at all.
 */

/** A page is what a phone shows before somebody asks for more: the days of this week and the two before it. */
const DEFAULT_WEEKS = 3;
const MAX_WEEKS = 12;

const dayBound = z.coerce.number().int().positive().optional();

export const diaryQuery = pageQuery.extend({
  limit: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      `How many weeks one read answers: ${DEFAULT_WEEKS} when left out, and ${MAX_WEEKS} when more than that is asked for - each week is a read of every controller that stood with the grow.`,
    ),
  dayFrom: dayBound.describe(
    'Only the days of the grow from this one on, so a chapter of it can be read by itself; a week it cuts holds the rest of its days.',
  ),
  dayTo: dayBound.describe('Only the days of the grow up to and with this one.'),
});

export type DiaryQuery = z.infer<typeof diaryQuery>;

/** A safety net, not a page size: a runaway alarm or a device restarting in a loop must not become a read of everything. */
const MAX_ENTRIES_PER_PAGE = 2000;

/** How many lines from before the grow began the last page carries. They are a slip of the date, not a diary of their own. */
const MAX_EARLIER = 200;

/** What a controller recorded over a week, and the place it stands in. */

/**
 * What both reads of a page begin with: the grow, the reader's window, the
 * weeks the cursor and the limit pick, and of those the part the reader may
 * see and the grow lived through. Null where the page holds no week.
 */
interface PageFrame {
  grow: GrowDocument;
  zone: string | null;
  origin: Date;
  horizon: Date;
  range: AccessRange;
  weeks: DiaryWeek[];
  nextCursor: string | null;
  seen: Span;
  life: Span;
  spaceIds: (string | null)[];
  /** The places of `spaceIds`; a stretch in no place has none. */
  named: string[];
}

/** What the pictures of a page are built from that was read once for all of its days. */
interface PictureWorld {
  grow: GrowDocument;
  grant: Grant;
  hide: Redaction;
  range: AccessRange;
  origin: Date;
  horizon: Date;
  zone: string | null;
  lines: EntryDocument[];
  stills: Map<number, DayStill>;
  films: WeekFilm[];
}

/** Everything else the days of a diary page are built from that was read once for all of them. */
interface PageWorld extends PictureWorld {
  /** When the devices of the place were in maintenance; none for a reader from outside. */
  maintenance: Span[];
  /** When a device of the place had its regulation switched off; none for a reader from outside. */
  controlOff: Span[];
  /** When another device took over the climate where the grow stood; none for a reader from outside. */
  changes: DeviceChange[];
  /** The devices that stood where the grow stood, and when; null for a reader from outside. */
  alongside: { deviceId: string; alongside: Span[] }[] | null;
}

@Injectable()
export class GrowDiaryService {
  constructor(
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.targetChange) private readonly targetRecord: Model<StoredTargetChange>,
    private readonly grows: GrowsService,
    private readonly climate: GrowClimateService,
  ) {}

  public async page(growId: string, grant: Grant, query: DiaryQuery, now: Date = new Date()): Promise<GrowDiaryPage> {
    const frame = await this.frameOf(growId, grant, query, now);
    if (!frame) return { items: [], nextCursor: null, people: [], earlier: [], devices: [] };
    const { grow, zone, origin, range, life, spaceIds, named } = frame;

    const [pictured, earlier, controllers, changes, alongside] = await Promise.all([
      this.picturedIn(frame, grant, isOutsider(grant) ? [] : named),
      // What was dated to before the grow began has no day, and stands after the last of them.
      frame.nextCursor === null && (query.dayFrom ?? 1) <= 1 ? this.earlierThan(grow, grant, dateStartOf(origin, zone), range) : Promise.resolve([]),
      this.climate.controllersIn(spaceIds, life),
      isOutsider(grant) ? [] : this.climate.deviceChanges(grow.placements, life),
      // A reader from outside is told no device: the lines they read name none.
      isOutsider(grant) ? null : this.climate.alongside(grow.placements, spaceIds, life),
    ]);
    const { world: pictures, maintenance, controlOff } = pictured;
    // One read of the store per week of the page, each over the part of the week the grow lived and the reader may see.
    const stretches = frame.weeks.map(week => lifeOf(week, life));
    const recorded = await this.climate.recorded(
      controllers,
      grow.placements,
      stretches.filter((stretch): stretch is Span => stretch !== null),
      isOutsider(grant),
    );
    const recordedOf = new Map(
      frame.weeks.filter((_week, index) => stretches[index] !== null).map((week, index) => [week.weekNumber, recorded[index]] as const),
    );

    const world: PageWorld = { ...pictures, maintenance, controlOff, changes, alongside };
    const weeks = frame.weeks.map(week => ({
      ...this.weekOf(week, world),
      days: [...week.days].reverse().flatMap(day => this.dayOf(day, world, recordedOf.get(week.weekNumber) ?? []) ?? []),
    }));

    const before = earlier.map(entry => serialiseDiaryEntry(entry, world.hide, grant));
    const people = await peopleNamed(this.users, [
      ...weeks.flatMap(week => week.days.flatMap(day => day.entries.flatMap(peopleOf))),
      ...before.flatMap(peopleOf),
    ]);

    // What the devices the lines name, and those they are named among, are called where they stood, for one the reader
    // holds no longer or never did.
    const said = [...weeks.flatMap(week => week.days.flatMap(day => day.entries)), ...before];
    const devices = isOutsider(grant)
      ? []
      : await this.climate.calledIn([...said.map(entry => entry.deviceId), ...(alongside ?? []).map(one => one.deviceId)], grow.ownerId);

    return { items: weeks, nextCursor: frame.nextCursor, people, earlier: before, devices };
  }

  /**
   * The pictures of the same weeks a page of the diary holds, for the same
   * reader: each day's camera picture and the lines with a picture. Nothing of
   * the measurement store is read - no climate, no device, nobody named - which
   * is most of what a page of the diary costs.
   */
  public async pictures(growId: string, grant: Grant, query: DiaryQuery, now: Date = new Date()): Promise<GrowPicturesPage> {
    const frame = await this.frameOf(growId, grant, query, now);
    if (!frame) return { items: [], nextCursor: null };

    // The lines of the place are the diary's as well: a picture is filed with them the way the diary files it.
    const { world } = await this.picturedIn(frame, grant, isOutsider(grant) ? [] : frame.named);
    const withPictures = { ...world, lines: world.lines.filter(entry => entry.mediaIds.length > 0) };
    const items = frame.weeks.map(week => ({
      ...this.weekOf(week, withPictures),
      days: [...week.days].reverse().flatMap(day => {
        const seen = seenOn(day, withPictures);
        return seen ? [{ date: day.date, dayNumber: day.dayNumber, still: stillOf(day, withPictures), entries: linesOn(seen, withPictures) }] : [];
      }),
    }));

    return { items, nextCursor: frame.nextCursor };
  }

  private async frameOf(growId: string, grant: Grant, query: DiaryQuery, now: Date): Promise<PageFrame | null> {
    const grow = await this.grows.requireFor(growId, grant);
    const zone = await this.grows.zoneOf(grow);
    const origin = growOriginOf(grow);
    const horizon = horizonOf(grow, now);
    const range = clampRange(grant);

    // A week the reader's window begins or closed in is the days of it that are theirs, and is named by those.
    const dayFrom = Math.max(query.dayFrom ?? 1, range.startsAt ? growDayAt(origin, range.startsAt, zone) : 1);
    const dayTo = Math.min(query.dayTo ?? Infinity, closedBefore(range, now) ? growDayUpTo(origin, range.endsAt!, zone) : Infinity);
    // Newest first, which is the order a diary is read in.
    const lived = weeksBetween(diaryWeeksOf(origin, horizon, zone), dayFrom, dayTo).filter(week => overlapsRange(range, week.startsAt, week.endsAt));
    const page = pageOf(weeksAfter(lived.reverse(), query.cursor), limitOf(query.limit), week => ({
      at: week.startsAt,
      id: String(week.weekNumber),
    }));
    if (page.items.length === 0) return null;

    // What the reader may see of the page, and of that what the grow lived
    // through: the first date begins at midnight and the grow some hours later.
    const seen = seenOf({ startsAt: page.items[page.items.length - 1].startsAt, endsAt: laterOf(page.items[0].endsAt, horizon, false) }, range);
    const life = { startsAt: laterOf(seen.startsAt, origin, true), endsAt: seen.endsAt };
    const spaceIds = spacesDuring(grow, life.startsAt, life.endsAt);
    const named = spaceIds.filter((id): id is string => id !== null);

    return { grow, zone, origin, horizon, range, weeks: page.items, nextCursor: page.nextCursor, seen, life, spaceIds, named };
  }

  /**
   * The lines, the films and the stills of a page, which both reads hand out alike - so what a share link or a public
   * grow is shown of them cannot differ between the diary and its pictures.
   */
  private async picturedIn(
    frame: PageFrame,
    grant: Grant,
    linesWhere: string[],
  ): Promise<{ world: PictureWorld; maintenance: Span[]; controlOff: Span[] }> {
    const { grow, origin, horizon, range, seen, life, named } = frame;
    // A link that was not made to carry pictures is not told that a camera exists either.
    const views = grant.includeCameras && named.length > 0 ? viewsOf(grow.placements, await this.camerasIn(named), isOutsider(grant)) : [];
    const days = frame.weeks.flatMap(week => week.days.map(day => ({ day, life: lifeOf(day, life) })).filter(one => one.life !== null));

    const [hide, { lines, maintenance, controlOff }, films, stills] = await Promise.all([
      this.grows.redaction(grant),
      this.linesIn(grow, grant, seen, linesWhere),
      weekFilmsOf(this.media, views, named, seen, range),
      stillsOfDays(
        this.media,
        views,
        days.map(({ day, life: lived }) => ({ key: day.dayNumber, ...lived!, ...pictureOf(day, lived!, horizon, grow) })),
        life,
      ),
    ]);

    return { world: { grow, grant, hide, range, origin, horizon, zone: frame.zone, lines, stills, films }, maintenance, controlOff };
  }

  /** How a week is named, and its film; its days are each read's own. */
  private weekOf(week: DiaryWeek, world: PictureWorld): Omit<GrowDiaryWeek, 'days'> {
    const { grow, origin, horizon, zone } = world;
    // A week that is over is named after the stage standing at its middle, and
    // that stage's week then; the week still running after the stage the grow
    // is in now, and its week today - which is what the grow's head says.
    const over = week.endsAt <= horizon;
    const at = over ? new Date((week.startsAt.getTime() + week.endsAt.getTime()) / 2) : new Date(horizon.getTime() - 1);
    const phase = headlinePhaseAt(grow, at);
    // A film is cut on the calendar's weeks, which are not the grow's: it is this week's where most of it lies here,
    // which is where its middle does.
    // Where another grow began beside this one its week is two films, and the longer tells more of it.
    const film = world.films
      .filter(one => (one.lengthSeconds ?? SHORTEST_FILM_SECONDS) >= SHORTEST_FILM_SECONDS && within(week, middleOfFilm(one, horizon)))
      .reduce<(typeof world.films)[number] | null>(
        (best, one) => (best === null || (one.lengthSeconds ?? 0) > (best.lengthSeconds ?? 0) ? one : best),
        null,
      );
    const last = week.days[week.days.length - 1]?.dayNumber ?? week.dayFrom;

    return {
      weekNumber: week.weekNumber,
      dayFrom: week.dayFrom,
      dayTo: week.dayTo,
      stage: phase?.stage ?? null,
      preset: phase?.preset ?? null,
      stageWeek: phase ? stageWeekOf(origin, phase.startedAt, growDayAt(origin, at, zone), zone) : null,
      film: film
        ? {
            mediaId: film.id,
            // Named by those of its days that are this week's.
            dayFrom: Math.max(week.dayFrom, growDayAt(origin, film.capturedAt, zone)),
            // A film's end is the first instant after its span, and no later than the grow has lived.
            dayTo: Math.min(last, growDayAt(origin, new Date(endOfFilm(film, horizon).getTime() - 1), zone)),
            lengthSeconds: film.lengthSeconds ?? null,
          }
        : null,
    };
  }

  private dayOf(day: DiaryDay, world: PageWorld, devices: RecordedController[]): GrowDiaryDay | null {
    const seen = seenOn(day, world);
    if (!seen) return null;

    const running = world.grow.endedAt === null && day.endsAt > world.horizon;
    // The day's lines are filed by the date; its climate and its picture are of the hours the grow lived.
    const life = lifeOf(seen, { startsAt: world.origin, endsAt: world.horizon });
    // Only the controllers that stood where the grow stood that day speak for it, each for the hours it did.
    const { climate, events } = life
      ? dayClimateOf(
          devices.filter(device => device.alongside.some(stay => stay.startsAt < life.endsAt && stay.endsAt > life.startsAt)),
          life,
          running,
        )
      : { climate: null, events: [] };
    // What the devices did, and how well they kept to their targets, is for the people who keep the place: a page
    // anybody may open says how the day was and what was done to the plants.
    const outsider = isOutsider(world.grant);
    // Maintenance and regulation switched off, each the part of its stretch that falls on this day. Only the day still
    // running can say it is on: one that is over ends the stretch with itself, whatever the days after it held.
    const stretches = (kind: 'maintenance' | 'controlOff', runs: Span[]): GrowDayEvent[] =>
      runs.flatMap(run => {
        const part = lifeOf(run, seen);
        return part ? [stretchEvent(kind, running ? { startsAt: part.startsAt, endsAt: run.endsAt } : part, part.endsAt)] : [];
      });
    const switched = [...stretches('maintenance', world.maintenance), ...stretches('controlOff', world.controlOff)];

    // The stage at the day's middle, as a week that is over is named at its own.
    const phase = headlinePhaseAt(world.grow, new Date((day.startsAt.getTime() + day.endsAt.getTime()) / 2));

    return {
      date: day.date,
      dayNumber: day.dayNumber,
      startsAt: seen.startsAt.toISOString(),
      endsAt: seen.endsAt.toISOString(),
      still: stillOf(day, world),
      climate: climate && outsider ? { ...climate, inBandFraction: null } : climate,
      phase: phase
        ? { stage: phase.stage, preset: phase.preset, stageWeek: stageWeekOf(world.origin, phase.startedAt, day.dayNumber, world.zone) }
        : null,
      events: outsider ? [] : [...events, ...switched, ...world.changes.filter(change => within(seen, new Date(change.at)))].sort(byInstant),
      entries: linesOn(seen, world),
      // The devices a line of the day is named among: where the place held another that day, it says which it means.
      ...(world.alongside
        ? {
            deviceIds: world.alongside
              .filter(one => one.alongside.some(stay => stay.startsAt < seen.endsAt && stay.endsAt > seen.startsAt))
              .map(one => one.deviceId),
          }
        : {}),
    };
  }

  /**
   * The lines of the page, newest first: the grow's own diary - what people
   * wrote, and the alarms raised where it stood while it stood there, which are
   * every grow's standing there (`linesOfGrow`) - and the plan's steps there. A plan's line names its place and not always a grow,
   * so it is found by the place and kept by the placement; one about another
   * grow sharing the tent is that grow's. Beside them the lines that say
   * maintenance went on and off and regulation off and on, which are told as
   * stretches and not as lines - read from before the page as well, since one
   * begun there runs on into it, and kept for the time the grow stood there.
   */
  private async linesIn(grow: GrowDocument, grant: Grant, span: Span, spaceIds: string[]): Promise<ReturnType<typeof toldOf>> {
    const lived = linesOf(grow, span);
    const during = { occurredAt: { $gte: lived.startsAt, $lt: lived.endsAt } };
    const [diary, machines, before] = await Promise.all([
      this.entries
        .find({ $and: [linesOfGrow(grow), { kind: { $in: DIARY_KINDS }, ...during, ...writtenFor(grant) }] })
        .sort({ occurredAt: -1, id: -1 })
        .limit(MAX_ENTRIES_PER_PAGE)
        .lean<EntryDocument[]>(),
      spaceIds.length === 0
        ? Promise.resolve([])
        : this.entries
            .find({
              $and: [{ spaceId: { $in: spaceIds }, growId: { $in: [null, grow.id] }, ...during }, TOLD_OF_MACHINES],
            })
            .sort({ occurredAt: -1, id: -1 })
            .limit(MAX_ENTRIES_PER_PAGE)
            .lean<EntryDocument[]>(),
      // Each place its own, so a busy one does not crowd out the last word of another.
      Promise.all(
        spaceIds.map(spaceId =>
          this.entries
            .find({ $and: [{ spaceId, occurredAt: { $lt: lived.startsAt } }, TOLD_AS_STRETCHES, withinRange('occurredAt', clampRange(grant))] })
            .sort({ occurredAt: -1, id: -1 })
            .limit(EDGE_LINES)
            .lean<EntryDocument[]>(),
        ),
      ),
    ]);
    const there = machines.filter(entry =>
      grow.placements.some(
        placement =>
          placement.spaceId === entry.spaceId &&
          placement.startedAt <= entry.occurredAt &&
          (placement.endedAt === null || placement.endedAt > entry.occurredAt),
      ),
    );

    const machine = [...before.flat(), ...machines];
    const again = await switchedOnAgain(this.targetRecord, machine, clampRange(grant));
    const inPlaces = spaceIds.map(spaceId => {
      const { maintenance, controlOff } = toldOf(
        machine.filter(entry => entry.spaceId === spaceId),
        again,
      );
      const stays = grow.placements
        .filter(placement => placement.spaceId === spaceId)
        .map(placement => ({ startsAt: placement.startedAt, endsAt: placement.endedAt ?? STILL_RUNNING }));
      const whileThere = (runs: Span[]) => stays.flatMap(stay => runs.flatMap(run => lifeOf(run, stay) ?? []));
      return { maintenance: whileThere(maintenance), controlOff: whileThere(controlOff) };
    });

    return {
      lines: toldOf([...(await this.grows.linesFor(diary, grant)), ...there], again).lines,
      maintenance: mergedRuns(inPlaces.flatMap(place => place.maintenance)),
      controlOff: mergedRuns(inPlaces.flatMap(place => place.controlOff)),
    };
  }

  /** What was written to the grow for a moment before the date it began on, newest first, inside the reader's window. */
  private async earlierThan(grow: GrowDocument, grant: Grant, firstDate: Date, range: AccessRange): Promise<EntryDocument[]> {
    if (range.endsAt && range.endsAt <= (range.startsAt ?? firstDate)) return [];

    const lines = await this.entries
      .find({
        growId: grow.id,
        kind: { $in: DIARY_KINDS },
        ...writtenFor(grant),
        occurredAt: { $lt: range.endsAt && range.endsAt < firstDate ? range.endsAt : firstDate, ...(range.startsAt ? { $gte: range.startsAt } : {}) },
      })
      .sort({ occurredAt: -1, id: -1 })
      .limit(MAX_EARLIER)
      .lean<EntryDocument[]>();
    return this.grows.linesFor(lines, grant);
  }

  /** A removed camera is included: it is a tombstone and its pictures keep their link. */
  private camerasIn(spaceIds: string[]): Promise<Pick<CameraDocument, 'id' | 'spaceId' | 'placements'>[]> {
    return this.cameras
      .find(everStoodIn(spaceIds), { id: 1, spaceId: 1, placements: 1 })
      .lean<Pick<CameraDocument, 'id' | 'spaceId' | 'placements'>[]>();
  }
}

/** The later of two instants, or with `later` false the earlier. */
const laterOf = (one: Date, other: Date, later: boolean): Date => (one > other === later ? one : other);

/** The part of a stretch inside another, or nothing where they do not meet. */
const lifeOf = (stretch: Span, within: Span): Span | null => {
  const startsAt = laterOf(stretch.startsAt, within.startsAt, true);
  const endsAt = laterOf(stretch.endsAt, within.endsAt, false);
  return endsAt > startsAt ? { startsAt, endsAt } : null;
};

/** The part of a day the reader may see; nothing for a day outside their window. */
const seenOn = (day: DiaryDay, world: PictureWorld): Span | null =>
  lifeOf(day, seenOf({ startsAt: day.startsAt, endsAt: laterOf(day.endsAt, world.horizon, false) }, world.range));

const stillOf = (day: DiaryDay, world: PictureWorld): GrowDiaryDay['still'] => {
  const still = world.stills.get(day.dayNumber);
  return still?.cameraId ? { mediaId: still.id, cameraId: still.cameraId, capturedAt: still.capturedAt.toISOString() } : null;
};

/** The lines of a day, which are filed by its date. */
const linesOn = (seen: Span, world: PictureWorld): Entry[] =>
  world.lines.filter(entry => within(linesOf(world.grow, seen), entry.occurredAt)).map(entry => serialiseDiaryEntry(entry, world.hide, world.grant));

/**
 * Which picture stands for a day: the one taken nearest midday - and for the
 * day still running the newest taken in the light, which is what is growing
 * there now. Until its lamp has come on that day has no picture yet.
 */
const pictureOf = (day: DiaryDay, lived: Span, horizon: Date, grow: GrowDocument): { nearest: Date; darkToo: boolean } => {
  const running = grow.endedAt === null && day.endsAt > horizon;
  const midday = middayOf(day);
  return { nearest: running || midday > lived.endsAt ? lived.endsAt : midday, darkToo: !running };
};

const within = (span: Span, at: Date): boolean => at >= span.startsAt && at < span.endsAt;

/** In the order things happened. The instants are compared and not their spelling: one with milliseconds sorts before its own whole second as text. */
const byInstant = (one: { at: string }, other: { at: string }): number => Date.parse(one.at) - Date.parse(other.at);

const limitOf = (limit?: number): number => (!limit || limit < 1 ? DEFAULT_WEEKS : Math.min(Math.trunc(limit), MAX_WEEKS));
