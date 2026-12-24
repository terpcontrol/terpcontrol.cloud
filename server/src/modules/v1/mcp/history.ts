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

const meanOf = (points: Known[]): number => rounded(points.reduce((sum, point) => sum + point.value, 0) / points.length);

/**
 * What a series comes to. The lowest and highest are samples, not the lowest
 * and highest mean: "how hot did it get" is asked about the one hot hour that
 * a window of six averages away. An output has none - on for a moment is 1.
 */
const summaryOf = (points: SeriesPoint[], measured: boolean) => {
  const known = points.filter((point): point is Known => point.value !== null);
  if (known.length === 0) return null;
  return {
    mean: meanOf(known),
    ...(measured
      ? {
          min: rounded(known.map(point => point.min ?? point.value).reduce((a, b) => Math.min(a, b))),
          max: rounded(known.map(point => point.max ?? point.value).reduce((a, b) => Math.max(a, b))),
        }
      : {}),
    windowsWithoutValue: points.length - known.length,
  };
};

export const tableOf = (series: DeviceSeries, zone: string) => {
  const columns = [
    ...series.metrics.map(({ metric, points }) => ({ name: metric as string, points, measured: true })),
    ...series.outputs.map(({ output, points }) => ({ name: `output:${output}`, points, measured: false })),
  ];

  // Windows are cut on the step from the epoch and stamped at their end, the last at the end of the span. The days kept
  // as one mean each stand between them at their own instants, and in a row of several days they are one figure.
  const stepMs = series.stepSeconds * 1000;
  const endsAt = Date.parse(series.endsAt);
  const windowOf = (instant: string): number => Math.min(Math.ceil(Date.parse(instant) / stepMs) * stepMs, endsAt);

  const cells = new Map<number, Known[][]>();
  columns.forEach(({ points }, index) => {
    for (const point of points) {
      if (point.value === null) continue;
      const end = windowOf(point.measuredAt);
      const row = cells.get(end) ?? columns.map(() => []);
      row[index].push(point as Known);
      cells.set(end, row);
    }
  });

  return {
    stepSeconds: series.stepSeconds,
    summary: Object.fromEntries(columns.map(({ name, points, measured }) => [name, summaryOf(points, measured)])),
    columns: ['windowEnds', ...columns.map(({ name }) => name)],
    // A window without any value has no row: before the first value there is nothing to say, and a new device has weeks of it.
    rows: [...cells.entries()]
      .sort(([a], [b]) => a - b)
      .map(([end, row]) => [localOf(new Date(end).toISOString(), zone), ...row.map(points => (points.length > 0 ? meanOf(points) : null))]),
  };
};
