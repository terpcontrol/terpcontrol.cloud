/**
 * The figures an alarm rule may be written with: a limit where the reading or
 * the output can ever be, and times that end. A slip - 265 for 26.5, 99999
 * minutes - otherwise leaves a critical rule that looks right in the list and
 * never fires. The sheet and the server refuse by this one table.
 *
 * It carries no schema, so a client imports it without pulling zod in.
 */
import type { z } from 'zod';
import type { metric, outputMetric } from './common.js';
import type { alarmRule, alarmWatch } from './devices.js';

type AlarmRule = z.infer<typeof alarmRule>;
type AlarmWatch = z.infer<typeof alarmWatch>;
type Metric = z.infer<typeof metric>;
type OutputMetric = z.infer<typeof outputMetric>;

export interface AlarmRange {
  min: number;
  max: number;
}

/** Where each reading can be in a tent, a fridge or an unheated room, with room to spare. */
const READING_RANGES: Readonly<Partial<Record<Metric, AlarmRange>>> = {
  temperature: { min: -20, max: 60 },
  leafTemperature: { min: -20, max: 60 },
  humidity: { min: 0, max: 100 },
  vpd: { min: 0, max: 10 },
  co2: { min: 0, max: 10_000 },
  lux: { min: 0, max: 200_000 },
  ppfd: { min: 0, max: 5_000 },
};

/**
 * What an output's series actually carries, from `docs/device-protocol.md`
 * section 5.4, which lists it output by output because the outputs disagree
 * with one another: a fan runs at 100 where a heater runs at 1, so one answer
 * per output, taken from what that output sends.
 */
export type OutputScale = 'percent' | 'fraction' | 'switch' | 'ticks';

const SCALE_OF: Partial<Record<OutputMetric, OutputScale>> = {
  fan: 'percent',
  light: 'percent',
  heater: 'fraction',
  fanInternal: 'fraction',
  fanExternal: 'fraction',
  fanBackwall: 'fraction',
  dehumidifier: 'switch',
  relais: 'switch',
  co2: 'ticks',
};

/** A level this build has never heard of is described as the commonest of them rather than as a percent, which is the reading that misleads. */
export const outputScale = (output: OutputMetric): OutputScale => SCALE_OF[output] ?? 'fraction';

/** Between which figures a limit of this watch may lie; null where it has none, as a count of valve openings has. */
export const limitRange = (watch: AlarmWatch): AlarmRange | null => {
  if (watch.kind === 'reading') return READING_RANGES[watch.metric] ?? null;
  const scale = outputScale(watch.output);
  if (scale === 'ticks') return null;

  return { min: 0, max: scale === 'percent' ? 100 : 1 };
};

const DAY_SECONDS = 86_400;

/** How long a rule may wait before it fires, and how far apart it may repeat itself. */
export const ALARM_TIMES: Readonly<Record<'forSeconds' | 'repeatSeconds', AlarmRange>> = {
  forSeconds: { min: 0, max: DAY_SECONDS },
  repeatSeconds: { min: 0, max: 7 * DAY_SECONDS },
};

export interface AlarmFigureRefused {
  field: 'watch.upper' | 'watch.lower' | 'forSeconds' | 'repeatSeconds';
  value: number;
  range: AlarmRange;
}

type Figures = Pick<AlarmRule, 'watch' | 'forSeconds' | 'repeatSeconds'>;

const within = (value: number, { min, max }: AlarmRange): boolean => value >= min && value <= max;

const watchedOf = (watch: AlarmWatch): string => `${watch.kind} ${watch.kind === 'reading' ? watch.metric : watch.output}`;

/**
 * Every figure of a rule being written that lies outside its range. One sent
 * as it is `stored` is not refused: an older app put it there, and the sheet
 * sends a rule whole, so its name or its severity could otherwise not be
 * changed any more.
 */
export const alarmFiguresRefused = (rule: Partial<Figures>, stored: Figures | null = null): AlarmFigureRefused[] => {
  const refused: AlarmFigureRefused[] = [];
  const { watch } = rule;

  if (watch && watch.kind !== 'output_running') {
    const range = limitRange(watch);
    const before = stored && stored.watch.kind !== 'output_running' && watchedOf(stored.watch) === watchedOf(watch) ? stored.watch : null;
    for (const side of ['upper', 'lower'] as const) {
      const value = watch[side];
      if (range && value !== null && value !== before?.[side] && !within(value, range)) refused.push({ field: `watch.${side}`, value, range });
    }
  }
  for (const field of ['forSeconds', 'repeatSeconds'] as const) {
    const value = rule[field];
    if (value !== undefined && value !== stored?.[field] && !within(value, ALARM_TIMES[field]))
      refused.push({ field, value, range: ALARM_TIMES[field] });
  }

  return refused;
};
