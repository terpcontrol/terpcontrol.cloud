import type { DateTime } from 'luxon';
import type { Translate } from '@/i18n/i18n';
import { DAY_MS, HOUR_MS } from '@/ui/days';
import { looseFigure } from '@/ui/figures';
import { CLOCK, DATED_CLOCK, DATED_CLOCK_WITH_YEAR, DAY, DAY_IN_YEAR, zonedAt } from '@/ui/zone';
import { BY_CLOCK, dayLabel } from '@/charts/ticks';
import type { Span } from './view';

/**
 * How Verlauf says when: the window between the arrows, the instant of the cursor, a line's stamp and the two ends of
 * the axis - each as short as the width of the window lets it be and still say which moment it is.
 */

const BY_WEEKDAY = 10 * DAY_MS;

/**
 * The day an instant falls on: today, yesterday, the weekday within a week, else the date - or the date always where
 * it is `dated`. `then` is the word inside a sentence.
 */
const dayWord = (t: Translate, time: number, now: DateTime, zone: string | null, then = false, dated = false): string => {
  const day = zonedAt(time, zone);
  const today = zonedAt(now.toMillis(), zone).startOf('day');
  const back = dated ? Infinity : Math.round(today.diff(day.startOf('day'), 'days').days);
  if (back === 0) return t(then ? 'timeline.day.todayThen' : 'timeline.day.today');
  if (back === 1) return t(then ? 'timeline.day.yesterdayThen' : 'timeline.day.yesterday');
  if (back > 1 && back < 7) {
    const weekday = day.toFormat('cccc');
    // Spanish writes its weekdays small, also where one opens the line.
    return then ? weekday : weekday.charAt(0).toLocaleUpperCase() + weekday.slice(1);
  }
  return day.toFormat(day.year === today.year ? DAY_IN_YEAR : DAY);
};

/**
 * "Gestern 14:30 bis jetzt", "Heute 03:00 bis 03:20", "5. Nov bis 12. Nov": the window, as the row between the
 * arrows names it. A whole day of the calendar is that day and not its two midnights: "Gestern", "Mo, 11. Aug",
 * and today up to now "Heute bis jetzt". A link's window is `dated`, as the link's own head says it: it is read on
 * days its maker never saw, and "gestern" would move - and where its ends are not midnights it says their clocks
 * whatever its width: "11. Nov bis 13. Nov" for a window that ends at 00:01 read as the whole of the 13th.
 */
export const windowLabel = (t: Translate, window: Span, live: boolean, now: DateTime, zone: string | null, dated = false): string => {
  const start = zonedAt(window.from, zone);
  const end = zonedAt(window.to, zone);
  const midnight = start.equals(start.startOf('day'));
  if (midnight && !live && start.plus({ days: 1 }).toMillis() === window.to) {
    const back = Math.round(zonedAt(now.toMillis(), zone).startOf('day').diff(start, 'days').days);
    return (back === 0 || back === 1) && !dated
      ? dayWord(t, window.from, now, zone)
      : start.toFormat(`ccc, ${start.year === now.year ? DAY_IN_YEAR : DAY}`);
  }

  const clocked = window.to - window.from <= BY_CLOCK || (dated && !live && !(midnight && end.equals(end.startOf('day'))));
  const clock = (time: number) => zonedAt(time, zone).toFormat(CLOCK);
  const today = midnight && live && start.hasSame(zonedAt(now.toMillis(), zone), 'day');
  const day = (time: number, then = false) => dayWord(t, time, now, zone, then, dated);
  const from = clocked && !today ? `${day(window.from)} ${clock(window.from)}` : day(window.from);
  // A clock names the day it falls in ("bis 13. Nov 00:01"); a day alone is the last one inside the window, since a
  // window that closes at midnight has not begun the next date.
  const to = live
    ? t('timeline.now')
    : clocked
      ? `${start.hasSame(end, 'day') ? '' : `${day(window.to, true)} `}${clock(window.to)}`
      : day(window.to - 1, true);

  return t('timeline.windowSpan', { from, to });
};

/**
 * The instant of the cursor, to the second where the points are that fine, and in one piece: "15. Nov 09:46" broke
 * after its day. One outside the window - a run's "seit", a stretch begun before it - carries its day whatever the
 * window's width, as the weekday while that names one day and else the date: "seit 18:35" under a day's window read
 * as that day's evening, two days after it. A day's window ends at the next midnight, which is the next day's and
 * not the window's: "bis 06:55" under Thursday was Friday's morning.
 *
 * Handed `now`, an instant not of today names its day where the window's width would leave it a clock or a weekday:
 * "29. Nov 03:10" - the cursor's card read "03:10" of a day the reader had to count back to.
 */
export const cursorStamp = (time: number, window: Span, stepSeconds: number, zone: string | null, now: DateTime | null = null): string => {
  const span = window.to - window.from;
  const at = zonedAt(time, zone);
  const outside = time < window.from || (time >= window.to && !at.hasSame(zonedAt(window.to - 1, zone), 'day'));
  const clock = stepSeconds > 0 && stepSeconds < 60 ? `${CLOCK}:ss` : CLOCK;
  const away = Math.abs(window.to - time);
  const weekday = outside ? away < WEEKDAY_NAMES_ONE : span <= BY_WEEKDAY;
  const notToday = now !== null && !at.hasSame(zonedAt(now.toMillis(), zone), 'day');
  const clocked = span <= DAY_MS + HOUR_MS && !outside;
  const format =
    clocked || weekday
      ? notToday
        ? `${DAY_IN_YEAR} ${clock}`
        : clocked
          ? clock
          : `ccc ${clock}`
      : Math.max(span, away) <= 400 * DAY_MS
        ? DATED_CLOCK
        : DATED_CLOCK_WITH_YEAR;
  return at.toFormat(format).replace(/ /g, '\u00a0');
};

/** How far back a weekday names one day: six days, the seventh is today's again. */
const WEEKDAY_NAMES_ONE = 6 * DAY_MS;

/**
 * "Mittel 03:09–03:12": a point that is the mean of a window says so, and over which stretch; one of a single sample
 * says the stretch alone. The last stretch is what the read's end left of its step, and never runs past the window;
 * a point that stands for what was heard of its window (`over`) - beside a silence - names that, and one that stands
 * on a single sample its instant. Handed `now`, its first end names a day not today's as the cursor's stamp does.
 */
export const meanStamp = (
  t: Translate,
  middle: number,
  window: Span,
  stepSeconds: number,
  zone: string | null,
  mean = true,
  over: Span | null = null,
  now: DateTime | null = null,
): string => {
  if (over && over.to - over.from < 1000) return cursorStamp(over.from, window, 1, zone, now);
  const step = stepSeconds * 1000;
  const to = over ? over.to : Math.min(window.to, middle + stepSeconds * 500);
  const from = over ? over.from : to === window.to && to % step !== 0 ? to - (to % step) : middle - step / 2;
  const sameDay = zonedAt(from, zone).hasSame(zonedAt(to, zone), 'day');
  // Seconds on both ends or on neither: where the stretch is whole minutes, its ends are.
  const fine = stepSeconds % 60 === 0 && to % 60_000 === 0 && from % 60_000 === 0 ? 60 : 1;
  const stretch = [
    cursorStamp(from, window, fine, zone, now),
    sameDay ? zonedAt(to, zone).toFormat(fine === 1 ? `${CLOCK}:ss` : CLOCK) : cursorStamp(to, window, fine, zone),
  ];
  return mean ? t('timeline.meanOver', { from: stretch[0], to: stretch[1] }) : stretch.join('–');
};

/**
 * Both ends of the window as the axis writes them; one that ends now says so. Up to a day and a half by the clock, the
 * first with its date ("29. Nov 14:33"): a midnight line may not be in the window or may give way to an end, and an axis
 * of clocks alone left the reader guessing which day it was.
 */
export const axisEnds = (t: Translate, window: Span, live: boolean, zone: string | null): [string, string] => {
  const span = window.to - window.from;
  const day = (time: number) => dayLabel(zonedAt(time, zone), DAY_IN_YEAR);
  const clock = (time: number) => zonedAt(time, zone).toFormat(CLOCK);
  const [first, last] = span <= BY_CLOCK ? [(time: number) => `${day(time)} ${clock(time)}`, clock] : [day, day];
  return [first(window.from), live ? t('timeline.now') : last(window.to)];
};

/** "alle 3 Min", "alle 4,5 Std", "alle 2,3 Tage": how far apart the points drawn are, in the unit that fits. */
export const stepWords = (t: Translate, stepSeconds: number): string => {
  // In seconds below two minutes, in whole minutes from there to the hour: "alle 90 s", "alle 3 Min".
  const [unit, size, tenths] =
    stepSeconds < 120
      ? (['s', 1, 1] as const)
      : stepSeconds < 3600
        ? (['min', 60, 1] as const)
        : stepSeconds < 86400
          ? (['h', 3600, 10] as const)
          : (['d', 86400, 10] as const);
  const count = Math.round((stepSeconds / size) * tenths) / tenths;
  return t(`timeline.every.${unit}`, { count, n: looseFigure(count) });
};
