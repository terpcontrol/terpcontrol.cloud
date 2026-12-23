"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dosesFor = exports.schemeWeekAt = exports.schemeDayOf = exports.schemePlaceOf = exports.growWeekOfDay = exports.growDayUpTo = exports.growDayAt = exports.growOriginOf = exports.flipWeekOf = exports.schemeWeekOf = exports.MAX_LITRES = void 0;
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
exports.MAX_LITRES = 100;
/** The row a grid states for that week, or nothing where it states none. */
const schemeWeekOf = (grid, weekNumber) => grid.find(week => week.week === weekNumber) ?? null;
exports.schemeWeekOf = schemeWeekOf;
/** The week a grid's flowering begins in, as its stages state it; null for one that states none. */
const flipWeekOf = (grid) => grid.find(week => week.stage === 'flowering')?.week ?? null;
exports.flipWeekOf = flipWeekOf;
const DAY_MS = 24 * 60 * 60 * 1000;
const moment = (at) => new Date(at).getTime();
/**
 * The instant a grow began: when it started or its earliest phase, whichever
 * came first. The date it falls on is day 1 (`growDayAt`), and the day counter,
 * the diary's days and the report all count from it - diary lines written
 * before the first phase belong to the grow as much as the ones after it.
 */
const growOriginOf = (grow) => new Date(Math.min(moment(grow.startedAt), ...grow.phases.map(phase => moment(phase.startedAt))));
exports.growOriginOf = growOriginOf;
/** One formatter per zone: building one costs far more than asking it for a date. */
const calendars = new Map();
const calendarOf = (zone) => {
    const key = zone || 'UTC';
    let calendar = calendars.get(key);
    if (!calendar) {
        try {
            calendar = new Intl.DateTimeFormat('en-CA', { timeZone: key, year: 'numeric', month: 'numeric', day: 'numeric' });
        }
        catch {
            // A zone nobody knows counts as UTC, which is what an account starts on.
            calendar = calendarOf(null);
        }
        calendars.set(key, calendar);
    }
    return calendar;
};
/** The date an instant falls on in a zone, as a count of days - so two of them subtract to the dates between. */
const dateIn = (at, zone) => {
    const said = (type, parts) => Number(parts.find(part => part.type === type)?.value);
    const parts = calendarOf(zone).formatToParts(at);
    return Date.UTC(said('year', parts), said('month', parts) - 1, said('day', parts)) / DAY_MS;
};
/**
 * A grow's day is a date on its owner's calendar: day 1 is the date the grow
 * began on (`growOriginOf`), whatever the hour, and the day changes at
 * midnight there - so this morning's watering stands under today on every
 * screen. `zone` is the owner's (`summary.zone` on the wire); it is counted in
 * dates and not in hours because a day of the calendar is 23 or 25 hours long
 * twice a year.
 */
const growDayAt = (origin, at, zone) => Math.max(1, dateIn(moment(at), zone) - dateIn(origin.getTime(), zone) + 1);
exports.growDayAt = growDayAt;
/**
 * The day a stretch of the grow ends on: that of the last instant inside it. A
 * window that closes at midnight, or a grow that ended then, has not begun the
 * date after.
 */
const growDayUpTo = (origin, endsAt, zone) => (0, exports.growDayAt)(origin, new Date(Math.max(origin.getTime(), moment(endsAt) - 1)), zone);
exports.growDayUpTo = growDayUpTo;
/**
 * Which week of the grow a day of it falls in: weeks are seven of those days,
 * so week 1 is days 1 to 7 and lines up with a scheme's first row.
 *
 * It takes a *grow* day. Which week of its own stage a day is in is another
 * count, from the stage's start: `stageWeekOf`.
 */
const growWeekOfDay = (day) => Math.floor((day - 1) / 7) + 1;
exports.growWeekOfDay = growWeekOfDay;
/** The stages before the light is flipped. Entered again after a bloom, they wait for another flip. */
const BEFORE_FLIP = new Set(['germination', 'seedling', 'vegetative']);
/** The day these phases went into flower, as far as that day of the grow knows; null while they have not. */
const flippedOn = (phases, origin, day, zone) => {
    let flip = null;
    for (const phase of [...phases].sort((one, other) => moment(one.startedAt) - moment(other.startedAt))) {
        const began = (0, exports.growDayAt)(origin, phase.startedAt, zone);
        if (began > day)
            break;
        if (BEFORE_FLIP.has(phase.stage))
            flip = null;
        else if (phase.stage === 'flowering')
            flip ??= began;
    }
    return flip;
};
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
const schemePlaceOf = (grow, day, zone, plantIds = []) => {
    const flipWeek = grow.scheme?.flipWeek ?? null;
    if (flipWeek === null || grow.type === 'autoflower')
        return { day, held: false };
    const origin = (0, exports.growOriginOf)(grow);
    const vegetativeDays = Math.max(0, (flipWeek - 1) * 7);
    const placeOf = (plantId) => {
        const phases = grow.phases.filter(phase => phase.plantIds === null || (plantId !== null && phase.plantIds.includes(plantId)));
        if (phases.length === 0)
            return { day, held: false };
        const flip = flippedOn(phases, origin, day, zone);
        return flip === null
            ? { day: Math.max(1, Math.min(day, vegetativeDays)), held: day > vegetativeDays }
            : { day: vegetativeDays + day - flip + 1, held: false };
    };
    return (plantIds.length > 0 ? plantIds : [null]).map(placeOf).reduce((least, place) => (place.day < least.day ? place : least));
};
exports.schemePlaceOf = schemePlaceOf;
/** The day alone of `schemePlaceOf`. */
const schemeDayOf = (grow, day, zone, plantIds = []) => (0, exports.schemePlaceOf)(grow, day, zone, plantIds).day;
exports.schemeDayOf = schemeDayOf;
/**
 * Which row of the grid a feed at that moment is dosed from: the sheet reads it for the day a feed is dated to and
 * the entry writer reads it again as the line arrives.
 */
const schemeWeekAt = (grow, at, zone, plantIds = []) => (0, exports.growWeekOfDay)((0, exports.schemeDayOf)(grow, (0, exports.growDayAt)((0, exports.growOriginOf)(grow), at, zone), zone, plantIds));
exports.schemeWeekAt = schemeWeekAt;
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
const dosesFor = (week, litres, strength = 1) => {
    if (!week || litres === null || !Number.isFinite(litres) || litres <= 0)
        return [];
    return week.amounts.flatMap(amount => amount.value === null
        ? []
        : [
            {
                productKey: amount.productKey,
                name: amount.name,
                amount: rounded(amount.value * litres * strength),
                unit: perLitreOff(amount.unit),
            },
        ]);
};
exports.dosesFor = dosesFor;
/**
 * Two decimals. A dose is poured out of a measuring cap, so the third decimal is
 * a digit nobody can act on - and floating point would otherwise put seventeen
 * of them on the screen for 0.1 ml/l of three litres.
 */
const rounded = (value) => Math.round(value * 100) / 100;
const perLitreOff = (unit) => unit.split('/')[0].trim() || unit;
