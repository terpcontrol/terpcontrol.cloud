import { Injectable } from '@nestjs/common';
import { BY_THE_GROWER_EXPRESSION } from '@common/v1/entries';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { EntryKind, GrowReport, GrowReportPhase, GrowTotals, PhaseTargets } from '@fg2/shared-types/v1';
import { STAGES_WITH_CLIMATE, type StageSpan, growDayAt, growDayUpTo, growOriginOf, stageSpansOf } from '@fg2/shared-types/v1-schemas';
import { AccessRange, Grant, isOutsider } from '@common/v1/access.types';
import { everStoodIn, stillsSeen } from '@common/v1/camera-placements';
import { peopleNamed, peopleOf } from '@common/v1/people';
import { clampRange, overlapsRange, seenOf, storyEndsAt, withinRange } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument, PhaseDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { spacesDuring } from '../grow/grow-places';
import { Redaction, growUpTo, harvestOf } from '../grow/grow-serialiser';
import { GrowsService } from '../grow/grows.service';
import { viewsOf } from './diary-pictures';
import { DIARY_KINDS, serialiseDiaryEntry, writtenFor } from './diary-entries';
import { dateStartOf, horizonOf } from './grow-calendar';
import { GrowClimateService } from './grow-climate.service';

/**
 * The Report tab: the grow told as chapters, one per phase - a split's too.
 *
 * A chapter is a stretch of the grow at one stage, with the picture that stands
 * for it, how the tent was kept during it, how much of it was on target and
 * what was done to the plants. It is the same story the public page tells, one
 * level above the diary's days.
 *
 * **What it costs.** One read of the grow and its plants, one of the diary that
 * the chapters count, one aggregate for the totals, one of the cameras and one
 * of the people it names. Then per chapter: one time-series read per controller
 * and one Mongo read for its cover. A grow with five phases in a tent with one
 * controller is therefore five Mongo reads and ten more - far less than the
 * diary days, because a phase is weeks long and is read as one window. That is
 * also why the report carries no days: the diary reads those, and a
 * report that repeated them would make opening the second tab cost the first
 * one twice over.
 */

/** How far from the middle of a chapter its cover may have been taken. A phase is weeks long; half a day of slack is nothing. */
const COVER_WINDOW_MS = 12 * 60 * 60 * 1000;

/** A safety net. A grow's human diary is hundreds of lines, not hundreds of thousands. */
const MAX_ENTRIES = 5000;

/** One stretch of the grow at one stage, before it is answered: the shared span with its phase. */
type Chapter = StageSpan<PhaseDocument>;

@Injectable()
export class GrowReportService {
  constructor(
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    private readonly grows: GrowsService,
    private readonly climate: GrowClimateService,
  ) {}

  /**
   * The report as the reader's own window makes it.
   *
   * A grow is read here twice over: once as a shape in time - when it began,
   * when it ended, how many days that was, which stage covered which of them -
   * and once as measurements taken inside that shape. Both halves belong to the
   * window. The grow is therefore narrowed to `growUpTo` before a single figure
   * is worked out, so that a grow that ended in August has not ended as far as a
   * link whose fortnight closed in March is concerned and its day count stops
   * where that fortnight did; and every chapter is summarised over `seenOf`
   * rather than over the phase, so that one shared day states that day's climate
   * and not the coldest night of the eleven weeks it sits in.
   *
   * What a reader is still told about time before their window is the grow's own
   * `startedAt` and the day a chapter began - the two facts the day counter is
   * relative to, which the public page states to the same reader in the same
   * words ("day 56 of flowering"). The window governs how far the story runs
   * forward and what may be measured inside it, not whether the reader may be
   * told what day it is.
   */
  public async read(growId: string, grant: Grant, now: Date = new Date()): Promise<GrowReport> {
    const range = clampRange(grant);
    const until = storyEndsAt(range, now);
    const grow = growUpTo(await this.grows.requireFor(growId, grant), until);
    const origin = growOriginOf(grow);
    const horizon = horizonOf(grow, until);
    const zone = await this.grows.zoneOf(grow);

    const [hide, plants, diary, totals] = await Promise.all([
      this.grows.redaction(grant),
      this.grows.plantsOf(growId),
      this.diaryOf(growId, grant),
      this.totalsOf(growId, grant),
    ]);

    const chapters = [...stageSpansOf(grow, horizon, zone), ...splitSpansOf(grow, horizon, zone)]
      .sort((one, other) => one.startsAt.getTime() - other.startsAt.getTime())
      .filter(chapter => overlapsRange(range, chapter.startsAt, chapter.endsAt ?? horizon));
    const told = await Promise.all(chapters.map(chapter => this.chapterOf(chapter, { grow, hide, grant, range, horizon, zone, diary, chapters })));

    const people = await peopleNamed(
      this.users,
      told.flatMap(chapter => chapter.training.flatMap(peopleOf)),
    );

    return {
      growId: grow.id,
      name: grow.name,
      description: grow.description,
      type: grow.type,
      startedAt: grow.startedAt.toISOString(),
      endedAt: grow.endedAt?.toISOString() ?? null,
      dayCount: growDayUpTo(origin, horizon, zone),
      plantCount: hide.counts ? null : plants.length,
      strains: [...new Set(plants.map(plant => plant.strain))],
      coverMediaId: grow.coverMediaId,
      filmMediaId: grow.filmMediaId,
      // Newest first, which is the order the chapters are read in.
      phases: told.reverse(),
      harvest: harvestOf(plants, diary, hide, range),
      totals,
      people,
    };
  }

  /**
   * One chapter, told over as much of it as the reader was sent.
   *
   * A phase overruns a window far more often than it fits inside one - it is
   * weeks long and a link is usually days - so the stretch every figure below is
   * read over is the phase intersected with the window, never the phase. The
   * chapter still calls itself by the phase's own dates, because that is what it
   * is a chapter of; what it states about the tent is only ever the part the
   * reader holds.
   */
  private async chapterOf(chapter: Chapter, world: ReportWorld): Promise<GrowReportPhase> {
    const { grow, horizon } = world;
    const seen = seenOf({ startsAt: chapter.startsAt, endsAt: chapter.endsAt ?? horizon }, world.range);
    // A split's chapter is told where its own plants stood.
    const split = chapter.phase.plantIds;
    const stood = split
      ? { ...grow, placements: grow.placements.filter(one => one.plantIds === null || one.plantIds.some(id => split.includes(id))) }
      : grow;
    const spaceIds = spacesDuring(stood, seen.startsAt, seen.endsAt);
    // A split's chapter counts the lines about its own plants and those about the whole grow, never the other plants'.
    const entries = world.diary.filter(
      entry => tellsOf(chapter, entry.occurredAt, world) && (!split || entry.plantIds.length === 0 || entry.plantIds.some(id => split.includes(id))),
    );

    const controllers = await this.climate.controllersIn(spaceIds, seen);
    const [climate, coverMediaId] = await Promise.all([
      this.climate.summarise(controllers, stood.placements, seen, bandOf(chapter)),
      this.coverOf(stood, spaceIds, new Date((seen.startsAt.getTime() + seen.endsAt.getTime()) / 2), world.grant, world.range).then(
        cover => cover ?? photoOf(entries, new Date((seen.startsAt.getTime() + seen.endsAt.getTime()) / 2), world.grant),
      ),
    ]);

    const counted = (kind: EntryKind): number => entries.filter(entry => entry.kind === kind).length;

    return {
      phaseId: chapter.phase.id,
      stage: chapter.phase.stage,
      preset: chapter.phase.preset,
      startedAt: chapter.startsAt.toISOString(),
      endedAt: chapter.endsAt?.toISOString() ?? null,
      dayFrom: chapter.dayFrom,
      // The day before the next chapter's first, so the grow's own chapters are a
      // partition of the grow and add up to the day count above them - a split's
      // lies over them. Null while the phase is the one the grow is in, which is
      // what "\u2192 today" says.
      dayTo: chapter.endsAt ? chapter.dayTo : null,
      dayCount: chapter.dayCount,
      // A chapter tells where the plants stood only to somebody who keeps them:
      // a public diary is a story, and the spaces it names are addresses in
      // somebody's flat that tie it to the rest of their account.
      spaceIds: isOutsider(world.grant) ? null : spaceIds.filter((id): id is string => id !== null),
      coverMediaId,
      climate: climate.climate,
      // The photoperiod the chapter was kept on, which the summariser has
      // already worked out: the read above asks for the lamp's switchings
      // because the day and night averages are split by them, so the hours were
      // paid for and then dropped, and the report said nothing about light
      // while the diary's days of the same grow printed it. A phase is the
      // stretch over which a photoperiod is constant, which is the figure this
      // states better than any week does.
      lightHours: climate.lightHours,
      inBandPercent: climate.inBandPercent,
      waterCount: counted('water'),
      feedCount: counted('feed'),
      // Oldest first, like the diary this was read from: "topped d18 · LST d20"
      // is the order it happened in.
      training: entries.filter(entry => entry.kind === 'training').map(entry => serialiseDiaryEntry(entry, world.hide, world.grant)),
    };
  }

  /**
   * The still nearest the middle of a chapter, which is the picture it is told
   * under.
   *
   * A link that was not made to carry pictures gets none, and is not told that a
   * camera hangs in the tent either: a cover's id is a picture that exists and
   * the instant it was taken at. What is left is searched inside the window, so
   * a chapter that reaches past a link's end is covered by a picture from inside
   * it or by nothing.
   *
   * `middle` is the middle of the chapter as its reader can see it, which is why
   * the owner and somebody holding a link into the same phase are covered by
   * different pictures: the one a reader is shown a fortnight of should be
   * headed by a picture from that fortnight.
   */
  private async coverOf(
    grow: GrowDocument,
    spaceIds: readonly (string | null)[],
    middle: Date,
    grant: Grant,
    range: AccessRange,
  ): Promise<string | null> {
    if (!grant.includeCameras) return null;

    const named = spaceIds.filter((id): id is string => id !== null);
    if (named.length === 0) return null;

    // A camera that has since been removed is a tombstone and its pictures keep
    // their link, so a chapter that is over still has the cover it was taken with.
    const cameras = await this.cameras.find(everStoodIn(named), { id: 1, spaceId: 1, placements: 1 }).lean<CameraDocument[]>();
    const views = viewsOf(grow.placements, cameras, isOutsider(grant));
    if (views.length === 0) return null;

    const searched = seenOf({ startsAt: new Date(middle.getTime() - COVER_WINDOW_MS), endsAt: new Date(middle.getTime() + COVER_WINDOW_MS) }, range);
    if (searched.startsAt > searched.endsAt) return null;

    const stills = await this.media
      .find(
        {
          ...stillsSeen(views, searched),
          // A chapter is told under a picture of the tent lit, never of it dark.
          lit: { $ne: false },
        },
        { id: 1, capturedAt: 1 },
      )
      .lean<Pick<MediaDocument, 'id' | 'capturedAt'>[]>();

    return (
      stills.reduce<Pick<MediaDocument, 'id' | 'capturedAt'> | null>(
        (best, still) =>
          best === null || Math.abs(still.capturedAt.getTime() - middle.getTime()) < Math.abs(best.capturedAt.getTime() - middle.getTime())
            ? still
            : best,
        null,
      )?.id ?? null
    );
  }

  private async diaryOf(growId: string, grant: Grant): Promise<EntryDocument[]> {
    const lines = await this.entries
      .find({ $and: [{ growId, kind: { $in: DIARY_KINDS } }, withinRange('occurredAt', clampRange(grant)), writtenFor(grant)] })
      .sort({ occurredAt: 1, id: 1 })
      .limit(MAX_ENTRIES)
      .lean<EntryDocument[]>();
    return this.grows.linesFor(lines, grant);
  }

  /**
   * The four numbers above the chapters, counted in the database rather than
   * from the rows that were read. The public page states the same four, so it
   * asks for them here rather than counting a grow's diary a second way.
   *
   * The pictures are counted as pictures and not as entries of a kind. A photo
   * is something a line carries rather than something a line is - an entry of
   * any human kind may name pictures in `mediaIds`, a watering with a picture
   * of the runoff is a watering, and every diary that came from the old app
   * carries its pictures on notes - so counting rows of kind `photo` answered
   * zero over grows holding dozens. Counting them inside the same aggregate
   * keeps them inside the window and the kinds this already clamps to, so a
   * share link cannot be told about a picture from outside its own weeks.
   *
   * The entries counted are the grower's own: an alarm's line is the diary's to
   * tell and no entry, and a share link, which is given no such line, must read
   * the same figure as the owner.
   *
   * A line about a camera's own picture is left out where the reader was not
   * given the cameras, matching the covers and the stills the rest of the page
   * withholds from that reader.
   */
  public async totalsOf(growId: string, grant: Grant): Promise<GrowTotals> {
    const pictures = { $size: { $ifNull: ['$mediaIds', []] } };
    const rows = await this.entries.aggregate<{ _id: EntryKind; count: number; own: number; pictures: number }>([
      { $match: { $and: [{ growId, kind: { $in: DIARY_KINDS } }, withinRange('occurredAt', clampRange(grant)), writtenFor(grant)] } },
      {
        $group: {
          _id: '$kind',
          count: { $sum: 1 },
          own: { $sum: { $cond: [BY_THE_GROWER_EXPRESSION, 1, 0] } },
          pictures: { $sum: grant.includeCameras ? pictures : { $cond: [{ $eq: ['$cameraId', null] }, pictures, 0] } },
        },
      },
    ]);

    const of = (kind: EntryKind): number => rows.find(row => row._id === kind)?.count ?? 0;

    return {
      entryCount: rows.reduce((sum, row) => sum + row.own, 0),
      waterCount: of('water'),
      feedCount: of('feed'),
      photoCount: rows.reduce((sum, row) => sum + row.pictures, 0),
    };
  }
}

/**
 * The band a chapter is graded against, or nothing - in which case the report
 * states how the tent was kept and says nothing about how well.
 *
 * It is the phase's own snapshot and never a controller's present setpoints.
 * The store holds readings and never setpoints, so the snapshot taken when a
 * phase began is the only band that belongs to the stretch being judged: a
 * fridge set for a flowering run in September is not what a January seedling
 * week was aimed at, and grading one against the other states as a fact about
 * how somebody kept their tent a verdict that is really about a number they
 * changed last week. A phase that recorded no band - every migrated one, and
 * one entered while no controller stood in the space - has no grade rather than
 * a borrowed one; entering a phase snapshots the controller's targets into it,
 * so a grow written in this app loses nothing.
 *
 * A stage with no climate of its own is left ungraded for a second reason: it
 * was never steered. Jars in a cupboard are not a tent held off target, and the
 * app's own phase sheet says so when the stage is picked.
 */
const bandOf = (chapter: Chapter): PhaseTargets | null =>
  STAGES_WITH_CLIMATE.includes(chapter.phase.stage) ? (chapter.phase.targets ?? null) : null;

/**
 * The chapters of a split: a phase only some of the plants entered - two of four
 * gone into flowering while the rest stays in veg - is a chapter of its own, from
 * its start to the next phase any of its plants entered or the grow's end. The
 * grow's own chapters (`stageSpansOf`) leave it out, as a span of half the plants
 * would say the grow flowered; told nowhere, the Bericht of a grow split into
 * flowering said only "Veg". It lies over the grow's chapters rather than in
 * their partition.
 */
const splitSpansOf = (grow: GrowDocument, horizon: Date, zone: string | null): Chapter[] => {
  const origin = growOriginOf(grow);
  const lastDay = growDayUpTo(origin, horizon, zone);
  const phases = grow.phases.filter(phase => phase.startedAt.getTime() <= horizon.getTime());

  return phases.flatMap(phase => {
    const plantIds = phase.plantIds;
    if (plantIds === null) return [];
    const next = phases
      .filter(other => other.startedAt > phase.startedAt && (other.plantIds === null || other.plantIds.some(id => plantIds.includes(id))))
      .sort((one, other) => one.startedAt.getTime() - other.startedAt.getTime())[0];
    const dayFrom = growDayAt(origin, phase.startedAt, zone);
    const dayTo = next ? Math.max(dayFrom, growDayAt(origin, next.startedAt, zone) - 1) : Math.max(dayFrom, lastDay);

    return [
      {
        phase,
        stage: phase.stage,
        startsAt: phase.startedAt,
        endsAt: next?.startedAt ?? grow.endedAt,
        dayFrom,
        dayTo,
        dayCount: dayTo - dayFrom + 1,
      },
    ];
  });
};

interface ReportWorld {
  grow: GrowDocument;
  hide: Redaction;
  grant: Grant;
  /** The window the chapters and everything they are built from are clamped to. */
  range: AccessRange;
  horizon: Date;
  zone: string | null;
  diary: EntryDocument[];
  /** Every chapter told, oldest first. */
  chapters: Chapter[];
}

/**
 * Whether a chapter tells what happened at an instant. A chapter states the days it covers and the diary beside it
 * files its lines under those same days, so its lines are the ones of its days and not of the hours its phase ran: a
 * watering in the morning of the day the grow went into flower in the evening is on the first day of the flowering
 * chapter. Where two phases of the same plants began on one day, that day's lines are divided at the hour the second
 * began. The harvest that ends a grow at midnight is on its last day, as in the diary, and a line from before the grow
 * began is in no chapter: the diary keeps those under a heading of their own.
 */
const tellsOf = (chapter: Chapter, at: Date, { grow, horizon, zone, chapters }: ReportWorld): boolean => {
  if (at > horizon) return false;
  const origin = growOriginOf(grow);
  if (at < dateStartOf(origin, zone)) return false;
  const day = Math.min(growDayAt(origin, at, zone), growDayUpTo(origin, horizon, zone));
  const plantIds = chapter.phase.plantIds;
  const thatDay = chapters.filter(
    one =>
      day >= one.dayFrom &&
      day <= one.dayTo &&
      (plantIds === null ? one.phase.plantIds === null : one.phase.plantIds?.some(id => plantIds.includes(id))),
  );

  return (thatDay.filter(one => one.startsAt <= at).pop() ?? thatDay[0]) === chapter;
};

/**
 * A chapter the cameras did not see lit around its middle is told under the
 * photo written into it nearest that middle, as the days of its diary already are -
 * a picture of a cam taken into a photo line only where the reader may see the
 * cameras.
 */
const photoOf = (entries: EntryDocument[], middle: Date, grant: Grant): string | null =>
  entries
    .filter(entry => entry.mediaIds.length > 0 && (grant.includeCameras || entry.cameraId === null))
    .reduce<EntryDocument | null>(
      (best, entry) =>
        best === null || Math.abs(entry.occurredAt.getTime() - middle.getTime()) < Math.abs(best.occurredAt.getTime() - middle.getTime())
          ? entry
          : best,
      null,
    )?.mediaIds[0] ?? null;
