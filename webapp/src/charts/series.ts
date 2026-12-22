import { zonedAt } from '@/ui/zone';
import type { ChartOption } from './Chart';
import type { ChartPalette, ChartToken } from './tokens';

/**
 * What a panel of Verlauf is made of, as data, and the ECharts option it comes
 * to: the picture is described here once, so the screen above decides only what
 * belongs on which panel.
 */

export interface PlotSpan {
  from: number;
  to: number;
}

interface PlotScale {
  low: number;
  high: number;
}

/** One point of a curve: when, the mean of its window, and the lowest and highest sample of it where they differ. */
export type PlotPoint = readonly [time: number, value: number | null, min?: number, max?: number];

export interface PlotLine {
  key: string;
  colour: ChartToken;
  /** A curve, or the dots of readings somebody wrote down. */
  shape: 'line' | 'points';
  points: readonly PlotPoint[];
  /** Each line is drawn against its own scale, so a kPa and a per cent share a picture without sharing an axis. */
  scale: PlotScale;
  /** An earlier run or another place laid over: drawn as an intention rather than as this place's measurement. */
  dashed?: boolean;
  /** One of so many that only the lot of them can be read: thin, muted and without its dots. */
  faint?: boolean;
}

export interface Plot {
  from: number;
  to: number;
  lines: readonly PlotLine[];
  /** When the night's figures held, shaded behind everything. */
  nights: readonly PlotSpan[];
  /** What was aimed at, against the first line's scale. */
  bands: readonly (PlotSpan & PlotScale)[];
  /** When an alarm on this reading was open. */
  alarms: readonly PlotSpan[];
  /**
   * Room in px at both ends, so the dot of a reading taken now is drawn whole. None where a cursor is laid over the
   * plot by its share of the width.
   */
  inset?: number;
}

/**
 * From this many points down each one is drawn as a dot on its line: a window zoomed that far is read sample by
 * sample. Every dot is a point of the answer, never drawing - but a day of them, a hundred on a phone's width, stood
 * shoulder to shoulder and the line read as a string of beads, so the dots begin where they can be told apart.
 */
const DOTS_UNTIL = 40;

/**
 * A soft fall of the line's own colour under a curve that has the plot to itself, strongest at the line and gone at
 * the floor. Decoration only: it follows the same straight strokes from point to point and breaks where they break,
 * so it says nothing the line does not. Two curves on one plot get none - their fills would lie over each other.
 */
const fillUnder = (colour: string) =>
  /^#[0-9a-f]{6}$/i.test(colour)
    ? {
        origin: 'start' as const,
        color: {
          type: 'linear' as const,
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: `${colour}24` },
            { offset: 1, color: `${colour}00` },
          ],
        },
      }
    : undefined;

/**
 * The option a plot comes to. The night goes behind the band and both behind
 * the lines. Behind each line lies the stretch between its windows' lowest and
 * highest samples, as two stacked series - a mean alone flattens what was
 * short. The axes stay hidden: the figures are written beside the plot in the
 * document, in the app's own face, where a screen reader finds them.
 */
export const plotOption = (palette: ChartPalette, plot: Plot): ChartOption => ({
  animation: false,
  grid: { left: plot.inset ?? 0, right: plot.inset ?? 0, top: 2, bottom: 2 },
  xAxis: { type: 'time', min: plot.from, max: plot.to, show: false },
  yAxis: plot.lines.map(line => ({ type: 'value' as const, min: line.scale.low, max: line.scale.high, show: false })),
  series: plot.lines.flatMap((line, index) => {
    const colour = palette[line.dashed || line.faint ? 'muted' : line.colour];
    const spread = line.points.some(point => point[2] !== undefined);
    const base = { type: 'line' as const, yAxisIndex: index, silent: true, connectNulls: false, showSymbol: false };
    const dotted = !line.faint && (line.shape === 'points' || line.points.length <= DOTS_UNTIL);
    const fall = plot.lines.length === 1 && line.shape === 'line' && !line.dashed ? fillUnder(colour) : undefined;

    return [
      ...(spread && !line.dashed
        ? [
            {
              ...base,
              stack: line.key,
              data: line.points.map(([time, value, min]) => [time, value === null ? null : (min ?? value)]),
              lineStyle: { opacity: 0 },
            },
            {
              ...base,
              stack: line.key,
              // A fridge's low below zero and the stretch above it are still one stack.
              stackStrategy: 'all' as const,
              data: line.points.map(([time, value, min, max]) => [time, value === null ? null : (max ?? value) - (min ?? value)]),
              lineStyle: { opacity: 0 },
              areaStyle: { color: colour, opacity: 0.16 },
            },
          ]
        : []),
      {
        ...base,
        // A reading with a silence on either side has no line to stand on, so it is drawn as the dot it is.
        data: line.points.map(([time, value], at) =>
          !dotted && value !== null && (line.points[at - 1]?.[1] ?? null) === null && (line.points[at + 1]?.[1] ?? null) === null
            ? { value: [time, value], symbol: 'circle' }
            : [time, value],
        ),
        showSymbol: true,
        symbol: dotted ? 'circle' : 'none',
        symbolSize: line.shape === 'points' && !line.faint ? 7 : 4,
        ...(fall ? { areaStyle: fall } : {}),
        itemStyle: line.shape === 'points' && !line.faint ? { color: palette.card, borderColor: colour, borderWidth: 1.5 } : { color: colour },
        lineStyle: {
          width: line.faint ? 1 : line.dashed ? 1.2 : 1.8,
          type: line.dashed ? ('dashed' as const) : ('solid' as const),
          color: colour,
          join: 'round' as const,
          cap: 'round' as const,
        },
        markArea: {
          silent: true,
          data:
            index === 0
              ? [
                  ...plot.nights.map(span => [
                    { xAxis: span.from, itemStyle: { color: nightColour(palette, plot.nights.length) } },
                    { xAxis: span.to },
                  ]),
                  ...plot.bands.map(band => [
                    { xAxis: band.from, yAxis: band.low, itemStyle: { color: palette.band, opacity: 0.7 } },
                    { xAxis: band.to, yAxis: band.high },
                  ]),
                  ...plot.alarms.map(span => [{ xAxis: span.from, itemStyle: { color: `${palette.alarm}30` } }, { xAxis: span.to }]),
                ]
              : [],
        },
      },
    ];
  }),
});

/**
 * How strongly the nights are shaded, by how many there are. A day or a week
 * has a handful, and each is a stretch of the chart worth seeing as dark; a
 * grow has thirty and more, and at full strength they drew a barcode of
 * stripes across the whole plot that the curves had to be read through. Past
 * about a fortnight they take `--night-long`, the same shade at half strength:
 * still there, no longer the loudest thing on the card.
 */
const nightColour = (palette: ChartPalette, nights: number): string => (nights > 14 ? palette['night-long'] : palette.night);

/**
 * What a plot is drawn between: everything on it and everything aimed at, with
 * a little air, rounded outwards to a figure worth printing. A plot of one flat
 * value still gets a scale, rather than a line lying on its own edge.
 *
 * The air below is only added where there is room for it. Rounding a spread of
 * 366 to 6132 ppm outwards gives a step of 2000 and a floor of -2000, and a
 * fifth of that card was then a concentration nothing can be in, with the
 * curve squeezed into what was left. Nothing measured or aimed at being below
 * zero is what says the metric has no negative half - a CO2 reading, a
 * humidity, a length - and the floor is zero for those. A fridge that really
 * ran at -4 keeps its cold half, because it handed one in.
 */
export const niceScale = (values: readonly number[], steps = 4): PlotScale => {
  const real = values.filter(value => Number.isFinite(value));
  if (real.length === 0) return { low: 0, high: 1 };

  const low = Math.min(...real);
  const high = Math.max(...real);
  const step = niceStep(Math.max(high - low, Math.abs(high) * 0.02, 0.1) / steps);
  const floor = snapped(Math.floor(low / step - 0.4) * step, step);

  // The ceiling is untouched by this, so a series of nothing but zeroes still
  // spans a step rather than collapsing onto one line.
  return { low: low < 0 ? floor : Math.max(0, floor), high: snapped(Math.ceil(high / step + 0.4) * step, step) };
};

/**
 * A corner as the round number it stands for rather than as the float the
 * multiplication happened to come to.
 *
 * A step of 0.2 taken 169 times is 33.800000000000004 in binary floating point,
 * one unit in the last place above the 33.8 it means. ECharts is handed the two
 * corners as the extent of the axis and then works the same round figures out
 * again itself, and its development build asserts that what it derived still
 * lies inside what it was given: against a corner a hairsbreadth too high that
 * assertion fails, the exception leaves the chart, and with no boundary above
 * it the whole application goes with it - a blank screen over an error of
 * 4e-15. Over one span of a humidity panel in a hundred this is the difference
 * between a screen and a stack trace.
 *
 * The step is always 1, 2, 5 or 10 of some power of ten, so how many decimals
 * it can carry is exact arithmetic rather than a guess, and a corner written
 * out to that many is the round figure itself.
 */
const snapped = (value: number, step: number): number => Number(value.toFixed(Math.max(0, -Math.floor(Math.log10(step)))));

/** 1, 2, 5 or 10 of whatever size the span is, so both ends read as round numbers. */
const niceStep = (rough: number): number => {
  const magnitude = 10 ** Math.floor(Math.log10(rough));

  return [1, 2, 5, 10].map(one => one * magnitude).find(one => one >= rough) ?? magnitude * 10;
};

/**
 * What is on the screen, as a table.
 *
 * One row per instant a column says something at, which is one row per point
 * drawn: a caller writes an output as how hard it ran over each point's window,
 * at the points' own instants, so a switching adds no row of its own - a
 * grow's file held 4440 rows of nothing but a switch state among 4921. Where a
 * column measured nothing at an instant its cell is empty rather than invented.
 *
 * The time column is written where the account is, which is the zone every
 * clock time on the screen is read in: an hour written in the wrong zone looks
 * exactly like an hour, and the rows would quietly disagree with the chart.
 */
export interface CsvColumn {
  label: string;
  points: readonly [number, number | null][];
  /** How many decimals every figure of the column is written with; left out, each as it was measured. */
  decimals?: number;
}

export const csvOf = (columns: readonly CsvColumn[], zone: string | null, timeHead = 'time', decimalComma = false): string => {
  const times = [...new Set(columns.flatMap(column => column.points.map(([time]) => time)))].sort((one, other) => one - other);
  // Where figures are written with a comma a spreadsheet reads the file with semicolons between them.
  const cell = (value: number | null, decimals?: number): string => {
    if (value === null) return '';
    const written = decimals === undefined ? String(value) : value.toFixed(decimals);
    return decimalComma ? written.replace('.', ',') : written;
  };
  const between = decimalComma ? ';' : ',';
  const cells = columns.map(column => measured(column.points, times).map(value => cell(value, column.decimals)));
  const rows = times
    .map((time, row) => ({ time, cells: cells.map(column => column[row]) }))
    // An instant at which no column says anything - the break a silence leaves in a curve - is no row.
    .filter(row => row.cells.some(one => one !== ''))
    .map(row => [zonedAt(row.time, zone).toISO() ?? '', ...row.cells].join(between));

  // The mark a spreadsheet reads the file's encoding by: without it "°C" and "CO₂" arrive as two wrong letters each.
  return `\uFEFF${[[timeHead, ...columns.map(column => column.label)].map(quoted).join(between), ...rows].join('\n')}`;
};

/** A column's own instants and nothing else: where it measured nothing, it says nothing. */
const measured = (points: readonly [number, number | null][], times: readonly number[]): (number | null)[] => {
  const byTime = new Map(points.map(([time, value]) => [time, value]));

  return times.map(time => byTime.get(time) ?? null);
};

/**
 * A name a grower gave a measurement may hold a comma, so every heading is quoted and its own quotes doubled - and
 * written without the soft hyphens a screen breaks a long word at, which a spreadsheet shows as a character. One that
 * begins as a formula does stands behind an apostrophe, so a spreadsheet reads it as the words it is.
 */
const quoted = (cell: string): string =>
  `"${cell
    .replace(/\u00ad/g, '')
    .replace(/^[=+\-@\t\r]/, "'$&")
    .replace(/"/g, '""')}"`;
