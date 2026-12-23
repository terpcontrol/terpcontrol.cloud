import { mongo } from 'mongoose';
import { nameKey } from '@fg2/shared-types/v1-schemas';
import { MigrationRefusal, plural } from './preflight';

interface Account {
  id: string;
  email: string;
  handle: string;
  emailKey?: string | null;
  handleKey?: string | null;
  isActive?: boolean;
  createdAt?: Date;
}

const NAMES = [
  { field: 'email', key: 'emailKey', said: 'e-mail address' },
  { field: 'handle', key: 'handleKey', said: 'username' },
] as const;

/** The accounts in the new shape: a database that is not migrated yet has the old one under this name, which has neither field. */
const accountsOf = (db: mongo.Db): Promise<Account[]> =>
  db
    .collection<Account>('users')
    .find(
      { email: { $type: 'string' }, handle: { $type: 'string' } },
      { projection: { _id: 0, id: 1, email: 1, handle: 1, emailKey: 1, handleKey: 1, isActive: 1, createdAt: 1 } },
    )
    .toArray();

/**
 * Accounts whose address or username is one, whatever its case. Which of them
 * is the unwanted one is for a person to say (Chris, 2026-12-23), so nothing
 * goes on until it is gone. Named by id: neither name belongs in a log.
 */
export class AccountsSharingAName extends MigrationRefusal {
  constructor(shared: { said: string; accounts: string[] }[]) {
    super(
      [
        'Refusing to start: there are accounts whose e-mail address or username differs only in upper and lower case.',
        'Both are unique whatever their case, so one account of each group has to go. No account has been changed.',
        ...shared.flatMap(({ said, accounts }) => ['', `The same ${said}:`, ...accounts.map(account => `  ${account}`)]),
        '',
        'Decide which account of each group stays, remove the others from the database (collection `users`, by `id`), then start again.',
      ].join('\n'),
    );
  }
}

export const refuseAccountsSharingAName = async (db: mongo.Db): Promise<void> => {
  const accounts = await accountsOf(db);
  const described = async ({ id, createdAt, isActive }: Account): Promise<string> => {
    const devices = await db.collection('devices').countDocuments({ ownerId: id });
    const made = createdAt ? `created ${createdAt.toISOString().slice(0, 10)}` : 'no creation date';
    return `account ${id}: ${made}, ${isActive ? 'active' : 'not activated'}, owns ${plural(devices, 'device')}`;
  };

  const shared: { said: string; accounts: string[] }[] = [];
  for (const { field, said } of NAMES) {
    const groups = new Map<string, Account[]>();
    for (const account of accounts) groups.set(nameKey(account[field]), [...(groups.get(nameKey(account[field])) ?? []), account]);
    for (const group of groups.values()) if (group.length > 1) shared.push({ said, accounts: await Promise.all(group.map(described)) });
  }
  if (shared.length > 0) throw new AccountsSharingAName(shared);
};

/**
 * Gives every account the keys its address and its username are compared by,
 * and answers how many had to be written. Asked on every start as well as by
 * step 045: an earlier version of the server knows no keys, so after a time on
 * one an account it made has none and a name it changed has the old one.
 */
export const keyAccounts = async (db: mongo.Db, dryRun: boolean): Promise<number> => {
  const wrong = (await accountsOf(db)).filter(account => NAMES.some(({ field, key }) => account[key] !== nameKey(account[field])));
  if (dryRun || wrong.length === 0) return wrong.length;

  const users = db.collection<Account>('users');
  // Out of each other's way first: one account may have taken the name another has just left, whose key still says so.
  await users.bulkWrite(wrong.map(({ id }) => ({ updateOne: { filter: { id }, update: { $set: { emailKey: id, handleKey: id } } } })));
  await users.bulkWrite(
    wrong.map(({ id, email, handle }) => ({
      updateOne: { filter: { id }, update: { $set: { emailKey: nameKey(email), handleKey: nameKey(handle) } } },
    })),
  );
  return wrong.length;
};
