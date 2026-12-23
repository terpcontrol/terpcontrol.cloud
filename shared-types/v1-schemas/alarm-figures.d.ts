/**
 * The figures an alarm rule may be written with: a limit where the reading or
 * the output can ever be, and times that end. A slip - 265 for 26.5, 99999
 * minutes - otherwise leaves a critical rule that looks right in the list and
 * never fires. The sheet and the server refuse by this one table.
 *
 * It carries no schema, so a client imports it without pulling zod in.
 */
import type { z } from 'zod';
import type { outputMetric } from './common.js';
import type { alarmRule, alarmWatch } from './devices.js';
type AlarmRule = z.infer<typeof alarmRule>;
type AlarmWatch = z.infer<typeof alarmWatch>;
type OutputMetric = z.infer<typeof outputMetric>;
export interface AlarmRange {
    min: number;
    max: number;
}
/**
 * What an output's series actually carries, from `docs/device-protocol.md`
 * section 5.4, which lists it output by output because the outputs disagree
 * with one another: a fan runs at 100 where a heater runs at 1, so one answer
 * per output, taken from what that output sends.
 */
export type OutputScale = 'percent' | 'fraction' | 'switch' | 'ticks';
/** A level this build has never heard of is described as the commonest of them rather than as a percent, which is the reading that misleads. */
export declare const outputScale: (output: OutputMetric) => OutputScale;
/** Between which figures a limit of this watch may lie; null where it has none, as a count of valve openings has. */
export declare const limitRange: (watch: AlarmWatch) => AlarmRange | null;
/** How long a rule may wait before it fires, and how far apart it may repeat itself. */
export declare const ALARM_TIMES: Readonly<Record<'forSeconds' | 'repeatSeconds', AlarmRange>>;
export interface AlarmFigureRefused {
    field: 'watch.upper' | 'watch.lower' | 'forSeconds' | 'repeatSeconds';
    value: number;
    range: AlarmRange;
}
type Figures = Pick<AlarmRule, 'watch' | 'forSeconds' | 'repeatSeconds'>;
/**
 * Every figure of a rule being written that lies outside its range. One sent
 * as it is `stored` is not refused: an older app put it there, and the sheet
 * sends a rule whole, so its name or its severity could otherwise not be
 * changed any more.
 */
export declare const alarmFiguresRefused: (rule: Partial<Figures>, stored?: Figures | null) => AlarmFigureRefused[];
export {};
