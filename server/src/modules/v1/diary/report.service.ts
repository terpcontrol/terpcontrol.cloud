import { Injectable } from '@nestjs/common';
import { BY_THE_GROWER_EXPRESSION } from '@common/v1/entries';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { EntryKind, GrowReport, GrowReportPhase, GrowTotals, PhaseTargets } from '@fg2/shared-types/v1';
import { STAGES_WITH_CLIMATE, growDayAt, growDayUpTo, growOriginOf } from '@fg2/shared-types/v1-schemas';
import { Grant, isOutsider } from '@common/v1/access.types';
import { peopleNamed, peopleOf } from '@common/v1/people';
import { clampRange, seenOf, withinRange } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { Chapter, placementsOf } from '../grow/grow-phases';
import { spacesDuring } from '../grow/grow-places';
import { Redaction, harvestOf } from '../grow/grow-serialiser';
import { GrowsService } from '../grow/grows.service';
import { DIARY_KINDS, serialiseDiaryEntry, writtenFor } from './diary-entries';
import { ChapterWorld, GrowChaptersService, lastDayOf, linesOfChapter } from './grow-chapters.service';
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

/** A safety net. A grow's human diary is hundreds of lines, not hundreds of thousands. */
const MAX_ENTRIES = 5000;

@Injectable()
export class GrowReportService {
  constructor(
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    private readonly grows: GrowsService,
    private readonly climate: GrowClimateService,
    private readonly chapters: GrowChaptersService,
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
   * `startedAt` and the date a chapter began - the two facts the day counter is
   * relative to, which the public page states to the same reader in the same
   * words ("day 56 of flowering"). The window governs which days the story runs
   * over and counts, and what may be measured inside it, not whether the reader
   * may be told what day it is.
   */
  public async read(growId: string, grant: Grant, now: Date = new Date()): Promise<GrowReport> {
    const world = await this.chapters.worldOf(growId, grant, now);
    const { grow, range, horizon, zone } = world;
    const origin = growOriginOf(grow);

    const [hide, plants, diary, totals, cameras, toldUnder] = await Promise.all([
      this.grows.redaction(grant),
      this.grows.plantsOf(growId),
      this.diaryOf(growId, grant),
      this.totalsOf(growId, grant),
      this.chapters.camerasOf(world),
      this.chapters.toldUnder(grow, grant),
    ]);

    const told = await Promise.all(world.chapters.map(chapter => this.chapterOf(chapter, { ...world, hide, diary, cameras })));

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
      // Of a link's window, as every figure beside it is: none where the window has yet to begin, or begins after the grow.
      dayCount: Math.max(0, growDayUpTo(origin, horizon, zone) - (range.startsAt ? growDayAt(origin, range.startsAt, zone) : 1) + 1),
      plantCount: hide.counts ? null : plants.length,
      strains: [...new Set(plants.map(plant => plant.strain))],
      ...toldUnder,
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
   * chapter still says when the phase began and ended, because that is what it
   * is a chapter of; the days it counts and what it states about the tent are
   * only ever the part the reader holds.
   */
  private async chapterOf(chapter: Chapter, world: ReportWorld): Promise<GrowReportPhase> {
    const { grow, horizon } = world;
    const seen = seenOf({ startsAt: chapter.startsAt, endsAt: chapter.endsAt ?? horizon }, world.range);
    // A split's chapter is told where its own plants stood.
    const placements = placementsOf(chapter, grow);
    const spaceIds = spacesDuring({ ...grow, placements }, seen.startsAt, seen.endsAt);
    const entries = linesOfChapter(chapter, world.diary, world);

    const controllers = await this.climate.controllersIn(spaceIds, seen);
    const [climate, pictures] = await Promise.all([
      this.climate.summarise(controllers, placements, seen, bandOf(chapter)),
      this.chapters.picturesOf(chapter, world, entries, world.cameras),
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
      // lies over them.
      dayTo: lastDayOf(chapter, world),
      dayCount: chapter.dayCount,
      // A chapter tells where the plants stood only to somebody who keeps them:
      // a public diary is a story, and the spaces it names are addresses in
      // somebody's flat that tie it to the rest of their account.
      spaceIds: isOutsider(world.grant) ? null : spaceIds.filter((id): id is string => id !== null),
      ...pictures,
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

interface ReportWorld extends ChapterWorld {
  hide: Redaction;
  diary: EntryDocument[];
  cameras: CameraDocument[];
}
