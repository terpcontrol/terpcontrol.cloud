import { Model } from 'mongoose';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { AccessContext, Grant } from './access.types';
import { PlacedCamera, placeAt, placesShownBy, shotsOf } from './camera-placements';
import { EVERYWHERE, SightModels, eyesIn, eyesOf, isHidden, livedStays, placesFor, seenGrows, showsGrow } from './grow-sight';
import { clampRange, pictureOutsideRange } from './range';

/** What the lines of a grow, its phases and its pictures are narrowed by: where the hardware they name stands, and whose picture it is. */
export interface LineModels extends SightModels {
  grows: Model<GrowDocument>;
  devices: Model<StoredDevice>;
  cameras: Model<CameraDocument>;
  media: Model<MediaDocument>;
}

type LineGrow = Pick<GrowDocument, 'id' | 'ownerId' | 'placements' | 'endedAt' | 'coverMediaId' | 'filmMediaId'>;
const GROW_FIELDS = { id: 1, ownerId: 1, placements: 1, endedAt: 1, coverMediaId: 1, filmMediaId: 1 };

type Picture = Pick<MediaDocument, 'id' | 'kind' | 'cameraId' | 'growId' | 'spaceId' | 'capturedAt' | 'endsAt' | 'filmedIn'>;

/** A camera with where it stood and when: a picture is of the place it was taken in, wherever its camera hangs now. */
type Eye = Pick<CameraDocument, 'id' | 'ownerId'> & PlacedCamera;

/** How much of a grow's lines a reader is let into, which every grant says. */
export type LineReader = Pick<Grant, 'grantee' | 'seesAs' | 'includeCameras' | 'linkTo' | 'range'>;

/** The same for a caller whose own list this is: what they keep, or are let into. */
export const keeperOf = (ctx: AccessContext): LineReader => ({
  grantee: ctx.isDemo ? 'demo' : 'member',
  seesAs: eyesIn(ctx),
  includeCameras: true,
  range: { startsAt: null, endsAt: null },
});

/**
 * Lines of grows as their reader may read them. A line stays readable with the grow; what it says of a place is the
 * place's: a reader who is neither the grow's owner nor let into the place is not told where it happened, on which
 * hardware, or where the plants were moved to or from. And no line names a picture its reader would be refused.
 */
export const seenLines = async (models: LineModels, lines: readonly EntryDocument[], grant: LineReader): Promise<EntryDocument[]> => {
  const eyes = eyesOf(grant);
  const growIds = distinct(lines.map(line => line.growId));
  if (eyes === EVERYWHERE || growIds.length === 0) return [...lines];

  const pictures = await picturesNamed(models, distinct(lines.flatMap(line => (line.growId === null ? [] : line.mediaIds))));
  const shot = [...pictures.values()];
  const stored = await models.grows
    .find({ id: { $in: distinct([...growIds, ...shot.map(picture => picture.growId)]) } }, GROW_FIELDS)
    .lean<LineGrow[]>();
  const grows = new Map(stored.map(grow => [grow.id, grow]));
  if (shot.length === 0 && (eyes === null || growIds.every(growId => (grows.get(growId)?.ownerId ?? eyes) === eyes))) return [...lines];

  const cameras = await camerasOf(models, distinct([...shot, ...lines].map(one => one.cameraId)));
  const places = await placesFor(
    models,
    eyes === null ? [] : [eyes],
    [
      ...lines.flatMap(line => [line.spaceId, line.values.kind === 'move' ? line.values.spaceId : null]),
      ...stored.flatMap(grow => grow.placements.map(stay => stay.spaceId)),
      ...shot.flatMap(picture => [picture.spaceId, ...takenIn(cameras, picture)]),
      ...lines.map(line => stoodAt(cameras, line)),
    ].filter((id): id is string => id !== null),
  );
  const isOpen = (spaceId: string | null): boolean => eyes !== null && spaceId !== null && places.open(eyes, spaceId);
  // A link on a place reaches what is in that place, not every place its owner has.
  const reaches = (spaceId: string | null): boolean =>
    grant.linkTo === undefined ? isOpen(spaceId) : spaceId !== null && (spaceId === grant.linkTo || places.roomOf(spaceId) === grant.linkTo);
  // What the grow's owner saw of the places is shown through the grow to them, by their link and on its public page.
  const witnessed = shot.some(picture => picture.cameraId !== null)
    ? new Map((await seenGrows(models, stored, null)).map(grow => [grow.id, livedStays(grow)]))
    : new Map<string, LineGrow['placements']>();

  const shows = (picture: Picture, grow: LineGrow): boolean => {
    const itsOwn = picture.id === grow.coverMediaId || picture.id === grow.filmMediaId;
    if (!itsOwn && pictureOutsideRange(picture, clampRange(grant))) return false;
    if (picture.cameraId === null) {
      const of = picture.growId === null ? undefined : grows.get(picture.growId);
      return of === undefined
        ? reaches(picture.spaceId)
        : of === grow || (eyes !== null && of.ownerId === eyes) || of.placements.some(stay => reaches(stay.spaceId));
    }
    if (!grant.includeCameras) return false;

    const camera = cameras.get(picture.cameraId);
    if (!camera) return false;
    if (takenIn(cameras, picture).every(reaches) || (grant.linkTo === undefined && eyes !== null && camera.ownerId === eyes)) return true;
    if (grant.linkTo !== undefined || (eyes !== null && eyes !== grow.ownerId)) return false;

    // The grow's own film is asked by its first stretch, as the access rule asks it.
    const shots = shotsOf(camera, picture);
    return showsGrow(
      witnessed.get(grow.id) ?? [],
      picture.id === grow.filmMediaId ? shots.slice(0, 1).map(shot => ({ ...shot, endsAt: null })) : shots,
    );
  };

  return lines.map(line => {
    const grow = line.growId === null ? undefined : grows.get(line.growId);
    if (!grow) return line;

    const mediaIds = line.mediaIds.filter(mediaId => {
      const picture = pictures.get(mediaId);
      return picture === undefined || shows(picture, grow);
    });
    if (eyes === null || eyes === grow.ownerId) return { ...line, mediaIds };

    const stoodOpen = grow.placements.some(
      stay => isOpen(stay.spaceId) && stay.startedAt <= line.occurredAt && (stay.endedAt === null || stay.endedAt > line.occurredAt),
    );
    const told = line.spaceId === null ? stoodOpen : isOpen(line.spaceId);
    return {
      ...line,
      mediaIds,
      values: movedInSight(line, grow, isOpen),
      ...(told ? {} : { spaceId: null, deviceId: null, firmware: null }),
      cameraId: isOpen(stoodAt(cameras, line)) ? line.cameraId : null,
    };
  });
};

/** A move without the places its reader is not let into: neither the one the plants went to nor the one they came from. */
const movedInSight = (line: EntryDocument, grow: LineGrow, isOpen: (spaceId: string | null) => boolean): EntryDocument['values'] => {
  const { values } = line;
  if (values.kind !== 'move') return values;
  const { from: _from, ...arrived } = values;
  if (values.spaceId !== null && !isOpen(values.spaceId)) return { kind: values.kind, placementId: values.placementId, spaceId: null };

  // The stays the move closed say where from; where none is found, any of them may.
  const at = (grow.placements.find(one => one.id === values.placementId)?.startedAt ?? line.occurredAt).getTime();
  const left = grow.placements.filter(one => one.id !== values.placementId && one.endedAt?.getTime() === at);
  return (left.length > 0 ? left : grow.placements).every(one => one.spaceId === null || isOpen(one.spaceId)) ? values : arrived;
};

/**
 * A grow without what its phases, its cover and its film say of a place its reader is not let into: what a controller there was
 * set to, and what a camera there took. `seen` is the grow with its stays narrowed for that reader (`seenGrows`).
 */
export const withoutHidden = async <T extends Pick<GrowDocument, 'placements'> & Partial<GrowDocument>>(
  models: LineModels,
  grows: readonly T[],
  eyes: string,
): Promise<T[]> => {
  const partly = grows.filter(grow => grow.ownerId !== eyes && grow.placements.some(isHidden));
  if (partly.length === 0) return [...grows];

  const [devices, pictures] = await Promise.all([
    models.devices
      .find({ id: { $in: distinct(partly.flatMap(grow => (grow.phases ?? []).map(phase => phase.deviceId))) } }, { id: 1, ownerId: 1, spaceId: 1 })
      .lean<Pick<StoredDevice, 'id' | 'ownerId' | 'spaceId'>[]>(),
    picturesNamed(models, distinct(partly.flatMap(grow => [grow.coverMediaId ?? null, grow.filmMediaId ?? null]))),
  ]);
  const cameras = await camerasOf(models, distinct([...pictures.values()].map(picture => picture.cameraId)));
  const places = await placesFor(
    models,
    [eyes],
    distinct([...devices.map(device => device.spaceId), ...[...pictures.values()].flatMap(picture => takenIn(cameras, picture))]),
  );
  const reaches = (one: { ownerId: string | null; spaceId: string | null } | undefined): boolean =>
    one !== undefined && (one.ownerId === eyes || (one.spaceId !== null && places.open(eyes, one.spaceId)));
  const closed = (mediaId: string | null | undefined): boolean => {
    const picture = pictures.get(mediaId ?? '');
    if (!picture || picture.cameraId === null || cameras.get(picture.cameraId)?.ownerId === eyes) return false;
    return !takenIn(cameras, picture).every(spaceId => spaceId !== null && places.open(eyes, spaceId));
  };

  return grows.map(grow => {
    if (!partly.includes(grow)) return grow;
    const hidden = grow.placements.filter(isHidden);
    const phases = grow.phases?.map(phase => {
      const next = grow.phases!.filter(one => one.startedAt > phase.startedAt && sharesPlants(one.plantIds, phase.plantIds));
      const until = next.length > 0 ? new Date(Math.min(...next.map(one => one.startedAt.getTime()))) : null;
      const away = hidden.some(
        stay =>
          sharesPlants(stay.plantIds, phase.plantIds) &&
          (stay.endedAt === null || stay.endedAt > phase.startedAt) &&
          (until === null || stay.startedAt < until),
      );
      const itsDevice = phase.deviceId === null ? undefined : devices.find(device => device.id === phase.deviceId);
      return away && !reaches(itsDevice) ? { ...phase, deviceId: null, targets: null } : phase;
    });

    return {
      ...grow,
      ...(phases ? { phases } : {}),
      ...(closed(grow.coverMediaId) ? { coverMediaId: null } : {}),
      ...(closed(grow.filmMediaId) ? { filmMediaId: null } : {}),
    };
  });
};

const distinct = (ids: readonly (string | null)[]): string[] => [...new Set(ids.filter((id): id is string => id !== null))];

/** The places a camera's picture shows (`placesShownBy`); of a camera that is not there, none anybody could be let into. */
const takenIn = (cameras: ReadonlyMap<string, Eye>, picture: Picture): (string | null)[] => {
  const camera = picture.cameraId === null ? undefined : cameras.get(picture.cameraId);
  return camera ? placesShownBy(camera, picture) : [null];
};

/** Where the camera a line names stood when the line happened. */
const stoodAt = (cameras: ReadonlyMap<string, Eye>, line: Pick<EntryDocument, 'cameraId' | 'occurredAt'>): string | null => {
  const camera = line.cameraId === null ? undefined : cameras.get(line.cameraId);
  return camera ? placeAt(camera, line.occurredAt) : null;
};

const sharesPlants = (one: string[] | null, other: string[] | null): boolean => one === null || other === null || one.some(id => other.includes(id));

const picturesNamed = async (models: LineModels, ids: string[]): Promise<Map<string, Picture>> =>
  new Map(
    ids.length === 0
      ? []
      : (
          await models.media
            .find({ id: { $in: ids } }, { id: 1, kind: 1, cameraId: 1, growId: 1, spaceId: 1, capturedAt: 1, endsAt: 1, filmedIn: 1 })
            .lean<Picture[]>()
        ).map(picture => [picture.id, picture]),
  );

const camerasOf = async (models: LineModels, ids: string[]): Promise<Map<string, Eye>> =>
  new Map(
    ids.length === 0
      ? []
      : (await models.cameras.find({ id: { $in: ids } }, { id: 1, ownerId: 1, spaceId: 1, placements: 1 }).lean<Eye[]>()).map(camera => [
          camera.id,
          camera,
        ]),
  );
