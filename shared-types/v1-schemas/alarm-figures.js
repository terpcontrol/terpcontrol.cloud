"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.alarmFiguresRefused = exports.ALARM_TIMES = exports.limitRange = exports.outputScale = void 0;
/** Where each reading can be in a tent, a fridge or an unheated room, with room to spare. */
const READING_RANGES = {
    temperature: { min: -20, max: 60 },
    leafTemperature: { min: -20, max: 60 },
    humidity: { min: 0, max: 100 },
    vpd: { min: 0, max: 10 },
    co2: { min: 0, max: 10_000 },
    lux: { min: 0, max: 200_000 },
    ppfd: { min: 0, max: 5_000 },
};
const SCALE_OF = {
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
const outputScale = (output) => SCALE_OF[output] ?? 'fraction';
exports.outputScale = outputScale;
/** Between which figures a limit of this watch may lie; null where it has none, as a count of valve openings has. */
const limitRange = (watch) => {
    if (watch.kind === 'reading')
        return READING_RANGES[watch.metric] ?? null;
    const scale = (0, exports.outputScale)(watch.output);
    if (scale === 'ticks')
        return null;
    return { min: 0, max: scale === 'percent' ? 100 : 1 };
};
exports.limitRange = limitRange;
const DAY_SECONDS = 86_400;
/** How long a rule may wait before it fires, and how far apart it may repeat itself. */
exports.ALARM_TIMES = {
    forSeconds: { min: 0, max: DAY_SECONDS },
    repeatSeconds: { min: 0, max: 7 * DAY_SECONDS },
};
const within = (value, { min, max }) => value >= min && value <= max;
const watchedOf = (watch) => `${watch.kind} ${watch.kind === 'reading' ? watch.metric : watch.output}`;
/**
 * Every figure of a rule being written that lies outside its range. One sent
 * as it is `stored` is not refused: an older app put it there, and the sheet
 * sends a rule whole, so its name or its severity could otherwise not be
 * changed any more.
 */
const alarmFiguresRefused = (rule, stored = null) => {
    const refused = [];
    const { watch } = rule;
    if (watch && watch.kind !== 'output_running') {
        const range = (0, exports.limitRange)(watch);
        const before = stored && stored.watch.kind !== 'output_running' && watchedOf(stored.watch) === watchedOf(watch) ? stored.watch : null;
        for (const side of ['upper', 'lower']) {
            const value = watch[side];
            if (range && value !== null && value !== before?.[side] && !within(value, range))
                refused.push({ field: `watch.${side}`, value, range });
        }
    }
    for (const field of ['forSeconds', 'repeatSeconds']) {
        const value = rule[field];
        if (value !== undefined && value !== stored?.[field] && !within(value, exports.ALARM_TIMES[field]))
            refused.push({ field, value, range: exports.ALARM_TIMES[field] });
    }
    return refused;
};
exports.alarmFiguresRefused = alarmFiguresRefused;
