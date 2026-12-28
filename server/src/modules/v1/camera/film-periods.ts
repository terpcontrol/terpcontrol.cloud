import type { MediaWindow } from '@fg2/shared-types/v1';
import { localOf } from '@common/v1/local-time';
import { EVER } from '@common/v1/camera-placements';
import { Span } from '@common/v1/range';
import { MediaDocument } from '@database/schemas/v1/media.schema';

/**
 * The day, the week and the month a rolling film covers, cut on the calendar
 * of the account that owns the camera: a day starts at the account's midnight,
 * a week on its Monday, and a month on the first. Cut off the epoch instead, a
 * week would begin on a Thursday - 1 January 1970 was one - and "Today" would
 * run from two in the morning for a Berlin grower.
 */

export type RollingWindow = Extract<MediaWindow, 'day' | 'week' | 'month'>;

/** A film this short is the first frames of a week or a phase that has only begun: nothing to watch yet. */
export const SHORTEST_FILM_SECONDS = 2;

const ROLLING_WINDOWS: RollingWindow[] = ['day', 'week', 'month'];

export const isRolling = (window: MediaWindow): window is RollingWindow => (ROLLING_WINDOWS as MediaWindow[]).includes(window);

/** Whether a film is of a day, a week or a month of the calendar, rather than of a grow's part of a week or of any other span. */
export const isCalendarFilm = ({ window, spanEndsAt }: Pick<MediaDocument, 'window' | 'spanEndsAt'>): boolean =>
  window !== null && isRolling(window) && !spanEndsAt;

/** The period of this window that holds the instant. */
export const periodAround = (window: RollingWindow, at: Date, zone: string | null | undefined): Span => {
  const startsAt = localOf(at, zone).startOf(window);
  return { startsAt: startsAt.toJSDate(), endsAt: startsAt.plus({ [`${window}s`]: 1 }).toJSDate() };
};

/** The period just before this one. */
export const periodBefore = (window: RollingWindow, period: Span, zone: string | null | undefined): Span =>
  periodAround(window, new Date(period.startsAt.getTime() - 1), zone);

/**
 * What each stay holds of the weeks it does not fill: of the one it begins in and of the one it ends in, each part once
 * however many stays share it. An end of null is a stay still going.
 */
export const partsOfWeeks = (stays: readonly { startsAt: Date; endsAt: Date | null }[], zone: string | null | undefined): Span[] => {
  const parts = new Map<string, Span>();

  for (const stay of stays) {
    if (stay.endsAt && stay.endsAt <= stay.startsAt) continue;
    const lastInstant = stay.endsAt ? [new Date(stay.endsAt.getTime() - 1)] : [];
    for (const at of [stay.startsAt, ...lastInstant]) {
      const week = periodAround('week', at, zone);
      const startsAt = stay.startsAt > week.startsAt ? stay.startsAt : week.startsAt;
      const endsAt = stay.endsAt && stay.endsAt < week.endsAt ? stay.endsAt : week.endsAt;
      if (startsAt > week.startsAt || endsAt < week.endsAt) parts.set(`${startsAt.getTime()} ${endsAt.getTime()}`, { startsAt, endsAt });
    }
  }

  return [...parts.values()];
};

/** The end of a phase or a grow still going, as its film's `spanEndsAt` says it. */
export const STILL_GOING = EVER.endsAt;

/** Whether a film is one the builder keeps of a grow's phase, rather than one somebody asked for: only the builder's says where its phase ends. */
export const isKeptOfAPhase = (film: Pick<MediaDocument, 'window' | 'spanEndsAt'>): boolean => film.window === 'phase' && !!film.spanEndsAt;

/** The same of a whole grow, as far as it stood in one place. */
export const isKeptOfAGrow = (film: Pick<MediaDocument, 'window' | 'spanEndsAt'>): boolean => film.window === 'grow' && !!film.spanEndsAt;

/** Whether the builder keeps a film up to date by itself, beside the one somebody may have asked for of the same span. */
export const isKept = (film: Pick<MediaDocument, 'window' | 'spanEndsAt'>): boolean => isKeptOfAPhase(film) || isKeptOfAGrow(film);
