import { Model } from 'mongoose';
import type { Person } from '@fg2/shared-types/v1';
import { namedLike, StoredUser } from '@database/schemas/v1/users.schema';

/**
 * The account an address or a username means. Case does not matter, except
 * where two accounts from before that rule differ in nothing else: each is
 * still found by its own spelling, and any third one means the account holding
 * the key. What the account may be found for - active, public - is for the
 * caller to ask of the answer: asked in the query, one twin would stand in for
 * the other.
 */
export const accountNamed = async (users: Model<StoredUser>, field: 'email' | 'handle', typed: string, select = ''): Promise<StoredUser | null> => {
  const found = await users.find(namedLike(field, typed)).select(select).lean<StoredUser[]>();

  return found.find(user => user[field] === typed) ?? found[0] ?? null;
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
