"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.standaloneCameraCreate = exports.controllerCameraCreate = exports.cameraPage = exports.camera = exports.cameraState = exports.cameraEntitlementUpdate = exports.cameraEntitlement = exports.entitlementTier = exports.cameraModel = exports.cameraTransport = exports.mediaUpload = exports.uploadMediaKind = exports.mediaPage = exports.exportState = exports.media = exports.mediaExportJob = exports.exportScope = exports.mediaRender = exports.mediaRenderStatus = exports.mediaOverlays = exports.mediaAspect = exports.mediaQuality = exports.mediaWindow = exports.cameraOrientation = exports.entryUpdate = exports.entryCreate = exports.entryValuesDraft = exports.humanEntryKind = exports.entryPage = exports.entry = exports.entryFirmware = exports.entryMessage = exports.entryValues = exports.planEntryValues = exports.harvestEntryValues = exports.moveEntryValues = exports.phaseEntryValues = exports.alarmEntryValues = exports.systemEntryValues = exports.visitEntryValues = exports.trainingEntryValues = exports.noteEntryValues = exports.photoEntryValues = exports.feedEntryValues = exports.waterEntryValues = exports.measurementEntryValues = exports.entryDose = exports.growReadingNames = exports.readingName = exports.entryReading = void 0;
exports.followedGrowCard = exports.homeSpaceCard = exports.homeClimate = exports.growDayEvent = exports.growCard = exports.growCardStageGroup = exports.openAlert = exports.cardTrend = exports.latestStill = exports.cardSetpoint = exports.cardTransition = exports.cardValue = exports.migration = exports.shareLinkUpdate = exports.shareLinkCreate = exports.shareLinkPage = exports.shareLink = exports.shareLinkState = exports.chartViewUpdate = exports.chartViewCreate = exports.chartViewPage = exports.chartView = exports.chartViewDefinition = exports.chartViewVpdHalf = exports.chartViewLayout = exports.chartViewSpan = exports.timeRange = exports.schemeUpdate = exports.schemeCreate = exports.schemePage = exports.scheme = exports.schemeOrigin = exports.stillDeletionImpact = exports.stillDeletionHour = exports.stillDeletionFilm = exports.stillDeletion = exports.MAX_PICKED_STILLS = exports.timelapseAccepted = exports.timelapseCreate = exports.streamTestCapture = exports.streamTestPicture = exports.streamTestCreate = exports.testCapture = exports.captureFailure = exports.testCaptureState = exports.plantLabel = exports.cameraStill = exports.cameraUpdate = exports.cameraCreate = exports.rtspCameraCreate = void 0;
exports.growSeriesPoint = exports.myGrowPage = exports.myGrowCard = exports.strainCount = exports.myGrowPlace = exports.growReport = exports.growTotals = exports.growHarvest = exports.growReportPhase = exports.growChapters = exports.growChapter = exports.chapterFilm = exports.growPicturesPage = exports.growPicturesWeek = exports.growPicturesDay = exports.growDiaryPage = exports.growDiaryWeek = exports.growDiaryDay = exports.growDayClimate = exports.weekClimate = exports.spaceTimeline = exports.timelineCamera = exports.timelineGrow = exports.timelineMachineEvents = exports.timelineAlarm = exports.timelineOutputLane = exports.timelineOutputPoint = exports.timelinePanel = exports.timelineReading = exports.timelineTargets = exports.timelineTarget = exports.timelineSpan = exports.timelineRange = exports.co2Report = exports.co2Cylinder = exports.spaceLive = exports.spaceLiveCamera = exports.spaceLiveDevice = exports.spaceOverview = exports.overviewClimate = exports.overviewTargets = exports.overviewGrow = exports.overviewCamera = exports.climateVerdict = exports.actuatorRuns = exports.climateVerdictMetric = exports.climateExcursion = exports.targetBand = exports.verdictRating = exports.homeAnswer = void 0;
exports.linkCard = exports.sharedResolution = exports.sharedSubject = exports.sharedSpace = exports.sharedGrow = exports.sharedCurves = exports.publicUserPage = exports.publicWeekPage = exports.publicGrowPage = exports.publicPlant = exports.publicAuthor = exports.growSeries = exports.growSeriesRange = exports.growMeasurementSeries = void 0;
const zod_1 = require("zod");
const capture_js_1 = require("./capture.js");
const feeding_js_1 = require("./feeding.js");
const common_js_1 = require("./common.js");
const growing_js_1 = require("./growing.js");
/**
 * The timeline and everything that is looked at: entries, pictures, cameras,
 * feeding schemes, chart views, share links - and the read models the screens
 * open on.
 *
 * Shapes that belong to another domain (a grow, a space, a device, a plant) are
 * referred to by `<resource>Id`, so this file and its siblings can be read
 * independently. The one exception is the page read from outside, which has no
 * route to a grow of its own and carries what it shows of one.
 */
// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------
/**
 * One reading of one measurement. `key` names a definition in the grow's
 * `measurements[]`, which is what gives it its name, its unit and its target;
 * nothing about the measurement is copied onto the reading.
 *
 * `plantId` is null when the reading is about whatever the entry is about - the
 * whole grow, or the plants the entry names - rather than one plant, which is
 * what a per-plant measurement records.
 */
exports.entryReading = (0, common_js_1.named)('EntryReading', zod_1.z.object({
    key: zod_1.z.string(),
    value: zod_1.z.number(),
    plantId: (0, common_js_1.id)().nullable(),
}));
/**
 * What a grow calls one of its measurements, as far as saying a reading out
 * loud needs: its key, the name it goes by and the unit it is in.
 *
 * Deliberately not the whole definition. The band a measurement is aimed at is
 * the grower's own business, and both answers that carry these are read through
 * share links and public pages as well, so what rides along is the wording and
 * nothing that was not already on the screen.
 */
exports.readingName = (0, common_js_1.named)('ReadingName', zod_1.z.object({
    key: zod_1.z.string(),
    name: zod_1.z.string(),
    unit: zod_1.z.string(),
}));
/**
 * The names one grow's readings go by, on an answer whose lines may belong to
 * several grows.
 *
 * A reading names its measurement by key alone, and the definition lives on the
 * grow - so a tent's latest lines and a tent's Timeline, which both carry the diary
 * of every grow that has stood there, would need a read per grow to put a name
 * and a unit on a figure. They ride on the same answer instead, keyed by the
 * grow each line belongs to, so one reading reads the same on the day card it
 * was written on and on the Timeline it shows up on.
 */
exports.growReadingNames = (0, common_js_1.named)('GrowReadingNames', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    readings: zod_1.z.array(exports.readingName),
}));
/**
 * `values` is typed per kind and carries the entry's own `kind` again as its
 * discriminator, so that the object narrows on its own - a client that holds a
 * `values` narrows it without reaching back to the entry, and the server
 * validates the pair against each other.
 */
const plainValues = (kind) => zod_1.z.object({ kind: zod_1.z.literal(kind) });
const withReadings = (kind) => zod_1.z.object({ kind: zod_1.z.literal(kind), readings: zod_1.z.array(exports.entryReading) });
/**
 * One dose of one product, as it was actually given.
 *
 * Absolute, not per litre: the grid says `2 ml/l` and this says the 8 ml that
 * went into the can. The scheme a grow carries can be edited afterwards and a
 * grow can be fed without a scheme at all, so a line that had to be read back
 * through a grid would change meaning or lose it entirely.
 */
exports.entryDose = (0, common_js_1.named)('EntryDose', zod_1.z.object({
    productKey: zod_1.z.string(),
    name: zod_1.z.string(),
    amount: zod_1.z.number(),
    unit: zod_1.z.string().describe("The unit of `amount`, such as `ml`: the scheme's own `ml/l` with the per-litre taken off."),
}));
/** Measurements of the grow's own definitions, whatever the entry is otherwise about. */
exports.measurementEntryValues = (0, common_js_1.named)('MeasurementEntryValues', withReadings('measurement'));
/** Watering: how much water, and whatever was measured while pouring it. */
exports.waterEntryValues = (0, common_js_1.named)('WaterEntryValues', zod_1.z.object({
    kind: zod_1.z.literal('water'),
    litres: zod_1.z.number().nullable(),
    readings: zod_1.z.array(exports.entryReading),
}));
/**
 * Feeding: the water, the doses that went into it, and the readings taken with
 * it. `schemeWeek` records which row of the grid the doses came from, so the
 * line can say "week 5 of the scheme" without reading the grid again.
 */
exports.feedEntryValues = (0, common_js_1.named)('FeedEntryValues', zod_1.z.object({
    kind: zod_1.z.literal('feed'),
    litres: zod_1.z.number().nullable(),
    schemeWeek: zod_1.z.number().int().nullable().describe('The row of the grid the doses were read from; null when the grow feeds without a scheme.'),
    doses: zod_1.z.array(exports.entryDose),
    readings: zod_1.z.array(exports.entryReading),
}));
/** The picture is in `mediaIds`, the words in `text`: neither needs a value of its own. */
exports.photoEntryValues = (0, common_js_1.named)('PhotoEntryValues', plainValues('photo'));
exports.noteEntryValues = (0, common_js_1.named)('NoteEntryValues', plainValues('note'));
exports.trainingEntryValues = (0, common_js_1.named)('TrainingEntryValues', plainValues('training'));
exports.visitEntryValues = (0, common_js_1.named)('VisitEntryValues', plainValues('visit'));
/** The device's `message-key:param` line is already parsed into `message`. */
exports.systemEntryValues = (0, common_js_1.named)('SystemEntryValues', plainValues('system'));
/** The alert document holds the numbers and the life of the alarm; the entry points at it by `alertId`. */
exports.alarmEntryValues = (0, common_js_1.named)('AlarmEntryValues', plainValues('alarm'));
/** Written by the one phase writer, so it repeats what the phase it appended says. */
exports.phaseEntryValues = (0, common_js_1.named)('PhaseEntryValues', zod_1.z.object({
    kind: zod_1.z.literal('phase'),
    phaseId: (0, common_js_1.id)(),
    stage: common_js_1.growthStage,
    preset: zod_1.z.string().nullable().describe('The climate preset applied with the stage, such as `late_flowering`.'),
}));
exports.moveEntryValues = (0, common_js_1.named)('MoveEntryValues', zod_1.z.object({
    kind: zod_1.z.literal('move'),
    placementId: (0, common_js_1.id)(),
    spaceId: (0, common_js_1.id)().nullable().describe('Where the plants moved to; null is "no fixed place".'),
    to: zod_1.z
        .string()
        .nullable()
        .optional()
        .describe('What the place moved to was called then; null for no fixed place. Absent on a line written before a move named its places, and on a read that hides the place.'),
    from: zod_1.z
        .string()
        .nullable()
        .optional()
        .describe('What the place the plants left was called then - a place that has since been removed still has its name here. Absent like `to`, and where the plants came from more than one place.'),
}));
/** Weights are the plant's; they are repeated here for the timeline and stripped from shared views with it. */
exports.harvestEntryValues = (0, common_js_1.named)('HarvestEntryValues', zod_1.z.object({
    kind: zod_1.z.literal('harvest'),
    wetWeightG: zod_1.z.number().nullable(),
    dryWeightG: zod_1.z.number().nullable(),
}));
exports.planEntryValues = (0, common_js_1.named)('PlanEntryValues', zod_1.z.object({
    kind: zod_1.z.literal('plan'),
    planId: (0, common_js_1.id)(),
    stepIndex: zod_1.z.number().int(),
    transition: common_js_1.planTransitionKind
        .nullable()
        .describe('The transition that caused the entry; null when the engine simply moved on to the next step.'),
}));
exports.entryValues = (0, common_js_1.named)('EntryValues', zod_1.z.discriminatedUnion('kind', [
    exports.waterEntryValues,
    exports.feedEntryValues,
    exports.measurementEntryValues,
    exports.photoEntryValues,
    exports.noteEntryValues,
    exports.trainingEntryValues,
    exports.visitEntryValues,
    exports.systemEntryValues,
    exports.alarmEntryValues,
    exports.phaseEntryValues,
    exports.moveEntryValues,
    exports.harvestEntryValues,
    exports.planEntryValues,
]));
/** A device's log line, parsed once on the way in. The keys are the webapp's `message-*` catalogue. */
exports.entryMessage = (0, common_js_1.named)('EntryMessage', zod_1.z.object({
    key: zod_1.z.string(),
    params: zod_1.z.array(zod_1.z.string()),
}));
/** The build a device line was written under. On a finished update it is the new build, and `previousId` the one before. */
exports.entryFirmware = (0, common_js_1.named)('EntryFirmware', zod_1.z.object({ id: (0, common_js_1.id)(), version: zod_1.z.string(), previousId: (0, common_js_1.id)().nullable() }));
/**
 * One timeline. A human's watering, a device's log line and an alarm are all
 * entries, told apart by `kind` and `source`.
 *
 * Every reference is null when the entry is not about one: an entry exists
 * without a grow, without a space and without a device. `plantIds` empty means
 * the entry is about whatever it is attached to rather than about single plants.
 */
exports.entry = (0, common_js_1.named)('Entry', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    kind: common_js_1.entryKind,
    occurredAt: (0, common_js_1.instant)().describe('When the thing happened, which is not when it was written down.'),
    source: common_js_1.entrySource,
    authorId: (0, common_js_1.id)()
        .nullable()
        .describe("Who made this happen, whatever wrote it down. Null for what a device, an alarm or the plan engine's own clock did, and set for a plan line somebody drove: a transition carries the person who asked for it."),
    editedBy: (0, common_js_1.id)()
        .nullable()
        .describe('Who changed the line last, where that is not its author; null once its author corrected it again. The handle is among the `people` the answer names.'),
    growId: (0, common_js_1.id)().nullable(),
    spaceId: (0, common_js_1.id)().nullable(),
    deviceId: (0, common_js_1.id)().nullable(),
    plantIds: zod_1.z.array((0, common_js_1.id)()),
    cameraId: (0, common_js_1.id)().nullable(),
    taskId: (0, common_js_1.id)().nullable().describe('The derived task this entry completes; task ids are deterministic, not stored.'),
    alertId: (0, common_js_1.id)().nullable(),
    severity: common_js_1.severity.nullable(),
    text: zod_1.z.string().nullable().describe('What a human wrote.'),
    message: exports.entryMessage.nullable(),
    values: exports.entryValues,
    firmware: exports.entryFirmware.nullable().describe('The build the device ran when it wrote the line; null on every other entry and on lines from before builds were recorded.'),
    mediaIds: zod_1.z.array((0, common_js_1.id)()),
    undoUntil: (0, common_js_1.instant)().nullable().describe('Until when the author may still take the entry back.'),
}));
exports.entryPage = (0, common_js_1.named)('EntryPage', (0, common_js_1.page)(exports.entry));
/**
 * The kinds a person writes. Every other kind on the timeline belongs to the
 * route or the engine it is about - a phase to `POST /grows/{id}/phases`, a move
 * to a placement, a harvest to a harvest, an alarm to the alarm engine - so
 * writing one through the diary would be a second way to state the same fact.
 */
exports.humanEntryKind = (0, common_js_1.named)('HumanEntryKind', common_js_1.entryKind.extract(['water', 'feed', 'photo', 'note', 'measurement', 'training', 'visit']));
/** Water as a line is written: some, and no more than a tent is given at once (`MAX_LITRES`). */
const litresGiven = zod_1.z.number().positive().max(feeding_js_1.MAX_LITRES).nullable();
/**
 * What `POST /entries` takes for `values`: the same shapes with the parts the
 * server can work out left optional.
 *
 * "Log as planned" is a feed that names its water and nothing else - the doses
 * and the week they came from are resolved from the grow's grid at the moment
 * the feed happened, and stored resolved. A feed that names its own doses is
 * stored as given, because what went into the can is the fact.
 */
exports.entryValuesDraft = (0, common_js_1.named)('EntryValuesDraft', zod_1.z.discriminatedUnion('kind', [
    exports.waterEntryValues.extend({ litres: litresGiven }).partial({ litres: true, readings: true }),
    exports.feedEntryValues.extend({ litres: litresGiven }).partial({ litres: true, schemeWeek: true, doses: true, readings: true }),
    exports.measurementEntryValues.partial({ readings: true }),
    exports.photoEntryValues,
    exports.noteEntryValues,
    exports.trainingEntryValues,
    exports.visitEntryValues,
]));
/**
 * `POST /entries`. What the entry is about is the client's; who wrote it, when
 * it was written down, what raised it and how long it may still be taken back
 * are the server's, so none of those is asked for.
 *
 * Both `kind` and `values.kind` are given and have to agree. `values` narrows on
 * its own wherever it travels, and the server checks the pair against each other
 * rather than believing one of them.
 *
 * `sendId` is the sender's own name for this one line, made once and repeated
 * when the line is sent again because no answer came: the line already written
 * under it is the answer then. Two lines that say the same are two, by two
 * ids, and a line without one is always written.
 */
exports.entryCreate = (0, common_js_1.named)('EntryCreate', exports.entry
    .pick({
    occurredAt: true,
    growId: true,
    spaceId: true,
    deviceId: true,
    plantIds: true,
    cameraId: true,
    taskId: true,
    text: true,
    mediaIds: true,
})
    .partial()
    .extend({
    kind: exports.humanEntryKind,
    values: exports.entryValuesDraft,
    sendId: zod_1.z
        .string()
        .min(16)
        .max(64)
        .optional()
        .describe('An id the sender makes once per line and repeats when it sends the line again: a line already written under it is answered, not written twice.'),
}));
/**
 * `PATCH /entries/{id}`: the same fields, each only if it changes. An entry's
 * `kind` is what the entry is and is not patched - correcting a reading is
 * `values`, whose own `kind` still has to be the entry's. A harvest's line takes
 * its weights corrected here too - the dry weight comes days later -, and the
 * plants it names take their shares of them; no harvest is written this way.
 */
exports.entryUpdate = (0, common_js_1.named)('EntryUpdate', exports.entryCreate
    .omit({ kind: true, sendId: true })
    .partial()
    .extend({ values: zod_1.z.union([exports.entryValuesDraft, exports.harvestEntryValues]).optional() }));
// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------
/**
 * How a camera's pictures are turned before they are stored: mirrored first,
 * then rotated clockwise. A camera mounted on its side, upside down or looking
 * through a mirror is set right once, here, rather than on every screen.
 *
 * It applies to the pictures taken after it is set. Each still keeps the
 * orientation it was stored with, so a setting that turned out wrong can be
 * taken back off the pictures it was applied to.
 */
exports.cameraOrientation = (0, common_js_1.named)('CameraOrientation', zod_1.z.object({
    rotation: zod_1.z.union([zod_1.z.literal(0), zod_1.z.literal(90), zod_1.z.literal(180), zod_1.z.literal(270)]).describe('Degrees clockwise, after the flips.'),
    flipHorizontal: zod_1.z.boolean().describe('Mirrored left to right.'),
    flipVertical: zod_1.z.boolean().describe('Mirrored top to bottom.'),
}));
/**
 * What a timelapse covers. `day`, `week` and `month` are the rolling films the
 * builder keeps by itself; `phase`, `grow` and `custom` are the composer's
 * ranges, and each of them names both of its ends, because only the client
 * knows where a phase or a grow began.
 */
exports.mediaWindow = (0, common_js_1.named)('MediaWindow', zod_1.z.enum(['day', 'week', 'month', 'phase', 'grow', 'custom']));
/** A render's resolution. `hd` and whole-grow renders need entitlement; a free render carries a watermark. */
exports.mediaQuality = (0, common_js_1.named)('MediaQuality', zod_1.z.enum(['sd', 'hd']));
/**
 * The shape a film is rendered to: landscape, the portrait one a reel is, or
 * square. Named by their ratios rather than by a platform, which outlives the
 * platform.
 */
exports.mediaAspect = (0, common_js_1.named)('MediaAspect', zod_1.z.enum(['16_9', '9_16', '1_1']));
/**
 * What is drawn over the frames. Each is off unless it is asked for, and each
 * needs something to draw from - a grow for its day counter, a controller for
 * its climate, entries for its captions - so one that has nothing simply draws
 * nothing rather than refusing the render.
 */
exports.mediaOverlays = (0, common_js_1.named)('MediaOverlays', zod_1.z.object({
    dayCounter: zod_1.z.boolean(),
    climate: zod_1.z.boolean().describe("The temperature and humidity of the span, with a cursor on the frame's own instant."),
    entries: zod_1.z.boolean().describe('The diary lines of the span, each as a caption on the frames around it.'),
}));
/** Only `queued` is a fact of the model; the rest is how far the hourly builder has got. */
exports.mediaRenderStatus = (0, common_js_1.named)('MediaRenderStatus', zod_1.z.enum(['queued', 'rendering', 'ready', 'failed']));
/**
 * A render job. What the picture is of - the camera, the range, the window, the
 * quality - is the media row's own, so this adds only what the composer needs
 * and how the job is going.
 */
exports.mediaRender = (0, common_js_1.named)('MediaRender', zod_1.z.object({
    status: exports.mediaRenderStatus,
    framesPerSecond: zod_1.z.number().int(),
    watermark: zod_1.z.boolean(),
    aspect: exports.mediaAspect,
    overlays: exports.mediaOverlays,
    includeLightsOff: zod_1.z.boolean().describe('Whether the frames taken while the light was off are in the film.'),
    secondCameraId: (0, common_js_1.id)().nullable().describe('The camera shown beside the first one; null for a film of one camera.'),
    startedAt: (0, common_js_1.instant)().nullable(),
    endedAt: (0, common_js_1.instant)().nullable(),
    error: zod_1.z.string().nullable(),
}));
/** What an export is of: one grow, or everything the account has. */
exports.exportScope = (0, common_js_1.named)('ExportScope', zod_1.z.enum(['grow', 'account']));
/**
 * How far an export has got, on the media row that is the export.
 *
 * It carries the same four states a render does, because a zip is built by the
 * same kind of worker and watched in the same way. What it is an export of is
 * here rather than in the row's own `growId`, which stays null deliberately: an
 * export is the account's private copy of everything it can see, so it must not
 * hang off a grow that a link or a public address makes readable to somebody
 * else.
 */
exports.mediaExportJob = (0, common_js_1.named)('MediaExportJob', zod_1.z.object({
    status: exports.mediaRenderStatus,
    scope: exports.exportScope,
    growId: (0, common_js_1.id)().nullable().describe('The grow this is an export of; null for an export of the whole account.'),
    startedAt: (0, common_js_1.instant)().nullable(),
    endedAt: (0, common_js_1.instant)().nullable(),
    error: zod_1.z.string().nullable(),
}));
/**
 * A picture or a film. The bytes stay in the GridFS bucket, whose file id is
 * this resource's id, and are served by `GET /media/{id}/content`.
 *
 * A picture belongs to a camera, a grow or a space, never to a device.
 */
exports.media = (0, common_js_1.named)('Media', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    kind: common_js_1.mediaKind,
    mime: zod_1.z.string(),
    bytes: zod_1.z.number().int().describe('Size of the stored file.'),
    cameraId: (0, common_js_1.id)().nullable(),
    growId: (0, common_js_1.id)().nullable(),
    spaceId: (0, common_js_1.id)()
        .nullable()
        .describe("Null for what a camera delivered, and null to a reader outside the tent: which corner of somebody's flat a picture was taken in is not part of what a link shows."),
    uploadedBy: (0, common_js_1.id)()
        .nullable()
        .describe('Null for what a camera delivered or the composer rendered, and null to a reader outside the tent: a shared diary says what happened rather than who by.'),
    capturedAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)().nullable().describe('The end of the span a film covers; null for a single picture.'),
    window: exports.mediaWindow.nullable(),
    quality: exports.mediaQuality.nullable(),
    lengthSeconds: zod_1.z.number().int().nullable(),
    orientation: exports.cameraOrientation
        .nullable()
        .describe("How a camera's still was turned before it was stored, which is what it takes to turn it back. Null on everything else and on the stills from before a camera could be turned, which are as the camera delivered them."),
    render: exports.mediaRender.nullable(),
    picturesGone: zod_1.z
        .boolean()
        .optional()
        .describe('True on a film of a phase, a grow or a chosen range some of whose pictures retention has deleted since, or may have before that was recorded: made again it might lack them, so it is kept as it is.'),
    partOfWeek: zod_1.z
        .boolean()
        .optional()
        .describe("True on a `week` film that shows only the part of the week a grow stood there, because it began, ended or moved in it. The week's own film stands beside it."),
    keptOfPhase: zod_1.z
        .boolean()
        .optional()
        .describe('True on a `phase` film the server makes by itself, of a phase as far as the grow stood in one place, and makes again while the phase goes on. One somebody asked for stands beside it.'),
    keptOfGrow: zod_1.z
        .boolean()
        .optional()
        .describe('The same on a `grow` film: one the server makes by itself of a whole grow, as far as it stood in one place. Of a camera with Premium.'),
    exportJob: exports.mediaExportJob.nullable().describe('Set on an `export` row and on nothing else; it is what the export is polled by.'),
}));
/**
 * What `/grows/{id}/export` and `/me/export` answer. A zip of a diary, its CSVs
 * and its pictures does not finish inside a request, so a `POST` queues it, a
 * `GET` says how far it is, and a `DELETE` gives it up. The finished file's
 * bytes come from `GET /media/{id}/content` like any other file's.
 */
exports.exportState = (0, common_js_1.named)('ExportState', zod_1.z.object({
    media: exports.media
        .nullable()
        .describe('The export last asked for: queued, being built, finished or failed. Asking for a new one deletes it. Null where there is none.'),
}));
/**
 * `GET /cameras/{id}/frames` and `GET /cameras/{id}/timelapses` answer this, each
 * filtered to its kind: a frame is a `still` of that camera and a timelapse a
 * film built from them, and both are media rows like any other.
 */
exports.mediaPage = (0, common_js_1.named)('MediaPage', (0, common_js_1.page)(exports.media));
/**
 * Stills come from the camera pipeline and timelapses from the composer, so the
 * only kinds anybody uploads are a picture for the diary and an avatar.
 */
exports.uploadMediaKind = (0, common_js_1.named)('UploadMediaKind', common_js_1.mediaKind.extract(['photo', 'avatar']));
/**
 * `POST /media`, beside the bytes in the multipart body. The mime type, the size
 * and who uploaded it are read off the upload and the session rather than asked
 * for. A photo usually reaches its grow through the entry that carries it;
 * `growId` and `spaceId` are for the picture that is uploaded on its own.
 * `rotate` turns it clockwise on top of the way its EXIF says it was taken, for
 * the phone that wrote no orientation or the wrong one; it is a multipart field,
 * so a string.
 */
exports.mediaUpload = (0, common_js_1.named)('MediaUpload', exports.media
    .pick({ growId: true, spaceId: true, capturedAt: true })
    .partial()
    .extend({ kind: exports.uploadMediaKind, rotate: zod_1.z.enum(['0', '90', '180', '270']).optional() }));
// ---------------------------------------------------------------------------
// Cameras
// ---------------------------------------------------------------------------
/**
 * How ffmpeg pulls an RTSP stream, as its `-rtsp_transport` names it: `tcp`
 * (what null means too), `udp`, and RTSP tunnelled through HTTP or HTTPS for a
 * camera that only answers that way. Null on a Terp Cam, which is not RTSP at
 * all. `udp` never passes through a device's tunnel, which carries TCP alone.
 */
exports.cameraTransport = (0, common_js_1.named)('CameraTransport', zod_1.z.enum(['tcp', 'udp', 'http', 'https']));
/** A hint for the URL template a stream was built from, never how it is read. */
exports.cameraModel = (0, common_js_1.named)('CameraModel', zod_1.z.enum(['terp_cam', 'tapo_c200', 'reolink', 'hikvision', 'custom']));
/** `free` is what an install with `PREMIUM_ENFORCED` unset never sees, because nothing is gated then. */
exports.entitlementTier = (0, common_js_1.named)('EntitlementTier', zod_1.z.enum(['free', 'premium']));
/**
 * Twelve months per camera, never renewed by this server: the admin route is the
 * only writer. `tier` is derived from `validUntil` and the install's
 * enforcement, and `renewalVisible` says whether the screen offers to extend,
 * so neither the client nor this server needs a billing system to draw it.
 */
exports.cameraEntitlement = (0, common_js_1.named)('CameraEntitlement', zod_1.z.object({
    validUntil: (0, common_js_1.instant)().nullable(),
    grant: common_js_1.grantKind.nullable(),
    tier: exports.entitlementTier,
    renewalVisible: zod_1.z.boolean(),
}));
/**
 * `PUT /admin/cameras/{id}/entitlement`, which is the only writer of one:
 * nothing renews on its own in this server. `tier` and `renewalVisible` are read
 * from `validUntil` and the install's configuration every time a camera is
 * serialised, so they are answered and never written.
 */
exports.cameraEntitlementUpdate = (0, common_js_1.named)('CameraEntitlementUpdate', exports.cameraEntitlement.pick({ validUntil: true, grant: true }));
exports.cameraState = (0, common_js_1.named)('CameraState', zod_1.z.object({
    firstStillAt: (0, common_js_1.instant)()
        .nullable()
        .describe('The first still this camera row ever stored, set once and never moved: when a camera began to deliver on this account. Null before its first picture.'),
    lastStillAt: (0, common_js_1.instant)().nullable(),
    lastError: zod_1.z.string().nullable(),
    firmwareVersion: zod_1.z.string().nullable(),
}));
/**
 * A camera of its own, not a field on a device: a tent has the Terp Cam its
 * device pairs (a controller or a fridge module), RTSP cameras pulled through
 * the tunnel of a device standing there, and standalone Terp Cams the cloud
 * reaches itself.
 *
 * The stored document also has the camera's `secret`, and its `url` carries the
 * credentials the stream is opened with. **Neither is ever serialised**, to the
 * owner no more than to anybody else: `secret` has no field here at all, and
 * `url` is answered with its credentials stripped.
 */
exports.camera = (0, common_js_1.named)('Camera', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    ownerId: (0, common_js_1.id)().nullable().describe('Null on a shared or public read, which is not told whose account the camera is on.'),
    kind: common_js_1.cameraKind,
    deviceId: (0, common_js_1.id)()
        .nullable()
        .describe('The device that answers for this camera; null for one the cloud reaches itself, and on a shared or public read.'),
    spaceId: (0, common_js_1.id)().nullable(),
    name: zod_1.z.string(),
    looksAt: zod_1.z.string().nullable().describe('What it is pointed at, as a label beside the picture.'),
    plantIds: zod_1.z.array((0, common_js_1.id)()),
    did: zod_1.z.string().nullable().describe('A Terp Cam’s P2P device id.'),
    uid: zod_1.z.string().nullable(),
    ip: zod_1.z.string().nullable().describe('Last address on the local network, as the controller reported it.'),
    url: zod_1.z.string().nullable().describe('The stream URL with its credentials removed.'),
    transport: exports.cameraTransport.nullable(),
    tunnel: zod_1.z
        .boolean()
        .describe('Pull the stream through the tunnel of the device in `deviceId` rather than reaching it directly. A stream camera created with a device and without this field is pulled through it, unless it is read over UDP, which does not pass through a tunnel.'),
    model: exports.cameraModel.nullable(),
    stillIntervalSeconds: zod_1.z.number().int().describe('From one read to the next; written, 30 to 3600.'),
    orientation: exports.cameraOrientation,
    nightOff: zod_1.z.boolean(),
    maintenanceOff: zod_1.z.boolean(),
    phaseFilmNights: zod_1.z
        .boolean()
        .describe('Show the pictures taken in the dark in the films the server keeps of the phases and of the whole grow (`keptOfPhase`, `keptOfGrow`). Off unless it is turned on: they are then left out, except of a phase that was dark most of the time. Changed, those films are made again.'),
    logErrors: zod_1.z.boolean(),
    staleWarning: zod_1.z
        .boolean()
        .describe('Warn when this camera stops delivering pictures. On unless it is turned off, which is what makes it opt-out.'),
    entitlement: exports.cameraEntitlement.describe('On a shared or public read only the tier the pictures are served at: `validUntil` and `grant` are null and `renewalVisible` false.'),
    removedAt: (0, common_js_1.instant)().nullable().describe('A removed camera is a tombstone, so its pictures keep their link.'),
    state: exports.cameraState,
}));
exports.cameraPage = (0, common_js_1.named)('CameraPage', (0, common_js_1.page)(exports.camera));
/**
 * What every camera is given whatever kind it is: where it stands, what it is
 * called, what it is pointed at and how often it takes a picture. Deliberately
 * not registered - it is the base the three create bodies are built from, and no
 * route ever accepts or answers it on its own.
 */
const cameraSettings = exports.camera
    .pick({
    spaceId: true,
    name: true,
    looksAt: true,
    plantIds: true,
    stillIntervalSeconds: true,
    orientation: true,
    nightOff: true,
    maintenanceOff: true,
    phaseFilmNights: true,
    logErrors: true,
    staleWarning: true,
})
    .partial({
    spaceId: true,
    looksAt: true,
    plantIds: true,
    stillIntervalSeconds: true,
    orientation: true,
    nightOff: true,
    maintenanceOff: true,
    phaseFilmNights: true,
    logErrors: true,
    staleWarning: true,
});
/** How a stream is pulled, which is a question only an RTSP camera raises. */
const rtspStream = exports.camera.pick({ transport: true, tunnel: true, model: true }).partial();
/*
 * `POST /cameras` takes one of three bodies, discriminated by `kind`, because
 * what says which camera is meant differs per kind: the controller that pairs
 * it, the P2P id printed on it, or the address its stream is at.
 */
/**
 * The Terp Cam a controller pairs. The controller reports the pairing over MQTT
 * and the protocol module upserts the row from it, so this body adopts that one
 * camera by naming its controller instead of describing the hardware.
 */
exports.controllerCameraCreate = (0, common_js_1.named)('ControllerCameraCreate', cameraSettings.extend({
    kind: zod_1.z.literal('terpcam_controller'),
    deviceId: (0, common_js_1.id)(),
}));
/**
 * A Terp Cam the cloud reaches itself, addressed by the P2P id printed on it.
 * The kind is part of the model, but the cloud reaches a Terp Cam only through
 * the device it is paired at, so `POST /cameras` refuses this body with
 * `not_yet` and the app does not offer it.
 */
exports.standaloneCameraCreate = (0, common_js_1.named)('StandaloneCameraCreate', cameraSettings.extend({
    kind: zod_1.z.literal('terpcam_standalone'),
    did: zod_1.z.string(),
}));
/**
 * Any other camera, by the address of its stream: `rtsp://` or `rtsps://` with a
 * host, anything else is refused (422 `not_a_stream_address`). Whether the
 * address answers is found out by the first capture, not here.
 *
 * `url` carries the credentials the stream is opened with, which is why it is
 * spelled out rather than picked off `Camera`: the resource answers the same URL
 * with them stripped, so the two fields do not mean the same thing.
 *
 * The login can also come on its own, in `username` and `password`, which the
 * server writes into the URL. That is how a login whose password holds an `@`
 * or a `:` arrives intact, and how a camera's address is changed without
 * knowing the login it is opened with: a `url` with no login of its own keeps
 * the one stored, and only a `username` or `password` that is sent replaces its
 * half of it (an empty one takes that half away). Neither is ever answered.
 */
exports.rtspCameraCreate = (0, common_js_1.named)('RtspCameraCreate', cameraSettings.extend(rtspStream.shape).extend({
    kind: zod_1.z.literal('rtsp'),
    deviceId: (0, common_js_1.id)()
        .nullable()
        .optional()
        .describe('The device whose tunnel the stream is pulled through; absent or null is one the cloud reaches itself.'),
    url: zod_1.z.string().describe('The stream URL. A login written into it is used; one that carries none keeps the login stored.'),
    username: zod_1.z.string().optional().describe('The login name the stream is opened with, written into the URL; empty takes it away.'),
    password: zod_1.z.string().optional().describe('The password the stream is opened with, written into the URL; empty takes it away.'),
}));
exports.cameraCreate = (0, common_js_1.named)('CameraCreate', zod_1.z.discriminatedUnion('kind', [exports.controllerCameraCreate, exports.standaloneCameraCreate, exports.rtspCameraCreate]));
/**
 * `PATCH /cameras/{id}`: everything a camera is given at creation except what
 * says which camera it is. Its kind and its P2P id are what it is; a camera
 * that is not RTSP simply never carries the stream fields.
 *
 * The device is here because for a stream it is not part of what the camera is
 * but of how it is reached: an RTSP camera moved to another tent is pulled
 * through whatever device stands there, or through none. A Terp Cam's device
 * is the one that paired it and is refused on this route.
 */
exports.cameraUpdate = (0, common_js_1.named)('CameraUpdate', exports.rtspCameraCreate.omit({ kind: true }).partial());
/** One picture of a camera, where the camera is already known: a row of the day's strip, the picture a test took. */
exports.cameraStill = (0, common_js_1.named)('CameraStill', zod_1.z.object({ mediaId: (0, common_js_1.id)(), capturedAt: (0, common_js_1.instant)() }));
/**
 * A plant by what it is called, so a line of a diary about some plants of a
 * grow can name them ("B2") where the reader is not given the grow's plants
 * otherwise - a page anybody may open, a link. A list of names is the count
 * stated the long way round, so it is empty wherever the count is hidden
 * (`hideCounts`), as a line's `plantIds` are.
 */
exports.plantLabel = (0, common_js_1.named)('PlantLabel', zod_1.z.object({ id: (0, common_js_1.id)(), growId: (0, common_js_1.id)(), label: zod_1.z.string() }));
exports.testCaptureState = (0, common_js_1.named)('TestCaptureState', zod_1.z.enum(['running', 'done', 'failed']));
/** What kind of failure a read of a camera was, from the words it left behind (`capture.ts`). */
exports.captureFailure = (0, common_js_1.named)('CaptureFailure', zod_1.z.enum(capture_js_1.CAPTURE_FAILURES));
/**
 * One picture, taken now, so that whoever is setting a camera up learns whether
 * it answers at all. `POST /cameras/{id}/test-captures` starts it and answers at
 * once; `GET /cameras/{id}/test-captures/{captureId}` is asked until it is no
 * longer `running`. A read can take minutes where a Terp Cam's relay is slow to
 * open, and a request held open that long is one every proxy on the way has to
 * be told to allow.
 *
 * It is the poller's own read - one that is already under way for the camera
 * is joined rather than run twice - so it ends within `CAPTURE_BUDGET_SECONDS`
 * like every other, and the picture is stored like any other still.
 *
 * A camera that could not be read is a `failed` capture rather than an error,
 * because a wrong address is an ordinary outcome of this button and the reason
 * the camera gave is what the person needs to see.
 */
exports.testCapture = (0, common_js_1.named)('TestCapture', zod_1.z.object({
    id: (0, common_js_1.id)(),
    cameraId: (0, common_js_1.id)(),
    state: exports.testCaptureState,
    startedAt: (0, common_js_1.instant)(),
    finishedAt: (0, common_js_1.instant)().nullable(),
    still: exports.cameraStill.nullable().describe('The picture it took, once `done`.'),
    reason: exports.captureFailure.nullable().describe('What kind of failure it was, once `failed`.'),
    error: zod_1.z
        .string()
        .nullable()
        .describe("Once `failed`, what the camera - or the process that reached for it - said, in the server's words; it can name the address the camera is reached at."),
}));
/**
 * `POST /cameras/test-captures`: a stream's address tried before any camera is
 * made of it - the place the camera would hang in and how its stream would be
 * pulled, said as `RtspCameraCreate` says them, and judged as that body is:
 * managing the place, an address that is a stream's, a device to tunnel
 * through. A test makes no camera, stores no picture and writes nothing.
 */
exports.streamTestCreate = (0, common_js_1.named)('StreamTestCreate', exports.rtspCameraCreate.pick({ username: true, password: true, deviceId: true, tunnel: true, transport: true }).extend({
    spaceId: (0, common_js_1.id)().describe('The place the camera would hang in, which whoever tests it has to manage.'),
    url: zod_1.z.string().describe('The stream URL. A login written into it is used; `username` and `password` replace its halves.'),
}));
/** The picture a test of an address took, handed over whole because it is stored nowhere. */
exports.streamTestPicture = (0, common_js_1.named)('StreamTestPicture', zod_1.z.object({
    capturedAt: (0, common_js_1.instant)(),
    jpeg: zod_1.z.string().describe('The picture as a JPEG, base64, at most 720 pixels wide.'),
}));
/**
 * How a test of an address goes, asked through `GET /cameras/test-captures/{captureId}`
 * until it is no longer `running`. It is the read a camera's test capture is -
 * through the device's tunnel where the stream is pulled through one, within
 * `CAPTURE_BUDGET_SECONDS` - and a failed one is an answer, not an error, as
 * there. Only the account that started it may ask after it, for a few minutes.
 */
exports.streamTestCapture = (0, common_js_1.named)('StreamTestCapture', exports.testCapture.omit({ cameraId: true, still: true }).extend({
    picture: exports.streamTestPicture.nullable().describe('The picture it took, once `done`.'),
}));
/**
 * `POST /cameras/{id}/timelapses`, which is the composer. `window` says which
 * span is meant: `day`, `week` and `month` are the calendar day, the Monday-to-
 * Monday week and the calendar month holding `startsAt`, in the zone of the
 * account that owns the camera, and `phase`, `grow` and `custom` each read both ends, because where a phase
 * or a grow began is the client's to say and not a span this server can guess.
 *
 * Everything below `quality` is what the board offers and is optional, so the
 * four one-tap buttons on the camera page send a window and nothing else.
 */
exports.timelapseCreate = (0, common_js_1.named)('TimelapseCreate', zod_1.z.object({
    window: exports.mediaWindow,
    startsAt: (0, common_js_1.instant)()
        .optional()
        .describe("For `day`, `week` and `month`, any instant inside the period meant, which is cut on the camera owner's calendar; defaults to the most recent complete one."),
    endsAt: (0, common_js_1.instant)().optional().describe('Read by `phase`, `grow` and `custom`, each of which needs both ends.'),
    quality: exports.mediaQuality.optional().describe('`hd` needs entitlement and is refused without it rather than quietly made `sd`.'),
    framesPerSecond: zod_1.z.number().int().positive().max(60).optional(),
    secondCameraId: (0, common_js_1.id)().optional().describe('A second camera of the same tent, shown beside the first one.'),
    overlays: exports.mediaOverlays.partial().optional(),
    includeLightsOff: zod_1.z.boolean().optional().describe('Defaults to leaving the frames taken in the dark out.'),
    aspect: exports.mediaAspect.optional(),
}));
/**
 * What that request is answered with. A render does not finish inside the
 * request, so the media row comes back with `render.status: queued` and is
 * polled through `GET /media/{id}`.
 *
 * A camera keeps one film per span, so asking twice for the same span answers
 * the render that already exists rather than making a second one, unless there
 * are newer pictures in it or the render failed: `queued` is what says which of
 * the two happened, and with it the 202 from the 200.
 */
exports.timelapseAccepted = (0, common_js_1.named)('TimelapseAccepted', zod_1.z.object({
    media: exports.media,
    queued: zod_1.z.boolean(),
}));
/** How many stills one deletion may name one by one; a span names any number. */
exports.MAX_PICKED_STILLS = 2000;
/**
 * `POST /cameras/{id}/still-deletions` and its `/preview`: the stills of one
 * camera that are to go - picked one by one (`ids`), or a span with both ends
 * inside it and the ones to leave (`except`). A still a diary line names or a
 * grow shows as its cover is never deleted here: it stays, and is said so.
 */
exports.stillDeletion = (0, common_js_1.named)('StillDeletion', zod_1.z.object({
    ids: zod_1.z.array((0, common_js_1.id)()).max(exports.MAX_PICKED_STILLS).optional().describe('The stills picked one by one. Either these or `startsAt` and `endsAt`.'),
    startsAt: (0, common_js_1.instant)().optional(),
    endsAt: (0, common_js_1.instant)().optional().describe('Inclusive, as `startsAt` is.'),
    except: zod_1.z.array((0, common_js_1.id)()).max(exports.MAX_PICKED_STILLS).optional().describe('Stills of the span that stay.'),
}));
/** A film that holds a still of the selection: it is deleted, and made again from the stills left where `remade`. */
exports.stillDeletionFilm = (0, common_js_1.named)('StillDeletionFilm', zod_1.z.object({
    id: (0, common_js_1.id)(),
    cameraId: (0, common_js_1.id)(),
    window: exports.mediaWindow,
    startsAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)().nullable(),
    remade: zod_1.z.boolean().describe('False where too few stills are left for a film.'),
}));
/** One hour of the selection, in the zone of the account that owns the camera. */
exports.stillDeletionHour = (0, common_js_1.named)('StillDeletionHour', zod_1.z.object({
    startsAt: (0, common_js_1.instant)(),
    stills: zod_1.z.number().int().nonnegative(),
    newestId: (0, common_js_1.id)(),
}));
/** What a deletion does - asked through `/preview` - or did. */
exports.stillDeletionImpact = (0, common_js_1.named)('StillDeletionImpact', zod_1.z.object({
    stills: zod_1.z.number().int().nonnegative().describe('How many stills go, or went.'),
    kept: zod_1.z.array((0, common_js_1.id)()).describe('Stills of the selection a diary line or a grow cover holds: they stay.'),
    hours: zod_1.z.array(exports.stillDeletionHour).describe('The selection hour by hour, newest first, the kept stills counted in.'),
    films: zod_1.z.array(exports.stillDeletionFilm),
}));
// ---------------------------------------------------------------------------
// Feeding schemes
// ---------------------------------------------------------------------------
/** Which shipped asset a scheme was made from, and at which version of it. */
exports.schemeOrigin = (0, common_js_1.named)('SchemeOrigin', zod_1.z.object({
    assetId: zod_1.z.string().nullable(),
    version: zod_1.z.string().nullable(),
}));
/**
 * A person's own feeding scheme. The grid is the same table a grow carries, so
 * that editing a scheme here and reading it back off a grow speak one language;
 * a grow keeps its own copy, which is what leaves its history alone when this
 * one is edited later.
 */
exports.scheme = (0, common_js_1.named)('Scheme', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    ownerId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    origin: exports.schemeOrigin,
    grid: zod_1.z.array(common_js_1.schemeWeek),
}));
exports.schemePage = (0, common_js_1.named)('SchemePage', (0, common_js_1.page)(exports.scheme));
/**
 * `POST /schemes`. `origin` is left out by somebody writing a scheme of their
 * own and filled in by a client that started from a shipped asset, which is the
 * only way the server learns of one: it never reads an asset itself.
 */
exports.schemeCreate = (0, common_js_1.named)('SchemeCreate', exports.scheme.pick({ name: true, origin: true, grid: true }).partial({ origin: true }));
/** `PATCH /schemes/{id}`: the same fields, each only if it changes. */
exports.schemeUpdate = (0, common_js_1.named)('SchemeUpdate', exports.schemeCreate.partial());
// ---------------------------------------------------------------------------
// Chart views
// ---------------------------------------------------------------------------
/**
 * A span. Either end may be open, which is what `null` says; a share link's
 * range and a saved chart view both use it.
 */
exports.timeRange = (0, common_js_1.named)('TimeRange', zod_1.z.object({
    startsAt: (0, common_js_1.instant)().nullable(),
    endsAt: (0, common_js_1.instant)().nullable(),
}));
/**
 * How far back a saved view looks. Four shapes rather than a pair of nullable
 * fields, because the chips above the charts are four separate choices and only
 * two of them carry a number at all: a fixed span and a rolling one written as
 * two fields that must never both be filled is an invariant nothing holds a
 * client to, while "this phase" and "the whole grow" have no dates of their own
 * and are read off the grow at the moment the chart is drawn - which is the
 * point of saving them, since a view saved in week three is still about week
 * nine when it is opened again.
 */
exports.chartViewSpan = (0, common_js_1.named)('ChartViewSpan', zod_1.z.discriminatedUnion('kind', [
    zod_1.z.object({ kind: zod_1.z.literal('last'), forSeconds: zod_1.z.number().int().positive() }),
    zod_1.z.object({ kind: zod_1.z.literal('fixed'), range: exports.timeRange }),
    zod_1.z.object({ kind: zod_1.z.literal('phase') }),
    zod_1.z.object({ kind: zod_1.z.literal('grow') }),
]));
/** How the panels are drawn: one per series, or all on shared axes. */
exports.chartViewLayout = (0, common_js_1.named)('ChartViewLayout', zod_1.z.enum(['stacked', 'overlay']));
/** The half of the day VPD is drawn for. */
exports.chartViewVpdHalf = (0, common_js_1.named)('ChartViewVpdHalf', zod_1.z.enum(['all', 'day', 'night']));
/**
 * What a saved chart draws, structured rather than the query string the old app
 * saved.
 *
 * Climate and outputs come out of the device's store and `measurements` out of
 * the diary, but a view names all three the same way: what somebody picked off
 * the chip bar is one list of series to them, and which store answers each is
 * the reader's business rather than the saved view's.
 */
exports.chartViewDefinition = (0, common_js_1.named)('ChartViewDefinition', zod_1.z.object({
    deviceIds: zod_1.z.array((0, common_js_1.id)()),
    growId: (0, common_js_1.id)().nullable(),
    metrics: zod_1.z.array(common_js_1.metric),
    outputs: zod_1.z.array(common_js_1.outputMetric),
    measurements: zod_1.z.array(zod_1.z.string()).describe("Keys of the grow's own measurement definitions. A key the grow no longer defines draws nothing."),
    span: exports.chartViewSpan,
    layout: exports.chartViewLayout,
    intervalSeconds: zod_1.z.number().int().describe('Width of one bucket, which is what decides how many points come back.'),
    diary: zod_1.z.boolean().optional().describe("Whether the window's diary lines stand beside the curves. Absent in a request means they do; an answer always says it."),
    machine: zod_1.z.boolean().optional().describe("Whether the devices' own lines do, answered and left out as `diary` is."),
    vpdHalf: exports.chartViewVpdHalf.optional().describe('Absent means day and night.'),
    compare: common_js_1.growOrSpaceRef.nullable().optional().describe('An earlier grow or another place laid over the curves. Absent means none.'),
}));
exports.chartView = (0, common_js_1.named)('ChartView', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    ownerId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    definition: exports.chartViewDefinition,
}));
exports.chartViewPage = (0, common_js_1.named)('ChartViewPage', (0, common_js_1.page)(exports.chartView));
/** `POST /chart-views`. A view is its name and what it draws; nothing else is stored. */
exports.chartViewCreate = (0, common_js_1.named)('ChartViewCreate', exports.chartView.pick({ name: true, definition: true }));
/** `PATCH /chart-views/{id}`: the same two, each only if it changes. */
exports.chartViewUpdate = (0, common_js_1.named)('ChartViewUpdate', exports.chartViewCreate.partial());
// ---------------------------------------------------------------------------
// Share links
// ---------------------------------------------------------------------------
exports.shareLinkState = (0, common_js_1.named)('ShareLinkState', zod_1.z.object({
    openCount: zod_1.z.number().int(),
    lastOpenedAt: (0, common_js_1.instant)().nullable(),
}));
/**
 * `token` is the secret the link is opened with and is separate from `id`, so
 * that a link can be listed, patched and revoked by an id that is not a secret.
 * It is on the wire for whoever may manage the link, because sharing the link is
 * the point of it; what is read *through* the link never carries it.
 *
 * Every read through a link is clamped to `range`.
 */
exports.shareLink = (0, common_js_1.named)('ShareLink', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    token: zod_1.z.string(),
    kind: common_js_1.shareKind,
    subject: common_js_1.growOrSpaceRef,
    range: exports.timeRange,
    includeCameras: zod_1.z.boolean().describe('Camera pictures are only ever visible through a link that includes them.'),
    createdBy: (0, common_js_1.id)(),
    expiresAt: (0, common_js_1.instant)().nullable(),
    revokedAt: (0, common_js_1.instant)().nullable(),
    state: exports.shareLinkState,
}));
exports.shareLinkPage = (0, common_js_1.named)('ShareLinkPage', (0, common_js_1.page)(exports.shareLink));
/**
 * `POST /share-links`. The token, the counters and who made the link are the
 * server's. A `range` with an open end is a link that keeps up with a grow as it
 * goes on, which is what sharing a running diary means.
 */
exports.shareLinkCreate = (0, common_js_1.named)('ShareLinkCreate', exports.shareLink
    .pick({ kind: true, subject: true, range: true, includeCameras: true, expiresAt: true })
    .partial({ range: true, includeCameras: true, expiresAt: true }));
/**
 * `PATCH /share-links/{id}`: what may still be changed once a link is out of the
 * house. Not `kind` and not `subject`: the address is in somebody else's hands,
 * and repointing it would show them something they were never sent. The range,
 * the cameras and the expiry can each be changed, wider as well as narrower;
 * ending the link altogether is `PUT /share-links/{id}/revocation`, and only a
 * link that has stopped may then be deleted.
 */
exports.shareLinkUpdate = (0, common_js_1.named)('ShareLinkUpdate', exports.shareLinkCreate.omit({ kind: true, subject: true }).partial());
// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------
/**
 * One migration that has run. The record is what makes a migration run once and
 * what an operator reads afterwards, so `stats` keeps whatever the migration
 * counted - rows moved, rows skipped - and is not typed here: every migration
 * counts something else.
 */
exports.migration = (0, common_js_1.named)('Migration', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    name: zod_1.z.string().describe('Unique; it is what says the migration has already run.'),
    appliedAt: (0, common_js_1.instant)(),
    durationMs: zod_1.z.number().int(),
    stats: zod_1.z.record(zod_1.z.string(), zod_1.z.number()),
}));
// ---------------------------------------------------------------------------
// Read models
//
// What a screen opens on, assembled by the server from several collections.
// They are answers, never stored, so they carry the few embedded shapes they
// draw rather than referring to resources a client would have to fetch one by
// one.
// ---------------------------------------------------------------------------
/**
 * A metric as a card draws it: the one `MetricValue` with the metric it belongs
 * to written into it, because a card carries a list of them while a device read
 * answers a map keyed by metric.
 */
exports.cardValue = (0, common_js_1.named)('CardValue', zod_1.z.object({ metric: common_js_1.metric, ...common_js_1.metricValue.shape }));
/**
 * What counts as on target while a device changes between day and night: a
 * reading anywhere from the lower half's band to the higher half's. Where one
 * of the halves holds no target for the metric - CO2 at night - it is not
 * judged at all until the transition is over.
 */
exports.cardTransition = (0, common_js_1.named)('CardTransition', zod_1.z.object({
    from: zod_1.z.enum(['day', 'night']),
    to: zod_1.z.enum(['day', 'night']),
    until: (0, common_js_1.instant)(),
    low: zod_1.z.number().nullable().describe('Null with `high`: not judged until `until`.'),
    high: zod_1.z.number().nullable(),
}));
/**
 * What the controller is aiming at right now, for the metrics it steers, and
 * how far a reading may stray from it and still count as on target. The band is
 * `TARGET_BAND` stated on the wire, so the figure beside a value and the
 * verdict's "in band" are judged by the same width and no client keeps a width
 * of its own.
 */
exports.cardSetpoint = (0, common_js_1.named)('CardSetpoint', zod_1.z.object({
    metric: common_js_1.metric,
    value: zod_1.z.number().nullable().describe('What is aimed at now: while a fridge glides between day and night, the figure it has glided to.'),
    band: zod_1.z.number().nullable().describe('Half the width of the band around the target; null for a metric that has none.'),
    transition: exports.cardTransition
        .nullable()
        .optional()
        .describe('Set while the device changes from one half to the other (`SetpointsTransition`); a reading is then judged by this instead of `value` ± `band`.'),
    fromTheNight: zod_1.z
        .boolean()
        .optional()
        .describe('CO2 only: true while the reading above the band is what the night left (`fromTheNight`), which is not judged too high.'),
}));
/**
 * The picture a space is shown by: its camera's newest, lamp on or off - a
 * place dark for weeks, a fridge drying, was otherwise shown by a picture from
 * before (Chris, 2026-11-30).
 */
exports.latestStill = (0, common_js_1.named)('LatestStill', zod_1.z.object({
    mediaId: (0, common_js_1.id)(),
    cameraId: (0, common_js_1.id)(),
    capturedAt: (0, common_js_1.instant)(),
    lightOff: zod_1.z.boolean().describe('Whether this picture was taken with the light off.'),
}));
/**
 * A day of one metric, the size of a stamp: what a card draws beside its figures
 * to say "steady" or "not". It rides on the card rather than being fetched per
 * card, so a club's home is one request however many places it has.
 */
exports.cardTrend = (0, common_js_1.named)('CardTrend', zod_1.z.object({
    metric: common_js_1.metric,
    stepSeconds: zod_1.z.number().int(),
    endsAt: (0, common_js_1.instant)(),
    points: zod_1.z.array(zod_1.z.number().nullable()).describe('One figure per window, oldest first; null where the window holds no sample.'),
}));
/** An alert as a card lists it; `GET /alerts` answers the alert itself. */
exports.openAlert = (0, common_js_1.named)('OpenAlert', zod_1.z.object({
    alertId: (0, common_js_1.id)(),
    kind: common_js_1.alertKind,
    severity: common_js_1.severity,
    startedAt: (0, common_js_1.instant)(),
    value: zod_1.z.number().nullable(),
    metric: common_js_1.metric
        .nullable()
        .describe('The reading the rule watches, so "78 % RH" can be said; null for an alert raised without a rule, or by a rule watching an output.'),
    name: zod_1.z
        .string()
        .nullable()
        .describe('What the rule that raised it is called, or was called when the episode opened where it has since been deleted: what tells two alarms on one place apart. Null for an alert raised without a rule.'),
}));
/** One group of a split, as a card counts it: `GrowSummary.groups` names the plants instead. */
exports.growCardStageGroup = (0, common_js_1.named)('GrowCardStageGroup', zod_1.z.object({
    stage: common_js_1.growthStage,
    plantCount: zod_1.z.number().int().nullable().describe('Null where the owner hides counts.'),
}));
const standingCount = zod_1.z
    .number()
    .int()
    .nullable()
    .describe('How many of its plants still stand - neither harvested nor ended -, so a running grow cut down to the last plant is told as such. Null where the owner hides counts.');
const allCut = zod_1.z.boolean().describe('Every plant is cut: a grow that runs on is in no stage any more. Said where counts are hidden too.');
const stageGroups = zod_1.z.array(exports.growCardStageGroup).describe('Each stage the plants still standing are in, with how many; every plant’s where none stands.');
/**
 * The grow as a card draws it: the day counter, the phase headline and the "auto"
 * tag, all computed from `phases[]` in the grow serialiser. `stageGroups` is
 * filled only when the plants are not all in the same phase, which is what a
 * split leaves behind. On the card of a place all of it is about the plants
 * standing in that place: the rest of a split grow stands somewhere else.
 */
exports.growCard = (0, common_js_1.named)('GrowCard', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    type: common_js_1.growType,
    dayNumber: zod_1.z.number().int().nullable(),
    phaseDay: zod_1.z.number().int().nullable().describe('How many days the grow has stood in its current phase.'),
    stageWeek: zod_1.z
        .number()
        .int()
        .nullable()
        .describe('Which week of its stage the grow is in, counted from the stage’s own start (days 1 to 7 are week 1) - the same figure the grow page’s own header states.'),
    stage: common_js_1.growthStage.nullable(),
    stagesReached: zod_1.z
        .array(common_js_1.growthStage)
        .describe('The stages the grow as a whole has been through, oldest first, the one it is in included: what a phase bar fills. A grow started in veg never germinated here, so germination is not among them; a phase scoped to some plants is a split and is not either.'),
    preset: zod_1.z.string().nullable(),
    isAuto: zod_1.z.boolean().describe('The phase was set by a preset or the plan rather than by a person.'),
    plantCount: zod_1.z.number().int().nullable().describe('On the card of a place the plants standing there. Null where the owner hides counts.'),
    standingCount,
    allCut,
    strains: zod_1.z.array(zod_1.z.string()).describe('Each strain once, in the order it was planted.'),
    coverMediaId: (0, common_js_1.id)().nullable(),
    stageGroups,
}));
/**
 * Another device took over the climate of a place - a controller replaced by
 * a new one. It is read from where the devices stood (`devices.placements`)
 * and stored nowhere, so a move taken back within its five minutes leaves
 * none.
 */
const deviceChange = zod_1.z.object({
    kind: zod_1.z.literal('device'),
    at: (0, common_js_1.instant)().describe('When the device was put there: from here on the curves and the figures of the place are its own.'),
    name: zod_1.z.string().nullable().describe('What the device is called, as `Device.name`.'),
    type: zod_1.z.string().describe('Its type, as `Device.type`, which is what an unnamed device is called by.'),
});
/** A device that came into a place from another one, and where its earlier readings are. */
const deviceArrival = (0, common_js_1.named)('DeviceArrival', zod_1.z.object({
    deviceId: (0, common_js_1.id)(),
    name: zod_1.z.string().nullable().describe('What the device is called, as `Device.name`.'),
    type: zod_1.z.string().describe('Its type, as `Device.type`, which is what an unnamed device is called by.'),
    at: (0, common_js_1.instant)().describe('When it was put here.'),
    from: zod_1.z
        .object({ spaceId: (0, common_js_1.id)(), name: zod_1.z.string() })
        .nullable()
        .describe('The place it stood in before, whose Verlauf holds what it measured there; null where the reader may not read that place.'),
}));
const timelineDevice = (0, common_js_1.named)('TimelineDevice', zod_1.z.object({
    deviceId: (0, common_js_1.id)(),
    name: zod_1.z
        .string()
        .nullable()
        .describe('What the device is called, as `Device.name`; where nobody holds it, the name the place’s owner let it go under. Null where somebody else holds it now, whose name it is not the place’s to read.'),
    type: zod_1.z.string().describe('Its type, as `Device.type`, which is what an unnamed device is called by.'),
}));
/**
 * Something that happened and is nobody's diary line: the lamp switching, a
 * stretch the climate spent outside what the devices were aiming at and a
 * change of the device that measures, which happened by themselves, and
 * maintenance and regulation switched off, which a person switched - on and
 * off are one event each. Lamp and
 * stretches are read from the measurements on every read of a day and stored
 * nowhere, so a day that has left the store's raw samples has none. A reader
 * from outside is answered none of them.
 */
exports.growDayEvent = (0, common_js_1.named)('GrowDayEvent', zod_1.z.discriminatedUnion('kind', [
    zod_1.z.object({
        kind: zod_1.z.literal('light'),
        at: (0, common_js_1.instant)(),
        on: zod_1.z.boolean(),
        still: zod_1.z
            .boolean()
            .describe('Whether the lamp is lit as this is read: it came on, nothing switched it off, the day is the one still running and its device still reports. False says only that it switched - of the time after, nothing.'),
    }),
    zod_1.z.object({
        kind: zod_1.z.literal('excursion'),
        at: (0, common_js_1.instant)().describe('When the reading left its band; the start of the day, or the moment its device was put there, where it was already outside.'),
        endedAt: (0, common_js_1.instant)().nullable().describe('Null for a run still going when the day, or the reading of it, ended.'),
        metric: common_js_1.metric,
        above: zod_1.z.boolean().describe('Which edge it left over: true is above the band.'),
        extremeValue: zod_1.z.number().nullable(),
    }),
    zod_1.z.object({
        kind: zod_1.z.literal('maintenance'),
        at: (0, common_js_1.instant)().describe('When somebody put the devices of the place into maintenance, or the start of the day where they already were.'),
        endedAt: (0, common_js_1.instant)().nullable().describe('Null while it is still on; the end of the day where it ran on past a day that is over.'),
    }),
    zod_1.z.object({
        kind: zod_1.z.literal('controlOff'),
        at: (0, common_js_1.instant)().describe('When a device of the place had its regulation switched off (its work mode to `off`), or the start of the day where it already was.'),
        endedAt: (0, common_js_1.instant)()
            .nullable()
            .describe('When it was switched on again; null while it is still off, and the end of the day where it ran on past a day that is over.'),
    }),
    deviceChange,
]));
/**
 * One space, with everything Start shows about it - or, where the
 * ids are null, one open grow that stands in no space at all. A grow is
 * first-class without a place, so "no fixed place" is a card rather than a
 * hole in the home, and the app opens it at the grow because there is no space
 * page to open.
 */
/**
 * One climate of a place on its Start card: a device that holds targets of its
 * own, with what it reads and aims at now. A place may hold several - a tent
 * controller and a fridge module stood together - and each is a climate of its
 * own rather than a share of one merged figure.
 */
exports.homeClimate = (0, common_js_1.named)('HomeClimate', zod_1.z.object({
    deviceId: (0, common_js_1.id)(),
    values: zod_1.z.array(exports.cardValue),
    setpoints: zod_1.z.array(exports.cardSetpoint),
}));
exports.homeSpaceCard = (0, common_js_1.named)('HomeSpaceCard', zod_1.z.object({
    spaceId: (0, common_js_1.id)().nullable().describe('Null is “no fixed place”: the card stands for the grow alone.'),
    name: zod_1.z.string().describe('The place’s name, or the grow’s own where the card stands for no place.'),
    kind: common_js_1.spaceKind.nullable().describe('Null where there is no place, and so no kind of one.'),
    roomId: (0, common_js_1.id)().nullable(),
    deviceIds: zod_1.z.array((0, common_js_1.id)()),
    values: zod_1.z
        .array(exports.cardValue)
        .describe('Every device here merged: the newest reading per metric, the first target. With several climates, `climates` says each.'),
    setpoints: zod_1.z.array(exports.cardSetpoint),
    climates: zod_1.z
        .array(exports.homeClimate)
        .describe('Each device here that holds a climate of its own, in the order the place lists its devices; empty where none does. An AIR fan counts only where nothing else holds targets: it follows the tent’s controller.'),
    trend: exports.cardTrend.nullable().describe('The last 24 hours of temperature, from the first device in the space that has any.'),
    grow: exports.growCard.nullable(),
    entries: zod_1.z
        .array(exports.entry)
        .describe('The newest lines of the grow’s diary - of the place’s where no grow stands - newest first, by the rules a day of the diary goes by.'),
    events: zod_1.z
        .array(exports.growDayEvent)
        .describe('When maintenance was on, or regulation off, among those lines, each stretch once. Nothing of lamp or climate: that is a day’s.'),
    latestStill: exports.latestStill.nullable(),
    openAlerts: zod_1.z.array(exports.openAlert),
}));
/** A grow somebody follows: a public grow, so only what its public page shows. */
exports.followedGrowCard = (0, common_js_1.named)('FollowedGrowCard', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    slug: zod_1.z.string(),
    name: zod_1.z.string(),
    handle: zod_1.z.string().describe('The owner’s handle, the only name others ever see.'),
    dayNumber: zod_1.z.number().int().nullable(),
    stage: common_js_1.growthStage.nullable(),
    endedAt: (0, common_js_1.instant)()
        .nullable()
        .describe('When the grow finished; null while it is running. `dayNumber` is then its final day rather than the day it is on.'),
    coverMediaId: (0, common_js_1.id)().nullable(),
    updatedAt: (0, common_js_1.instant)().describe('When the grow last moved, by what `updatedBy` says: the newest picture of a camera where it stands (where its page shows the cameras), the newest word from a device there, or the newest line of its diary - whichever came last -, else the day it started. An ended grow stands nowhere, so only its diary and its start date it.'),
    updatedBy: zod_1.z.enum(['picture', 'reading', 'entry', 'start']).describe('What `updatedAt` is the time of, which the card says beside the age.'),
}));
exports.homeAnswer = (0, common_js_1.named)('HomeAnswer', zod_1.z.object({
    spaces: zod_1.z.array(exports.homeSpaceCard),
    followedGrows: zod_1.z.array(exports.followedGrowCard),
    people: zod_1.z
        .array(common_js_1.person)
        .describe('Everyone the cards name, so a card can say who wrote an entry without another read - and the owner of every place that is not the reader’s own, so a shared place says whose it is.'),
    layers: common_js_1.accountLayers,
}));
exports.verdictRating = (0, common_js_1.named)('VerdictRating', zod_1.z.enum(['good', 'watch', 'poor']));
/** A target widened by `TARGET_BAND`: what a chart shades green and a verdict counts time inside. */
exports.targetBand = (0, common_js_1.named)('TargetBand', zod_1.z.object({ low: zod_1.z.number(), high: zod_1.z.number() }));
/**
 * One run outside the band, which is what "1 humidity excursion 02:10–05:30"
 * names. `endedAt` is null for a run that was still going when the window
 * ended - it has not ended, and saying so is not the same as ending it now.
 */
exports.climateExcursion = (0, common_js_1.named)('ClimateExcursion', zod_1.z.object({
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
    above: zod_1.z.boolean().describe('Which edge it left over: true is above the band.'),
    extremeValue: zod_1.z.number().nullable().describe('The furthest the reading got while it was out.'),
}));
/**
 * How one metric did over the window, against the band its target sets. Day and
 * night are told apart by the light output and each half is judged against its
 * own band, which is why both are answered.
 *
 * The two counts are over the windows that held a reading: a device that was
 * quiet adds to neither, so together they are the time that is known about
 * rather than always the whole window.
 */
exports.climateVerdictMetric = (0, common_js_1.named)('ClimateVerdictMetric', zod_1.z.object({
    metric: common_js_1.metric,
    rating: exports.verdictRating.nullable().describe('Null where nothing here holds a target for this metric, so there is no band to judge it against.'),
    minValue: zod_1.z.number().nullable(),
    maxValue: zod_1.z.number().nullable(),
    averageValue: zod_1.z.number().nullable(),
    dayBand: exports.targetBand.nullable(),
    nightBand: exports.targetBand.nullable().describe('Null where the metric is not steered in that half at all: CO2 is only raised while the light is on.'),
    inBandSeconds: zod_1.z.number().int(),
    outOfBandSeconds: zod_1.z.number().int(),
    excursions: zod_1.z.array(exports.climateExcursion).describe('In the order they happened; empty where the metric has no band.'),
}));
/**
 * How often one output came on over the window, which is what "dehumidifier ran
 * 14×" counts. A run is one reading showing it on after one showed it off, so an
 * output stays what it was last reported to be across the windows that hold no
 * reading, and a device that reported nothing about an output at all has no row
 * here rather than a row of zeroes.
 */
exports.actuatorRuns = (0, common_js_1.named)('ActuatorRuns', zod_1.z.object({
    output: common_js_1.outputMetric,
    runCount: zod_1.z.number().int(),
    forSeconds: zod_1.z.number().int().describe('How long it was on altogether, over the windows that held a reading.'),
}));
/**
 * The 24 h verdict, from one aggregation over the window: the share of the time
 * inside the band, the runs that left it, and how often each actuator came on.
 *
 * `rating` is the worst of the metrics, which is what the headline says.
 * `stepSeconds` is the resolution the whole of it is stated at - an excursion
 * shorter than one window, and an actuator that switched twice inside one, are
 * not in the points that were read.
 */
exports.climateVerdict = (0, common_js_1.named)('ClimateVerdict', zod_1.z.object({
    deviceId: (0, common_js_1.id)().nullable().describe('The device the window was read from; null in a space that has none.'),
    startsAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)(),
    forSeconds: zod_1.z.number().int(),
    stepSeconds: zod_1.z.number().int(),
    rating: exports.verdictRating.nullable(),
    inBandFraction: zod_1.z
        .number()
        .nullable()
        .describe('0 to 1: the share of the measured time in which every steered metric that was measured stood in its band; the "91 % in band" of the headline. Null when nothing here is steered.'),
    metrics: zod_1.z.array(exports.climateVerdictMetric),
    actuators: zod_1.z.array(exports.actuatorRuns),
    trend: exports.cardTrend.nullable().describe('The same window as a line, coarsened; it comes out of the aggregation that was read anyway.'),
}));
/** A camera of the space and the day it has taken so far. */
exports.overviewCamera = (0, common_js_1.named)('OverviewCamera', zod_1.z.object({
    cameraId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    lastStillAt: (0, common_js_1.instant)().nullable(),
    stills: zod_1.z
        .array(exports.cameraStill)
        .describe("Today's, oldest first and at most one per slot of the day, so the strip spans the day rather than its last few minutes."),
    litStill: exports.cameraStill
        .nullable()
        .describe('The newest picture taken with the light on, where the newest of all was taken in the dark; null where the newest is lit or none ever was.'),
}));
/**
 * A grow standing in this space. The card the home draws, and what is true of it
 * *here*: a grow moves between tents, so the day it arrived is not the day it
 * started.
 */
exports.overviewGrow = (0, common_js_1.named)('OverviewGrow', exports.growCard.extend({
    weekNumber: zod_1.z.number().int().nullable().describe('Counted like the day counter. Which week of its feeding scheme the grow is on also follows the flip (`schemeWeekAt`).'),
    placedAt: (0, common_js_1.instant)(),
    placedOnDay: zod_1.z
        .number()
        .int()
        .nullable()
        .describe('The grow’s own day counter on the day these plants arrived here, which is what "here since day 22" says.'),
}));
/**
 * What the space's controller is aiming at in both halves of the cycle.
 * `SpaceOverview.setpoints` is the half it is in right now, which is what a
 * value is drawn against; this is the pair the header states, and the bands the
 * verdict judges against are these widened by `TARGET_BAND`.
 */
exports.overviewTargets = (0, common_js_1.named)('OverviewTargets', zod_1.z.object({
    day: zod_1.z.array(exports.cardSetpoint),
    night: zod_1.z.array(exports.cardSetpoint),
}));
/**
 * One climate of a place on its page: a device that holds targets of its own,
 * with what it reads, what it aims at and how its last 24 hours went.
 */
exports.overviewClimate = (0, common_js_1.named)('OverviewClimate', zod_1.z.object({
    deviceId: (0, common_js_1.id)().nullable().describe('Null on a shared or public read, which is shown the tent rather than the hardware in it.'),
    values: zod_1.z.array(exports.cardValue).describe('Empty on a read through a window that has closed.'),
    setpoints: zod_1.z.array(exports.cardSetpoint),
    targets: exports.overviewTargets.nullable().describe('Null on a read through a window that has closed.'),
    verdict: exports.climateVerdict,
}));
/**
 * `GET /spaces/{id}/overview`, Start of one place: what is true here
 * now, what is alarming, what grows here, what the cameras saw today, how the
 * last 24 hours went and what was last written. What is due is `GET /tasks`.
 *
 * It is the home card of that space with the three things a page has room for
 * that a card does not - the verdict, the day's pictures and every grow rather
 * than the headline one.
 */
exports.spaceOverview = (0, common_js_1.named)('SpaceOverview', zod_1.z.object({
    spaceId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    kind: common_js_1.spaceKind,
    roomId: (0, common_js_1.id)()
        .nullable()
        .describe('Null where the space stands on its own, and on a shared or public read, which is not told how the place is arranged.'),
    deviceIds: zod_1.z.array((0, common_js_1.id)()).nullable().describe('Null on a shared or public read: what a reader is shown is the tent, not the hardware in it.'),
    values: zod_1.z.array(exports.cardValue).describe('Empty on a read through a window that has closed, which has no "now" to answer with.'),
    setpoints: zod_1.z.array(exports.cardSetpoint),
    targets: exports.overviewTargets
        .nullable()
        .describe('Null in a space whose devices hold no targets at all, and on a read through a window that has closed.'),
    verdict: exports.climateVerdict.describe('The first climate’s: `climates[0]`, or a verdict of nothing where no device here holds targets.'),
    climates: zod_1.z
        .array(exports.overviewClimate)
        .describe('Each device here that holds a climate of its own, in the order the place lists its devices. `values`, `setpoints`, `targets` and `verdict` above are the place merged and its first climate; a page drawing several climates draws these.'),
    grows: zod_1.z.array(exports.overviewGrow).describe('Every grow with open plants here, newest first.'),
    cameras: zod_1.z.array(exports.overviewCamera),
    entries: zod_1.z
        .array(exports.entry)
        .describe('The newest lines of this space and of the grows standing in it, newest first, by the rules a day of the diary goes by: what people wrote, the alarms and the plan’s steps - not what else a device logs about itself. A reader from outside is answered what people wrote.'),
    events: zod_1.z
        .array(exports.growDayEvent)
        .describe('When maintenance was on, or regulation off, among those lines, each stretch once; empty for a reader from outside. Nothing of lamp or climate: that is a day’s.'),
    readingNames: zod_1.z
        .array(exports.growReadingNames)
        .describe('What the grows those lines belong to call their measurements, so a reading is named rather than keyed.'),
    devices: zod_1.z
        .array(timelineDevice)
        .describe('What each device those lines name is called here, as `SpaceTimeline.devices`, so a line names one that has left the place or the account. Empty for a reader from outside.'),
    plants: zod_1.z
        .array(exports.plantLabel)
        .describe('The plants of the grows standing here, so a line about some of them names them; none of a grow whose counts are hidden from this reader.'),
    openAlerts: zod_1.z.array(exports.openAlert),
    people: zod_1.z.array(common_js_1.person).describe('Everyone the answer names, so an entry can say who wrote it without another read.'),
}));
/** One device's newest values, as the space screen redraws them. */
exports.spaceLiveDevice = (0, common_js_1.named)('SpaceLiveDevice', zod_1.z.object({
    deviceId: (0, common_js_1.id)(),
    values: zod_1.z.array(exports.cardValue),
    setpoints: zod_1.z.array(exports.cardSetpoint),
}));
/**
 * When one camera of the space last delivered. A camera that has gone quiet is
 * dimmed like a value is, but against its own `stillIntervalSeconds` rather than
 * against `VALUE_AGE`, so the instant is answered and the state is not.
 */
exports.spaceLiveCamera = (0, common_js_1.named)('SpaceLiveCamera', zod_1.z.object({
    cameraId: (0, common_js_1.id)(),
    lastStillAt: (0, common_js_1.instant)().nullable(),
}));
/**
 * `GET /spaces/{id}/live`: what a space screen polls while it is open. The live
 * answer of each of its devices, grouped by the space they stand in, the
 * headline the space itself is drawn with - a tent with two controllers shows
 * one temperature above and both below - and when each of its cameras last
 * delivered.
 *
 * The values are the shapes the cards already use rather than the per-device
 * vocabulary of `DeviceLive`, because this is the refresh of a card that is on
 * the screen and not a device read.
 */
exports.spaceLive = (0, common_js_1.named)('SpaceLive', zod_1.z.object({
    spaceId: (0, common_js_1.id)(),
    values: zod_1.z.array(exports.cardValue),
    setpoints: zod_1.z.array(exports.cardSetpoint),
    devices: zod_1.z.array(exports.spaceLiveDevice),
    cameras: zod_1.z.array(exports.spaceLiveCamera),
}));
/**
 * One CO2 cylinder: from the diary line that says it went in to the one that
 * says the next did. The grams are what somebody weighed and wrote down with
 * the refill (the measurements `co2FillingInitial` and `co2FillingRest`); the
 * valve's openings are what the devices standing here counted meanwhile.
 */
exports.co2Cylinder = (0, common_js_1.named)('Co2Cylinder', zod_1.z.object({
    since: (0, common_js_1.instant)().describe('When it went in.'),
    until: (0, common_js_1.instant)().nullable().describe('When the next one replaced it; null for the cylinder in use.'),
    filledGrams: zod_1.z.number().describe('What it held when it went in.'),
    restGrams: zod_1.z
        .number()
        .nullable()
        .describe('What was left when it came out: the weight written down, or nothing at all where none was. Null for the cylinder in use.'),
    openings: zod_1.z.number().describe('How often the valve opened while it was in.'),
    openingsPerGram: zod_1.z.number().nullable().describe('Its own rate; null for the cylinder in use, and where nothing was used.'),
}));
/**
 * `GET /spaces/{id}/co2-report`: what the CO2 cylinders of a place lasted,
 * newest first, and what the one in use has left - worked out from the
 * openings it has seen so far at the average rate of the cylinders before it.
 * Empty where no refill was ever written down here.
 */
exports.co2Report = (0, common_js_1.named)('Co2Report', zod_1.z.object({
    cylinders: zod_1.z.array(exports.co2Cylinder),
    openingsPerGram: zod_1.z.number().nullable().describe('Over every finished cylinder together; null until one has finished.'),
    restGrams: zod_1.z.number().nullable().describe('What the cylinder in use has left by that rate; null without a rate or a cylinder.'),
}));
/**
 * What the Timeline is asked for. `24h`, `7d` and `30d` are windows ending
 * at the instant the request names; `phase` and `grow` are stretches of one grow
 * and so cannot be answered without being told which.
 */
exports.timelineRange = (0, common_js_1.named)('TimelineRange', zod_1.z.enum(['24h', '7d', '30d', 'phase', 'grow']));
/**
 * A stretch of the window in which something was so: the light was off, an
 * output was running. Both ends are inside the window - a stretch still going
 * when the window ends is closed at its end rather than left open, because the
 * answer says nothing about what happened afterwards.
 */
exports.timelineSpan = (0, common_js_1.named)('TimelineSpan', zod_1.z.object({ startsAt: (0, common_js_1.instant)(), endsAt: (0, common_js_1.instant)() }));
/** What was aimed at in one half of the cycle: the dashed line, and the band drawn around it. */
exports.timelineTarget = (0, common_js_1.named)('TimelineTarget', zod_1.z.object({ setpoint: zod_1.z.number(), band: exports.targetBand }));
/**
 * One stretch of the window in which the same targets applied.
 *
 * The band moves wherever what the controller aimed at moved: the server keeps
 * a record of every change of its targets, and a phase keeps the targets that
 * were running when it began for the stretch older than that record. So a
 * window spanning two phases, or a preset applied in the middle of one, carries
 * two of these rather than one average, and the last of them is what the
 * controller is aiming at now.
 */
exports.timelineTargets = (0, common_js_1.named)('TimelineTargets', zod_1.z.object({
    startsAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)(),
    phaseId: (0, common_js_1.id)().nullable().describe('The phase of the grow the stretch falls in; null where no grow stood here.'),
    stage: common_js_1.growthStage.nullable(),
    day: exports.timelineTarget.nullable(),
    night: exports.timelineTarget
        .nullable()
        .describe('Null where the metric is not steered in the dark half at all: CO2 is only raised while the light is on.'),
    held: zod_1.z
        .enum(['schedule', 'always_day', 'always_night', 'drying', 'germination'])
        .optional()
        .describe('How the steering device held its targets over the stretch: a day and a night by the light schedule, or one climate round the clock - 24 or 0 hours of light, a drying room, a germination - whose band is `day` for `always_day` and `night` for the rest, drawn through the whole stretch, nights or not. Absent where nothing says (an older record): read as `schedule`.'),
    settling: zod_1.z
        .boolean()
        .optional()
        .describe('The hour after somebody changed the targets or the work mode: each band reaches over what was aimed at just before the change too, so a fridge still on its way from the old figures to the new ones is not out of band.'),
}));
/**
 * One stacked panel: a metric over the window, with the targets that applied
 * across it. A metric nothing in the space measured has no panel at all rather
 * than a panel of nulls, which is what "the CO2 panel only when there is a
 * sensor" means.
 */
/**
 * A device's last reading, as one instant: what it measured and what each of
 * its outputs was doing then. A level is a share of full output in per cent
 * where the output has one, and null for one that only switches.
 */
exports.timelineReading = (0, common_js_1.named)('TimelineReading', zod_1.z.object({
    measuredAt: (0, common_js_1.instant)(),
    values: zod_1.z.array(exports.cardValue),
    outputs: zod_1.z.array(zod_1.z.object({ output: common_js_1.outputMetric, on: zod_1.z.boolean(), level: zod_1.z.number().int().nullable() })),
}));
exports.timelinePanel = (0, common_js_1.named)('TimelinePanel', zod_1.z.object({
    metric: common_js_1.metric,
    points: zod_1.z.array(common_js_1.seriesPoint),
    targets: zod_1.z.array(exports.timelineTargets).describe('In order, each ending where the next begins; empty where nothing held a target over the window.'),
}));
/**
 * One drawn point of an output, counted from the samples the device wrote in
 * the window that point closes. Everything said about an output is counted
 * from these - what it did at a point, the share of the time it ran, how its
 * lane is filled - and nothing from a run rounded out to the step: a valve that
 * opens for five seconds every two minutes was otherwise open all day.
 *
 * A window the device wrote no sample of the output in has no point, which is
 * "nothing was heard" and never "off".
 */
exports.timelineOutputPoint = (0, common_js_1.named)('TimelineOutputPoint', zod_1.z.object({
    measuredAt: (0, common_js_1.instant)().describe('Stamped like the climate points: each closes the window it stands for.'),
    heard: zod_1.z.number().int().positive().describe('How many samples of the output the window held.'),
    on: zod_1.z.number().int().nonnegative().describe('In how many of them the output was running.'),
    level: zod_1.z
        .number()
        .nullable()
        .describe('The mean level over all of the samples in per cent of full output, to a tenth, a sample in which the output was off counting as 0: a heater at 80 % in one sample of three is 26.7. Null for an output that only switches, and for the CO2 valve, whose share of samples says all there is.'),
    resumed: zod_1.z
        .boolean()
        .optional()
        .describe("True where the device had fallen silent before this window, by the interval it was keeping there: the point then stands for its own window alone. Elsewhere it stands for the stretch since the point before it - a device slower than the step is one stretch - and a lane's first point for the stretch since the read began."),
}));
/** One output over the window, as the lanes under the panels draw it: when it was on, and what its samples came to point by point. */
exports.timelineOutputLane = (0, common_js_1.named)('TimelineOutputLane', zod_1.z.object({
    output: common_js_1.outputMetric,
    deviceId: (0, common_js_1.id)()
        .nullable()
        .describe('Two controllers in one tent each drive their own outputs, so a lane names the device it belongs to. Null on a shared or public read: what a reader is shown is the tent, not the hardware in it.'),
    spans: zod_1.z.array(exports.timelineSpan),
    heardUntil: (0, common_js_1.instant)().describe("How far anything is known about this output: the last instant the device was heard from inside the window, or the window's own end where it is still reporting. A span ending here ended because nobody has said anything since, which is not the same claim as the output having been switched off - so a wave drawn from these spans stops here rather than running flat along the bottom to the edge."),
    fridge: zod_1.z
        .literal(true)
        .optional()
        .describe('Set where a fridge module drives the output, whose dehumidifier output is the compressor that cools and dries at once and is called that. Told to a link too, which is not told the device: the name of a lane is not the hardware behind it.'),
    reading: zod_1.z
        .literal(true)
        .optional()
        .describe('Set on the lanes of the device `reading` is of, so that what the reading says an output did is read onto its own lamp and not onto another lamp of the place. Told to a link too, which is not told the device.'),
    points: zod_1.z
        .array(exports.timelineOutputPoint)
        .optional()
        .describe('The output point by drawn point, in order; absent where the read did not count its samples.'),
}));
/**
 * One alarm as a span of the window. `endedAt` is null for an alert that is
 * still open - it has not ended, and closing it at the edge of the window would
 * say it had. Of a silence it is when the silence ended: a restart of the server
 * parted one into alerts dated from the same last sample, and the end of the
 * first was not the end of anything that happened at the device.
 */
exports.timelineAlarm = (0, common_js_1.named)('TimelineAlarm', zod_1.z.object({
    alertId: (0, common_js_1.id)(),
    kind: common_js_1.alertKind,
    severity: common_js_1.severity,
    metric: common_js_1.metric
        .nullable()
        .describe('The reading the rule watched; null for an alert the health loop raised without one, or one from a rule watching an output.'),
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
    value: zod_1.z.number().nullable(),
    extremeValue: zod_1.z.number().nullable(),
}));
/**
 * How many of the machines' own lines the Timeline was given, and how many the
 * window actually held.
 *
 * They differ where the net over a device's own log and the plan's bookkeeping
 * cut a long window - a grow of four months in a chatty tent holds thousands of
 * them - and the two numbers exist so that the page can say so. A screen that
 * only got the first would draw four months with no machine mark on them and
 * nothing to say why.
 */
exports.timelineMachineEvents = (0, common_js_1.named)('TimelineMachineEvents', zod_1.z.object({
    shown: zod_1.z
        .number()
        .int()
        .describe("How many are in `events`. Zero on a shared or public read, whose lines are the grow's diary and never a device's diagnostics."),
    total: zod_1.z.number().int().describe('How many the window held. Equal to `shown` wherever the net did not bite, which is every short window.'),
}));
/** One grow that has stood in this space, so the Timeline can be pointed at one that has since ended. */
exports.timelineGrow = (0, common_js_1.named)('TimelineGrow', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
}));
/** One camera of the space over the window, thinned to what the slider above the panels steps through. */
exports.timelineCamera = (0, common_js_1.named)('TimelineCamera', zod_1.z.object({
    cameraId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    frames: zod_1.z
        .array(exports.cameraStill)
        .describe('Oldest first, at most one per step, so the still above the panels is a lookup rather than a request per position.'),
}));
/**
 * `GET /spaces/{id}/timeline`, the whole Timeline in one answer: the frames
 * the slider steps through, a panel per metric with the bands that applied, the
 * night worked out from the light rather than from a clock, the alarms, the
 * output lanes and the lines of the diary.
 *
 * It is one answer per range rather than six requests stitched together,
 * because every part of it is a view of the same window and a screen that
 * assembled them would draw parts of six different ones.
 *
 * A space with no controller answers the frames and the lines and nothing else:
 * `panels` is then empty, the way a diary day of a grow with no controller
 * carries no climate. Nothing here is written to - the answer carries lines to
 * open and never a task to tick off - so a read-only link is served the same
 * answer as its owner, clamped to its window.
 */
exports.spaceTimeline = (0, common_js_1.named)('SpaceTimeline', zod_1.z.object({
    spaceId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    kind: common_js_1.spaceKind,
    range: exports.timelineRange,
    growId: (0, common_js_1.id)().nullable().describe('The grow the bands and the day counter are of; null in a space nothing grows in.'),
    dayFrom: zod_1.z
        .number()
        .int()
        .nullable()
        .describe('The grow\'s own day counter at each end of the window, which is the "day 33–34" beside the range chips.'),
    dayTo: zod_1.z.number().int().nullable(),
    startsAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)(),
    stepSeconds: zod_1.z
        .number()
        .int()
        .describe('The window each point summarises; 0 in a space with no device to read, where there are no points at all.'),
    deviceIds: zod_1.z.array((0, common_js_1.id)()).nullable().describe('Null on a shared or public read: what a reader is shown is the tent, not the hardware in it.'),
    deviceId: (0, common_js_1.id)()
        .nullable()
        .describe('The device the panels are read from: the one asked for, else the place’s own climate - one device, never a mean of several. Null on a shared or public read, and where no device here measured.'),
    panels: zod_1.z.array(exports.timelinePanel),
    reading: exports.timelineReading
        .nullable()
        .describe('What the device the panels are of last read, whenever that was: the figures a screen shows as "now" - or as the last reading of a device gone quiet - for every reader alike. Null where no device standing here is drawn.'),
    lastReadingAt: (0, common_js_1.instant)()
        .nullable()
        .describe("When a device standing here last measured one of the panels' metrics, whenever that was - which is the only thing that tells a window nothing was heard in apart from a place where nothing measures, since `panels` is empty in both. Answered only where `panels` is empty, because that is the one question it settles; null there where nothing standing here has ever measured, and null beside panels that speak for themselves."),
    nights: zod_1.z
        .array(exports.timelineSpan)
        .describe("When the night's figures held: by the light schedule and the work mode of the device the place is steered by, as its record has them - drying and germination are one long night, 24 hours of light none. Where the record does not reach back, by the light output; an AIR fan alone, by its light sensor."),
    transitions: zod_1.z
        .array(exports.timelineSpan)
        .optional()
        .describe('When the steering device was changing between day and night and the climate was given time to follow (`SetpointsTransition`): a reading anywhere between the two bands is on target there.'),
    silences: zod_1.z
        .array(exports.timelineSpan)
        .describe('The stretches of the window the device the panels are of said nothing in, by the interval it was keeping, each to the second where the read knew its samples: what a cursor standing in one is told, and the one verdict the curve, the lanes and the nights are cut by. One that begins with the window or ends with it was not seen to begin or end. Empty where nothing is drawn of a device.'),
    alarms: zod_1.z.array(exports.timelineAlarm),
    outputs: zod_1.z.array(exports.timelineOutputLane),
    events: zod_1.z
        .array(exports.entry)
        .describe('The lines of the Timeline: the diary of this space and of the grows standing in it, oldest first, as the marks are drawn. The lines that say maintenance went on and off, or regulation off and on by itself, are told in `stretches` instead.'),
    stretches: zod_1.z
        .array(exports.growDayEvent)
        .describe('When maintenance was on, or regulation off, inside the window, each stretch once and oldest first - as a day of the diary tells them. Empty on a shared or public read.'),
    deviceChanges: zod_1.z
        .array(deviceChange)
        .describe('When the device the panels are read from changed inside the window, oldest first: each time another device took over the climate of the place. Empty where one device was asked for, and on a shared or public read.'),
    arrivals: zod_1.z
        .array(deviceArrival)
        .describe('The devices standing here that came from another place, where the window reaches back before one came or nothing it measured here is in it - its curves begin when it came, and what it measured before is under the Verlauf of where it stood. Empty on a shared or public read.'),
    machineEvents: exports.timelineMachineEvents,
    devices: zod_1.z
        .array(timelineDevice)
        .describe('Every device that stood here inside the window, with what it is called, so a strip, a line or the card names one that has left the place or the account since. Empty on a shared or public read.'),
    grows: zod_1.z
        .array(exports.timelineGrow)
        .describe('Every grow that has stood in this space, newest first, which is what the two stretch chips may be pointed at - a grow that moved out in spring left its record behind and the Timeline is the only screen that carries it. A link on the place is told the grows that stood here in the window, whose lines it reads, so that a line names its grow; any other shared or public read is given one grow and is not told what else has stood in the room, and gets none.'),
    readingNames: zod_1.z
        .array(exports.growReadingNames)
        .describe('What the grows those lines belong to call their measurements, so a reading is named rather than keyed. On a read through a link, only the grows that stood here inside its window.'),
    cameras: zod_1.z.array(exports.timelineCamera),
    people: zod_1.z.array(common_js_1.person).describe('Everyone the lines name, so a mark can say who wrote it without another read.'),
}));
/**
 * One metric aggregated over a stretch of a grow, which is one time-series query
 * per stretch and controller.
 *
 * Day and night are the controller's own cycle rather than hours of the clock:
 * they are told apart by its light output, so a device that drives no light -
 * a fridge drying, a tent lit from a socket nobody told the server about -
 * answers `averageValue` and neither half.
 */
exports.weekClimate = (0, common_js_1.named)('WeekClimate', zod_1.z.object({
    metric: common_js_1.metric,
    minValue: zod_1.z.number().nullable(),
    maxValue: zod_1.z.number().nullable(),
    averageValue: zod_1.z.number().nullable(),
    dayAverage: zod_1.z.number().nullable().describe('The mean over the windows in which the light was on.'),
    nightAverage: zod_1.z.number().nullable(),
}));
/**
 * How one day was kept: the means of what was measured where the grow stood,
 * and the share of the day inside what the devices were aiming at.
 *
 * `inBandFraction` is judged window by window against the target record, as
 * the verdict of a place's last 24 hours is. It is null where it would be a
 * guess: no record of what was aimed at that day, or readings for less than
 * half of it.
 */
exports.growDayClimate = (0, common_js_1.named)('GrowDayClimate', zod_1.z.object({
    temperature: zod_1.z.number().nullable(),
    humidity: zod_1.z.number().nullable(),
    inBandFraction: zod_1.z.number().nullable(),
}));
/**
 * One day of a grow's diary, which writes itself: the camera's picture of the
 * day, how the climate was, what the devices did, and the lines of that day.
 *
 * A day is a date on the calendar of the grow's owner, so "today" holds what
 * happened since midnight there. `dayNumber` is the day of the grow that
 * begins on that date: the date the grow began on is day 1.
 */
exports.growDiaryDay = (0, common_js_1.named)('GrowDiaryDay', zod_1.z.object({
    date: zod_1.z.string().describe('The date on the owner’s calendar, `YYYY-MM-DD`.'),
    dayNumber: zod_1.z.number().int(),
    startsAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)().describe('The end of the date, or now, the end of the grow or the end of the reader’s window, whichever comes first.'),
    still: zod_1.z
        .object({ mediaId: (0, common_js_1.id)(), cameraId: (0, common_js_1.id)(), capturedAt: (0, common_js_1.instant)() })
        .nullable()
        .describe('The camera’s picture of the day: the still taken in the light nearest midday, and on the day still running the newest one taken in the light. Null where no camera watched, or the reader was not given the cameras.'),
    climate: exports.growDayClimate.nullable().describe('Null where nothing measured where the grow stood that day.'),
    phase: zod_1.z
        .object({ stage: common_js_1.growthStage, preset: zod_1.z.string().nullable(), stageWeek: zod_1.z.number().int() })
        .nullable()
        .optional()
        .describe("The grow's stage at the day's middle and that stage's week then: a row of folded days is named by the stage most of them lay in, which is not always the week's. Null before the first phase; absent from a server that does not say it."),
    events: zod_1.z.array(exports.growDayEvent).describe('In the order they happened.'),
    entries: zod_1.z
        .array(exports.entry)
        .describe('The lines of the day, newest first: the grow’s own diary and, for the people who keep the place, the alarms raised and the plan’s steps where the grow stood. What else a device logs - a restart, a sensor drifting - is not diary and stays with the device.'),
    deviceIds: zod_1.z
        .array((0, common_js_1.id)())
        .optional()
        .describe('The devices that stood where the grow stood that day, while it stood there: a line of the day names its device where another of them stood there too, as Verlauf names one where its window held another (`SpaceTimeline.devices`). What each is called is `GrowDiaryPage.devices`. Absent for a reader from outside, and from a server that does not say it.'),
}));
/**
 * A week of the diary: seven days of the grow, newest first, under the stage
 * the week lay in. `film` is the week film most of whose days lie in this
 * week, named by those of its days that do - a film is cut on the calendar's
 * weeks, which are not the grow's. One too short to watch is not offered.
 */
exports.growDiaryWeek = (0, common_js_1.named)('GrowDiaryWeek', zod_1.z.object({
    weekNumber: zod_1.z.number().int(),
    dayFrom: zod_1.z.number().int(),
    dayTo: zod_1.z.number().int(),
    stage: common_js_1.growthStage.nullable(),
    preset: zod_1.z.string().nullable(),
    stageWeek: zod_1.z
        .number()
        .int()
        .nullable()
        .describe('Which week of its stage the week’s stage was in, from the stage’s own start (days 1 to 7 are week 1): at the week’s middle for a week that is over, today for the week still running. The week itself is seven days of the grow, named by its days. Null before the first phase.'),
    film: zod_1.z
        .object({
        mediaId: (0, common_js_1.id)(),
        dayFrom: zod_1.z.number().int(),
        dayTo: zod_1.z.number().int(),
        lengthSeconds: zod_1.z.number().nullable(),
    })
        .nullable(),
    days: zod_1.z.array(exports.growDiaryDay).describe('The days of the week that have happened and that the reader may see, newest first.'),
}));
/**
 * The diary, a few weeks at a time, with everyone its lines name. `earlier` is
 * what was written to the grow for a moment before the date it began on: such
 * lines have no day of the grow, and the last page carries them so they are
 * not lost from sight.
 */
exports.growDiaryPage = (0, common_js_1.named)('GrowDiaryPage', (0, common_js_1.page)(exports.growDiaryWeek).extend({
    people: zod_1.z.array(common_js_1.person),
    earlier: zod_1.z.array(exports.entry).describe('Newest first; empty on every page but the last.'),
    devices: zod_1.z
        .array(timelineDevice)
        .describe('What each device the page’s lines name, or its days’ `deviceIds`, is called where it stood, as `SpaceTimeline.devices`. Empty for a reader from outside.'),
}));
/**
 * A day of the diary read for its pictures alone: the camera's picture of the
 * day and the lines of that day that carry one. It says nothing of the
 * climate, which is what makes it cheap - not that nothing was measured.
 */
exports.growPicturesDay = (0, common_js_1.named)('GrowPicturesDay', exports.growDiaryDay.pick({ date: true, dayNumber: true, still: true }).extend({
    entries: zod_1.z.array(exports.entry).describe('The lines of the day that carry a picture, newest first: those of `GrowDiaryDay.entries` with `mediaIds`.'),
}));
/** A week of the diary read for its pictures: named as `GrowDiaryWeek` is, with its film. */
exports.growPicturesWeek = (0, common_js_1.named)('GrowPicturesWeek', exports.growDiaryWeek.pick({ weekNumber: true, dayFrom: true, dayTo: true, stage: true, preset: true, stageWeek: true, film: true }).extend({
    days: zod_1.z.array(exports.growPicturesDay).describe('The days of the week that have happened and that the reader may see, newest first.'),
}));
/**
 * The grow's pictures, a few weeks at a time: the diary's weeks and days, its
 * cursors and the reader's window, without the climate, the devices and the
 * people that make a page of the diary costly.
 */
exports.growPicturesPage = (0, common_js_1.named)('GrowPicturesPage', (0, common_js_1.page)(exports.growPicturesWeek));
/**
 * One film of a chapter of the grow, by the days it shows. A film somebody had
 * made of the whole phase comes first; the days it does not reach, and every
 * chapter without one, are told by the week films a camera's weeks are cut
 * into by themselves - so a chapter a camera watched always has something to
 * play, one after the other.
 */
exports.chapterFilm = (0, common_js_1.named)('ChapterFilm', zod_1.z.object({
    mediaId: (0, common_js_1.id)(),
    dayFrom: zod_1.z.number().int(),
    dayTo: zod_1.z.number().int(),
    lengthSeconds: zod_1.z.number().nullable(),
}));
const wholeGrowFilms = zod_1.z
    .array(exports.chapterFilm)
    .describe('The films of the grow as a whole, one after another: the one somebody had made (`filmMediaId`), or those the server keeps, one per place. Empty where neither shows what the films of the chapters do; those are the grow’s then.');
/**
 * A stretch of the grow at one stage, as the way into its diary: what it is
 * called, which days it covers, a picture of it and its films. It is a
 * chapter of the report without what costs a read of the time series, so a
 * page can offer every phase of a long grow before a week of it is read.
 */
exports.growChapter = (0, common_js_1.named)('GrowChapter', zod_1.z.object({
    phaseId: (0, common_js_1.id)(),
    stage: common_js_1.growthStage,
    preset: zod_1.z.string().nullable(),
    dayFrom: zod_1.z.number().int(),
    dayTo: zod_1.z.number().int().nullable().describe('Null while the phase runs on into today, as in `GrowReportPhase`.'),
    split: zod_1.z
        .object({ plantCount: zod_1.z.number().int().nullable().describe('How many plants entered it; null where the counts are hidden.') })
        .nullable()
        .describe('Set on a phase only some of the plants entered, which lies over the chapters of the grow as a whole; null for those.'),
    coverMediaId: (0, common_js_1.id)().nullable().describe('The lit still nearest the middle of the phase, else the photo written nearest it.'),
    films: zod_1.z.array(exports.chapterFilm).describe('Oldest first, each one the reader may play; empty where no camera watched.'),
}));
/** `GET /grows/{id}/chapters`: oldest first, the order a grow is lived in. */
exports.growChapters = (0, common_js_1.named)('GrowChapters', zod_1.z.object({ items: zod_1.z.array(exports.growChapter), films: wholeGrowFilms }));
/**
 * One stretch of the grow at one stage, as the report tells its story: a
 * chapter with its cover, its day range, how it was kept and what was done to
 * the plants in it.
 */
exports.growReportPhase = (0, common_js_1.named)('GrowReportPhase', zod_1.z.object({
    phaseId: (0, common_js_1.id)(),
    stage: common_js_1.growthStage,
    preset: zod_1.z.string().nullable(),
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
    dayFrom: zod_1.z.number().int(),
    dayTo: zod_1.z.number().int().nullable().describe('Null while the phase runs on into today, which is what "→ today" says; for a reader whose window has closed, the last day in it.'),
    dayCount: zod_1.z.number().int(),
    spaceIds: zod_1.z
        .array((0, common_js_1.id)())
        .nullable()
        .describe('Where the plants stood during it, in the order they arrived; null on a shared or public read, which is told the story and not the address.'),
    coverMediaId: (0, common_js_1.id)().nullable().describe('The still nearest the middle of the phase, which is the chapter’s picture.'),
    films: zod_1.z.array(exports.chapterFilm).describe('As `GrowChapter.films`.'),
    climate: zod_1.z.array(exports.weekClimate),
    lightHours: zod_1.z
        .number()
        .nullable()
        .describe('Hours of light per day over the phase, from the controller’s light output; null over a stretch too short or too quiet to say.'),
    inBandPercent: zod_1.z
        .number()
        .nullable()
        .describe('The share of the phase in which every metric with a target sat inside `TARGET_BAND`; null where nothing held a target.'),
    waterCount: zod_1.z.number().int(),
    feedCount: zod_1.z.number().int(),
    training: zod_1.z.array(exports.entry).describe('What was done to the plants in this phase, oldest first - "topped d18 · LST d20".'),
}));
/** Stripped from every shared view when the owner hides weights, which is what `null` says here. */
exports.growHarvest = (0, common_js_1.named)('GrowHarvest', zod_1.z.object({
    harvestedAt: (0, common_js_1.instant)().nullable(),
    wetWeightG: zod_1.z.number().nullable(),
    dryWeightG: zod_1.z.number().nullable(),
    plantIds: zod_1.z
        .array((0, common_js_1.id)())
        .describe("The plants it is the harvest of while some of the grow's are still growing - one plant of three harvested is that plant's harvest and not the grow's; empty once the last plant is harvested, when it is the grow's."),
}));
exports.growTotals = (0, common_js_1.named)('GrowTotals', zod_1.z.object({
    entryCount: zod_1.z.number().int(),
    waterCount: zod_1.z.number().int(),
    feedCount: zod_1.z.number().int(),
    photoCount: zod_1.z
        .number()
        .int()
        .describe('Pictures the diary’s lines point at, of whatever kind those lines are; a diary kept before there was a photo tile carries them on its notes.'),
}));
/**
 * `GET /grows/{id}/report`, the Report tab: the grow told as chapters, one per
 * phase.
 *
 * It carries no days. The Report tab sits beside the diary, which reads
 * `GET /grows/{id}/diary`, and a week of that costs a time-series query per
 * controller - a report that repeated them would make opening the second tab
 * cost the first one twice over. The public page, which shows both, is a read
 * model of its own and assembles them once.
 */
exports.growReport = (0, common_js_1.named)('GrowReport', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    description: zod_1.z.string().nullable(),
    type: common_js_1.growType,
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
    dayCount: zod_1.z.number().int(),
    plantCount: zod_1.z.number().int().nullable(),
    strains: zod_1.z.array(zod_1.z.string()),
    coverMediaId: (0, common_js_1.id)().nullable(),
    filmMediaId: (0, common_js_1.id)().nullable(),
    phases: zod_1.z.array(exports.growReportPhase).describe('Newest first, which is the order the chapters are read in.'),
    harvest: exports.growHarvest.nullable(),
    totals: exports.growTotals,
    people: zod_1.z.array(common_js_1.person).describe('Everyone the chapters name, so an entry can say who wrote it without another read.'),
}));
/** A place a grow on "My grows" stands in, or stood in last, by the name it has. */
exports.myGrowPlace = (0, common_js_1.named)('MyGrowPlace', zod_1.z.object({
    spaceId: (0, common_js_1.id)().nullable().describe('Null is “no fixed place”.'),
    name: zod_1.z.string().nullable().describe('The place’s name, a removed place’s included; null for no fixed place.'),
}));
/** One strain of a grow and how many plants of it were sown. */
exports.strainCount = (0, common_js_1.named)('StrainCount', zod_1.z.object({
    strain: zod_1.z.string(),
    count: zod_1.z.number().int().nullable().describe('Null where the owner hides counts.'),
}));
/**
 * One grow as "My grows" draws it: running or finished, the account's own or
 * one standing in a place somebody let the account into.
 *
 * Its picture is worked out here, because the rule for it needs reads a list
 * of grows would otherwise make once per card: the grow's own cover where one
 * was chosen, else the newest picture a camera took with the light on while
 * the grow stood in front of it, else the newest photo written into its diary.
 * A camera that never saw the tent lit gives no picture: a dark frame reads as
 * one that failed to load.
 */
exports.myGrowCard = (0, common_js_1.named)('MyGrowCard', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    type: common_js_1.growType,
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
    dayNumber: zod_1.z.number().int().nullable().describe('The day the grow is on, or for a finished grow the day it ended on, which is how long it ran.'),
    stage: common_js_1.growthStage.nullable(),
    stageWeek: zod_1.z.number().int().nullable().describe('Which week of its stage the grow is in, as its own page states it.'),
    places: zod_1.z
        .array(exports.myGrowPlace)
        .describe('Where the plants stand now; for a grow whose placements are all closed, the place it stood in last. A place that is gone altogether, not even kept as a tombstone, is left out.'),
    owner: common_js_1.person.nullable().describe('Whose grow it is, where it is not the reader’s own; null for the reader’s own grows.'),
    plantCount: zod_1.z.number().int().nullable().describe('Null where the owner hides counts.'),
    standingCount,
    allCut,
    stageGroups,
    strains: zod_1.z.array(exports.strainCount).describe('Each strain once, in the order it was sown.'),
    coverMediaId: (0, common_js_1.id)().nullable().describe('The picture the card is drawn over; null where the grow has none.'),
    harvest: exports.growHarvest.nullable().describe('What came down, where a harvest was recorded.'),
}));
/**
 * `GET /home/grows`: every grow the account can see. The running ones come
 * first, newest first, then the finished ones by the day they ended, newest
 * first - one order, so a cursor continues it across the two.
 */
exports.myGrowPage = (0, common_js_1.named)('MyGrowPage', (0, common_js_1.page)(exports.myGrowCard));
/**
 * One reading, as a chart draws it. Unlike a climate point, which summarises a
 * window and is null where the window held nothing, this is the reading itself:
 * it carries the plant it was taken on and the entry it was written in, so a
 * point on the chart leads back to what was logged.
 */
exports.growSeriesPoint = (0, common_js_1.named)('GrowSeriesPoint', zod_1.z.object({
    measuredAt: (0, common_js_1.instant)(),
    value: zod_1.z.number(),
    plantId: (0, common_js_1.id)().nullable().describe('Null for a reading about the grow rather than about one plant.'),
    entryId: (0, common_js_1.id)(),
}));
/** Every reading of one of the grow's own measurements, oldest first. */
exports.growMeasurementSeries = (0, common_js_1.named)('GrowMeasurementSeries', zod_1.z.object({
    key: zod_1.z.string().describe('Names one of the grow’s `measurements[]`, which is where its name, its unit and its target are.'),
    points: zod_1.z.array(exports.growSeriesPoint),
}));
/**
 * What a grow's series is asked for as a range: the four chips the Timeline
 * already has, and `custom` for two instants somebody picked, which is the one
 * range no chip can name.
 */
exports.growSeriesRange = (0, common_js_1.named)('GrowSeriesRange', zod_1.z.enum(['24h', '7d', 'phase', 'grow', 'custom']));
/**
 * `GET /grows/{id}/series`: a grow's own measurements over one range, each
 * reading as it was taken, at no step at all. The window is the one the
 * Timeline's chip of the same name means for the same grow; the climate of a
 * window is the Timeline's answer.
 *
 * Two grows plotted by day rather than by date is arithmetic on `originAt`,
 * which is the instant day 1 began.
 */
exports.growSeries = (0, common_js_1.named)('GrowSeries', zod_1.z.object({
    growId: (0, common_js_1.id)(),
    range: exports.growSeriesRange,
    startsAt: (0, common_js_1.instant)(),
    endsAt: (0, common_js_1.instant)(),
    originAt: (0, common_js_1.instant)().describe('The start of the date the grow began on, on its owner’s calendar: where day 1 begins, and what a day-of-grow axis counts from.'),
    dayFrom: zod_1.z.number().int().nullable(),
    dayTo: zod_1.z.number().int().nullable(),
    measurements: zod_1.z.array(exports.growMeasurementSeries),
}));
/** Who a public page is by. A handle, a line of text and a picture - never a real name. */
exports.publicAuthor = (0, common_js_1.named)('PublicAuthor', zod_1.z.object({
    handle: zod_1.z.string(),
    bio: zod_1.z.string().nullable(),
    avatarMediaId: (0, common_js_1.id)().nullable(),
}));
/** A plant as a page read from outside lists it: what it is and the stage it is in, never where it stands. */
exports.publicPlant = (0, common_js_1.named)('PublicPlant', zod_1.z.object({
    id: (0, common_js_1.id)(),
    label: zod_1.z.string(),
    strain: zod_1.z.string(),
    status: growing_js_1.plantStatus,
    stage: common_js_1.growthStage.nullable(),
}));
/**
 * A public diary, whether it was reached by its slug or through a share link.
 *
 * `range` is the window the reader is allowed to see and every week and entry
 * below is already clamped to it; `includeCameras` says whether camera pictures
 * were part of it. Harvest weights and plant counts are already stripped when
 * the owner's privacy settings say so.
 */
exports.publicGrowPage = (0, common_js_1.named)('PublicGrowPage', zod_1.z.object({
    slug: zod_1.z.string(),
    growId: (0, common_js_1.id)()
        .nullable()
        .describe('The grow itself, which is what a reader follows. Only a diary at its own public address carries it - the same id its author’s profile already lists - and a link onto a diary that is not public carries none, because a link is a window and not a subscription.'),
    name: zod_1.z.string(),
    description: zod_1.z.string().nullable(),
    type: common_js_1.growType,
    author: exports.publicAuthor,
    startedAt: (0, common_js_1.instant)(),
    endedAt: (0, common_js_1.instant)().nullable(),
    dayNumber: zod_1.z.number().int().nullable(),
    stage: common_js_1.growthStage.nullable(),
    preset: zod_1.z.string().nullable(),
    stageWeek: zod_1.z
        .number()
        .int()
        .nullable()
        .describe('Which week of the stage above the diary is in, counted from the stage’s own start (days 1 to 7 are week 1) - the same figure `summary.stageWeek` answers the owner. It is here because it cannot be worked out from `dayNumber`, which counts the whole grow. Null where the grow has entered no phase, and, like the day number and the stage, counted up to the end of the reader’s window rather than to today.'),
    allCut,
    stageGroups,
    plantCount: zod_1.z.number().int().nullable(),
    strains: zod_1.z.array(zod_1.z.string()),
    coverMediaId: (0, common_js_1.id)().nullable(),
    filmMediaId: (0, common_js_1.id)().nullable(),
    range: exports.timeRange,
    includeCameras: zod_1.z.boolean(),
    readingNames: zod_1.z
        .array(exports.readingName)
        .describe('What the grow calls its measurements, so a reading in a line of the diary is named rather than keyed.'),
    plants: zod_1.z.array(exports.plantLabel).describe('The grow’s plants by name, so a line about some of them names them, whatever the counts switch says.'),
    plantList: zod_1.z.array(exports.publicPlant).nullable().describe('The grow’s plants as a list; null where its owner hides how many there are.'),
    scheme: growing_js_1.growScheme.nullable().describe('What the grow is fed: the grid it carries. Null where it is fed by none.'),
    schemeWeek: zod_1.z.number().int().nullable().describe('The week of the scheme the grow is fed from; null without a scheme or once it has ended.'),
    chapters: zod_1.z.array(exports.growChapter).describe('The phases of the grow the reader’s window reaches into, oldest first.'),
    films: wholeGrowFilms,
    weeks: zod_1.z.array(exports.growDiaryWeek),
    weeksCursor: zod_1.z
        .string()
        .nullable()
        .describe('Pass as `cursor` to the weeks route of the same address for the weeks before these; null where the page holds them all.'),
    harvest: exports.growHarvest.nullable(),
    totals: exports.growTotals,
}));
/**
 * The weeks before the ones a public page carried, a page at a time.
 *
 * The first page of a long diary comes with the diary itself, because a reader
 * opens on it; the earlier ones are asked for because each of them costs a
 * time-series read per week, and a grow that ran a year would otherwise be a
 * page nobody waits for. It carries no `people`, unlike the owner's own weeks:
 * a stranger reads a diary by one author and is told nobody's name.
 */
exports.publicWeekPage = (0, common_js_1.named)('PublicWeekPage', (0, common_js_1.page)(exports.growDiaryWeek));
/**
 * `GET /public/users/{handle}`: the public diaries of one person. A public grow
 * is drawn the same way wherever it is listed, so these are the cards the home
 * screen already uses for the grows somebody follows. Nothing else about the
 * account is public.
 */
exports.publicUserPage = (0, common_js_1.named)('PublicUserPage', zod_1.z.object({
    author: exports.publicAuthor,
    grows: zod_1.z.array(exports.followedGrowCard),
}));
/**
 * A place whose curves a link onto a grow shows, over the stretch the grow stood
 * there inside the link's window. The same place's Verlauf read through the
 * link is clamped to that stretch.
 */
exports.sharedCurves = (0, common_js_1.named)('SharedCurves', zod_1.z.object({
    spaceId: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    range: exports.timeRange,
}));
/**
 * A link onto a grow answers the same page the grow's own public address does,
 * and - where its window ends, a stretch of days somebody chose - the curves of
 * the places the grow stood in during it, as a link onto a place shows its own.
 */
exports.sharedGrow = (0, common_js_1.named)('SharedGrow', zod_1.z.object({
    type: zod_1.z.literal('grow'),
    grow: exports.publicGrowPage,
    curves: zod_1.z
        .array(exports.sharedCurves)
        .describe('Where the grow stood inside a window that ends, oldest first; none for a link onto a running grow, which is its diary.'),
}));
/**
 * A link onto a space answers its page, already clamped to the link's range
 * and stripped for a reader who is neither the owner nor a member - which is
 * what leaves the tasks and the alerts of such a page empty.
 */
exports.sharedSpace = (0, common_js_1.named)('SharedSpace', zod_1.z.object({ type: zod_1.z.literal('space'), space: exports.spaceOverview }));
exports.sharedSubject = (0, common_js_1.named)('SharedSubject', zod_1.z.discriminatedUnion('type', [exports.sharedGrow, exports.sharedSpace]));
/**
 * `GET /shared/{token}`: what the token leads to. Never the `ShareLink` itself -
 * the token is the reader's only proof, and the link's counters, its owner and
 * the rest of its settings are none of their business - so this answers the
 * window the reader is inside and the thing they came to look at.
 */
exports.sharedResolution = (0, common_js_1.named)('SharedResolution', zod_1.z.object({
    kind: common_js_1.shareKind,
    range: exports.timeRange,
    includeCameras: zod_1.z.boolean(),
    expiresAt: (0, common_js_1.instant)().nullable(),
    subject: exports.sharedSubject,
}));
/**
 * What the small HTML shell puts in its Open Graph tags and what `card.png` is
 * drawn from, so the two cannot say different things.
 */
exports.linkCard = (0, common_js_1.named)('LinkCard', zod_1.z.object({
    title: zod_1.z.string(),
    description: zod_1.z.string(),
    pageUrl: zod_1.z.string(),
    imageUrl: zod_1.z.string().describe('Absolute URL of the rendered card, for `og:image`.'),
    handle: zod_1.z.string().nullable(),
    dayNumber: zod_1.z.number().int().nullable(),
    stage: common_js_1.growthStage.nullable(),
    language: zod_1.z.string().describe("The language of the owner's account, which the card's words are written in: `de`, `en` or `es`."),
}));
