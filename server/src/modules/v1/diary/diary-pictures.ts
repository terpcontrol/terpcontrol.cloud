import { Model, QueryFilter } from 'mongoose';
import { AccessRange } from '@common/v1/access.types';
import { CameraView, EVER, PlacedCamera, filmedOnlyIn, staysIn, stillsSeen } from '@common/v1/camera-placements';
import { isCut, livedStays, spellsOf } from '@common/v1/grow-sight';
import { Span, picturesWithinRange } from '@common/v1/range';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { mediaWindow } from '@fg2/shared-types/v1-schemas';
import { SHORTEST_FILM_SECONDS, isCalendarFilm } from '../camera/film-periods';

/**
 * The cameras' part of a diary: the picture of each day, and the week films.
 *
 * The camera's picture of a day: the still taken in the light nearest one
 * instant of it - midday for a day that is over, so the days read as one
 * picture a day rather than as whatever the camera last sent.
 *
 * A day whose instant the cameras missed can still be one they covered for
 * hours - a lamp on a night schedule, a camera plugged in in the evening - so
 * such a day takes the lit still nearest that instant from anywhere inside
 * it, and only a day the camera never saw lit is shown by a dark one - once
 * it is over.
 */

/**
 * How far from its instant a still may be taken and still stand for the day
 * without a second look. Wide enough that a camera taking one picture an hour
 * answers, narrow enough that reading a week of days is not reading a week of
 * pictures - stills are thinned as they age, so an older day answers a handful
 * of rows and only the newest answers many.
 */
const STILL_WINDOW_MS = 90 * 60 * 1000;

/** A camera's time in front of a grow during one of its stays. */
export interface GrowView extends CameraView {
  /** The time in the place all of a film has to be taken in to count: for a reader whom the place is not open to. Null for everybody else. */
  within: Span | null;
}

/**
 * What the cameras of the places showed of a grow, stay by stay, each while it stood there itself: a picture taken there
 * before the grow came or after it left is another's. A grow's first stay speaks for the hours before it, as a device's
 * does, and its last ends with the grow.
 */
export const viewsOf = (
  grow: Pick<GrowDocument, 'placements' | 'endedAt'>,
  cameras: readonly (PlacedCamera & Pick<CameraDocument, 'id'>)[],
  outsider: boolean,
): GrowView[] => {
  const lived = livedStays(grow);
  const spells = spellsOf(lived);

  return lived.flatMap((stay, index) => {
    const wholeFilms = outsider || isCut(stay);
    const during = { startsAt: index === 0 && !wholeFilms ? EVER.startsAt : stay.startedAt, endsAt: stay.endedAt ?? EVER.endsAt };
    if (stay.spaceId === null || during.endsAt <= during.startsAt) return [];

    const place = stay.spaceId;
    const spell = spells.find(
      one => one.spaceId === place && one.startedAt <= stay.startedAt && (one.endedAt === null || one.endedAt >= during.endsAt),
    )!;
    const within = wholeFilms ? { startsAt: spell.startedAt, endsAt: spell.endedAt ?? EVER.endsAt } : null;
    return cameras.flatMap(camera => {
      const stays = staysIn(camera, [place], during);
      return stays.length > 0 ? [{ id: camera.id, stays, within }] : [];
    });
  });
};

/** The films these views reach into, and only the ones wholly inside a stay where the view says so. */
const filmsSeen = (views: readonly GrowView[]): QueryFilter<MediaDocument> => ({
  $or: views.flatMap(({ id, stays, within }) =>
    stays.map(stay => ({
      cameraId: id,
      capturedAt: { $lt: stay.endsAt, ...(within ? { $gte: within.startsAt } : {}) },
      $and: [reaches(stay), ...(within ? [{ $or: [{ endsAt: null }, { endsAt: { $lte: within.endsAt } }] }] : [])],
    })),
  ),
});

/** A day to find the picture of. `key` is whatever the caller tells its days apart by. */
interface PicturedDay {
  key: number;
  startsAt: Date;
  endsAt: Date;
  /** The instant the picture is taken nearest. */
  nearest: Date;
  /**
   * Whether a picture taken in the dark may stand for the day where it was
   * never seen lit. Not for a day still running: its lamp may yet come on, and
   * until then a black frame says less than no picture.
   */
  darkToo?: boolean;
}

export type DayStill = Pick<MediaDocument, 'id' | 'cameraId' | 'capturedAt'>;

const PROJECTION = { id: 1, cameraId: 1, capturedAt: 1 };

/**
 * The still of each day, by the day's key. One read for the pictures around
 * every day's instant, then two indexed reads per day that had none there.
 * `seen` bounds every read, so a picture is never one taken outside what the
 * reader may see.
 */
export const stillsOfDays = async (
  media: Model<MediaDocument>,
  views: readonly CameraView[],
  days: readonly PicturedDay[],
  seen: Span,
): Promise<Map<number, DayStill>> => {
  if (views.length === 0 || days.length === 0) return new Map();

  const around = await media
    .find({ lit: { $ne: false }, ...stillsSeen(views, ...days.map(day => aroundNearest(day, seen))) }, PROJECTION)
    .lean<DayStill[]>();

  const found = await Promise.all(
    days.map(async day => {
      const still =
        nearestTo(around, day) ??
        (await nearestInDay(media, views, day, seen, true)) ??
        (day.darkToo === false ? null : await nearestInDay(media, views, day, seen, false));
      return still ? ([[day.key, still]] as const) : [];
    }),
  );

  return new Map(found.flat());
};

/** What is read around a day's instant: the window either side, as far as the reader sees. */
const aroundNearest = ({ nearest }: PicturedDay, seen: Span): Span => ({
  startsAt: new Date(Math.max(nearest.getTime() - STILL_WINDOW_MS, seen.startsAt.getTime())),
  endsAt: new Date(Math.min(nearest.getTime() + STILL_WINDOW_MS, seen.endsAt.getTime())),
});

/** The still nearest the day's instant among those read around it: inside the day, and no further off than the window. */
const nearestTo = (rows: readonly DayStill[], day: PicturedDay): DayStill | null =>
  rows.reduce<DayStill | null>((best, row) => {
    const distance = Math.abs(row.capturedAt.getTime() - day.nearest.getTime());
    if (distance > STILL_WINDOW_MS || row.capturedAt < day.startsAt || row.capturedAt >= day.endsAt) return best;

    return best === null || distance < Math.abs(best.capturedAt.getTime() - day.nearest.getTime()) ? row : best;
  }, null);

/** The still nearest the day's instant from anywhere inside the day and the window, or nothing where the day holds none. */
const nearestInDay = async (
  media: Model<MediaDocument>,
  views: readonly CameraView[],
  day: PicturedDay,
  seen: Span,
  lit: boolean,
): Promise<DayStill | null> => {
  const from = day.startsAt > seen.startsAt ? day.startsAt : seen.startsAt;
  const until = day.endsAt < seen.endsAt ? day.endsAt : seen.endsAt;
  // The instant can lie past the window's end - a window that closes at
  // midnight on a day that runs to the next afternoon - so the look back from
  // it stops where the window does, like the look forward.
  const upTo = day.nearest < until ? day.nearest : until;
  const light = lit ? { lit: { $ne: false } } : {};
  const [before, after] = await Promise.all([
    media
      .findOne({ ...light, ...stillsSeen(views, { startsAt: from, endsAt: upTo }) }, PROJECTION)
      .sort({ capturedAt: -1 })
      .lean<DayStill>(),
    media
      .findOne({ ...light, capturedAt: { $gt: day.nearest, $lt: until }, ...stillsSeen(views, { startsAt: from }) }, PROJECTION)
      .sort({ capturedAt: 1 })
      .lean<DayStill>(),
  ]);
  if (!before || !after) return before ?? after ?? null;

  const distance = (row: DayStill) => Math.abs(row.capturedAt.getTime() - day.nearest.getTime());
  return distance(before) <= distance(after) ? before : after;
};

/** Whether a film goes on past where a stretch begins; one without an end is told by its start. */
const reaches = (span: Pick<Span, 'startsAt'>): QueryFilter<MediaDocument> => ({
  $or: [{ endsAt: { $gt: span.startsAt } }, { endsAt: null, capturedAt: { $gte: span.startsAt } }],
});

export type WeekFilm = Pick<
  MediaDocument,
  'id' | 'cameraId' | 'window' | 'capturedAt' | 'framesFrom' | 'endsAt' | 'spanEndsAt' | 'lengthSeconds' | 'filmedIn'
>;

/**
 * The week films the timelapse builder has already made that reach into a
 * span, so a week points at one rather than asking for it to be built. Only a
 * film that ends inside the reader's window is one: the media route refuses
 * the rest, and a week naming it would be pointing at days nobody sent. And
 * only one that shows nothing but the grow's places, while the camera stood
 * with it there.
 */
export const weekFilmsOf = (
  media: Model<MediaDocument>,
  views: readonly GrowView[],
  spaceIds: readonly string[],
  span: Span,
  range: AccessRange,
): Promise<WeekFilm[]> => filmsOf(media, ['week'], views, spaceIds, span, range);

/** One still being made, or that failed to be, has nothing to play and is left out. */
const filmsOf = async (
  media: Model<MediaDocument>,
  windows: NonNullable<MediaDocument['window']>[],
  views: readonly GrowView[],
  spaceIds: readonly string[],
  span: Span,
  range: AccessRange,
): Promise<WeekFilm[]> => {
  if (views.length === 0) return [];
  const held = picturesWithinRange(range);

  return media
    .find(
      {
        kind: 'timelapse',
        window: { $in: windows },
        'render.status': { $nin: ['queued', 'rendering', 'failed'] },
        capturedAt: { $lt: span.endsAt },
        $and: [reaches(span), filmsSeen(views), filmedOnlyIn(spaceIds), ...held],
      },
      { id: 1, cameraId: 1, window: 1, capturedAt: 1, framesFrom: 1, endsAt: 1, spanEndsAt: 1, lengthSeconds: 1, filmedIn: 1 },
    )
    .lean<WeekFilm[]>();
};

export const A_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The films with something to watch, and none beside others that show as much of the grow. A week the grow stood in a
 * place for only a part of has a film of that part beside its own, which shows the days around the grow too: that one is
 * told only where the films of the grow alone leave a day of it out that this one shows, or most of it and tell nothing
 * else of the week. Of the films of the grow alone a camera's longer one is told: the part of a grow beside this one is
 * nothing new next to the whole week. Two films of one week are made at different times of its last day, so what is left
 * out is measured generously.
 */
export const watchableOf = (films: readonly WeekFilm[], grow: Pick<GrowDocument, 'placements' | 'endedAt'>): WeekFilm[] => {
  const watchable = films.filter(film => (film.lengthSeconds ?? SHORTEST_FILM_SECONDS) >= SHORTEST_FILM_SECONDS);
  const ofTheGrow = watchable
    .filter(film => film.window === 'week' && liesInAStay(film, grow))
    .sort((one, other) => lengthOf([spanOf(other)]) - lengthOf([spanOf(one)]));
  const told = ofTheGrow.filter((film, index) => {
    const longer = ofTheGrow.slice(0, index).filter(one => one.cameraId === film.cameraId);
    const length = lengthOf([spanOf(film)]);
    return length === 0 || length - lengthOf(shownBy(longer, spanOf(film))) > Math.min(A_DAY_MS, length / 2);
  });

  return watchable.filter(film => {
    if (film.window !== 'week' || told.includes(film)) return true;
    if (ofTheGrow.includes(film)) return false;

    const times = clipped(timesBeside(film, grow), spanOf(film));
    const length = lengthOf(times);
    const leftOut = length - times.reduce((sum, time) => sum + lengthOf(shownBy(told, time)), 0);
    return leftOut >= A_DAY_MS || (leftOut >= length / 2 && shownBy(told, spanOf(film)).length === 0);
  });
};

/** How many days of the grow a film shows, which is what one is chosen by: how long it plays says how closely it was cut. */
export const daysShownBy = (film: WeekFilm, grow: Pick<GrowDocument, 'placements' | 'endedAt'>): number =>
  Math.round(lengthOf(clipped(timesBeside(film, grow), spanOf(film))) / A_DAY_MS);

/** How much of a film's time these others leave out. */
export const leftOutBy = (films: readonly WeekFilm[], film: WeekFilm): number => lengthOf([spanOf(film)]) - lengthOf(shownBy(films, spanOf(film)));

/** What some films show of a stretch. */
const shownBy = (films: readonly WeekFilm[], stretch: Span): Span[] => clipped(joined(films.map(spanOf)), stretch);

/** When the grow stood where a film shows. */
const timesBeside = (film: WeekFilm, grow: Pick<GrowDocument, 'placements' | 'endedAt'>): Span[] =>
  joined(
    livedStays(grow)
      .filter(stay => film.filmedIn?.includes(stay.spaceId))
      .map(stay => ({ startsAt: stay.startedAt, endsAt: stay.endedAt ?? EVER.endsAt })),
  );

/** Whether a film shows nothing but a stay of the grow: one of another grow beside it began before this one came, or went on after it. */
export const liesInAStay = (film: WeekFilm, grow: Pick<GrowDocument, 'placements' | 'endedAt'>): boolean =>
  timesBeside(film, grow).some(time => time.startsAt <= film.capturedAt && endOf(film) <= time.endsAt);

const endOf = (film: WeekFilm): Date => film.endsAt ?? film.capturedAt;

/** From when a film shows something: its first picture, where that is known to come later than its span begins. */
export const showsFrom = (film: Pick<WeekFilm, 'capturedAt' | 'framesFrom'>): Date => film.framesFrom ?? film.capturedAt;

const spanOf = (film: WeekFilm): Span => ({ startsAt: showsFrom(film), endsAt: endOf(film) });
const lengthOf = (spans: readonly Span[]): number => spans.reduce((sum, { startsAt, endsAt }) => sum + endsAt.getTime() - startsAt.getTime(), 0);

/** Spans with those that overlap or follow on one another made one, oldest first. */
const joined = (spans: readonly Span[]): Span[] =>
  [...spans]
    .sort((one, other) => one.startsAt.getTime() - other.startsAt.getTime())
    .reduce<Span[]>((times, span) => {
      const last = times.at(-1);
      if (!last || span.startsAt > last.endsAt) return [...times, span];
      return [...times.slice(0, -1), { startsAt: last.startsAt, endsAt: span.endsAt > last.endsAt ? span.endsAt : last.endsAt }];
    }, []);

/** The parts of some spans inside another. */
const clipped = (spans: readonly Span[], around: Span): Span[] =>
  spans
    .map(({ startsAt, endsAt }) => ({
      startsAt: startsAt > around.startsAt ? startsAt : around.startsAt,
      endsAt: endsAt < around.endsAt ? endsAt : around.endsAt,
    }))
    .filter(({ startsAt, endsAt }) => endsAt > startsAt);

/** Where a film ends: the first instant after its span, and no later than the grow has lived. */
export const endOfFilm = (film: Pick<MediaDocument, 'capturedAt' | 'endsAt'>, horizon: Date): Date => {
  const endsAt = film.endsAt ?? film.capturedAt;
  return endsAt < horizon ? endsAt : horizon;
};

export const middleOfFilm = (film: Pick<MediaDocument, 'capturedAt' | 'endsAt'>, horizon: Date): Date =>
  new Date((film.capturedAt.getTime() + endOfFilm(film, horizon).getTime()) / 2);

/**
 * The films a chapter of the grow may be told by: its weeks', and those made of
 * a phase, by the same rules as `weekFilmsOf`.
 */
export const chapterFilmsOf = (
  media: Model<MediaDocument>,
  views: readonly GrowView[],
  spaceIds: readonly string[],
  span: Span,
  range: AccessRange,
): Promise<WeekFilm[]> => filmsOf(media, ['week', 'phase'], views, spaceIds, span, range);

/** The films made of whole grows, by the same rules. */
export const wholeFilmsOf = (
  media: Model<MediaDocument>,
  views: readonly GrowView[],
  spaceIds: readonly string[],
  span: Span,
  range: AccessRange,
): Promise<WeekFilm[]> => filmsOf(media, ['grow'], views, spaceIds, span, range);

/**
 * Every film with something of a grow in it, for its owner to take away. The days, weeks and months are cut on the
 * calendar, so the first and the last of them reach past the grow; any other film is of one span, and is the grow's only
 * where it lies in a stay of it - a phase of the grow that stood there before is not.
 */
export const everyFilmOf = async (
  media: Model<MediaDocument>,
  grow: Pick<GrowDocument, 'placements' | 'endedAt'>,
  cameras: readonly (PlacedCamera & Pick<CameraDocument, 'id'>)[],
  spaceIds: readonly string[],
  span: Span,
): Promise<WeekFilm[]> => {
  const films = await filmsOf(media, mediaWindow.options, viewsOf(grow, cameras, false), spaceIds, span, { startsAt: null, endsAt: null });

  return films.filter(film => isCalendarFilm(film) || liesInAStay(film, grow));
};
