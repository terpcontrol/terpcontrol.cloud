import { Model } from 'mongoose';
import { GrowDocument, PlacementDocument } from '@database/schemas/v1/grows.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { Grant } from './access.types';
import { withSpacesInside } from './rooms';

/**
 * How much of the places a grow stood in its reader is shown.
 *
 * A guest's grow stands in somebody else's place, and it stays there after the
 * guest is gone: its host goes on seeing it (Chris, 2026-12-22). What the grow
 * tells of that place - its climate, its cameras, its alarms and devices - is
 * the place's, so its owner reads it up to the moment their access to the place
 * ended and nothing newer, and neither does anybody who reads the grow through
 * them: a link they made, its public page, an export, a film.
 *
 * Whether they still have access is asked of the place each time and is never
 * stored; what is stored is only the moment it ended (`seenUntil` on the stay).
 * A guest invited again therefore sees all of it again, and one who has no
 * access and no such moment sees nothing of the place.
 */

/** Whose access the places are read with: a user, nobody in particular, or an administrator, to whom every place is open. */
export type Eyes = string | null | typeof EVERYWHERE;
export const EVERYWHERE = Symbol('every place');

export const eyesOf = (grant: Pick<Grant, 'grantee' | 'seesAs'>): Eyes => (grant.grantee === 'admin' ? EVERYWHERE : (grant.seesAs ?? null));

type Stay = Pick<PlacementDocument, 'spaceId' | 'startedAt' | 'endedAt' | 'seenUntil'>;

/**
 * The grows with their stays narrowed to what these eyes may see: a stay in a
 * place open to neither the reader nor the grow's owner ends where the owner's
 * access did, and one they never had access to names no place. A stay that was
 * cut keeps `seenUntil`, every other has none - which is how a read tells the
 * two apart. The stays keep their number and their order, because the first of
 * them reaches back past its beginning (`staysWith`).
 */
export const seenGrows = async <T extends { ownerId: string; placements: Stay[] }>(
  models: { spaces: Model<SpaceDocument>; memberships: Model<MembershipDocument> },
  grows: readonly T[],
  eyes: Eyes,
): Promise<T[]> => {
  const spaceIds = [...new Set(grows.flatMap(grow => grow.placements.flatMap(stay => (stay.spaceId === null ? [] : [stay.spaceId]))))];
  if (eyes === EVERYWHERE || spaceIds.length === 0) return grows.map(grow => ({ ...grow, placements: grow.placements.map(uncut) }));

  const people = [...new Set([...grows.map(grow => grow.ownerId), ...(eyes === null ? [] : [eyes])])];
  const places = await models.spaces
    .find({ id: { $in: spaceIds } }, { id: 1, ownerId: 1, roomId: 1 })
    .lean<Pick<SpaceDocument, 'id' | 'ownerId' | 'roomId'>[]>();
  const rows = await models.memberships
    .find(
      { userId: { $in: people }, spaceId: { $in: places.flatMap(place => (place.roomId ? [place.id, place.roomId] : [place.id])) } },
      { userId: 1, spaceId: 1 },
    )
    .lean<Pick<MembershipDocument, 'userId' | 'spaceId'>[]>();

  const member = new Set(rows.map(row => `${row.userId} ${row.spaceId}`));
  const placeOf = new Map(places.map(place => [place.id, place]));
  const open = (userId: string, spaceId: string): boolean => {
    const place = placeOf.get(spaceId);
    return (
      place !== undefined &&
      (place.ownerId === userId || member.has(`${userId} ${place.id}`) || (place.roomId !== null && member.has(`${userId} ${place.roomId}`)))
    );
  };

  return grows.map(grow => ({
    ...grow,
    placements: grow.placements.map(stay =>
      stay.spaceId === null || open(grow.ownerId, stay.spaceId) || (eyes !== null && open(eyes, stay.spaceId)) ? uncut(stay) : cut(stay),
    ),
  }));
};

const uncut = <T extends Stay>(stay: T): T => ({ ...stay, seenUntil: null });

const cut = <T extends Stay>(stay: T): T => {
  const until = stay.seenUntil ?? stay.startedAt;
  if (until <= stay.startedAt) return { ...stay, spaceId: null, seenUntil: stay.startedAt };

  return { ...stay, endedAt: stay.endedAt !== null && stay.endedAt < until ? stay.endedAt : until, seenUntil: until };
};

/** Whether anything of the places was cut for this reader (`seenGrows`). */
export const isCut = (stay: Pick<Stay, 'seenUntil'>): boolean => (stay.seenUntil ?? null) !== null;

/**
 * The stays of a grow as what was seen of the places during them: a grow that
 * has ended keeps its last placement open, as the record of where it stood, and
 * what its cameras and devices recorded afterwards is not the grow's.
 */
export const livedStays = <T extends Stay>(grow: { endedAt: Date | null; placements: readonly T[] }): T[] => {
  const over = grow.endedAt;
  return grow.placements.map(stay => (over !== null && (stay.endedAt === null || stay.endedAt > over) ? { ...stay, endedAt: over } : stay));
};

/**
 * Whether a picture taken in a place shows the grow: its shutter closed during
 * one of these stays there, and a film's last frame was taken in the same one.
 */
export const shotDuring = (
  stays: readonly Pick<Stay, 'spaceId' | 'startedAt' | 'endedAt'>[],
  spaceId: string,
  picture: { capturedAt: Date; endsAt?: Date | null },
): boolean =>
  stays.some(
    stay =>
      stay.spaceId === spaceId &&
      stay.startedAt <= picture.capturedAt &&
      (stay.endedAt === null || (stay.endedAt > picture.capturedAt && (!picture.endsAt || picture.endsAt <= stay.endedAt))),
  );

/** Whether a camera's picture shows the grow: every stretch it is of (`shotsOf`) was taken where the grow stood then. */
export const showsGrow = (
  stays: Parameters<typeof shotDuring>[0],
  shots: readonly { spaceId: string | null; capturedAt: Date; endsAt: Date | null }[],
): boolean => shots.length > 0 && shots.every(shot => shot.spaceId !== null && shotDuring(stays, shot.spaceId, shot));

/**
 * Keeps the moment these people's access to these places ends, on every stay
 * their grows have there. Written before the membership goes, so that there is
 * never a moment with neither.
 */
export const endSight = async (
  grows: Model<GrowDocument>,
  { spaceIds, userIds, at = new Date() }: { spaceIds: readonly string[]; userIds: readonly string[]; at?: Date },
): Promise<void> => {
  if (spaceIds.length === 0 || userIds.length === 0) return;

  await grows.updateMany(
    { ownerId: { $in: userIds }, 'placements.spaceId': { $in: spaceIds } },
    { $set: { 'placements.$[stay].seenUntil': at } },
    // Nobody edited the grow, so its own write time stays.
    { arrayFilters: [{ 'stay.spaceId': { $in: spaceIds } }], timestamps: false },
  );
};

/** The same for memberships about to end: one held on a room is the way into every place standing in it. */
export const endSightWith = async (
  models: { spaces: Model<SpaceDocument>; grows: Model<GrowDocument> },
  rows: readonly Pick<MembershipDocument, 'userId' | 'spaceId'>[],
  at: Date = new Date(),
): Promise<void> => {
  for (const spaceId of new Set(rows.map(row => row.spaceId))) {
    const userIds = rows.filter(row => row.spaceId === spaceId).map(row => row.userId);
    await endSight(models.grows, { spaceIds: await withSpacesInside(models.spaces, [spaceId]), userIds, at });
  }
};
