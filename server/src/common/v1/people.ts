import { Model } from 'mongoose';
import type { Entry, Person } from '@fg2/shared-types/v1';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { AccessContext } from './access.types';

/** Whoever a line names: who wrote it, and who changed it since. */
export const peopleOf = (entry: Pick<Entry, 'authorId' | 'editedBy'>): (string | null)[] => [entry.authorId, entry.editedBy];

/**
 * Whose the things in a list are, by owner, for those that are not the reader's own. The demo tour is shown them as its
 * own, because whose they are is not what it is touring.
 */
export const ownersNamed = async (
  users: Model<StoredUser>,
  ctx: Pick<AccessContext, 'isDemo' | 'userId'>,
  ownerIds: string[],
): Promise<Map<string, Person>> => {
  if (ctx.isDemo || ctx.userId === null) return new Map();

  const others = ownerIds.filter(ownerId => ownerId !== ctx.userId);
  return new Map((await peopleNamed(users, others)).map(person => [person.id, person]));
};

/**
 * Everyone a page names, once, so "Mia fed" needs no second read. Asked of the
 * ids as they are answered: a redacted line names nobody, and a page that names
 * nobody has nobody to look up.
 */
export const peopleNamed = async (users: Model<StoredUser>, ids: Iterable<string | null>): Promise<Person[]> => {
  const named = [...new Set(ids)].filter((id): id is string => id !== null);
  if (named.length === 0) return [];

  const people = await users.find({ id: { $in: named } }, { id: 1, handle: 1 }).lean<Pick<StoredUser, 'id' | 'handle'>[]>();
  return people.map(person => ({ id: person.id, handle: person.handle }));
};
