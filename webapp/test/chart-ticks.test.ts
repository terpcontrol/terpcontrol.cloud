import { DateTime, Settings } from 'luxon';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLOCK_ROOM_PX, TICK_ROOM_PX, ticksFor, timeTicks } from '@/charts/ticks';

const ZONE = 'Europe/Berlin';
const DAY_DE = "d'.' LLL";
const local = (iso: string) => DateTime.fromISO(iso, { zone: ZONE }).toMillis();
const labels = (from: string, to: string, most: number) => timeTicks(local(from), local(to), ZONE, most, DAY_DE).map(tick => tick.label);

describe('the gridlines of a chart over time', () => {
  let before: string;
  beforeAll(() => {
    before = Settings.defaultLocale;
    Settings.defaultLocale = 'de';
  });
  afterAll(() => {
    Settings.defaultLocale = before;
  });

  /** "Mo" alone at midnight left the reader to count back which Monday it was (#224). */
  it('cuts a rolling day at the hours a clock turns over, and names midnight by its date', () => {
    expect(labels('2026-10-01T14:51', '2026-10-02T14:51', 4)).toEqual(['18:00', '2. Okt', '06:00', '12:00']);
    // A day of 25 hours, as the clocks go back, has its midnight named alike.
    expect(labels('2026-10-24T14:00', '2026-10-25T14:00', 4)).toContain('25. Okt');
  });

  /** "Mi 30." gave a day of the month without its month, unlike every other date in the app (#224). */
  it('names a midnight of three days as a week names a day: by its date, on every line alike', () => {
    expect(labels('2026-09-29T06:57', '2026-10-02T06:57', 8)).toEqual(['12:00', '30. Sep', '12:00', '1. Okt', '12:00', '2. Okt']);
  });

  it('counts a week by its days on a wide plot and by every other date on a narrow one', () => {
    expect(labels('2026-09-25T14:52', '2026-10-02T14:52', 8)).toEqual(['26. Sep', '27. Sep', '28. Sep', '29. Sep', '30. Sep', '1. Okt', '2. Okt']);
    // Every other day on a phone, named as the wide plot and both ends of the axis name a day.
    expect(labels('2026-09-25T14:52', '2026-10-02T14:52', 4)).toEqual(['26. Sep', '28. Sep', '30. Sep', '2. Okt']);
  });

  it('falls on the account´s midnight, whatever zone the browser is in', () => {
    for (const tick of timeTicks(local('2026-09-25T14:52'), local('2026-10-02T14:52'), ZONE, 8, DAY_DE)) {
      expect(DateTime.fromMillis(tick.at, { zone: ZONE }).toFormat('HH:mm')).toBe('00:00');
    }
  });

  it('writes months over a season and the year where it turns', () => {
    expect(labels('2025-11-10T00:00', '2026-04-20T00:00', 6)).toEqual(['Dez', '2026', 'Feb', 'Mär', 'Apr']);
  });

  it('leaves out a line hard against either end, and gives a narrow plot at least two', () => {
    expect(labels('2026-10-02T11:59', '2026-10-02T13:01', 3)).toEqual(['12:30']);
    expect(labels('2026-10-02T11:40', '2026-10-02T13:20', 2)).toEqual(['12:00', '13:00']);
    expect(ticksFor(0)).toBe(2);
    expect(ticksFor(260)).toBe(5);
    expect(ticksFor(5000)).toBe(10);
  });

  /**
   * A phone's plot is 248 pixels wide, and with "25. Sep 16:04" and "2. Okt
   * 16:04" under it a week and a month had no date between their ends. On a
   * row of their own the dates need only their own width: every other day of a
   * week, and every Monday of a month.
   */
  it('names a week`s days and dates a month on a phone, on a row of their own', () => {
    const phone = ticksFor(248, TICK_ROOM_PX);

    expect(labels('2026-09-25T16:04', '2026-10-02T16:04', phone)).toEqual(['26. Sep', '28. Sep', '30. Sep', '2. Okt']);
    expect(labels('2026-09-02T16:04', '2026-10-02T16:04', phone)).toEqual(['7. Sep', '14. Sep', '21. Sep', '28. Sep']);
  });

  /** Five minutes of single samples had one line or none: the finest step was five minutes. */
  it('counts five minutes by the minute on a phone, and by the half minute where there is room - with seconds only between two minutes', () => {
    // The narrowest phone's plot: a time of day needs less room than a date.
    expect(labels('2026-09-25T03:08:13', '2026-09-25T03:13:13', ticksFor(218, CLOCK_ROOM_PX))).toEqual(['03:09', '03:10', '03:11', '03:12', '03:13']);
    expect(labels('2026-09-25T03:08:13', '2026-09-25T03:13:13', 10).slice(0, 4)).toEqual(['03:08:30', '03:09', '03:09:30', '03:10']);
  });
});
