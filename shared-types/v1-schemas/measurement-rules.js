"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.refusedMeasurement = exports.takesName = exports.invertsTarget = void 0;
const place_names_js_1 = require("./place-names.js");
/** Whether a measurement brings a target from its higher end down; `before` is it as it is stored. */
const invertsTarget = ({ targetMin, targetMax }, before) => targetMin !== null && targetMax !== null && targetMin > targetMax && !(before?.targetMin === targetMin && before.targetMax === targetMax);
exports.invertsTarget = invertsTarget;
/** Whether a measurement brings a name another one of the list has; `before` is it as it is stored. */
const takesName = ({ key, name }, list, before) => (before === undefined || (0, place_names_js_1.nameKey)(before.name) !== (0, place_names_js_1.nameKey)(name)) &&
    list.some(other => other.key !== key && (0, place_names_js_1.nameKey)(other.name) === (0, place_names_js_1.nameKey)(name));
exports.takesName = takesName;
/** Why a list of measurements is refused over the one stored, and which of it is meant; null where it is taken. */
const refusedMeasurement = (wanted, stored) => {
    const before = (one) => stored.find(was => was.key === one.key);
    const inverted = wanted.find(one => (0, exports.invertsTarget)(one, before(one)));
    if (inverted)
        return { code: 'measurement_target_inverted', measurement: inverted };
    const twice = wanted.find(one => (0, exports.takesName)(one, wanted, before(one)));
    return twice ? { code: 'measurement_name_taken', measurement: twice } : null;
};
exports.refusedMeasurement = refusedMeasurement;
