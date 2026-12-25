import type { DateTime } from 'luxon';
import type { Camera, GrowListItem, Media, TimelapseCreate } from '@fg2/shared-types/v1';
import { filmStatus, isWorking } from '@/api/media';
import type { Translate } from '@/i18n/i18n';
import { instantOf } from '@/ui/age';
import { WEEKDAY_DAY, zoned } from '@/ui/zone';
import { emptyRolling } from './rolling';

/** The four films the page offers by name. */
export type Span = 'day' | 'week' | 'phase' | 'grow';

interface FilmSpan {
  span: Span;
  /** What making this film asks the server for. */
  body: TimelapseCreate;
  /** Why it cannot be asked for, or null when it can. */
  reason: string | null;
  /** Refused for want of Premium, which the page then leads to. */
  premium: boolean;
  /** When the grow came to this camera's place: no film kept of it here begins before. Null where that is no matter. */
  cameAt: string | null;
}

/** What tells the films of a span from the others. */
type Of = Pick<FilmSpan, 'span' | 'body' | 'cameAt'>;

/** Where the phase being filmed began, which is the grow's own record and never a day counter read backwards. */
export const phaseStart = (grow: GrowListItem | null): string | null => grow?.phases.at(-1)?.startedAt ?? null;

/** When a grow came to a place, the last time it did: a split opens a stay of its own for the plants that remained there. */
const cameTo = (grow: GrowListItem, spaceId: string | null): string | null =>
  grow.placements
    .filter(stay => stay.spaceId === spaceId)
    .sort((one, other) => Date.parse(one.startedAt) - Date.parse(other.startedAt))
    .reduce<{ from: string; until: number } | null>((spell, { startedAt, endedAt }) => {
      const until = endedAt === null ? Infinity : Date.parse(endedAt);
      return spell && Date.parse(startedAt) <= spell.until ? { from: spell.from, until: Math.max(spell.until, until) } : { from: startedAt, until };
    }, null)?.from ?? null;

/**
 * The end of the first whole week this camera took pictures in, on the
 * account's calendar - Monday to Sunday, as the server cuts it.
 */
const firstFullWeekEnd = (camera: Camera, zone: string | null): DateTime => {
  const paired = zoned(camera.createdAt, zone);
  const weekStart = paired.startOf('week');
  const first = paired.toMillis() === weekStart.toMillis() ? weekStart : weekStart.plus({ weeks: 1 });
  return first.plus({ weeks: 1 }).minus({ milliseconds: 1 });
};

/**
 * What each of the four films asks for, and why one cannot be asked for.
 *
 * The day's film is of the day the slider stands on (`dayAt`, an instant of
 * that day), else of today, with the instant the server works its bucket out
 * around. The week names no instant, which the route reads as the most recent
 * complete week: naming one films the week holding it, and for today that is
 * the week still open, with a few hours of stills in it. A phase and a whole
 * grow name both of their own ends, because where either began is the grow's
 * record; they are a diary's films, left out for somebody who keeps none and
 * has no grow here, and refused with the reason where a diary has no grow
 * standing here.
 *
 * A film of a camera that has taken nothing is refused here rather than
 * rendered and failed (`emptyRolling`), and the week of a camera paired since
 * the last complete week began is refused with the day its first one ends.
 */
export const filmSpans = (
  t: Translate,
  {
    camera,
    grow,
    now,
    growFilms,
    zone,
    dayAt,
  }: { camera: Camera; grow: GrowListItem | null; now: DateTime; growFilms: boolean; zone: string | null; dayAt: string | null },
): FilmSpan[] => {
  const free = camera.entitlement.tier === 'free';
  const noGrow = grow ? null : t('camera.noGrowHere');
  const empty = (window: 'day' | 'week'): string | null => {
    const reason = emptyRolling(window, camera.state.lastStillAt, now);
    return reason ? t(reason) : null;
  };
  const firstWeekEnds = firstFullWeekEnd(camera, zone);
  const nothingThatWeek =
    firstWeekEnds.toMillis() > now.toMillis() ? t('camera.firstWeekEnds', { date: firstWeekEnds.toFormat(WEEKDAY_DAY) }) : empty('week');

  const rolling: FilmSpan[] = [
    { span: 'day', body: { window: 'day', startsAt: dayAt ?? instantOf(now) }, reason: dayAt ? null : empty('day'), premium: false, cameAt: null },
    { span: 'week', body: { window: 'week' }, reason: nothingThatWeek, premium: false, cameAt: null },
  ];
  if (!growFilms) return rolling;
  const cameAt = grow && cameTo(grow, camera.spaceId);

  return [
    ...rolling,
    {
      span: 'phase',
      body: { window: 'phase', startsAt: phaseStart(grow) ?? '', endsAt: grow?.endedAt ?? instantOf(now) },
      reason: noGrow,
      premium: false,
      cameAt,
    },
    {
      span: 'grow',
      body: { window: 'grow', startsAt: grow?.startedAt ?? '', endsAt: grow?.endedAt ?? instantOf(now), quality: 'hd' },
      reason: noGrow ?? (free ? t('camera.needsPremium') : null),
      premium: free && noGrow === null,
      cameAt,
    },
  ];
};

/** Whether the server keeps a film by itself, of a phase or of a whole grow, rather than having made it for somebody. */
export const isKept = (film: Media): boolean => film.keptOfPhase === true || film.keptOfGrow === true;

/** Which span a film is of, as the two ends its row draws. */
const endsOf = (film: Media): string => `${film.capturedAt}|${film.endsAt ?? ''}`;

/**
 * The films of a camera, one verdict per span: where a span has a film that
 * plays, a failed attempt at the same span is left out. Two rows that name
 * the same span and disagree are what a reader cannot tell apart.
 */
export const filmsOfEachSpan = (films: Media[]): Media[] => {
  const played = new Set(films.filter(film => filmStatus(film) === 'ready').map(endsOf));

  return films.filter(film => filmStatus(film) !== 'failed' || !played.has(endsOf(film)));
};

/**
 * Whether a film is of the span chosen. A phase and a grow are known by where they begin, so the film of the phase
 * before is not this one's; where no grow stands here, any film of the kind is. A day the slider stands on is the film
 * whose span holds that day's picture, and a film of a grow's part of a week is not that week's.
 */
const isOf = (film: Media, { span, body, cameAt }: Of, dayAt: string | null): boolean => {
  if (film.window !== span || film.partOfWeek) return false;
  // The film the server keeps of either begins where the camera and the grow came together in it, which may be later. One
  // that begins before the grow came here is of another that stood here already.
  if (isKept(film)) return [body.startsAt, cameAt].every(from => !from || Date.parse(film.capturedAt) >= Date.parse(from));
  if (span === 'phase' || span === 'grow') return !body.startsAt || Date.parse(film.capturedAt) === Date.parse(body.startsAt);
  if (span !== 'day' || dayAt === null) return true;

  return Date.parse(film.capturedAt) <= Date.parse(dayAt) && (!film.endsAt || Date.parse(dayAt) <= Date.parse(film.endsAt));
};

/** How much later the server's own film of a phase or a grow may end and the one somebody had made still be played, as the diary chooses. */
const A_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The film a span's button plays: the newest finished one of it. The list comes newest first by where a film begins;
 * two of one phase or grow begin together, and the one made last goes on the furthest. The film the server keeps of
 * either is made again all the time, so it is played only where nobody had one made, or that one is a day behind it.
 */
export const filmOf = (films: Media[], of: Of, dayAt: string | null): Media | null => {
  const ready = films.filter(film => filmStatus(film) === 'ready' && isOf(film, of, dayAt));
  const newestOf = (some: Media[]): Media | null =>
    some.reduce<Media | null>(
      (newest, film) => (newest && !(film.capturedAt === newest.capturedAt && film.createdAt > newest.createdAt) ? newest : film),
      null,
    );
  const askedFor = newestOf(ready.filter(film => !isKept(film)));
  const kept = keptNow(ready.filter(isKept));
  if (!askedFor || !kept) return askedFor ?? kept;

  return endOf(kept) - endOf(askedFor) > A_DAY_MS ? kept : askedFor;
};

/** Where a film ends, in milliseconds. */
const endOf = (film: Media): number => Date.parse(film.endsAt ?? film.capturedAt);

/**
 * The film kept of a phase or a grow as it stands now: of those that go on the furthest, by no more than a day, the one that begins
 * first. One may be of a grow, or of a phase of it, that began beside this one since.
 */
const keptNow = (kept: Media[]): Media | null => {
  const furthest = Math.max(...kept.map(endOf));
  return kept
    .filter(film => furthest - endOf(film) <= A_DAY_MS)
    .reduce<Media | null>((first, film) => (first && Date.parse(first.capturedAt) <= Date.parse(film.capturedAt) ? first : film), null);
};

/** Whether a film of that span is being made already, beside the one that plays. */
export const filmUnderway = (films: Media[], of: Of, dayAt: string | null): boolean =>
  films.some(film => isWorking(filmStatus(film)) && isOf(film, of, dayAt));

/** How far a film of a span still going may stop short of the newest picture and still be the one asked for, as the server reads it. */
const FRESH_FILM_MS = 10 * 60 * 1000;

/**
 * Where the film of today, of the phase or of the grow stops short of the camera's newest picture - by more than the
 * server reads as current -, the instant it reaches to: a later tap films the rest. A film of today ends at its last
 * frame, so a film made before a gap in the pictures played "00:00 → 08:55" all afternoon with no way to the rest; one
 * of a phase stayed at the day it was first asked for. Null where it reaches the newest picture of its span, and for
 * any other day, and for one the server keeps, which it
 * films on by itself as long as no picture of it is gone.
 */
export const filmReachesTo = (film: Media, body: TimelapseCreate, camera: Camera, now: DateTime, zone: string | null): string | null => {
  const newest = camera.state.lastStillAt;
  if (!film.endsAt || !newest || (isKept(film) && !film.picturesGone)) return null;
  if (film.window === 'phase' || film.window === 'grow') {
    const upTo = Math.min(Date.parse(newest), Date.parse(body.endsAt ?? newest));
    return upTo - Date.parse(film.endsAt) >= FRESH_FILM_MS ? film.endsAt : null;
  }
  if (film.window !== 'day') return null;
  const today = (zone ? now.setZone(zone) : now).startOf('day');
  if (Date.parse(film.capturedAt) < today.toMillis() || Date.parse(film.endsAt) > now.toMillis()) return null;

  return Date.parse(newest) - Date.parse(film.endsAt) >= FRESH_FILM_MS ? film.endsAt : null;
};

/**
 * What films the rest of a span: the film that is there asked for again up to now, put together as it was. A film with
 * the climate drawn into it would otherwise come back without it.
 */
export const restOf = ({ body }: Pick<FilmSpan, 'body'>, film: Media, camera: Camera): TimelapseCreate =>
  film.window === 'day' ? body : { ...body, ...putTogetherAs(film, camera) };

/** What asks for a film that failed once more. A day, a week and a month are the server's to cut and to put together. */
export const againOf = (film: Media, camera: Camera): TimelapseCreate => {
  const window = film.window ?? 'custom';
  if (window === 'day' || window === 'week' || window === 'month') return { window, startsAt: film.capturedAt };

  return { window, startsAt: film.capturedAt, ...(film.endsAt ? { endsAt: film.endsAt } : {}), ...putTogetherAs(film, camera) };
};

/** The options a film was made with. */
const putTogetherAs = ({ render, quality }: Media, camera: Camera): Partial<TimelapseCreate> =>
  render
    ? {
        framesPerSecond: render.framesPerSecond,
        aspect: render.aspect,
        overlays: render.overlays,
        includeLightsOff: render.includeLightsOff,
        ...(render.secondCameraId ? { secondCameraId: render.secondCameraId } : {}),
        // HD is Premium's: a camera whose Premium has ended films on at the standard size.
        ...(quality && camera.entitlement.tier !== 'free' ? { quality } : {}),
      }
    : {};
