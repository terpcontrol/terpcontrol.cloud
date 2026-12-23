import { Model, QueryFilter } from 'mongoose';
import type { AccessRange } from '@common/v1/access.types';
import { Span } from '@common/v1/range';
import type { CameraDocument, CameraPlacement } from '@database/schemas/v1/cameras.schema';
import type { MediaDocument } from '@database/schemas/v1/media.schema';
import { movedTo } from './device-placements';

/**
 * Where a camera stood, and when - which is what says whose a picture is. A
 * picture belongs to the place its camera stood in when the shutter closed and
 * to the people of that place, not to wherever the camera hangs now: a camera
 * carried from one tent to another leaves its pictures with the first
 * (Chris, 2026-12-22).
 *
 * The record is a device's (`device-placements.ts`), with one difference. A
 * device in no place has no placement; a camera's time in no place before its
 * first one is a stay of its own, with a null place, because its first stay
 * reaches back: the pictures it took on a balcony nobody named are not the
 * first tent's.
 */

/** The camera's side of it: a row from before placements were kept has none, and stood where it stands. */
export type PlacedCamera = Pick<CameraDocument, 'spaceId'> & Partial<Pick<CameraDocument, 'placements'>>;

/** A stretch a camera stood in one place, or - with a null place - in none. The end is no longer part of it. */
export interface CameraStay extends Span {
  spaceId: string | null;
}

export const EVER: Span = { startsAt: new Date(-8.64e15), endsAt: new Date(8.64e15) };

const recordOf = (camera: PlacedCamera): readonly CameraPlacement[] =>
  camera.placements?.length ? camera.placements : [{ spaceId: camera.spaceId ?? null, startedAt: EVER.startsAt, endedAt: null }];

/** A stretch of time cut up by where the camera stood, oldest first and without a gap. */
export const staysOf = (camera: PlacedCamera, span: Span = EVER): CameraStay[] => {
  const cuts = recordOf(camera).flatMap((placement, index) => [
    { spaceId: placement.spaceId, from: index === 0 ? EVER.startsAt : placement.startedAt },
    ...(placement.endedAt ? [{ spaceId: null, from: placement.endedAt }] : []),
  ]);

  return cuts
    .map(({ spaceId, from }, index) => ({
      spaceId,
      startsAt: from > span.startsAt ? from : span.startsAt,
      endsAt: cuts[index + 1] && cuts[index + 1].from < span.endsAt ? cuts[index + 1].from : span.endsAt,
    }))
    .filter(stay => stay.endsAt > stay.startsAt);
};

/** The parts of a stretch the camera stood in these places. */
export const staysIn = (camera: PlacedCamera, spaceIds: readonly (string | null)[], span?: Span): CameraStay[] =>
  staysOf(camera, span).filter(stay => spaceIds.includes(stay.spaceId));

/** Where the camera stood at an instant, which is whose a picture taken then is. */
export const placeAt = (camera: PlacedCamera, at: Date): string | null =>
  staysOf(camera, { startsAt: at, endsAt: new Date(at.getTime() + 1) })[0]?.spaceId ?? null;

/**
 * The parts of a stretch the camera stood where a grow stood: each of the
 * grow's stays - its first reaching back, as everywhere - met with the
 * camera's own in that place, oldest first.
 */
export const staysBeside = (
  camera: PlacedCamera,
  stays: readonly { spaceId: string | null; startedAt: Date; endedAt: Date | null }[],
  span: Span = EVER,
): CameraStay[] =>
  stays
    .flatMap((stay, index) => {
      const startsAt = index === 0 || stay.startedAt < span.startsAt ? span.startsAt : stay.startedAt;
      const endsAt = stay.endedAt && stay.endedAt < span.endsAt ? stay.endedAt : span.endsAt;
      return stay.spaceId !== null && endsAt > startsAt ? staysIn(camera, [stay.spaceId], { startsAt, endsAt }) : [];
    })
    .sort((one, other) => one.startsAt.getTime() - other.startsAt.getTime());

/** The places a picture shows: where its camera stood when a still was taken, and everywhere a film says it does. */
export const placesShownBy = (
  camera: PlacedCamera,
  picture: Pick<MediaDocument, 'kind' | 'capturedAt'> & Partial<Pick<MediaDocument, 'filmedIn'>>,
): (string | null)[] => {
  if (picture.kind !== 'timelapse') return [placeAt(camera, picture.capturedAt)];

  return picture.filmedIn?.length ? picture.filmedIn : [null];
};

/**
 * The stretches a picture was taken in, each in its one place: a still's instant, and of a film the time its camera
 * stood where it shows. A film nothing says it of was taken in no place.
 */
export const shotsOf = (
  camera: PlacedCamera,
  picture: Pick<MediaDocument, 'kind' | 'capturedAt'> & Partial<Pick<MediaDocument, 'endsAt' | 'filmedIn'>>,
): { spaceId: string | null; capturedAt: Date; endsAt: Date | null }[] => {
  const { capturedAt, endsAt } = picture;
  const places = placesShownBy(camera, picture);
  if (picture.kind !== 'timelapse' || places.includes(null)) return [{ spaceId: places[0], capturedAt, endsAt: endsAt ?? null }];

  return staysIn(camera, places, { startsAt: capturedAt, endsAt: endsAt ?? EVER.endsAt }).map(stay => ({
    spaceId: stay.spaceId,
    capturedAt: stay.startsAt,
    endsAt: endsAt ? stay.endsAt : null,
  }));
};

/** The places of some stays, each once, in the order the camera came to them. */
export const placesOf = (stays: readonly Pick<CameraStay, 'spaceId'>[]): (string | null)[] => [...new Set(stays.map(stay => stay.spaceId))];

/** The pictures taken inside one of these stretches; none where there is no stretch. */
export const takenDuring = (spans: readonly Span[]): QueryFilter<MediaDocument> =>
  spans.length > 0 ? { $or: spans.map(span => ({ capturedAt: { $gte: span.startsAt, $lt: span.endsAt } })) } : { capturedAt: { $in: [] } };

/** A camera and the stretches whose pictures are those of the place, the grow or the reader asking. */
export interface CameraView {
  id: string;
  stays: readonly Span[];
}

/** The cameras as these places see them; one that never stood there is not among them. */
export const seenIn = <T extends PlacedCamera & Pick<CameraDocument, 'id'>>(
  cameras: readonly T[],
  spaceIds: readonly string[],
): (T & { stays: CameraStay[] })[] =>
  cameras.map(camera => ({ ...camera, stays: staysIn(camera, spaceIds) })).filter(camera => camera.stays.length > 0);

/** The cameras as a grow sees them: over the time each stood in front of it (`staysBeside`). */
export const seenBeside = <T extends PlacedCamera & Pick<CameraDocument, 'id'>>(
  cameras: readonly T[],
  placements: Parameters<typeof staysBeside>[1],
): (T & { stays: CameraStay[] })[] =>
  cameras.map(camera => ({ ...camera, stays: staysBeside(camera, placements) })).filter(camera => camera.stays.length > 0);

/**
 * The stills of these views, inside a window whose ends both count, or inside any of several. One flat list of stretches
 * and none of an empty one, because each is a walk over the index of its own: beside a second condition on the time
 * MongoDB walks a camera's whole stay instead.
 */
export const stillsSeen = (views: readonly CameraView[], ...windows: Partial<AccessRange>[]): QueryFilter<MediaDocument> => {
  const stills = (windows.length > 0 ? windows : [{}]).flatMap(window =>
    views.flatMap(({ id, stays }) =>
      stays.flatMap(stay => {
        const from = window.startsAt && window.startsAt > stay.startsAt ? window.startsAt : stay.startsAt;
        if (from >= stay.endsAt || (window.endsAt && from > window.endsAt)) return [];

        const capturedAt = { $gte: from, $lt: stay.endsAt, ...(window.endsAt ? { $lte: window.endsAt } : {}) };
        return [{ cameraId: id, kind: 'still' as const, capturedAt }];
      }),
    ),
  );
  return stills.length > 0 ? { $or: stills } : { id: { $in: [] } };
};

/** When a camera last delivered, as a view tells it: a picture it took elsewhere is not this place's to be dated by. */
export const lastStillSeen = (camera: Pick<CameraView, 'stays'> & { state?: Pick<CameraDocument['state'], 'lastStillAt'> }): Date | null => {
  const at = camera.state?.lastStillAt ?? null;
  return at && camera.stays.some(stay => at >= stay.startsAt && at < stay.endsAt) ? at : null;
};

/** The films that show nothing but these places. A film nothing says it of shows none anybody but its owner may see. */
export const filmedOnlyIn = (spaceIds: readonly string[]): QueryFilter<MediaDocument> => ({
  'filmedIn.0': { $exists: true },
  filmedIn: { $not: { $elemMatch: { $nin: [...spaceIds] } } },
});

/** The cameras that stood in one of these places at any time, wherever they stand now. */
export const everStoodIn = (spaceIds: readonly string[]): QueryFilter<CameraDocument> => ({
  $or: [{ 'placements.spaceId': { $in: [...spaceIds] } }, { spaceId: { $in: [...spaceIds] } }],
});

/** What a camera row says of its place once it is put there, or taken out of every place: the only writer of either field. */
export const placedIn = (
  camera: PlacedCamera & Pick<CameraDocument, 'createdAt'>,
  spaceId: string | null,
  at: Date = new Date(),
): Pick<CameraDocument, 'spaceId' | 'placements'> => {
  const placements = camera.placements?.length ? camera.placements : [{ spaceId: camera.spaceId, startedAt: camera.createdAt, endedAt: null }];
  return { spaceId, placements: movedTo(placements, spaceId, at) };
};

/** Every camera of a filter put in a place, or taken out of every place (`null`). */
export const placeCameras = async (
  cameras: Model<CameraDocument>,
  filter: QueryFilter<CameraDocument>,
  spaceId: string | null,
  at: Date = new Date(),
): Promise<void> => {
  const rows = await cameras.find(filter, { id: 1, createdAt: 1, spaceId: 1, placements: 1 }).lean<CameraDocument[]>();
  for (const row of rows) await cameras.updateOne({ id: row.id }, { $set: placedIn(row, spaceId, at) });
};
