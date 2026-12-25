import { Query, Schema } from 'mongoose';
import { CameraOrientation, Media, MediaExportJob, MediaOverlays, MediaRender } from '@fg2/shared-types/v1';
import { logger } from '@utils/logger';
import { exportScope, mediaAspect, mediaKind, mediaQuality, mediaRenderStatus, mediaWindow } from '@fg2/shared-types/v1-schemas';
import { deleteStoredImages } from '../../image-store';
import { orientationSchema } from './cameras.schema';

/**
 * A picture or a film. The bytes are in the image store (GridFS or S3), filed
 * under this document's `id`, so the two are joined by nothing but that id.
 *
 * A picture belongs to a camera, a grow or a space, never to a device. What is
 * about none of them is `null` there and never missing: the sweeps below and the
 * cleanup delete by `$in` over a list of ids, and a `$in` holding `null` also
 * matches every document where the field is absent.
 */
type MediaRenderDocument = Omit<MediaRender, 'startedAt' | 'endedAt'> & {
  startedAt: Date | null;
  endedAt: Date | null;
};

type MediaExportDocument = Omit<MediaExportJob, 'startedAt' | 'endedAt'> & {
  startedAt: Date | null;
  endedAt: Date | null;
};

export type MediaDocument = Omit<Media, 'createdAt' | 'capturedAt' | 'endsAt' | 'render' | 'exportJob' | 'orientation'> & {
  createdAt: Date;
  capturedAt: Date;
  endsAt: Date | null;
  render: MediaRenderDocument | null;
  exportJob: MediaExportDocument | null;
  /**
   * Whether a still was taken with the light on: what the controller said its
   * light was doing at that moment, or false for a picture too dark to show
   * anything. Null where neither says - every still before this was kept, a
   * camera with no controller in a tent that was lit - which counts as lit.
   */
  lit?: boolean | null;
  /**
   * Whether a still came out without colour (`monochromeOf`): a camera in its
   * night mode, or a tent too dark to show anything. It says when the night is
   * in a place nothing else there can say it of - a smart plug's VPD goes by it
   * (ADR 0006). Null where the picture could not be read; absent on every still
   * kept before it was, and either is unknown.
   */
  monochrome?: boolean | null;
  /** Absent on a row stored before cameras could be turned, which is read as null. */
  orientation?: CameraOrientation | null;
  /**
   * The format a film's bytes are in (`FILM_FORMAT` in `film-container.ts`);
   * null on every row that is no film and on a film stored before, which the
   * timelapse builder then encodes again once.
   */
  filmFormat?: number | null;
  /**
   * The end of the span a `custom` film was asked for, which with its start is what it is a film of: `endsAt` moves to
   * the last frame where the span was still going. On a `week` film it says that the film is of a grow's part of the
   * week and where that part ends; the week's own has none. On a `phase` and a `grow` film it says that the builder keeps the film, and
   * where the phase or the grow ends in that place - the end of time (`STILL_GOING`) while it is going on; one somebody asked for has
   * none. Null for every other row, a day's included: those are known by where they begin.
   */
  spanEndsAt?: Date | null;
  /** On a film the builder keeps of a phase or a grow: whether the camera was set to show the nights in it (`phaseFilmNights`) as it was made. */
  withNights?: boolean;
  /**
   * When the first picture in a film kept of a phase or a grow, or one somebody asked for, was taken. A film of a phase or a grow is known by where its
   * span begins (`capturedAt`), which a camera hung up later knows nothing of. Absent on films made before it was kept.
   */
  framesFrom?: Date | null;
  /** On a film kept of a whole grow: how far apart its frames were chosen, in milliseconds, which goes by how long the grow had lasted. */
  framesEvery?: number;
  /**
   * The places a film shows, in the order the camera came to them; null in it for a stretch the camera stood in none. A
   * film is for those who may see every one of them (`common/v1/camera-placements.ts`). Null for every row that is no
   * film: a still's place is said by when it was taken.
   */
  filmedIn?: (string | null)[] | null;
  /** The film this one takes the place of once it is made, which is kept until then; null once it stands alone. */
  replaces?: string | null;
  /** How often a render of this row was begun, which is how one that takes the server down with it is told. */
  renderStarts?: number;
};

const overlaysSchema = new Schema<MediaOverlays>(
  {
    dayCounter: { type: Boolean, required: true, default: false },
    climate: { type: Boolean, required: true, default: false },
    entries: { type: Boolean, required: true, default: false },
  },
  { _id: false },
);

/**
 * What the composer was asked for and how far it has got. Null for a picture
 * nobody renders.
 *
 * Everything the composer added has a default, which is the plain film: a job
 * queued before there was a composer at all reads as what it was asked for
 * rather than as a document missing half its fields.
 */
const renderSchema = new Schema<MediaRenderDocument>(
  {
    status: { type: String, enum: mediaRenderStatus.options, required: true },
    framesPerSecond: { type: Number, required: true },
    watermark: { type: Boolean, required: true },
    aspect: { type: String, enum: mediaAspect.options, required: true, default: '16_9' },
    overlays: { type: overlaysSchema, required: true, default: () => ({}) },
    includeLightsOff: { type: Boolean, required: true, default: false },
    secondCameraId: { type: String, default: null },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    error: { type: String, default: null },
  },
  { _id: false },
);

/**
 * An export, and how far it has got. It sits beside `render` rather than inside
 * it because the two jobs have nothing in common but their four states: what a
 * film is rendered at says nothing about a zip, and a zip of a grow would have
 * to carry a frame rate to pretend otherwise.
 */
const exportSchema = new Schema<MediaExportDocument>(
  {
    status: { type: String, enum: mediaRenderStatus.options, required: true },
    scope: { type: String, enum: exportScope.options, required: true },
    growId: { type: String, default: null },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    error: { type: String, default: null },
  },
  { _id: false },
);

export const mediaSchema = new Schema<MediaDocument>(
  {
    id: { type: String, required: true, unique: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    kind: { type: String, enum: mediaKind.options, required: true },
    mime: { type: String, required: true },
    bytes: { type: Number, required: true },
    cameraId: { type: String, default: null },
    growId: { type: String, default: null },
    spaceId: { type: String, default: null },
    uploadedBy: { type: String, default: null },
    capturedAt: { type: Date, required: true },
    endsAt: { type: Date, default: null },
    window: { type: String, enum: mediaWindow.options, default: null },
    quality: { type: String, enum: mediaQuality.options, default: null },
    lengthSeconds: { type: Number, default: null },
    render: { type: renderSchema, default: null },
    exportJob: { type: exportSchema, default: null },
    lit: { type: Boolean, default: null },
    monochrome: { type: Boolean, default: null },
    orientation: { type: orientationSchema, default: null },
    filmFormat: { type: Number, default: null },
    spanEndsAt: { type: Date, default: null },
    withNights: { type: Boolean },
    framesFrom: { type: Date },
    framesEvery: { type: Number },
    filmedIn: { type: [String], default: null },
    replaces: { type: String, default: null },
    picturesGone: { type: Boolean },
    renderStarts: { type: Number },
  },
  { collection: 'media', versionKey: false },
);

// One picture per camera, kind, window and instant: it is what makes a still
// arriving twice one row, and what lets two cameras in one tent each keep a
// daily film. Two films of one's own choosing may begin at the same instant and
// end at different ones, as a week's own and a grow's part of it may, and a film being made may stand beside the one it
// replaces. Partial, because a photo and an avatar belong to no camera and
// several of them share the same nulls.
mediaSchema.index(
  { cameraId: 1, kind: 1, window: 1, capturedAt: 1, spanEndsAt: 1, replaces: 1 },
  { unique: true, partialFilterExpression: { cameraId: { $type: 'string' } } },
);
// The frames and the timelapses of one camera, newest first, which is both the
// read of `/frames` and how thinning and retention walk a camera's history.
mediaSchema.index({ cameraId: 1, kind: 1, capturedAt: -1 });
// The pictures of a grow and of a space, for the diary's days and the public page.
mediaSchema.index({ growId: 1, capturedAt: -1 });
mediaSchema.index({ spaceId: 1, capturedAt: -1 });
// The films still to be encoded again, which a start asks for (`filmsToRepack`):
// films only, so a start does not walk the stills to find none.
mediaSchema.index({ filmFormat: 1 }, { partialFilterExpression: { kind: 'timelapse' } });
// The films that show a camera as their second one, for retention and the deletion of stills. Partial on the kind, which
// both ask for: a filter on the field itself is one MongoDB does not see fulfilled.
mediaSchema.index({ 'render.secondCameraId': 1 }, { partialFilterExpression: { kind: 'timelapse' } });
// The composer's queue: the hourly builder drains what is queued, oldest first.
mediaSchema.index({ 'render.status': 1, createdAt: 1 });
// The same for the export worker, and what answers "is there one already?" -
// the newest export of a scope belonging to the account that asked for it.
mediaSchema.index({ uploadedBy: 1, kind: 1, createdAt: -1 });
mediaSchema.index({ 'exportJob.status': 1, createdAt: 1 });

/**
 * Pictures are deleted from half a dozen places - retention, thinning, the
 * timelapse that replaces its predecessor, the cleanup of a removed camera,
 * somebody deleting a photo from the diary. Hanging the store off the delete
 * itself is what keeps every one of them from leaving the bytes behind.
 */
type PurgingQuery = Query<unknown, unknown> & { _mediaIdsToPurge?: string[] };

async function collectMediaIds(this: PurgingQuery) {
  const doomed = await this.model.find(this.getFilter()).select({ id: 1, _id: 0 }).lean<{ id: string }[]>();
  this._mediaIdsToPurge = doomed.map(media => media.id);
}

async function purgeStoredMedia(this: PurgingQuery) {
  const mediaIds = this._mediaIdsToPurge ?? [];
  this._mediaIdsToPurge = undefined;

  // The documents are already gone; failing here would only strand the bytes,
  // which the caller can do nothing about and which must not fail its delete.
  try {
    // A delete has just run on this connection, so it carries the driver's handle.
    await deleteStoredImages(this.model.db.db!, mediaIds);
  } catch (e) {
    logger.error(`Failed deleting the stored data of ${mediaIds.length} media document(s): ${e}`);
  }
}

for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete'] as const) {
  mediaSchema.pre(operation, { query: true, document: false }, collectMediaIds);
  mediaSchema.post(operation, { query: true, document: false }, purgeStoredMedia);
}
