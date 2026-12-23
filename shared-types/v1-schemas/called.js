"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deviceTag = exports.givenName = exports.DRAWN_DECIMALS = exports.METRIC_UNIT = exports.outputWord = exports.crossedBound = exports.ruleTitleKey = void 0;
const alert_routing_js_1 = require("./alert-routing.js");
/** What a preset's rules are called, by what each watches: a stage writes the same four whichever preset it stands on. */
const PRESET_TITLE = {
    'temperature-upper': 'tooHot',
    'temperature-lower': 'tooCold',
    'humidity-upper': 'tooHumid',
    'co2-upper': 'co2High',
};
/**
 * The names those rules are stored under, which is all an open alert or a line of the diary says of its rule: the
 * four a stage writes, and the ones a single tap under Steuerung writes (`alarms/templates.ts`), which are stored
 * under the same kind of name so that they read in the reader's language too.
 */
const STORED_TITLE = {
    'Too hot': 'tooHot',
    'Too cold': 'tooCold',
    'Too humid': 'tooHumid',
    'CO₂ too high': 'co2High',
    'Too dry': 'tooDry',
    'CO₂ cylinder empty': 'co2Empty',
    'Fridge runs without a break': 'running',
};
const presetTitle = (watch) => {
    if (watch.kind !== 'reading')
        return null;
    const side = watch.upper !== null ? 'upper' : watch.lower !== null ? 'lower' : null;
    return side ? (PRESET_TITLE[`${watch.metric}-${side}`] ?? null) : null;
};
/**
 * What a rule is called, wherever it is named. The server names its own rules
 * in English - the one it keeps for every device and the four a stage applies
 * - so those are titled in the reader's language: from what the rule watches,
 * else from the name it is stored under, which is how a rule made by one tap
 * is named as well. Null for a rule somebody named, which keeps its name.
 */
const ruleTitleKey = ({ name, origin, watch, }) => {
    if (origin === 'always' || (!origin && name === alert_routing_js_1.OFFLINE_RULE_NAME))
        return 'offline';
    return (origin === 'preset' && watch ? presetTitle(watch) : null) ?? STORED_TITLE[name] ?? null;
};
exports.ruleTitleKey = ruleTitleKey;
/**
 * The bound a value went past: the lower edge for one below it, the upper for
 * one above, and neither for a value inside the band - a band may be moved
 * while its episode is open, and an episode older than the copy it keeps of its
 * rule is measured against today's, so naming an edge there would assert a
 * crossing that never happened. The comparison is the engine's: only strictly
 * past the edge is out. Without a value the rule's first edge stands in.
 */
const crossedBound = ({ upper, lower }, value) => {
    if (value === null) {
        if (upper !== null)
            return { over: true, bound: upper };
        return lower !== null ? { over: false, bound: lower } : null;
    }
    if (lower !== null && value < lower)
        return { over: false, bound: lower };
    if (upper !== null && value > upper)
        return { over: true, bound: upper };
    return null;
};
exports.crossedBound = crossedBound;
/**
 * What an output is called on this kind of hardware: one name per machine
 * wherever it is met. A fridge module drives one compressor that both cools and
 * dries, on the output the firmware calls the dehumidifier, so on a fridge that
 * output is the compressor - on the charts, the Timeline, the alarms, in a
 * message and on the maintenance sheet alike - and never an "Entfeuchter" the
 * cabinet does not have.
 */
const outputWord = (output, fridge) => fridge && output === 'dehumidifier' ? 'compressor' : output;
exports.outputWord = outputWord;
/** The unit a reading is written with. */
exports.METRIC_UNIT = {
    temperature: '°C',
    humidity: '%',
    co2: 'ppm',
    vpd: 'kPa',
    leafTemperature: '°C',
    lux: 'lx',
    ppfd: 'µmol/m²/s',
};
/** As many decimals as a reading is written with where a person reads it: the wire carries more of some (`METRIC_DECIMALS`). */
exports.DRAWN_DECIMALS = {
    temperature: 1,
    humidity: 0,
    co2: 0,
    vpd: 2,
    leafTemperature: 1,
    lux: 0,
    ppfd: 0,
};
/**
 * What a device is called wherever one is written down, or null where nobody
 * has named it. A claim stores the device's type where nobody has said anything
 * else, and a type is a key rather than a word, so a stored name that is
 * exactly the type is no name at all.
 */
const givenName = (device) => device.name && device.name !== device.type ? device.name : null;
exports.givenName = givenName;
/** The last four letters or figures of the id, which tell two unnamed devices of one kind apart: a tail cut by position begins with a hyphen ("-FAN-1"). */
const deviceTag = (device) => device.id
    .replace(/[^a-z0-9]/gi, '')
    .slice(-4)
    .toUpperCase();
exports.deviceTag = deviceTag;
