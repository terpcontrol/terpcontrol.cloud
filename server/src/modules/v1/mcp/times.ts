import { DateTime } from 'luxon';
import { DAY_SECONDS, roundTheClock } from '@fg2/shared-types/v1-schemas';

/**
 * Times as an assistant and the person it talks to say them: on the account's
 * clock. A device keeps every time of day in seconds past midnight UTC, which
 * is the one thing an assistant must never have to work out itself.
 */

const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "06:30" on the account's clock today, as the device keeps it; null for what is no time of day. */
export const utcSecondsOf = (clock: string, zone: string, now = DateTime.utc()): number | null => {
  const [, hours, minutes] = CLOCK.exec(clock.trim()) ?? [];
  if (hours === undefined) return null;
  return roundTheClock(Number(hours) * 3600 + Number(minutes) * 60 - now.setZone(zone).offset * 60);
};

/** The device's time of day as the account's clock shows it today. */
export const clockOf = (utcSeconds: number, zone: string, now = DateTime.utc()): string => {
  const minutes = Math.floor(roundTheClock((utcSeconds % DAY_SECONDS) + now.setZone(zone).offset * 60) / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

/** An instant an assistant wrote: with its own offset, or without one on the account's clock. */
export const instantOf = (text: string, zone: string): DateTime | null => {
  const at = DateTime.fromISO(text, { zone });
  return at.isValid ? at : null;
};

/** An instant on the account's clock, to the minute, for a table of many. */
export const localOf = (instant: string | null, zone: string): string | null =>
  instant === null ? null : DateTime.fromISO(instant).setZone(zone).toFormat('yyyy-MM-dd HH:mm');

/** An instant on the account's clock with its offset, where it stands alone. */
export const isoOf = (instant: string | null, zone: string): string | null =>
  instant === null ? null : DateTime.fromISO(instant).setZone(zone).toISO({ suppressMilliseconds: true });
