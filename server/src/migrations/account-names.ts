import { mongo } from 'mongoose';
import { nameKey } from '@fg2/shared-types/v1-schemas';
import { MigrationRefusal, plural, sharingAName } from './preflight';

interface Account {
  id: string;
  email: string;
  handle: string;
  emailKey?: string;
  handleKey?: string;
  isActive?: boolean;
  createdAt?: Date;
}

const NAMES = [
  {
    field: 'email',
    key: 'emailKey',
    shared: 'The same e-mail address. The unwanted account has to go:',
    inTheDatabase: [
      '  db.users.updateOne({ id: "<unwanted id>" }, { $set: { email: "remove-<unwanted id>@example.invalid" } })',
      '  Then start again and delete that account under Admin (Verwaltung): only that takes along everything it owns.',
    ],
  },
  {
    field: 'handle',
    key: 'handleKey',
    shared: 'The same username. These may well be two people, so one of them needs another username:',
    inTheDatabase: ['  db.users.updateOne({ id: "<id>" }, { $set: { handle: "<another username>" } })', '  Then start again.'],
  },
] as const;

type Name = (typeof NAMES)[number];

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
 * Accounts whose address or username is one, whatever its case and spacing.
 * Which of them is the unwanted one, or who takes another username, is for a
 * person to say (Chris, 2026-12-23), so nothing goes on until that is done.
 * Named by id: neither name belongs in a log.
 */
export class AccountsSharingAName extends MigrationRefusal {
  constructor(shared: { name: Name; accounts: string[] }[]) {
    super(
      [
        'Refusing to start: there are accounts whose e-mail address or username differs only in case or spacing.',
        'Both are unique whatever their case and spacing. No account has been changed.',
        ...shared.flatMap(({ name, accounts }) => ['', name.shared, ...accounts.map(account => `  ${account}`)]),
        '',
        'While the previous version still runs, do it there under Admin (Verwaltung): delete the account, or change the username.',
        'Where it no longer runs, in the database:',
        ...NAMES.filter(name => shared.some(group => group.name === name)).flatMap(name => name.inTheDatabase),
        '',
        'The steps are in server/src/migrations/README.md, "Two accounts with one address or username".',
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

  const shared: { name: Name; accounts: string[] }[] = [];
  for (const name of NAMES) {
    for (const group of sharingAName(accounts, account => account[name.field])) {
      shared.push({ name, accounts: await Promise.all(group.map(described)) });
    }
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
