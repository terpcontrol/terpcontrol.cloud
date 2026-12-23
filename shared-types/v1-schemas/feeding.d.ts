import type { z } from 'zod';
import type { growType, schemeWeek } from './common.js';
import type { entryDose } from './diary.js';
import type { StagePhase } from './grow-days.js';
type SchemeWeek = z.infer<typeof schemeWeek>;
type EntryDose = z.infer<typeof entryDose>;
/**
 * Turning a feeding grid into the doses that go into the can, and working out
 * which row of it a given day of a grow is.
 *
 * Two parties have to get the same numbers out of the same grid: the feed sheet,
 * which draws them beside the water before anybody taps anything, and the
 * server, which resolves a feed logged as planned into the doses it stores. A
 * board that did its own arithmetic and a server that did its own would agree
 * until the day one of them rounded differently, and the entry would then say
 * something the person never saw.
 *
 * So it is stated once, here, beside the grid it reads - and what the server
 * writes down is the *result*, never the grid: a scheme edited next month leaves
 * every line already written alone.
 */
/**
 * The most water one line takes, in litres: more than any tent is given at once, so a figure beyond it is a slip of
 * the finger and is refused - by the form before it is sent, and by the route - rather than written.
 */
export declare const MAX_LITRES = 100;
/** The row a grid states for that week, or nothing where it states none. */
export declare const schemeWeekOf: (grid: readonly SchemeWeek[], weekNumber: number) => SchemeWeek | null;
/** The week a grid's flowering begins in, as its stages state it; null for one that states none. */
export declare const flipWeekOf: (grid: readonly SchemeWeek[]) => number | null;
/** As much of a grow as its own calendar is read from. Instants are ISO strings on the wire and dates in the database. */
export interface GrowDays {
    startedAt: string | Date;
    phases: readonly {
        startedAt: string | Date;
    }[];
}
/**
 * The instant a grow began: when it started or its earliest phase, whichever
 * came first. The date it falls on is day 1 (`growDayAt`), and the day counter,
 * the diary's days and the report all count from it - diary lines written
 * before the first phase belong to the grow as much as the ones after it.
 */
export declare const growOriginOf: (grow: GrowDays) => Date;
/**
 * A grow's day is a date on its owner's calendar: day 1 is the date the grow
 * began on (`growOriginOf`), whatever the hour, and the day changes at
 * midnight there - so this morning's watering stands under today on every
 * screen. `zone` is the owner's (`summary.zone` on the wire); it is counted in
 * dates and not in hours because a day of the calendar is 23 or 25 hours long
 * twice a year.
 */
export declare const growDayAt: (origin: Date, at: string | Date, zone: string | null) => number;
/**
 * The day a stretch of the grow ends on: that of the last instant inside it. A
 * window that closes at midnight, or a grow that ended then, has not begun the
 * date after.
 */
export declare const growDayUpTo: (origin: Date, endsAt: string | Date, zone: string | null) => number;
/**
 * Which week of the grow a day of it falls in: weeks are seven of those days,
 * so week 1 is days 1 to 7 and lines up with a scheme's first row.
 *
 * It takes a *grow* day. Which week of its own stage a day is in is another
 * count, from the stage's start: `stageWeekOf`.
 */
export declare const growWeekOfDay: (day: number) => number;
/** As much of a grow as its place in its feeding scheme is read from. */
export interface FedGrow {
    type: z.infer<typeof growType>;
    startedAt: string | Date;
    phases: readonly StagePhase[];
    scheme: {
        flipWeek: number | null;
    } | null;
}
/** Where a grow stands in its feeding scheme. */
export interface SchemePlace {
    /** The day of the scheme, counted from 1 as the grow's are. */
    day: number;
    /** The scheme has run up to its flowering weeks and waits for the flip, on the last week before them. */
    held: boolean;
}
/**
 * Where in its feeding scheme a day of the grow is.
 *
 * A chart is printed for a vegetative time nobody keeps to the day, so its flowering weeks begin where the grow's do:
 * the day the phase `flowering` was entered is the first day of the scheme's flip week. An earlier flip skips the
 * vegetative weeks that are left, and a later one stays on the last of them until it comes. A grow with no phase to
 * go by, an autoflower and a scheme without a flip are read by the grow's own days.
 *
 * `plantIds` are the plants the can is for, each read by the phases it went through itself; the can is mixed for the
 * one least far along. None reads only the phases of the whole grow, which misses what a split went through: a can for
 * the whole grow is asked for with `summary.headPlantIds`.
 */
export declare const schemePlaceOf: (grow: FedGrow, day: number, zone: string | null, plantIds?: readonly string[]) => SchemePlace;
/** The day alone of `schemePlaceOf`. */
export declare const schemeDayOf: (grow: FedGrow, day: number, zone: string | null, plantIds?: readonly string[]) => number;
/**
 * Which row of the grid a feed at that moment is dosed from: the sheet reads it for the day a feed is dated to and
 * the entry writer reads it again as the line arrives.
 */
export declare const schemeWeekAt: (grow: FedGrow, at: string | Date, zone: string | null, plantIds?: readonly string[]) => number;
/**
 * The doses one can of water takes, at this week and this strength.
 *
 * A product the week prints no figure for is not this week's and is left out
 * rather than dosed at zero: a can with no Bio·Grow in it and a can with 0 ml of
 * it are the same can, and the row the sheet greys out is "stops week 4".
 *
 * `unit` loses the per-litre the grid states its figures in - `ml/l` becomes
 * `ml` - because that is what the multiplication did. A grid unit with no `/`
 * in it is a figure that was never per litre, so it is dosed as it stands.
 */
export declare const dosesFor: (week: SchemeWeek | null, litres: number | null, strength?: number) => EntryDose[];
export {};
