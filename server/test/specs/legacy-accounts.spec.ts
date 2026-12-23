import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { hash } from 'bcrypt';
import { mongo } from 'mongoose';
import supertest from 'supertest';
import { context, randomIp } from '../support/api';
import { databaseClient } from '../support/database-client';
import { entryPoint, SERVER_ROOT, stopChild, waitForHealthy } from '../support/infra/app';
import { freePort } from '../support/infra/ports';
import { runMigrationCli } from '../support/migration-cli';

/**
 * Signing in afterwards, as the person whose account was migrated.
 *
 * The whole way round, because that is the only thing that answers the
 * question: a legacy-shaped database, the migration command an operator runs,
 * a real server started against what it produced, and `POST /v1/sessions` for
 * every account in it. What the transform makes of one row is the unit spec's
 * job; this is whether the person gets back in.
 *
 * The accounts are the spread a database that has been written to for years
 * holds. `is_admin` and `is_active` are declared `Boolean` and are not always
 * one: every release that read this collection read it through mongoose, which
 * casts rather than compares, so a row carrying `1` or `'true'` signed in for
 * as long as the old app ran and has to sign in here.
 */

const DATABASE = 'legacy-account-spec';
const PASSWORD = 'correct horse battery';

interface Account {
  /** What it is a case of, which is also what a failure is named by. */
  key: string;
  username: string;
  is_active?: unknown;
  is_admin?: unknown;
  /** What `POST /v1/sessions` answers, and what the account is once it is in. */
  expect: { status: number; code?: string; isAdmin?: boolean };
}

const ACCOUNTS: Account[] = [
  { key: 'active as a boolean', username: 'alice@example.test', is_active: true, expect: { status: 201, isAdmin: false } },
  { key: 'active as a number', username: 'bob@example.test', is_active: 1, expect: { status: 201, isAdmin: false } },
  { key: 'active as a string', username: 'carol@example.test', is_active: 'true', expect: { status: 201, isAdmin: false } },
  { key: 'active as yes', username: 'dave@example.test', is_active: 'yes', expect: { status: 201, isAdmin: false } },

  // Refused before the migration and refused after it, in words that say which
  // of the two it is - rather than signed in and then refused every request.
  // None of them was ever sent a code, so none is told to enter one.
  { key: 'never activated', username: 'erin@example.test', is_active: false, expect: { status: 403, code: 'account_deactivated' } },
  { key: 'no flag at all', username: 'finn@example.test', expect: { status: 403, code: 'account_deactivated' } },
  { key: 'activated as no', username: 'gina@example.test', is_active: 'no', expect: { status: 403, code: 'account_deactivated' } },

  { key: 'an administrator', username: 'root-bool@example.test', is_active: true, is_admin: true, expect: { status: 201, isAdmin: true } },
  { key: 'an administrator by number', username: 'root-num@example.test', is_active: true, is_admin: 1, expect: { status: 201, isAdmin: true } },
  { key: 'an administrator by string', username: 'root-str@example.test', is_active: true, is_admin: 'true', expect: { status: 201, isAdmin: true } },
  { key: 'never an administrator', username: 'root-none@example.test', is_active: true, expect: { status: 201, isAdmin: false } },
];

/** A server of its own, serving the migrated database. Its own log directory, so it stays out of the suite's. */
const start = async (): Promise<{ url: string; stop: () => Promise<void> }> => {
  const port = await freePort();
  const entry = entryPoint();
  const child = spawn('node', [...entry.nodeArgs, entry.script], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      ...context.appEnv,
      DB_DATABASE: DATABASE,
      PORT: String(port),
      LOG_DIR: join(SERVER_ROOT, 'test', '.tmp', 'logs-legacy-accounts'),
    },
  });

  let output = '';
  child.stdout.on('data', chunk => (output += String(chunk)));
  child.stderr.on('data', chunk => (output += String(chunk)));

  const url = `http://127.0.0.1:${port}`;
  await waitForHealthy(url, child, 120_000).catch((error: Error) => {
    throw new Error(`${error.message}:\n${output}`);
  });

  return { url, stop: () => stopChild(child) };
};

/** The API rate-limits sign-ins per client address and trusts one proxy hop, so each attempt comes from its own. */
const signIn = (url: string, email: string) =>
  supertest(url).post('/v1/sessions').set('X-Forwarded-For', randomIp()).send({ email, password: PASSWORD });

let client: mongo.MongoClient;
let database: mongo.Db;
let server: { url: string; stop: () => Promise<void> };

jest.setTimeout(300_000);

beforeAll(async () => {
  client = databaseClient();
  await client.connect();
  database = client.db(DATABASE);
  await database.dropDatabase();

  // The old app hashed with bcrypt at cost 10, so the fixture's hashes are made
  // the same way: whether the stored hash still verifies is half the question.
  const passwordHash = await hash(PASSWORD, 10);
  await database.collection('users').insertMany(
    ACCOUNTS.map(account => ({
      _id: new mongo.ObjectId(),
      username: account.username,
      password: passwordHash,
      user_id: `user-${account.username.split('@')[0]}`,
      ...('is_active' in account ? { is_active: account.is_active } : {}),
      ...('is_admin' in account ? { is_admin: account.is_admin } : {}),
      __v: 0,
    })) as never[],
  );

  expect((await runMigrationCli(DATABASE)).code).toBe(0);
  server = await start();
});

afterAll(async () => {
  await server?.stop();
  await database?.dropDatabase();
  await client?.close();
});

describe('an account the old release could sign in', () => {
  it.each(ACCOUNTS)('$key', async account => {
    const response = await signIn(server.url, account.username);

    expect({ status: response.status, code: response.body?.code }).toEqual({
      status: account.expect.status,
      code: account.expect.code,
    });
    if (account.expect.status !== 201) return;

    expect(response.body.user.isAdmin).toBe(account.expect.isAdmin);

    // And it is signed in for more than the one request: an account that gets a
    // session and is then refused everything behind it is not signed in at all.
    const token = response.body.userToken.token;
    const me = await supertest(server.url).get('/v1/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);

    const listing = await supertest(server.url).get('/v1/admin/users').set('Authorization', `Bearer ${token}`);
    // An administrator stays one, and somebody who is not one is told no rather
    // than handed the answer a client reads as a dead session.
    expect(listing.status).toBe(account.expect.isAdmin ? 200 : 403);
  });

  it('signs in by the address it signed in by before', async () => {
    const rows = await database
      .collection<{ email: string; handle: string }>('users')
      .find({}, { projection: { _id: 0, email: 1 } })
      .toArray();

    // Plus the install's own administrator, which the server seeds for itself.
    expect(rows.map(row => row.email).sort()).toEqual(expect.arrayContaining(ACCOUNTS.map(account => account.username)));
  });
});

/**
 * The way out the refusal names for a server that is down, walked once: the
 * unwanted account gets an address of its own by one write, the server starts,
 * and an administrator deletes the account as any other.
 */
describe('an account whose address is that of another but for its case', () => {
  const asRoot = async () => {
    const { body } = await signIn(server.url, 'root-bool@example.test');
    return { Authorization: `Bearer ${body.userToken.token}` };
  };

  it('stops the start, and is deleted with everything it owns after the one write that is advised', async () => {
    const unwanted = 'user-bob';
    const bob = { Authorization: `Bearer ${(await signIn(server.url, 'bob@example.test')).body.userToken.token}` };
    const space = await supertest(server.url).post('/v1/spaces').set(bob).send({ kind: 'tent', name: 'Tent' }).expect(201);
    const grow = await supertest(server.url).post('/v1/grows').set(bob).send({ name: 'Run', type: 'autoflower', plants: [] }).expect(201);
    await server.stop();

    const devices = database.collection('devices');
    await devices.insertOne({
      id: 'bobs-tent',
      type: 'controller',
      ownerId: unwanted,
      spaceId: space.body.id,
      name: 'Bobs tent',
      placements: [{ spaceId: space.body.id, startedAt: new Date(), endedAt: null }],
      settings: {},
      state: { claimedAt: new Date() },
      firmware: { channel: 'stable' },
    });
    await database.collection('alarmRules').insertOne({ id: 'bobs-rule', deviceId: 'bobs-tent' });
    await database
      .collection('cameras')
      .insertOne({ id: 'bobs-camera', ownerId: unwanted, deviceId: 'bobs-tent', secret: 'camera-secret', removedAt: null });

    const users = database.collection('users');
    // As an earlier version can have moved it: the address alone, its key left behind.
    await users.updateOne({ id: unwanted }, { $set: { email: 'ALICE@example.test' } });
    await expect(start()).rejects.toThrow(/The same e-mail address\.[^]*account user-bob: [^\n]*owns 1 device\b/u);

    await users.updateOne({ id: unwanted }, { $set: { email: `remove-${unwanted}@example.invalid` } });
    server = await start();
    await supertest(server.url)
      .delete(`/v1/admin/users/${unwanted}`)
      .set(await asRoot())
      .expect(204);

    expect((await signIn(server.url, 'ALICE@example.test')).body.user.id).toBe('user-alice');
    // The device is there to be claimed again, and has nothing of the account left on it.
    expect(await devices.findOne({ id: 'bobs-tent' })).toMatchObject({ ownerId: null, spaceId: null, name: null });
    expect(await database.collection('alarmRules').countDocuments({ id: 'bobs-rule' })).toBe(0);
    for (const { name } of await database.listCollections({}, { nameOnly: true }).toArray()) {
      if (name.startsWith('legacy_')) continue;
      const left = (await database.collection(name).find().toArray()).map(row => JSON.stringify(row));
      expect([name, left.filter(row => [unwanted, space.body.id, grow.body.id, 'camera-secret'].some(value => row.includes(value)))]).toEqual([
        name,
        [],
      ]);
    }
  });
});
