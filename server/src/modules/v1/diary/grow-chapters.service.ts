import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { ChapterFilm, GrowChapter, GrowChapters } from '@fg2/shared-types/v1';
import { growDayAt, growDayUpTo, growOriginOf } from '@fg2/shared-types/v1-schemas';
import { AccessRange, Grant, isOutsider } from '@common/v1/access.types';
import { everStoodIn, stillsSeen } from '@common/v1/camera-placements';
import { Span, clampRange, closedBefore, overlapsRange, picturesWithinRange, seenOf, storyEndsAt, withinRange } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { isKept } from '../camera/film-periods';
import { Chapter, chaptersOf, placementsOf, wholeStaysOf } from '../grow/grow-phases';
import { spacesDuring } from '../grow/grow-places';
import { growUpTo } from '../grow/grow-serialiser';
import { GrowsService } from '../grow/grows.service';
import {
  A_DAY_MS,
  GrowView,
  WeekFilm,
  chapterFilmsOf,
  daysShownBy,
  endOfFilm,
  leftOutBy,
  liesInAStay,
  showsFrom,
  middleOfFilm,
  viewsOf,
  watchableOf,
  wholeFilmsOf,
} from './diary-pictures';
import { DIARY_KINDS, writtenFor } from './diary-entries';
import { dateStartOf, horizonOf } from './grow-calendar';

/**
 * The chapters of a grow - a phase each, a split's too - with the picture each
 * is told under and the films of it.
 *
 * It is what the report tells its story by and what the diary and its pictures
 * are entered by: a reader who wants the first weeks of a long grow picks its
 * first phase rather than paging back to it. None of it reads the measurement
 * store, so it can stand at the top of a page: the grow, its cameras, the lines
 * that carry a picture, and per chapter a few indexed reads of the pictures.
 */

/** How far from the middle of a chapter its cover is looked for first. A phase is weeks long; half a day of slack is nothing. */
const COVER_WINDOW_MS = 12 * 60 * 60 * 1000;

/** A safety net, as the report's own. */
const MAX_ENTRIES = 5000;

/** What the chapters of one grow are told from, for one reader. */
export interface ChapterWorld {
  /** The grow as far as the reader's window lets its story run (`growUpTo`). */
  grow: GrowDocument;
  grant: Grant;
  /** The window everything a chapter is built from is clamped to. */
  range: AccessRange;
  horizon: Date;
  zone: string | null;
  /** Whether the reader's window closed in the past: a chapter then runs to the last day in it, and not to today. */
  closed: boolean;
  /** Every chapter the window reaches into, oldest first. */
  chapters: Chapter[];
}

@Injectable()
export class GrowChaptersService {
  constructor(
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    private readonly grows: GrowsService,
  ) {}

  public async read(growId: string, grant: Grant, now: Date = new Date()): Promise<GrowChapters> {
    const world = await this.worldOf(growId, grant, now);

    const [hide, pictured, cameras] = await Promise.all([this.grows.redaction(grant), this.picturedLines(growId, grant), this.camerasOf(world)]);

    const items = await Promise.all(
      world.chapters.map(async chapter => ({
        phaseId: chapter.phase.id,
        stage: chapter.phase.stage,
        preset: chapter.phase.preset,
        dayFrom: chapter.dayFrom,
        dayTo: lastDayOf(chapter, world),
        split: chapter.phase.plantIds === null ? null : { plantCount: hide.counts ? null : chapter.phase.plantIds.length },
        ...(await this.picturesOf(chapter, world, linesOfChapter(chapter, pictured, world), cameras)),
      })),
    );

    return { items, films: await this.filmsOfWhole(world, cameras, items) };
  }

  /**
   * The films of the grow as a whole: the one somebody had made of it, or those the builder keeps, one per place. The
   * latter are told only where they leave out next to nothing the chapters' films show - no camera there has Premium, the
   * film of a place is still to come, a reader whose window ends within -, and the former while it leaves out next to
   * nothing of them: made in the middle of a grow, it stays that short. Empty, the chapters' films are the grow's.
   */
  private async filmsOfWhole(world: ChapterWorld, cameras: readonly CameraDocument[], chapters: readonly GrowChapter[]): Promise<ChapterFilm[]> {
    const { grow, grant, horizon, range } = world;
    const stood = wholeStaysOf(grow.placements);
    const spaceIds = stood.map(stay => stay.spaceId).filter((id): id is string => id !== null);
    const views = spaceIds.length > 0 ? viewsOf({ placements: stood, endedAt: grow.endedAt }, cameras, isOutsider(grant)) : [];
    const whole = { startsAt: growOriginOf(grow), endsAt: horizon };
    const span = seenOf(whole, range);
    const { filmMediaId } = await this.toldUnder(grow, grant);
    const [films, asked] = await Promise.all([
      wholeFilmsOf(this.media, views, spaceIds, span, range),
      filmMediaId ? this.media.findOne({ $and: [{ id: filmMediaId }, ...picturesWithinRange(range)] }).lean<WeekFilm>() : null,
    ]);

    const kept = keptWithin(watchableOf(films, grow), whole, Infinity, world).map(film => toldAs(film, world));
    const tellsAll = leavesOutLittle(
      kept,
      chapters.filter(chapter => chapter.split === null).flatMap(chapter => chapter.films),
    );
    const askedFor = asked ? [toldAs(asked, world)] : [];
    if (askedFor.length > 0 && (!tellsAll || leavesOutLittle(askedFor, kept))) return askedFor;

    return tellsAll ? kept : [];
  }

  /** The grow narrowed to the reader's window, and its chapters there. */
  public async worldOf(growId: string, grant: Grant, now: Date): Promise<ChapterWorld> {
    const range = clampRange(grant);
    const until = storyEndsAt(range, now);
    const grow = growUpTo(await this.grows.requireFor(growId, grant), until);
    const horizon = horizonOf(grow, until);
    const zone = await this.grows.zoneOf(grow);
    const firstDay = range.startsAt && growDayAt(growOriginOf(grow), range.startsAt, zone);
    const chapters = chaptersOf(grow, horizon, zone)
      .filter(chapter => overlapsRange(range, chapter.startsAt, chapter.endsAt ?? horizon))
      // The day a phase changes on is the new one's, so the one before has none left in a window that begins that midnight.
      .filter(chapter => firstDay === null || chapter.dayTo >= firstDay)
      .map(chapter => fromTheWindowOn(chapter, firstDay));

    return { grow, grant, range, horizon, zone, closed: closedBefore(range, now), chapters };
  }

  /**
   * The cameras that ever stood where the grow did. A camera that has since been removed is a tombstone and its pictures
   * keep their link, so a chapter that is over still has the cover it was taken with. A link that was not made to carry
   * pictures is not told that a camera exists either.
   */
  public async camerasOf({ grow, grant }: ChapterWorld): Promise<CameraDocument[]> {
    const places = grow.placements.map(stay => stay.spaceId).filter((id): id is string => id !== null);
    if (!grant.includeCameras || places.length === 0) return [];

    return this.cameras.find(everStoodIn(places), { id: 1, spaceId: 1, placements: 1 }).lean<CameraDocument[]>();
  }

  /**
   * The cover and the film the grow as a whole is told under. A link that was made without the cameras is refused both
   * where a camera took them, so it is not pointed at them either; a grow's own address serves them (`belongsToGrow`).
   */
  public async toldUnder(grow: GrowDocument, grant: Grant): Promise<Pick<GrowDocument, 'coverMediaId' | 'filmMediaId'>> {
    const { coverMediaId, filmMediaId } = grow;
    if (grant.grantee !== 'share' || grant.includeCameras) return { coverMediaId, filmMediaId };

    const photo = coverMediaId && (await this.media.exists({ id: coverMediaId, cameraId: null }));
    return { coverMediaId: photo ? coverMediaId : null, filmMediaId: null };
  }

  /**
   * What a chapter is seen by: its cover and its films. `lines` are the lines it tells.
   *
   * The cover is the lit still nearest the middle of the chapter as its reader
   * can see it, which is why the owner and somebody holding a link into the same
   * phase are covered by different pictures; where the cameras did not see that
   * middle lit, the photo written nearest it, as the days of the diary already
   * are; and where nobody took one either, any lit still of the chapter.
   */
  public async picturesOf(
    chapter: Chapter,
    world: ChapterWorld,
    lines: readonly EntryDocument[],
    cameras: readonly CameraDocument[],
  ): Promise<{ coverMediaId: string | null; films: ChapterFilm[] }> {
    const { grow, grant, horizon, range } = world;
    const seen = seenOf({ startsAt: chapter.startsAt, endsAt: chapter.endsAt ?? horizon }, range);
    const middle = new Date((seen.startsAt.getTime() + seen.endsAt.getTime()) / 2);
    const stood = placementsOf(chapter, grow);
    const spaceIds = spacesDuring({ ...grow, placements: stood }, seen.startsAt, seen.endsAt).filter((id): id is string => id !== null);
    const views = spaceIds.length > 0 ? viewsOf({ placements: stood, endedAt: grow.endedAt }, cameras, isOutsider(grant)) : [];

    const around = seenOf({ startsAt: new Date(middle.getTime() - COVER_WINDOW_MS), endsAt: new Date(middle.getTime() + COVER_WINDOW_MS) }, range);
    const [cover, films] = await Promise.all([
      this.stillNearest(middle, views, around).then(
        async still => still ?? photoOf(lines, middle, grant) ?? (await this.stillNearest(middle, views, seen)),
      ),
      chapterFilmsOf(this.media, views, spaceIds, seen, range),
    ]);

    return { coverMediaId: cover, films: filmsToldOf(chapter, films, world) };
  }

  /** The still taken in the light nearest an instant: a chapter is told under a picture of the tent lit, never of it dark. */
  private async stillNearest(middle: Date, views: readonly GrowView[], searched: Span): Promise<string | null> {
    if (views.length === 0 || searched.startsAt > searched.endsAt) return null;

    const nearest = (span: Span, direction: 1 | -1) =>
      span.startsAt > span.endsAt
        ? null
        : this.media
            .findOne({ lit: { $ne: false }, ...stillsSeen(views, span) }, { id: 1, capturedAt: 1 })
            .sort({ capturedAt: direction })
            .lean<Pick<MediaDocument, 'id' | 'capturedAt'>>();
    const [before, after] = await Promise.all([
      nearest({ startsAt: searched.startsAt, endsAt: middle < searched.endsAt ? middle : searched.endsAt }, -1),
      nearest({ startsAt: middle > searched.startsAt ? middle : searched.startsAt, endsAt: searched.endsAt }, 1),
    ]);
    if (!before || !after) return (before ?? after)?.id ?? null;

    return middle.getTime() - before.capturedAt.getTime() <= after.capturedAt.getTime() - middle.getTime() ? before.id : after.id;
  }

  /** The lines of the grow that carry a picture, oldest first, as far as the reader may see them. */
  private async picturedLines(growId: string, grant: Grant): Promise<EntryDocument[]> {
    const lines = await this.entries
      .find({
        $and: [
          { growId, kind: { $in: DIARY_KINDS }, 'mediaIds.0': { $exists: true } },
          withinRange('occurredAt', clampRange(grant)),
          writtenFor(grant),
        ],
      })
      .sort({ occurredAt: 1, id: 1 })
      .limit(MAX_ENTRIES)
      .lean<EntryDocument[]>();
    return this.grows.linesFor(lines, grant);
  }
}

/** A chapter whose first days lie before the reader's window begins with the window, as the last ends with it. */
const fromTheWindowOn = (chapter: Chapter, firstDay: number | null): Chapter =>
  firstDay === null || firstDay <= chapter.dayFrom
    ? chapter
    : { ...chapter, dayFrom: firstDay, dayCount: chapter.dayCount - (firstDay - chapter.dayFrom) };

/** The last day a chapter states; null while it runs on into today, which is what "→ today" says. */
export const lastDayOf = (chapter: Chapter, { closed }: Pick<ChapterWorld, 'closed'>): number | null =>
  chapter.endsAt || closed ? chapter.dayTo : null;

/**
 * The lines a chapter tells. A split's chapter counts the lines about its own plants and those about the whole grow,
 * never the other plants'.
 */
export const linesOfChapter = (chapter: Chapter, lines: readonly EntryDocument[], world: ChapterWorld): EntryDocument[] => {
  const split = chapter.phase.plantIds;
  return lines.filter(
    entry => tellsOf(chapter, entry.occurredAt, world) && (!split || entry.plantIds.length === 0 || entry.plantIds.some(id => split.includes(id))),
  );
};

/** Of the days some films show, how many others may leave out and still tell as much. */
const LEFT_OUT_SHARE = 1 / 20;

/** Whether some films show the days others do, all but one or but a few of many; films of nothing tell nothing. */
const leavesOutLittle = (films: readonly ChapterFilm[], others: readonly ChapterFilm[]): boolean => {
  const daysOf = (some: readonly ChapterFilm[]) =>
    new Set(some.flatMap(({ dayFrom, dayTo }) => Array.from({ length: dayTo - dayFrom + 1 }, (_, index) => dayFrom + index)));
  const [shown, days] = [daysOf(films), daysOf(others)];
  return films.length > 0 && [...days].filter(day => !shown.has(day)).length <= Math.max(1, days.size * LEFT_OUT_SHARE);
};

/** Whether a film begins at the instant the grow came to a place. */
const cameWith = (film: WeekFilm, grow: Pick<GrowDocument, 'placements'>): boolean =>
  grow.placements.some(stay => stay.startedAt.getTime() === film.capturedAt.getTime());

/**
 * Those of the films the builder keeps that are of one stretch of the grow. One whose ends were put elsewhere since is
 * still of it while it shows nothing but it. After the longest, a short one is only told where the grow came to a place:
 * another grow beside this one may have begun a phase since the film of this one was made. One of another grow that was
 * there before this one came, or stayed on after it, shows days that are not this one's. One that begins with the stretch
 * and runs past an end put back since is this one's until the builder has made it again: where the camera has no other that begins there, or
 * it is that of a grow which came at the same instant and stayed on.
 */
const keptWithin = (films: readonly WeekFilm[], { startsAt, endsAt }: Span, lastDay: number, { grow, horizon, zone }: ChapterWorld): WeekFilm[] => {
  const kept = films.filter(isKept);
  const own = kept.filter(film => liesInAStay(film, grow));
  const overrunning = kept.filter(
    film =>
      !own.includes(film) &&
      (film.capturedAt.getTime() === startsAt.getTime() || cameWith(film, grow)) &&
      !own.some(one => one.cameraId === film.cameraId && one.capturedAt.getTime() === film.capturedAt.getTime()),
  );

  return [...own, ...overrunning]
    .filter(film => film.capturedAt >= startsAt && endOfFilm(film, horizon) <= endsAt && dayFromOf(film, grow, zone) <= lastDay)
    .sort((one, other) => leftOutBy([], other) - leftOutBy([], one))
    .reduce<WeekFilm[]>((told, film) => {
      const length = leftOutBy([], film);
      const came = cameWith(film, grow);
      return leftOutBy(told, film) === length && (told.length === 0 || came || length >= A_DAY_MS) ? [...told, film] : told;
    }, [])
    .sort((one, other) => showsFrom(one).getTime() - showsFrom(other).getTime());
};

const dayFromOf = (film: WeekFilm, grow: GrowDocument, zone: string | null): number =>
  Math.max(1, growDayAt(growOriginOf(grow), showsFrom(film), zone));

/** A film by the days it shows. Its end is the first instant after its span: the day a phase ends on is the next one's, for its film as for the chapter. */
const toldAs = (film: WeekFilm, { grow, horizon, zone }: ChapterWorld, lastDay = Infinity): ChapterFilm => ({
  mediaId: film.id,
  dayFrom: dayFromOf(film, grow, zone),
  dayTo: Math.min(Math.max(1, growDayAt(growOriginOf(grow), new Date(endOfFilm(film, horizon).getTime() - 1), zone)), lastDay),
  lengthSeconds: film.lengthSeconds ?? null,
});

/**
 * The films a chapter plays, one after another.
 *
 * The builder keeps one of every phase, from its first instant to its last - one per place where the grow moved in it, and
 * where two cameras watched, the one that shows more of it. The film somebody had made of the phase begins where the phase
 * does, and is played instead while it shows as much. What neither reaches - no camera was there yet, too few pictures, a
 * reader whose window ends within - is told by the week films: each one most of whose days lie in the chapter,
 * one for a stretch - where two cameras watched, the one that shows more days of
 * the grow, else the one with more of them. A
 * phase shorter than a week may be the most of no film at all, and then plays
 * the one that shows the most of it. A film says the days it shows, also where
 * they reach past the chapter's own.
 */
const filmsToldOf = (chapter: Chapter, films: readonly WeekFilm[], world: ChapterWorld): ChapterFilm[] => {
  const { grow, horizon } = world;
  const watchable = watchableOf(films, grow);
  const startsAt = chapter.startsAt.getTime();
  const endsAt = (chapter.endsAt ?? horizon).getTime();
  const endOf = (film: WeekFilm): number => endOfFilm(film, horizon).getTime();
  const middleOf = (film: WeekFilm): number => middleOfFilm(film, horizon).getTime();

  const ofPhase = watchable.filter(film => film.window === 'phase');
  const kept = keptWithin(ofPhase, { startsAt: chapter.startsAt, endsAt: chapter.endsAt ?? horizon }, chapter.dayTo, world);
  const askedFor = ofPhase
    .filter(film => !isKept(film) && film.capturedAt.getTime() === startsAt)
    // Asked for before the phase after it was recorded further back, one runs on into that one.
    .filter(film => kept.length === 0 || endOf(film) <= endsAt + A_DAY_MS)
    .reduce<WeekFilm | null>((best, film) => (best === null || leftOutBy([], film) > leftOutBy([], best) ? film : best), null);
  const showsAsMuch = (film: WeekFilm): boolean => {
    const length = kept.reduce((sum, one) => sum + leftOutBy([], one), 0);
    return kept.reduce((sum, one) => sum + leftOutBy([film], one), 0) <= Math.min(A_DAY_MS, length / 2);
  };
  const told = askedFor && showsAsMuch(askedFor) ? [askedFor] : kept;

  const weeks = watchable.filter(film => film.window === 'week');
  const mostlyIn = (one: WeekFilm, other: WeekFilm): boolean => middleOf(one) >= other.capturedAt.getTime() && middleOf(one) < endOf(other);
  const mostlyHere = weeks
    .filter(film => middleOf(film) >= startsAt && middleOf(film) < endsAt)
    // Of a week the grow moved in, the film of the place it hardly stood in gives way to the other's.
    .filter(
      (film, _, here) => !here.some(other => daysShownBy(other, grow) > daysShownBy(film, grow) && (mostlyIn(film, other) || mostlyIn(other, film))),
    );
  const filmsOf = new Map<string | null, number>();
  for (const film of mostlyHere) filmsOf.set(film.cameraId, (filmsOf.get(film.cameraId) ?? 0) + 1);
  const byCamera = [...mostlyHere].sort(
    (one, other) =>
      filmsOf.get(other.cameraId)! - filmsOf.get(one.cameraId)! ||
      String(one.cameraId).localeCompare(String(other.cameraId)) ||
      one.capturedAt.getTime() - other.capturedAt.getTime(),
  );
  for (const film of byCamera) {
    if (told.some(one => middleOf(film) >= showsFrom(one).getTime() && middleOf(film) < endOf(one))) continue;
    // The hours since the film of a phase still going was made are no film of their own.
    if (kept.length === 0 || leftOutBy(told, film) >= A_DAY_MS) told.push(film);
  }

  if (told.length === 0) {
    const shown = (film: WeekFilm): number => Math.min(endOf(film), endsAt) - Math.max(film.capturedAt.getTime(), startsAt);
    const most = weeks.reduce<WeekFilm | null>((best, film) => (best === null || shown(film) > shown(best) ? film : best), null);
    if (most && shown(most) > 0) told.push(most);
  }

  return told
    .sort((one, other) => showsFrom(one).getTime() - showsFrom(other).getTime())
    .map(film => toldAs(film, world, isKept(film) ? chapter.dayTo : Infinity));
};

/**
 * Whether a chapter tells what happened at an instant. A chapter states the days it covers and the diary beside it
 * files its lines under those same days, so its lines are the ones of its days and not of the hours its phase ran: a
 * watering in the morning of the day the grow went into flower in the evening is on the first day of the flowering
 * chapter. Where two phases of the same plants began on one day, that day's lines are divided at the hour the second
 * began. The harvest that ends a grow at midnight is on its last day, as in the diary, and a line from before the grow
 * began is in no chapter: the diary keeps those under a heading of their own.
 */
const tellsOf = (chapter: Chapter, at: Date, { grow, horizon, zone, chapters }: ChapterWorld): boolean => {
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
const photoOf = (entries: readonly EntryDocument[], middle: Date, grant: Grant): string | null =>
  entries
    .filter(entry => entry.mediaIds.length > 0 && (grant.includeCameras || entry.cameraId === null))
    .reduce<EntryDocument | null>(
      (best, entry) =>
        best === null || Math.abs(entry.occurredAt.getTime() - middle.getTime()) < Math.abs(best.occurredAt.getTime() - middle.getTime())
          ? entry
          : best,
      null,
    )?.mediaIds[0] ?? null;
