import type { DeviceSeries, SeriesPoint } from '@fg2/shared-types/v1';
import { localOf } from './times';

/**
 * A history as an assistant can read it: one table of all the series, a row
 * per window, and what each comes to over the whole time. A chart's points
 * would be ten times the text for the same figures, and an assistant working
 * out a mean of two hundred of them gets it wrong.
 */

/** Rows of a table by default, and the most that may be asked for: beyond it the answer outgrows what clients take. */
export const DEFAULT_ROWS = 150;
export const MOST_ROWS = 500;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const STEPS = [
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
  7 * 24 * HOUR,
];

/** The window each row sums up: what was asked for, unless that made too many rows; a round one otherwise. */
export const stepFor = (seconds: number, asked?: number): number => {
  const least = seconds / (asked === undefined ? DEFAULT_ROWS : MOST_ROWS);
  if (asked !== undefined && asked >= least) return Math.max(MINUTE, Math.round(asked));
  return STEPS.find(step => step >= least) ?? Math.ceil(least / (24 * HOUR)) * 24 * HOUR;
};

const rounded = (value: number): number => Math.round(value * 100) / 100;

type Known = SeriesPoint & { value: number };

const HOUR_MS = HOUR * 1000;
const DAY_MS = 24 * HOUR_MS;

const meanOf = (values: { value: number; weight: number }[]): number => {
  const weight = values.reduce((sum, each) => sum + each.weight, 0);
  return rounded(values.reduce((sum, each) => sum + each.value * each.weight, 0) / weight);
};

/**
 * The instants at which a whole day stands as one mean. Where an account keeps
 * its climate in detail for so long only, older days are one point each,
 * stamped at the start of their UTC day, while every other point is stamped at
 * the end of its window. In windows shorter than a day such a point stands
 * alone: nothing else was kept of the day before it or of its own.
 */
const keptDaysOf = (instants: number[], stepMs: number): Set<number> => {
  if (stepMs >= DAY_MS) return new Set();
  const known = [...new Set(instants)].sort((a, b) => a - b);
  return new Set(
    known.filter((at, index) => {
      const before = known[index - 1] ?? Number.NEGATIVE_INFINITY;
      const after = known[index + 1] ?? Number.POSITIVE_INFINITY;
      return at % DAY_MS === 0 && at - before >= DAY_MS && after - at >= DAY_MS;
    }),
  );
};

export const tableOf = (series: DeviceSeries, zone: string) => {
  const columns = [
    ...series.metrics.map(({ metric, points }) => ({ name: metric as string, points, measured: true })),
    ...series.outputs.map(({ output, points }) => ({ name: `output:${output}`, points, measured: false })),
  ].map(column => ({ ...column, points: column.points.filter((point): point is Known => point.value !== null) }));

  // Windows are cut on the step from the epoch and stamped at their end, the last at the end of the span. In a row of
  // several days the days kept as one mean each are one figure.
  const stepMs = series.stepSeconds * 1000;
  const endsAt = Date.parse(series.endsAt);
  const keptDays = keptDaysOf(
    columns.flatMap(({ points }) => points.map(point => Date.parse(point.measuredAt))),
    stepMs,
  );
  const windowOf = (at: number): number => Math.min(keptDays.has(at) ? at + DAY_MS : Math.ceil(at / stepMs) * stepMs, endsAt);

  const cells = new Map<number, ({ value: number; weight: number }[] | undefined)[]>();
  columns.forEach(({ points }, index) => {
    for (const { measuredAt, value } of points) {
      const at = Date.parse(measuredAt);
      const end = windowOf(at);
      const row = cells.get(end) ?? [];
      (row[index] ??= []).push({ value, weight: keptDays.has(at) ? DAY_MS / stepMs : 1 });
      cells.set(end, row);
    }
  });
  const rows = [...cells.entries()].sort(([a], [b]) => a - b);

  /**
   * What a series comes to. The lowest and highest are samples, not the lowest
   * and highest mean: "how hot did it get" is asked about the one hot hour that
   * a window of six averages away. An output has none - on for a moment is 1.
   */
  const summaryOf = (index: number) => {
    const { points, measured } = columns[index];
    if (points.length === 0) return null;
    const windows = rows.flatMap(([, row]) => {
      const cell = row[index];
      return cell ? [{ value: meanOf(cell), weight: cell.length > 1 ? 1 : cell[0].weight }] : [];
    });
    const covered = (windows.reduce((sum, { weight }) => sum + weight, 0) * stepMs) / (endsAt - Date.parse(series.startsAt));
    return {
      mean: meanOf(windows),
      ...(measured
        ? {
            min: rounded(points.map(point => point.min ?? point.value).reduce((a, b) => Math.min(a, b))),
            max: rounded(points.map(point => point.max ?? point.value).reduce((a, b) => Math.max(a, b))),
          }
        : {}),
      /** How much of the span there is a value for: a device that was away for half of it says little about the whole. */
      shareOfTimeCovered: Math.min(1, rounded(covered)),
    };
  };

  return {
    stepSeconds: series.stepSeconds,
    summary: Object.fromEntries(columns.map(({ name }, index) => [name, summaryOf(index)])),
    columns: ['windowEnds', ...columns.map(({ name }) => name)],
    // A window without any value has no row: before the first value there is nothing to say, and a new device has weeks of it.
    rows: rows.map(([end, row]) => [
      localOf(new Date(end).toISOString(), zone),
      ...columns.map((_, index) => (row[index] ? meanOf(row[index]) : null)),
    ]),
  };
};
