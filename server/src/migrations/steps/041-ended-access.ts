import { MigrationContext, MigrationStep } from '../migration';

interface Stay {
  id: string;
  spaceId: string | null;
  seenUntil?: Date | null;
}

interface Grow {
  id: string;
  ownerId: string;
  placements?: Stay[];
}

/**
 * Two kinds of access that ended before anything was kept of their end.
 *
 * **A guest's sight of a place.** A grow stays in a guest's host's place after the guest is gone, and tells its owner of
 * the place up to the moment their access ended (`seenUntil`, `grow-sight.ts`). Of a guest who went before this step
 * nobody wrote that moment down - the membership is simply gone -, so it is the moment of this run: they keep what they
 * could read until the upgrade, and nothing after it. The same for a stay in a place that was deleted with its account.
 *
 * **An account an administrator switched off.** Its activation code stayed, and would switch it on again. An account
 * that still waits for its code looks the same, but was never signed in to: one that owns, was let into or is signed in
 * to anything was active once, and its code goes. One with none of that is left alone, to be switched off again by hand
 * if it was meant to be.
 *
 * A stay in a place its grow's owner owns or is let into is not touched, nor is one that has its moment, nor an account
 * without a code, so a second run writes nothing.
 */
export const endedAccess: MigrationStep = {
  name: '041-ended-access',

  async run(context: MigrationContext): Promise<void> {
    await closeStays(context);
    await dropCodes(context);
  },
};

const closeStays = async (context: MigrationContext): Promise<void> => {
  const grows = await context.db
    .collection<Grow>('grows')
    .find(
      { placements: { $elemMatch: { spaceId: { $ne: null }, seenUntil: null } } },
      { projection: { id: 1, ownerId: 1, 'placements.id': 1, 'placements.spaceId': 1, 'placements.seenUntil': 1 } },
    )
    .toArray();
  if (grows.length === 0) return;

  const spaces = await context.db
    .collection<{ id: string; ownerId: string; roomId?: string | null }>('spaces')
    .find({}, { projection: { id: 1, ownerId: 1, roomId: 1 } })
    .toArray();
  const memberships = await context.db
    .collection<{ userId: string; spaceId: string }>('memberships')
    .find({}, { projection: { userId: 1, spaceId: 1 } })
    .toArray();
  const placeOf = new Map(spaces.map(space => [space.id, space]));
  const letIn = new Set(memberships.map(row => `${row.userId} ${row.spaceId}`));
  const open = (userId: string, spaceId: string): boolean => {
    const place = placeOf.get(spaceId);
    if (!place) return false;
    return place.ownerId === userId || [place.id, place.roomId].some(id => id && letIn.has(`${userId} ${id}`));
  };

  const closed = grows.flatMap(grow => {
    const spaceIds = (grow.placements ?? []).flatMap(stay =>
      stay.spaceId !== null && !stay.seenUntil && !open(grow.ownerId, stay.spaceId) ? [stay.spaceId] : [],
    );
    return spaceIds.length > 0 ? [{ id: grow.id, spaceIds: [...new Set(spaceIds)], stays: spaceIds.length }] : [];
  });

  context.count(
    'grows.staysClosed',
    closed.reduce((sum, grow) => sum + grow.stays, 0),
  );
  if (context.dryRun || closed.length === 0) return;

  await context.db.collection('grows').bulkWrite(
    closed.map(({ id, spaceIds }) => ({
      updateOne: {
        filter: { id },
        update: { $set: { 'placements.$[stay].seenUntil': context.at } },
        arrayFilters: [{ 'stay.spaceId': { $in: spaceIds }, 'stay.seenUntil': null }],
      },
    })),
  );
};

const dropCodes = async (context: MigrationContext): Promise<void> => {
  const users = context.db.collection<{ id: string; isActive: boolean; activationCode: string | null }>('users');
  const waiting = (await users.find({ isActive: false, activationCode: { $type: 'string' } }, { projection: { id: 1 } }).toArray()).map(
    user => user.id,
  );

  const traces = [
    ['spaces', 'ownerId'],
    ['devices', 'ownerId'],
    ['grows', 'ownerId'],
    ['cameras', 'ownerId'],
    ['memberships', 'userId'],
    ['sessions', 'userId'],
  ] as const;
  const once = new Set<unknown>();
  for (const [collection, field] of waiting.length > 0 ? traces : []) {
    for (const id of await context.db.collection(collection).distinct(field, { [field]: { $in: waiting } })) once.add(id);
  }
  const switchedOff = waiting.filter(id => once.has(id));

  context.count('users.codesDropped', switchedOff.length);
  if (context.dryRun || switchedOff.length === 0) return;

  await users.updateMany({ id: { $in: switchedOff } }, { $set: { activationCode: null } });
};
