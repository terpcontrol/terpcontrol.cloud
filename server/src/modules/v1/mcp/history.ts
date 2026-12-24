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

const summaryOf = (points: SeriesPoint[]) => {
  const known = points.filter((point): point is SeriesPoint & { value: number } => point.value !== null);
  if (known.length === 0) return null;
  const lows = known.map(point => point.min ?? point.value);
  const highs = known.map(point => point.max ?? point.value);
  return {
    mean: rounded(known.reduce((sum, point) => sum + point.value, 0) / known.length),
    min: rounded(lows.reduce((a, b) => Math.min(a, b))),
    max: rounded(highs.reduce((a, b) => Math.max(a, b))),
    windowsWithoutValue: points.length - known.length,
  };
};

export const tableOf = (series: DeviceSeries, zone: string) => {
  const columns = [
    ...series.metrics.map(({ metric, points }) => ({ name: metric as string, points })),
    ...series.outputs.map(({ output, points }) => ({ name: `output:${output}`, points })),
  ];

  const byInstant = new Map<string, (number | null)[]>();
  columns.forEach(({ points }, index) => {
    for (const { measuredAt, value } of points) {
      const row = byInstant.get(measuredAt) ?? columns.map(() => null);
      row[index] = value === null ? null : rounded(value);
      byInstant.set(measuredAt, row);
    }
  });

  return {
    stepSeconds: series.stepSeconds,
    summary: Object.fromEntries(columns.map(({ name, points }) => [name, summaryOf(points)])),
    columns: ['time', ...columns.map(({ name }) => name)],
    rows: [...byInstant.entries()]
      .sort(([a], [b]) => Date.parse(a) - Date.parse(b))
      // Before the first value and after the last there is nothing to say, and a new device has weeks of it.
      .filter(([, values]) => values.some(value => value !== null))
      .map(([instant, values]) => [localOf(instant, zone), ...values]),
  };
};
