"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.news = exports.newsItem = exports.firmwareChanges = exports.changeNote = exports.changeType = exports.CHANGE_TYPES = void 0;
const zod_1 = require("zod");
const common_js_1 = require("./common.js");
/**
 * What a change does for a grower, as its pull request wrote it down in
 * `changelog/`. Notes are English and written for the person at the tent, not
 * for a developer; `internal` notes never leave the repository, so they have no
 * type here.
 */
exports.CHANGE_TYPES = ['new', 'changed', 'fixed', 'removed', 'security'];
exports.changeType = (0, common_js_1.named)('ChangeType', zod_1.z.enum(exports.CHANGE_TYPES));
exports.changeNote = (0, common_js_1.named)('ChangeNote', zod_1.z.object({
    id: zod_1.z.string().describe("The note's file name in `changelog/`, without `.md`. Stable across builds, so a note collected twice is one note."),
    type: exports.changeType,
    important: zod_1.z.boolean().describe('A safety-relevant fault, a security fix or anything a grower should update for: said first.'),
    action: zod_1.z.string().nullable().describe('What a grower has to do once, such as pairing their sockets again; null when nothing.'),
    text: zod_1.z.string().describe('One or two sentences, English, from the grower’s side.'),
    devices: zod_1.z
        .array(zod_1.z.string())
        .nullable()
        .optional()
        .describe('The device types a firmware note is for, every type where it is for all; null for an app note and a note attached before notes said it.'),
}));
/**
 * `GET /devices/{id}/firmwares/{firmwareId}/changes`: what moving the device
 * from the build it runs to this one changes. `newer` lists what comes with it,
 * `older` what going back takes away; `unknown` is a device whose running build
 * the cloud does not hold, and then only the chosen build's own notes are said.
 */
exports.firmwareChanges = (0, common_js_1.named)('FirmwareChanges', zod_1.z.object({
    direction: zod_1.z.enum(['newer', 'older', 'same', 'unknown']),
    notes: zod_1.z.array(exports.changeNote).describe('Important ones first, then newest first; a note that came with several builds once.'),
}));
/**
 * One item of What's new: a release of the app, or a firmware update one of the
 * reader's devices installed. Both carry the notes a grower reads; a firmware
 * item says which device and between which builds.
 */
exports.newsItem = (0, common_js_1.named)('NewsItem', zod_1.z.object({
    id: zod_1.z.string().describe('`app-<instant>` for a release of the app, the update line’s entry id for a firmware update.'),
    kind: zod_1.z.enum(['app', 'firmware']),
    at: (0, common_js_1.instant)().describe('When the release went live or the device reported the new build.'),
    deviceId: (0, common_js_1.id)().nullable(),
    fromVersion: zod_1.z.string().nullable().describe('The build the device ran before; null for the app and where it is not known.'),
    toVersion: zod_1.z.string().nullable(),
    notes: zod_1.z.array(exports.changeNote),
}));
exports.news = (0, common_js_1.named)('News', zod_1.z.object({
    items: zod_1.z.array(exports.newsItem).describe('Newest first, at most the last 90 days and 100 items. Items with no notes are left out.'),
}));
