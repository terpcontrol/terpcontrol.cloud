import { Model } from 'mongoose';
import type { CameraStill } from '@fg2/shared-types/v1';
import { CameraView, everStoodIn, seenIn, staysIn, stillsSeen } from '@common/v1/camera-placements';
import { Span } from '@common/v1/range';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';

/**
 * The frames a cursor steps through: at most one per slot, per camera, and all
 * of them in one aggregation. The slot a picture falls in is grouped in the
 * database, because the alternative is reading a day of stills out to keep a
 * hundred of them. The Timeline draws the picture at its cursor from this.
 *
 * The one a slot answers with is its newest, which is the picture the app
 * promises: the Timeline draws the newest still taken by the cursor, and the cursor
 * at rest sits at the end of the window. Taking the oldest of each slot instead
 * left the last one - the slot the camera is still filling - answering with a
 * picture up to a whole slot old, so the tent's Timeline and the same tent's
 * overview strip named two different newest pictures, twelve minutes apart over
 * a day and eighty-four over a week. Every frame still carries the instant of
 * the picture it actually is, so nothing is dated by its slot.
 */
export const framesOf = (
  media: Model<MediaDocument>,
  cameras: readonly CameraView[],
  window: Span,
  slots: number,
): Promise<Map<string, CameraStill[]>> =>
  framesEvery(media, cameras, window, Math.max(1, Math.floor((window.endsAt.getTime() - window.startsAt.getTime()) / slots)));

/** The same frames with slots of a width of their own rather than a count of them, which is how the overview's strip cuts a day. */
export const framesEvery = async (
  media: Model<MediaDocument>,
  cameras: readonly CameraView[],
  window: Span,
  slotMs: number,
): Promise<Map<string, CameraStill[]>> => {
  if (cameras.length === 0 || window.endsAt <= window.startsAt) return new Map();

  const rows = await media.aggregate<{ _id: { cameraId: string }; mediaId: string; capturedAt: Date }>([
    { $match: stillsSeen(cameras, window) },
    { $sort: { capturedAt: 1 } },
    {
      $group: {
        _id: { cameraId: '$cameraId', slot: { $floor: { $divide: [{ $subtract: ['$capturedAt', window.startsAt] }, slotMs] } } },
        mediaId: { $last: '$id' },
        capturedAt: { $last: '$capturedAt' },
      },
    },
    { $sort: { capturedAt: 1 } },
  ]);

  const frames = new Map<string, CameraStill[]>();
  for (const row of rows) {
    const own = frames.get(row._id.cameraId) ?? [];
    frames.set(row._id.cameraId, [...own, { mediaId: row.mediaId, capturedAt: row.capturedAt.toISOString() }]);
  }

  return frames;
};

/** A camera with its time in the places asked about. */
export type ShownCamera = CameraDocument & CameraView;

/**
 * The cameras a chart of these places shows: the ones that stood there during a
 * stretch, those there now first and each oldest first. None to a reader who is
 * not shown cameras, and none that has been removed.
 */
export const shownCameras = async (
  cameras: Model<CameraDocument>,
  spaceIds: readonly string[],
  include: boolean,
  during: Span,
): Promise<ShownCamera[]> => {
  if (!include || spaceIds.length === 0) return [];

  const rows = await cameras
    .find({ ...everStoodIn(spaceIds), removedAt: null })
    .sort({ createdAt: 1, id: 1 })
    .lean<CameraDocument[]>();
  const stood = seenIn(rows, spaceIds).filter(camera => staysIn(camera, spaceIds, during).length > 0);
  const here = (camera: CameraDocument): boolean => camera.spaceId !== null && spaceIds.includes(camera.spaceId);

  return [...stood.filter(here), ...stood.filter(camera => !here(camera))];
};
