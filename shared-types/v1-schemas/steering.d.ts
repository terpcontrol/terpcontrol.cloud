import type { z } from 'zod';
import type { metric } from './common.js';
type Metric = z.infer<typeof metric>;
/**
 * Which readings a controller aims at, in which half of the cycle, and how far
 * from its target a reading still counts as on it.
 *
 * Stated here because every screen that judges a tent has to agree: the live
 * card, the verdict over the last day, the bands under the timeline's curves and
 * Start's tiles. Each kept its own copy of these lists, and the copies
 * drifted - at night the card called a tent's CO2 "in band" against a target
 * the panel two taps away said it did not have. No schema, so a client imports
 * this module on its own without pulling zod in.
 */
/** The metrics a controller holds a target for, in the order a card draws them. */
export declare const STEERED: readonly ["temperature", "humidity", "co2"];
export type Steered = (typeof STEERED)[number];
/**
 * The metrics whose target is a day target only. A controller raises CO2 while
 * the light is on and no further, so a dark tent falling back to fresh air is
 * the plants breathing and not a miss: the night has no band for it, and
 * nothing may be said to be in or out of one.
 */
export declare const DAY_ONLY: readonly Metric[];
/**
 * Whether a day-only reading above its band is still what the night left
 * behind: true while no reading since the band began has come down to its top.
 * Plants breathe CO2 into a closed tent all night, and a controller can only
 * add CO2, never take it out - so the morning surplus is nobody's miss until
 * the reading has once been in band, and only a rise after that is "too high".
 * Gaps (null) say nothing either way.
 */
export declare const fromTheNight: (values: readonly (number | null)[], high: number) => boolean;
/**
 * How far either side of its target a reading still counts as on target: the
 * green band a chart draws, and what "in band" means in a verdict.
 *
 * It is one tolerance per metric rather than the controller's own hysteresis,
 * which differs per output, per hardware type and per firmware: a band read off
 * the control laws would mean something different on every device, and none of
 * them is what a grower means by "the humidity held". A metric that is not named
 * here is not steered and has no band.
 */
export declare const TARGET_BAND: Readonly<Partial<Record<Metric, number>>>;
export {};
