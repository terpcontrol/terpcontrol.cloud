"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.news = exports.newsItem = exports.firmwareChanges = exports.firmwareChangesQuery = exports.firmwareRef = exports.changeNote = exports.changeNoteWords = exports.changeType = exports.CHANGE_TYPES = void 0;
const zod_1 = require("zod");
const common_js_1 = require("./common.js");
/**
 * What a change does for a grower, as its pull request wrote it down in
 * `changelog/`. Notes are written for the person at the tent, not for a
 * developer, in English and translated into the app's other languages;
 * `internal` notes never leave the repository, so they have no type here.
 */
exports.CHANGE_TYPES = ['new', 'changed', 'fixed', 'removed', 'security'];
exports.changeType = (0, common_js_1.named)('ChangeType', zod_1.z.enum(exports.CHANGE_TYPES));
/** The words of a change note in one language: its text, and what has to be done once. */
exports.changeNoteWords = (0, common_js_1.named)('ChangeNoteWords', zod_1.z.object({ text: zod_1.z.string(), action: zod_1.z.string().nullable() }));
exports.changeNote = (0, common_js_1.named)('ChangeNote', zod_1.z.object({
    id: zod_1.z.string().describe("The note's file name in `changelog/`, without `.md`. Stable across builds, so a note collected twice is one note."),
    type: exports.changeType,
    important: zod_1.z.boolean().describe('A safety-relevant fault, a security fix or anything a grower should update for: said first.'),
    action: zod_1.z.string().nullable().describe('What a grower has to do once, such as pairing their sockets again; null when nothing.'),
    text: zod_1.z.string().describe('One or two sentences, English, from the grower’s side.'),
    translations: zod_1.z
        .record(zod_1.z.string(), exports.changeNoteWords)
        .nullable()
        .optional()
        .describe('The same words in the app’s other languages, by language ("de", "es"). A language missing here is read in English: the note is older than its translation, or was reworded since the build that carries it.'),
    devices: zod_1.z
        .array(zod_1.z.string())
        .nullable()
        .optional()
        .describe('The device types a firmware note is for, every type where it is for all; null for an app note and a note attached before notes said it.'),
}));
/** A build as a range of changes names it. */
exports.firmwareRef = (0, common_js_1.named)('FirmwareRef', zod_1.z.object({
    id: (0, common_js_1.id)(),
    version: zod_1.z.string().describe('What the build container stamped it with, `<sha>-<slug>`; empty on a build carried over without one.'),
    createdAt: (0, common_js_1.instant)(),
}));
/**
 * What the changes of `GET /devices/{id}/firmwares/{firmwareId}/changes` are
 * counted from: the build the device runs (what installing it would change),
 * the build it ran before an update (what the update changed), or nothing - the
 * build's own notes.
 */
exports.firmwareChangesQuery = (0, common_js_1.named)('FirmwareChangesQuery', zod_1.z.object({
    since: zod_1.z.enum(['running', 'previous', 'own']).default('running'),
    previous: (0, common_js_1.id)()
        .optional()
        .describe('With `previous`: the build the device ran before the update, as `firmware.previousId` of the update’s entry names it.'),
}));
/**
 * The answer: the notes between `from` and `to`. `newer` lists what comes with
 * `to`, `older` what going back to it takes away. `since` says what was counted
 * from - `own` also where the build asked for is not there: one the cloud does
 * not hold, or none named. `own` has no `from`, and its direction is `unknown`.
 */
exports.firmwareChanges = (0, common_js_1.named)('FirmwareChanges', zod_1.z.object({
    direction: zod_1.z.enum(['newer', 'older', 'same', 'unknown']),
    since: zod_1.z.enum(['running', 'previous', 'own']),
    from: exports.firmwareRef.nullable(),
    to: exports.firmwareRef,
    notes: zod_1.z.array(exports.changeNote).describe('Important ones first, then newest first; a note that came with several builds once.'),
}));
/** One release of the app on What's new: the notes one server start published. */
exports.newsItem = (0, common_js_1.named)('NewsItem', zod_1.z.object({
    id: zod_1.z.string().describe('`app-<instant>`.'),
    at: (0, common_js_1.instant)().describe('When the release went live.'),
    notes: zod_1.z.array(exports.changeNote),
}));
exports.news = (0, common_js_1.named)('News', zod_1.z.object({
    items: zod_1.z.array(exports.newsItem).describe('Newest first, at most the last 90 days and 100 releases.'),
}));
