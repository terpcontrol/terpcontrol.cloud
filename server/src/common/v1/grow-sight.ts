import { Model } from 'mongoose';
import { GrowDocument, PlacementDocument } from '@database/schemas/v1/grows.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { AccessContext, Grant } from './access.types';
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
 *
 * It holds the other way round as well: a host or a member reads the grow in the
 * places that are open to them, and is told nothing of one that is not - the
 * home a guest took their grow to.
 */

/** Whose access the places are read with: a user, nobody in particular, or an administrator, to whom every place is open. */
export type Eyes = string | null | typeof EVERYWHERE;
export const EVERYWHERE = Symbol('every place');

export const eyesOf = (grant: Pick<Grant, 'grantee' | 'seesAs'>): Eyes => (grant.grantee === 'admin' ? EVERYWHERE : (grant.seesAs ?? null));

/** The same for a caller's own lists, which an administrator's are as well. */
export const eyesIn = (ctx: AccessContext): string | null => (ctx.isDemo ? ctx.demoOwnerId : ctx.userId);

type Stay = Pick<PlacementDocument, 'spaceId' | 'startedAt' | 'endedAt' | 'seenUntil'>;

export interface SightModels {
  spaces: Model<SpaceDocument>;
  memberships: Model<MembershipDocument>;
}

/** Which of these places are open to which of these people - their own, or one they are a member of, by itself or by its room -, and the room each stands in. */
export const placesFor = async (
  models: SightModels,
  people: readonly string[],
  spaceIds: readonly string[],
): Promise<{ open: (userId: string, spaceId: string) => boolean; roomOf: (spaceId: string) => string | null }> => {
  const places = await models.spaces
    .find({ id: { $in: [...new Set(spaceIds)] } }, { id: 1, ownerId: 1, roomId: 1 })
    .lean<Pick<SpaceDocument, 'id' | 'ownerId' | 'roomId'>[]>();
  const rows =
    people.length === 0
      ? []
      : await models.memberships
          .find(
            { userId: { $in: [...people] }, spaceId: { $in: places.flatMap(place => (place.roomId ? [place.id, place.roomId] : [place.id])) } },
            { userId: 1, spaceId: 1 },
          )
          .lean<Pick<MembershipDocument, 'userId' | 'spaceId'>[]>();

  const member = new Set(rows.map(row => `${row.userId} ${row.spaceId}`));
  const placeOf = new Map(places.map(place => [place.id, place]));

  return {
    open: (userId, spaceId) => {
      const place = placeOf.get(spaceId);
      return (
        place !== undefined &&
        (place.ownerId === userId || member.has(`${userId} ${place.id}`) || (place.roomId !== null && member.has(`${userId} ${place.roomId}`)))
      );
    },
    roomOf: spaceId => placeOf.get(spaceId)?.roomId ?? null,
  };
};

/**
 * The grows with their stays narrowed to what these eyes may see. To the grow's
 * owner, and to nobody in particular - their link, the public page -, a stay in
 * a place the owner lost their access to ends where that access did, and one
 * they never had access to names no place. To anybody else a stay is told
 * whole where the place is open to them, and names no place where it is not. A
 * stay that was cut keeps `seenUntil`, every other has none - which is how a
 * read tells the two apart. The stays keep their number and their order,
 * because the first of them reaches back past its beginning (`staysWith`).
 */
export const seenGrows = async <T extends { ownerId: string; placements: Stay[] }>(
  models: SightModels,
  grows: readonly T[],
  eyes: Eyes,
): Promise<T[]> => {
  const spaceIds = grows.flatMap(grow => grow.placements.flatMap(stay => (stay.spaceId === null ? [] : [stay.spaceId])));
  if (eyes === EVERYWHERE || spaceIds.length === 0) return grows.map(grow => ({ ...grow, placements: grow.placements.map(uncut) }));

  const { open } = await placesFor(models, [...new Set([...grows.map(grow => grow.ownerId), ...(eyes === null ? [] : [eyes])])], spaceIds);

  return grows.map(grow => {
    const reader = eyes === null || eyes === grow.ownerId ? null : eyes;
    return {
      ...grow,
      placements: grow.placements.map(stay =>
        stay.spaceId === null || open(reader ?? grow.ownerId, stay.spaceId) ? uncut(stay) : reader === null ? cut(stay) : hide(stay),
      ),
    };
  });
};

const uncut = <T extends Stay>(stay: T): T => ({ ...stay, seenUntil: null });

const cut = <T extends Stay>(stay: T): T => {
  const until = stay.seenUntil ?? stay.startedAt;
  if (until <= stay.startedAt) return hide(stay);

  return { ...stay, endedAt: stay.endedAt !== null && stay.endedAt < until ? stay.endedAt : until, seenUntil: until };
};

const hide = <T extends Stay>(stay: T): T => ({ ...stay, spaceId: null, seenUntil: stay.startedAt });

/** Whether anything of the places was cut for this reader (`seenGrows`). */
export const isCut = (stay: Pick<Stay, 'seenUntil'>): boolean => (stay.seenUntil ?? null) !== null;

/** A stay whose place is not told at all; one with no fixed place has none to tell. */
export const isHidden = (stay: Pick<Stay, 'spaceId' | 'seenUntil'>): boolean => stay.spaceId === null && isCut(stay);

/**
 * The stays of a grow as what was seen of the places during them: a grow that
 * has ended keeps its last placement open, as the record of where it stood, and
 * what its cameras and devices recorded afterwards is not the grow's.
 */
export const livedStays = <T extends Stay>(grow: { endedAt: Date | null; placements: readonly T[] }): T[] => {
  const over = grow.endedAt;
  return grow.placements.map(stay => (over !== null && (stay.endedAt === null || stay.endedAt > over) ? { ...stay, endedAt: over } : stay));
};

type Stood = Pick<Stay, 'spaceId' | 'startedAt' | 'endedAt'>;

/**
 * Stays in one place that follow on one another or overlap, as one: a split closes the stay of all the plants and opens
 * one for those that remained, and the grow was there all along.
 */
export const spellsOf = (stays: readonly Stood[]): Stood[] =>
  [...stays]
    .sort((one, other) => one.startedAt.getTime() - other.startedAt.getTime())
    .reduce<Stood[]>((spells, { spaceId, startedAt, endedAt }) => {
      const before = spells.find(one => one.spaceId === spaceId && (one.endedAt === null || one.endedAt >= startedAt));
      if (!before) return [...spells, { spaceId, startedAt, endedAt }];
      if (before.endedAt !== null && (endedAt === null || endedAt > before.endedAt)) before.endedAt = endedAt;
      return spells;
    }, []);

/**
 * Whether a picture taken in a place shows the grow: its shutter closed while
 * the grow stood there, and a film's last frame before it left.
 */
export const shotDuring = (stays: readonly Stood[], spaceId: string, picture: { capturedAt: Date; endsAt?: Date | null }): boolean =>
  spellsOf(stays).some(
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
