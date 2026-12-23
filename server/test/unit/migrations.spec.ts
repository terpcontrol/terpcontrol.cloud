import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Schema, mongo } from 'mongoose';
import { alarmRulesSchema } from '@database/schemas/v1/alarm-rules.schema';
import { alertsSchema } from '@database/schemas/v1/alerts.schema';
import { camerasSchema } from '@database/schemas/v1/cameras.schema';
import { claimCodesSchema } from '@database/schemas/v1/claim-codes.schema';
import { deviceClassesSchema } from '@database/schemas/v1/device-classes.schema';
import { devicesSchema } from '@database/schemas/v1/devices.schema';
import { entriesSchema } from '@database/schemas/v1/entries.schema';
import { firmwareBinariesSchema } from '@database/schemas/v1/firmware-binaries.schema';
import { firmwaresSchema } from '@database/schemas/v1/firmwares.schema';
import { growsSchema } from '@database/schemas/v1/grows.schema';
import { mediaSchema } from '@database/schemas/v1/media.schema';
import { migrationsSchema } from '@database/schemas/v1/migrations.schema';
import { planTemplatesSchema } from '@database/schemas/v1/plan-templates.schema';
import { plansSchema } from '@database/schemas/v1/plans.schema';
import { spacesSchema } from '@database/schemas/v1/spaces.schema';
import { targetChangesSchema } from '@database/schemas/v1/target-changes.schema';
import { usersSchema } from '@database/schemas/v1/users.schema';
import { cameraIdOf, derivedId, planIdOf, spaceIdOf } from '@/migrations/ids';
import { grows } from '@/migrations/steps/010-grows';
import { newestRepeatedLines } from '@/migrations/steps/011-entries';
import { MigrationContext } from '@/migrations/migration';
import { MigrationRunner, RejectedRows, RunEvent, runProgress } from '@/migrations/migration-runner';
import { AccountsSharingAName } from '@/migrations/account-names';
import { StaleMigrationRecord, TwoGenerationsOfOldData } from '@/migrations/preflight';
import { MIGRATION_STEPS } from '@/migrations/steps';
import { warningsRouting } from '@/migrations/steps/015-warnings-routing';
import { measurementBand } from '@/migrations/steps/016-measurement-band';
import { entryCredentials } from '@/migrations/steps/017-entry-credentials';
import { targetRecord } from '@/migrations/steps/018-target-record';
import { workModes } from '@/migrations/steps/019-work-modes';
import { readingsStore, retiredDryersWith } from '@/migrations/steps/020-retired-dryers';
import { lightWindows } from '@/migrations/steps/021-light-windows';
import { darkGermination } from '@/migrations/steps/022-dark-germination';
import { fridgeCo2Sensor } from '@/migrations/steps/023-fridge-co2-sensor';
import { orphanedAlerts } from '@/migrations/steps/024-orphaned-alerts';
import { devicePlacements } from '@/migrations/steps/026-device-placements';
import { emptyRooms } from '@/migrations/steps/027-empty-rooms';
import { uniquePlaceNames } from '@/migrations/steps/028-unique-place-names';
import { remindersOfEndedPlaces } from '@/migrations/steps/029-reminders-of-ended-places';
import { openAlertsWhereTheDeviceStands } from '@/migrations/steps/030-open-alerts-where-the-device-stands';
import { handSetPhases } from '@/migrations/steps/031-hand-set-phases';
import { restingRemindersOfEndedGrows } from '@/migrations/steps/032-resting-reminders-of-ended-grows';
import { oneClimateAPlace } from '@/migrations/steps/033-one-climate-a-place-with-its-past';
import { fansWithoutALamp } from '@/migrations/steps/034-fans-without-a-lamp';
import { lampsDarkWhereItIsDark } from '@/migrations/steps/035-lamps-dark-where-it-is-dark';
import { co2FanWindows } from '@/migrations/steps/036-co2-fan-windows';
import { firstStill } from '@/migrations/steps/037-first-still';
import { co2AlarmAt8000 } from '@/migrations/steps/038-co2-alarm-at-8000';
import { buildsOfPastUpdates } from '@/migrations/steps/040-builds-of-past-updates';
import { endedAccess } from '@/migrations/steps/041-ended-access';
import { filmsByTheirSpan } from '@/migrations/steps/043-films-by-their-span';
import { cameraPlacements } from '@/migrations/steps/044-camera-placements';
import { accountNamesAndFormerOwners } from '@/migrations/steps/045-account-names-and-former-owners';
import { demoAccount } from '@/migrations/steps/039-demo-account';
import { configurationChangedAt } from '@/migrations/steps/046-configuration-changed-at';
import { LEGACY_DEVICE_IDS, LEGACY_USER_IDS, LegacyDatabase, seedLegacyDatabase } from '../fixtures/legacy-database';
import { MONGOD_HOOK_MS, startMongod, stopMongod } from './support/mongod';

/**
 * The migrations, run over a database in today's shapes.
 *
 * The fixture beside this spec is the input and is never updated to follow the
 * new model; what is asserted here is the output, one claim per row of the
 * transform table. A real MongoDB rather than a stub: half of what a transform
 * does is an aggregate, a rename and an upsert, and none of those has behaviour
 * a stub could show.
 *
 * It is a unit spec rather than one of the integration suite because the
 * migrations have no HTTP surface at all - they run between the application
 * being built and the server listening - so the only way to drive them is to
 * call the runner.
 */

const AT = Date.UTC(2026, 8, 17);
const DAY = 24 * 60 * 60 * 1000;

/** Every collection the migration writes, with the schema that says what belongs in it. */
const V1_SCHEMAS: Record<string, Schema> = {
  alarmRules: alarmRulesSchema,
  alerts: alertsSchema,
  cameras: camerasSchema,
  claimCodes: claimCodesSchema,
  deviceClasses: deviceClassesSchema,
  devices: devicesSchema,
  entries: entriesSchema,
  firmwareBinaries: firmwareBinariesSchema,
  firmwares: firmwaresSchema,
  grows: growsSchema,
  media: mediaSchema,
  migrations: migrationsSchema,
  planTemplates: planTemplatesSchema,
  plans: plansSchema,
  spaces: spacesSchema,
  targetChanges: targetChangesSchema,
  users: usersSchema,
};

/**
 * What a migration stamps from its own clock, which two runs of it cannot agree
 * on: the entitlement a camera is given twelve months of, the day a camera was
 * retired, the instant an alert record was made, the day a running grow was last
 * touched, the day a picture's bytes were moved into the bucket and the instant
 * a device's target record was opened. Everything
 * else a migration writes is derived from the old document, so two runs over the
 * same data produce it byte for byte.
 */
const STAMPED_BY_THE_RUN: Record<string, string[]> = {
  alerts: ['createdAt'],
  cameras: ['entitlement.validUntil', 'removedAt'],
  devices: ['configurationChangedAt'],
  grows: ['updatedAt'],
  'imagedata.files': ['uploadDate'],
  targetChanges: ['at'],
};

type Document = Record<string, unknown>;
type Snapshot = Record<string, Document[]>;

let server: MongoMemoryServer;
let connection: Connection;
let fixture: LegacyDatabase;

const db = (): mongo.Db => connection.db!;
const collection = <T extends mongo.Document>(name: string) => db().collection<T>(name);
const one = <T extends mongo.Document>(name: string, filter: mongo.Filter<T>) => collection<T>(name).findOne(filter) as Promise<T | null>;
const names = async (database: mongo.Db = db()): Promise<string[]> =>
  (await database.listCollections({}, { nameOnly: true }).toArray()).map(entry => entry.name);

beforeAll(async () => {
  server = await startMongod();
  connection = mongoose.createConnection(server.getUri('migration-spec'));
  await connection.asPromise();

  // Index building off: these models exist only to say what a stored document
  // has to look like, and building their unique indexes here would be the
  // server's job rather than this spec's.
  for (const [name, schema] of Object.entries(V1_SCHEMAS)) connection.model(name, schema.clone().set('autoIndex', false), name);
}, MONGOD_HOOK_MS);

afterAll(async () => {
  await connection?.dropDatabase();
  await connection?.close();
  await stopMongod(server);
});

beforeEach(async () => {
  for (const existing of await db().collections()) await existing.drop();
  fixture = await seedLegacyDatabase(connection, AT);
});

// The fixture holds rows on purpose that no transform can take, so a run of it
// stops on them unless it is told that leaving them behind is the intention.
// That refusal has a test of its own; everything else here is about what a
// complete run produces.
const migrate = () => new MigrationRunner(connection).run({ dryRun: false, allowRejects: true });

/**
 * Everything in a database, ordered so two of them can be compared.
 *
 * `_id` is dropped where mongoose invented one: an upsert draws a new ObjectId
 * every time, so two runs over the same data can never share one. What names a
 * document is its `id`, which every transform derives from the old document.
 */
const snapshotOf = async (database: mongo.Db, { acrossRuns = false }: { acrossRuns?: boolean } = {}): Promise<Snapshot> => {
  const snapshot: Snapshot = {};

  for (const name of (await names(database)).sort()) {
    // The record of the run itself: its durations and counts say how the
    // migration went, not what the database holds.
    if (acrossRuns && name === 'migrations') continue;

    const documents = (await database.collection(name).find({}).toArray()) as Document[];
    snapshot[name] = documents
      .map(document => ({ key: keyOf(document), document }))
      .sort((left, right) => left.key.localeCompare(right.key))
      .map(entry => comparable(name, entry.document, acrossRuns));
  }

  return snapshot;
};

/** What names a document within its collection: its `id`, a bucket file's name, or a chunk's file and number. */
const keyOf = (document: Document): string =>
  typeof document.id === 'string' ? document.id : `${String(document.files_id ?? document._id)}:${String(document.n ?? '')}`;

const comparable = (collectionName: string, document: Document, acrossRuns: boolean): Document => {
  const copy = { ...document };
  if (copy._id instanceof mongo.ObjectId) delete copy._id;
  if (acrossRuns) for (const path of STAMPED_BY_THE_RUN[collectionName] ?? []) drop(copy, path.split('.'));
  return copy;
};

const drop = (document: Document, path: string[]): void => {
  const [head, ...rest] = path;
  if (rest.length === 0) delete document[head];
  else if (document[head] !== null && typeof document[head] === 'object') drop(document[head] as Document, rest);
};

/**
 * A migration that dies in the middle of its work, which is the one thing a
 * resumable copy has to survive. The step keeps doing exactly what it does -
 * the rename, the reads, the transform - and stops after it has written a few
 * of its documents, with those documents already in the database and its own
 * record not yet written.
 */
const killPartWay = (name: string, afterWrites: number): (() => void) => {
  const index = MIGRATION_STEPS.findIndex(step => step.name === name);
  const original = MIGRATION_STEPS[index];

  MIGRATION_STEPS[index] = {
    name,
    async run(context: MigrationContext): Promise<void> {
      const write = context.write.bind(context);
      let left = afterWrites;

      (context as { write: MigrationContext['write'] }).write = async (target, document) => {
        await write(target, document);
        if (--left > 0) return;
        await context.flushAll();
        throw new Error('the process was killed part-way through');
      };

      await original.run(context);
    },
  };

  return () => {
    MIGRATION_STEPS[index] = original;
  };
};

/** A scratch database of its own, seeded and migrated, snapshotted and then dropped. */
const migratedScratchDatabase = async (name: string, killIn: string | null): Promise<Snapshot> => {
  const scratch = mongoose.createConnection(server.getUri(name));
  await scratch.asPromise();

  try {
    await seedLegacyDatabase(scratch, AT);

    if (killIn) {
      const restore = killPartWay(killIn, 5);
      try {
        await expect(new MigrationRunner(scratch).run({ dryRun: false, allowRejects: true })).rejects.toThrow(/killed part-way/u);
      } finally {
        restore();
      }
    }

    await new MigrationRunner(scratch).run({ dryRun: false, allowRejects: true });
    return await snapshotOf(scratch.db!, { acrossRuns: true });
  } finally {
    await scratch.dropDatabase();
    await scratch.close();
  }
};

describe('a dry run', () => {
  it('reports what it would do and writes nothing at all', async () => {
    const before = await names();
    const report = await new MigrationRunner(connection).run({ dryRun: true, allowRejects: true });

    expect(report.dryRun).toBe(true);
    expect(report.applied.map(outcome => outcome.name)).toHaveLength(MIGRATION_STEPS.length);
    expect(report.applied.find(outcome => outcome.name === '002-users')?.stats['users.written']).toBe(fixture.counts.users);

    expect((await names()).sort()).toEqual(before.sort());
    expect(await collection('spaces').countDocuments()).toBe(0);
    expect(await collection('migrations').countDocuments()).toBe(0);
  });

  it('reports the same rejects the real run reports, because that is what the rehearsal is read for', async () => {
    const described = (run: { applied: { name: string; rejects: { source: string; id: string; dropped: boolean }[] }[] }): string[] =>
      run.applied.flatMap(outcome => outcome.rejects.map(reject => `${outcome.name} ${reject.source}/${reject.id} ${reject.dropped}`));

    const rehearsed = await new MigrationRunner(connection).run({ dryRun: true, allowRejects: true });

    expect(described(await migrate())).toEqual(described(rehearsed));
  });

  it('runs every transform even where the real run would stop, because that is what it is read for', async () => {
    // Without being told that the rows may be left behind, exactly as an
    // operator runs it the first time. A rehearsal that stopped at the first
    // step with a reject in it would name that step's rows and say nothing
    // whatsoever about the transforms after it - which is the report the
    // decision to set --allow-rejects is made from.
    const rehearsed = await new MigrationRunner(connection).run({ dryRun: true });

    expect(rehearsed.applied.map(outcome => outcome.name)).toHaveLength(MIGRATION_STEPS.length);
    expect(rehearsed.applied.filter(outcome => outcome.rejectCount > 0).map(outcome => outcome.name)).toEqual(['003-fleet', '005-devices']);
    expect(await collection('migrations').countDocuments()).toBe(0);

    // And the real run still stops at the first of them.
    await expect(new MigrationRunner(connection).run({ dryRun: false })).rejects.toThrow(RejectedRows);
  });
});

describe('the procedure', () => {
  it('moves every old collection aside and leaves it untouched', async () => {
    await migrate();

    for (const [name, count] of Object.entries(fixture.counts)) {
      if (name.startsWith('imagedata.')) continue;
      expect(await collection(`legacy_${name}`).countDocuments()).toBe(count);
    }
  });

  it('records each migration with its counts, and applies it once', async () => {
    await migrate();

    const record = await one<{ durationMs: number; stats: Record<string, number> }>('migrations', { name: '011-entries' });
    expect(record?.stats['entries.read']).toBe(fixture.counts.devicelogs);
    expect(typeof record?.durationMs).toBe('number');
    expect(await collection('migrations').countDocuments()).toBe(MIGRATION_STEPS.length);

    const second = await migrate();
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toHaveLength(MIGRATION_STEPS.length);
  });

  it('says what it is doing while it does it, and not only once it is over', async () => {
    const lines: string[] = [];
    const watch = (event: RunEvent) => lines.push(runProgress(event).line);

    await new MigrationRunner(connection).run({ dryRun: false, allowRejects: true, watch });

    // Before the first step rather than after the last: a step that names
    // itself as it starts is what a run of four minutes has instead of silence.
    expect(lines[0]).toBe(`Migrations: ${MIGRATION_STEPS.length} of ${MIGRATION_STEPS.length} to apply; checking the database first`);
    const started = lines.indexOf(`Migration ${MIGRATION_STEPS[0].name} starting (1 of ${MIGRATION_STEPS.length})`);
    const applied = lines.findIndex(line => line.startsWith(`Migration ${MIGRATION_STEPS[0].name} applied in `));
    expect(started).toBeGreaterThan(0);
    expect(applied).toBe(started + 1);
    expect(lines[lines.length - 1]).toMatch(new RegExp(`^Migrations: finished; ${MIGRATION_STEPS.length} migrations applied in \\d+ ms`, 'u'));

    // The line that tells an already-migrated database from one the server
    // never looked at. Before it there was nothing to tell them apart by.
    const second: string[] = [];
    await new MigrationRunner(connection).run({ dryRun: false, allowRejects: true, watch: event => second.push(runProgress(event).line) });
    expect(second).toEqual([`Migrations: nothing to do; all ${MIGRATION_STEPS.length} of them have already been applied`]);
  });

  it('names the step it stopped at, so a log that ends in a failure says how far it got', async () => {
    const lines: string[] = [];
    const restore = killPartWay('004-spaces', 2);

    try {
      await expect(
        new MigrationRunner(connection).run({ dryRun: false, allowRejects: true, watch: event => lines.push(runProgress(event).line) }),
      ).rejects.toThrow(/killed part-way/u);
    } finally {
      restore();
    }

    expect(lines).toContain('Migrations: stopped at 004-spaces; nothing after that was written');
    expect(lines.filter(line => /^Migration 00[123].* applied in /u.test(line))).toHaveLength(3);
  });

  it('refuses a record that says everything has run over a database still in the old shapes', async () => {
    // What a restore leaves behind: `mongorestore --drop` drops only the
    // collections the archive carries, so the record of this release survives a
    // dump taken before it and claims a migration that never touched this data.
    await collection('migrations').insertMany(MIGRATION_STEPS.map(step => ({ id: `migration-${step.name}`, name: step.name, rejectCount: 0 })));

    await expect(migrate()).rejects.toThrow(/still hold what the previous release wrote: users, devices/u);
    expect((await names()).filter(name => name.startsWith('legacy_'))).toEqual([]);
  });

  it('has nothing to say against a record that matches the database it was written for', async () => {
    await migrate();

    // The same complete record, and this time the collections behind it really
    // are the new ones, so the second boot goes through in silence.
    await expect(migrate()).resolves.toMatchObject({ applied: [] });
  });

  it('leaves an empty collection where it is, because there is nothing there to migrate', async () => {
    // A fresh install, where mongoose has created the collections its models
    // declare an index on and nothing has ever been written into them.
    for (const existing of await db().collections()) await existing.drop();
    for (const name of ['users', 'devices', 'devicelogs', 'images']) await db().createCollection(name);

    await migrate();

    expect((await names()).filter(name => name.startsWith('legacy_'))).toEqual([]);
    expect(await names()).toEqual(expect.arrayContaining(['users', 'devices']));
  });
});

describe('what the migration wrote', () => {
  it('counts out against what the fixture put in', async () => {
    await migrate();

    const counted = async (name: string): Promise<number> => collection(name).countDocuments();

    expect({
      users: await counted('users'),
      devices: await counted('devices'),
      deviceClasses: await counted('deviceClasses'),
      firmwares: await counted('firmwares'),
      firmwareBinaries: await counted('firmwareBinaries'),
      claimCodes: await counted('claimCodes'),
      spaces: await counted('spaces'),
      plans: await counted('plans'),
      alarmRules: await counted('alarmRules'),
      alerts: await counted('alerts'),
      cameras: await counted('cameras'),
      planTemplates: await counted('planTemplates'),
      grows: await counted('grows'),
      entries: await counted('entries'),
      media: await counted('media'),
    }).toEqual({
      users: fixture.counts.users,
      devices: fixture.counts.devices,
      deviceClasses: fixture.counts.deviceclasses,
      firmwares: fixture.counts.devicefirmwares,
      // The row from before the file name was stored is not reachable over OTA.
      firmwareBinaries: fixture.counts.devicefirmwarebinaries - 1,
      // The code that names no device claims nothing.
      claimCodes: fixture.counts.claimcodes - 1,
      // One per claimed device; the device nobody has ever seen gets none.
      spaces: 6,
      // The three devices whose plan has steps, running or not.
      plans: 3,
      // Three on the tent's readings and one per output an alarm can watch.
      alarmRules: 8,
      // One per alarm standing triggered: the warm tent, and the racing fan.
      alerts: 2,
      // A stream each for the tent, the fridge, the unnamed controller and the
      // demo tent, and a retired one for the fan, whose stills outlived the
      // camera they came from.
      cameras: 5,
      planTemplates: fixture.counts.recipetemplates,
      grows: 3,
      // Every line that is still in the collection is one somebody kept.
      entries: fixture.counts.devicelogs,
      media: fixture.counts.images,
    });
  });

  it('starts the collections the model deliberately does not carry over empty', async () => {
    await migrate();

    for (const name of ['shareLinks', 'chartViews', 'passwordResets', 'plants', 'memberships', 'invites', 'follows', 'reminders', 'schemes']) {
      expect(await collection(name).countDocuments()).toBe(0);
    }
  });

  it('writes documents the schema of their own collection accepts', async () => {
    await migrate();

    for (const name of Object.keys(V1_SCHEMAS)) {
      for (const document of await collection(name).find({}).toArray()) {
        const invalid = await connection
          .model(name)
          .hydrate(document)
          .validate()
          .then(
            () => null,
            (error: Error) => error,
          );
        expect(invalid && `${name}/${String(document.id)}: ${invalid.message}`).toBeFalsy();
      }
    }
  });
});

describe('the pictures written before the image store', () => {
  it('moves the bytes into the bucket and takes them off the document', async () => {
    await migrate();

    expect(await one('legacy_images', { image_id: fixture.images.inline, data: { $exists: true } })).toBeNull();
    expect(await one('imagedata.files', { _id: fixture.images.inline as never })).not.toBeNull();
    expect((await one<{ bytes: number }>('media', { id: fixture.images.inline }))?.bytes).toBeGreaterThan(0);
  });
});

describe('users', () => {
  it('renames the fields and gives every account a handle of its own', async () => {
    await migrate();

    const ada = await one<{ email: string; passwordHash: string; handle: string; isAdmin: boolean }>('users', { id: LEGACY_USER_IDS.ada });
    expect(ada?.email).toBe('ada@example.test');
    expect(ada?.handle).toBe('ada');
    expect(ada?.isAdmin).toBe(false);
    expect(ada?.passwordHash).toMatch(/^\$2b\$/u);

    // Off until configured, rather than filled in with the sign-in address.
    expect(await one<{ notifications: { channels: { email: string | null } } }>('users', { id: LEGACY_USER_IDS.ada })).toMatchObject({
      notifications: { channels: { email: null } },
    });
  });

  it('reads a flag the way the release that wrote it read it', async () => {
    await migrate();

    const flags = async (id: string) => one<{ isActive: boolean; isAdmin: boolean }>('users', { id });

    // Everything that ever read these rows read them through mongoose, which
    // casts to a boolean rather than comparing: an account stored with `1` or
    // `'true'` signed in for as long as the old app ran, so it signs in here.
    expect(await flags(LEGACY_USER_IDS.activeAsNumber)).toMatchObject({ isActive: true, isAdmin: false });
    expect(await flags(LEGACY_USER_IDS.activeAsString)).toMatchObject({ isActive: true, isAdmin: false });
    expect(await flags(LEGACY_USER_IDS.adminAsNumber)).toMatchObject({ isActive: true, isAdmin: true });

    // And an account the old app refused is still refused: the flag defaulted
    // to false where it was declared, and no flag at all is that default.
    expect(await flags(LEGACY_USER_IDS.withoutFlags)).toMatchObject({ isActive: false, isAdmin: false });
    expect(await flags(LEGACY_USER_IDS.inactive)).toMatchObject({ isActive: false, isAdmin: false });
    expect(await flags(LEGACY_USER_IDS.admin)).toMatchObject({ isActive: true, isAdmin: true });
  });

  it('refuses to run at all when two accounts share one user_id', async () => {
    await collection('users').insertOne({ username: 'clone@example.test', password: 'x', user_id: LEGACY_USER_IDS.ada });

    await expect(migrate()).rejects.toThrow(/share one user_id/u);
    expect(await names()).not.toContain('legacy_users');
  });

  it('gives every migrated account the warnings row of its grid', async () => {
    await migrate();

    expect(await one<{ notifications: { routing: { warnings: string[] } } }>('users', { id: LEGACY_USER_IDS.ada })).toMatchObject({
      notifications: { routing: { warnings: [] } },
    });
  });
});

/**
 * The step for the accounts migrated before the row existed, run on its own
 * over a database the rest of the run has already built.
 */
describe('the warnings row of the routing grid', () => {
  const routingOf = async (id: string) =>
    (await one<{ notifications: { routing: Record<string, string[]> } }>('users', { id }))?.notifications.routing;

  it('adds the row where it is missing and leaves an account that has one alone', async () => {
    await migrate();
    await collection('users').updateOne({ id: LEGACY_USER_IDS.ada }, { $unset: { 'notifications.routing.warnings': '' } });
    await collection('users').updateOne({ id: LEGACY_USER_IDS.admin }, { $set: { 'notifications.routing.warnings': ['email'] } });
    expect(await routingOf(LEGACY_USER_IDS.ada)).not.toHaveProperty('warnings');

    const context = new MigrationContext(db(), false, new Date(AT));
    await warningsRouting.run(context);

    expect(await routingOf(LEGACY_USER_IDS.ada)).toMatchObject({ alerts: [], warnings: [] });
    expect(await routingOf(LEGACY_USER_IDS.admin)).toMatchObject({ warnings: ['email'] });
    expect(context.stats).toMatchObject({ 'users.warningsRowAdded': 1 });
  });

  it('writes nothing in a rehearsal', async () => {
    await migrate();
    await collection('users').updateOne({ id: LEGACY_USER_IDS.ada }, { $unset: { 'notifications.routing.warnings': '' } });

    await warningsRouting.run(new MigrationContext(db(), true, new Date(AT)));

    expect(await routingOf(LEGACY_USER_IDS.ada)).not.toHaveProperty('warnings');
  });
});

describe('the CO2 sensor of a fridge', () => {
  const hardwareOf = async (id: string) => (await one<{ state: { hardware: Record<string, string> } }>('devices', { id }))?.state.hardware;

  it('clears a fridge’s stale report and leaves a controller’s alone', async () => {
    await collection('devices').insertMany([
      { id: 'fridge-stale', type: 'fridge', state: { hardware: { co2: 'off', sockets: 'none' } } },
      { id: 'controller-without', type: 'controller', state: { hardware: { co2: 'off' } } },
    ]);

    await fridgeCo2Sensor.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await hardwareOf('fridge-stale')).toEqual({ co2: 'off', sockets: 'none' });

    const context = new MigrationContext(db(), false, new Date(AT));
    await fridgeCo2Sensor.run(context);

    expect(await hardwareOf('fridge-stale')).toEqual({ sockets: 'none' });
    expect(await hardwareOf('controller-without')).toEqual({ co2: 'off' });
    expect(context.stats).toMatchObject({ 'devices.fridgeCo2ReportCleared': 1 });
  });
});

describe('a fan given a lamp', () => {
  const documentOf = async (id: string) => (await one<{ configuration: Record<string, unknown> | null }>('devices', { id }))?.configuration;

  it('takes the lamp´s sections out of a fan, leaves a controller´s and the fan´s targets alone, and finds nothing a second time', async () => {
    const targets = { day: { temperature: 25, humidity: 50, max_speed: 100 }, night: { temperature: 20, humidity: 50, max_speed: 60 } };
    await collection('devices').insertMany([
      { id: 'fan-given-a-lamp', type: 'fan', configuration: { mode: 3, ...targets, lights: { limit: 100 }, daynight: { day: 21600, night: 64800 } } },
      { id: 'fan-as-it-came', type: 'fan', configuration: { mode: 0, ...targets } },
      { id: 'fan-never-heard', type: 'fan', configuration: null },
      { id: 'controller', type: 'controller', configuration: { ...targets, lights: { limit: 80 }, daynight: { day: 21600, night: 64800 } } },
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await fansWithoutALamp.run(rehearsal);
    expect(rehearsal.stats).toEqual({ 'devices.fanLampSectionsRemoved': 1, rejected: 0 });
    expect(await documentOf('fan-given-a-lamp')).toHaveProperty('lights');

    const context = new MigrationContext(db(), false, new Date(AT));
    await fansWithoutALamp.run(context);
    expect(await documentOf('fan-given-a-lamp')).toEqual({ mode: 3, ...targets });
    expect(await documentOf('fan-as-it-came')).toEqual({ mode: 0, ...targets });
    expect(await documentOf('fan-never-heard')).toBeNull();
    expect(await documentOf('controller')).toMatchObject({ lights: { limit: 80 }, daynight: { day: 21600, night: 64800 } });
    expect(context.stats).toEqual({ 'devices.fanLampSectionsRemoved': 1, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await fansWithoutALamp.run(again);
    expect(again.stats).toEqual({ 'devices.fanLampSectionsRemoved': 0, rejected: 0 });
  });
});

describe('a fan slowed for a socket´s CO2', () => {
  const HOUR = 3600;
  const CLOCK = { zone: 'Europe/Berlin', offset: 120 };
  const socket = (id: string, fan: string, configuration: Record<string, unknown> = {}) => ({
    id,
    type: 'plug',
    scheduleClock: CLOCK,
    configuration: {
      workmode: 'co2',
      usedaynight: true,
      // Doses by day, from 20:00 to 08:00 in German summer time.
      daynight: { day: 18 * HOUR, night: 6 * HOUR, floating: false },
      co2: { mode: 'periodic', period: 60, duration: 15, on: 823, off: 1101 },
      fan: JSON.stringify({ device_id: fan, speed: 3 }),
      ...configuration,
    },
  });
  // What the old app wrote: everything but the socket's day and night.
  const oldSection = (plug: string) => ({ device_id: plug, speed: 3, usedaynight: true, period: 60, duration: 15 });
  const fan = (id: string, co2inject?: Record<string, unknown>) => ({
    id,
    type: 'fan',
    scheduleClock: null,
    configuration: { mode: 0, day: { fixed_speed: 20 }, night: { fixed_speed: 24 }, ...(co2inject ? { co2inject } : {}) },
  });
  const deviceOf = (id: string) => one<Record<string, any>>('devices', { id });
  const sectionOf = async (id: string) => (await deviceOf(id))?.configuration?.co2inject;
  const window = (plug: string) => ({ device_id: plug, speed: 3, usedaynight: 1, day: 18 * HOUR, night: 6 * HOUR, period: 60, duration: 15 });

  it('gives a coupled fan its socket´s window, couples a fan the old app left uncoupled, and writes nothing the second time', async () => {
    await collection('devices').insertMany([
      socket('socket-by-day', 'fan-of-day'),
      fan('fan-of-day', oldSection('socket-by-day')),
      // Cleared by the old app after it had been written, while the socket still names it.
      socket('socket-raced', 'fan-raced'),
      fan('fan-raced', {}),
      // Constant dosing slows no fan.
      socket('socket-constant', 'fan-of-constant', { co2: { mode: 'const', period: 60, duration: 10, on: 600, off: 1000 } }),
      fan('fan-of-constant', oldSection('socket-constant')),
      // Names a socket that names another fan.
      fan('fan-let-go', oldSection('socket-by-day')),
      fan('fan-alone'),
      { id: 'fan-never-heard', type: 'fan', configuration: null },
      socket('socket-of-a-silent-fan', 'fan-never-heard'),
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await co2FanWindows.run(rehearsal);
    expect(await sectionOf('fan-of-day')).toEqual(oldSection('socket-by-day'));

    const context = new MigrationContext(db(), false, new Date(AT));
    await co2FanWindows.run(context);
    expect(await sectionOf('fan-of-day')).toEqual(window('socket-by-day'));
    expect((await deviceOf('fan-of-day'))?.scheduleClock).toEqual(CLOCK);
    // The rest of the fan's document is its own.
    expect((await deviceOf('fan-of-day'))?.configuration.night).toEqual({ fixed_speed: 24 });
    expect(await sectionOf('fan-raced')).toEqual(window('socket-raced'));
    expect(await sectionOf('fan-of-constant')).toEqual({});
    expect((await deviceOf('fan-of-constant'))?.scheduleClock).toBeNull();
    expect(await sectionOf('fan-let-go')).toEqual({});
    expect(await sectionOf('fan-alone')).toBeUndefined();
    expect((await deviceOf('fan-never-heard'))?.configuration).toBeNull();
    expect(context.stats).toMatchObject({
      'devices.fanWindowWritten': 2,
      'devices.fanNotSlowed': 1,
      'devices.fanLetGo': 1,
      'devices.written': 4,
      rejected: 0,
    });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await co2FanWindows.run(again);
    expect(again.stats['devices.written'] ?? 0).toBe(0);
  });

  it('lets the socket that doses in windows have a fan two sockets name', async () => {
    await collection('devices').insertMany([
      socket('a-socket-constant', 'shared-fan', { co2: { mode: 'const' } }),
      socket('b-socket-periodic', 'shared-fan'),
      socket('c-socket-periodic', 'shared-fan', { daynight: { day: 4 * HOUR, night: 22 * HOUR } }),
      fan('shared-fan', oldSection('a-socket-constant')),
    ]);

    const context = new MigrationContext(db(), false, new Date(AT));
    await co2FanWindows.run(context);
    expect(await sectionOf('shared-fan')).toEqual(window('b-socket-periodic'));
    expect(context.stats).toMatchObject({ 'devices.fanNamedTwice': 2 });
  });

  it('carries a coupling the old app wrote through the whole run', async () => {
    // As the old cloud stores it: the documents as strings, the fan's section without the socket's day and night.
    const legacy = (id: string, type: string, configuration: Record<string, unknown>, serial: number) => ({
      device_id: id,
      username: `mqtt-${id}`,
      password: 'x',
      class_id: `class-${type}`,
      device_type: type,
      owner_id: LEGACY_USER_IDS.ada,
      name: id,
      configuration: JSON.stringify(configuration),
      serialnumber: 100 + serial,
      lastseen: AT,
      current_firmware: `fw-${type}`,
      fwupdate_start: 0,
      fwupdate_end: 0,
      __v: 0,
    });
    const plug = socket('legacy-socket', 'legacy-fan');
    await collection('devices').insertMany([
      legacy(
        'legacy-socket',
        'plug',
        { ...plug.configuration, daynight: { ...plug.configuration.daynight, day_duration: 86400, light_duration: 43200 } },
        1,
      ),
      legacy('legacy-fan', 'fan', { ...fan('legacy-fan', oldSection('legacy-socket')).configuration, mode_str: '0' }, 2),
    ]);

    await migrate();

    expect(await sectionOf('legacy-fan')).toEqual(window('legacy-socket'));
  });
});

describe('a lamp module where the place germinates or dries', () => {
  const lampOf = async (id: string) => one<{ configuration: { limit: number }; limitBeforeDark?: number | null }>('devices', { id });

  it('puts each lamp of a dark place to nothing, its brightness kept, leaves the others, and finds nothing a second time', async () => {
    await collection('devices').insertMany([
      { id: 'germinating', type: 'controller', spaceId: 'tent', configuration: { workmode: 'breed' }, baseWorkmode: 'breed' },
      { id: 'lamp-lit', type: 'light', spaceId: 'tent', configuration: { limit: 80 }, limitBeforeDark: null },
      { id: 'lamp-set-since', type: 'light', spaceId: 'tent', configuration: { limit: 60 }, limitBeforeDark: 100 },
      { id: 'drying', type: 'fridge', spaceId: 'box', configuration: { workmode: 'dry' }, baseWorkmode: 'small' },
      { id: 'lamp-in-the-box', type: 'light', spaceId: 'box', configuration: { limit: 100 } },
      { id: 'lit-place', type: 'controller', spaceId: 'veg', configuration: { workmode: 'small' }, baseWorkmode: 'small' },
      { id: 'lamp-in-veg', type: 'light', spaceId: 'veg', configuration: { limit: 100 } },
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await lampsDarkWhereItIsDark.run(rehearsal);
    expect(rehearsal.stats).toEqual({ 'devices.lampsDarkened': 2, rejected: 0 });
    expect((await lampOf('lamp-lit'))?.configuration.limit).toBe(80);

    const context = new MigrationContext(db(), false, new Date(AT));
    await lampsDarkWhereItIsDark.run(context);
    expect(await lampOf('lamp-lit')).toMatchObject({ configuration: { limit: 0 }, limitBeforeDark: 80 });
    expect(await lampOf('lamp-in-the-box')).toMatchObject({ configuration: { limit: 0 }, limitBeforeDark: 100 });
    expect(await lampOf('lamp-set-since')).toMatchObject({ configuration: { limit: 60 }, limitBeforeDark: 100 });
    expect(await lampOf('lamp-in-veg')).toMatchObject({ configuration: { limit: 100 } });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await lampsDarkWhereItIsDark.run(again);
    expect(again.stats).toEqual({ 'devices.lampsDarkened': 0, rejected: 0 });
  });
});

describe('alerts nothing closes', () => {
  const alert = (id: string, fields: Record<string, unknown>) => ({
    id,
    ruleId: null,
    deviceId: null,
    cameraId: null,
    spaceId: 'space',
    resolvedAt: null,
    startedAt: new Date('2026-10-01T00:00:00Z'),
    ...fields,
  });

  it('deletes what a device given up left and closes what a removed camera or an idle rule holds open', async () => {
    await collection('devices').insertMany([
      { id: 'released', ownerId: null, state: {} },
      { id: 'reclaimed', ownerId: 'new-owner', state: { claimedAt: new Date('2026-10-05T00:00:00Z') } },
      { id: 'kept', ownerId: 'owner', state: { claimedAt: new Date('2026-09-01T00:00:00Z') } },
    ]);
    await collection('cameras').insertMany([
      { id: 'cam-removed', removedAt: new Date('2026-10-02T00:00:00Z') },
      { id: 'cam-listed', removedAt: null },
    ]);
    await collection('alarmRules').insertMany([
      { id: 'rule-off', enabled: false, state: { triggered: true, extremeValue: 31 } },
      { id: 'rule-on', enabled: true, state: { triggered: true, extremeValue: 31 } },
    ]);
    await collection('alerts').insertMany([
      alert('of-released', { deviceId: 'released' }),
      alert('of-gone', { deviceId: 'gone' }),
      alert('before-reclaim', { deviceId: 'reclaimed' }),
      alert('after-reclaim', { deviceId: 'reclaimed', startedAt: new Date('2026-10-06T00:00:00Z') }),
      alert('of-kept', { deviceId: 'kept', ruleId: 'rule-on' }),
      alert('cam-removed', { cameraId: 'cam-removed' }),
      alert('cam-listed', { cameraId: 'cam-listed' }),
      alert('rule-off', { deviceId: 'kept', ruleId: 'rule-off' }),
      alert('rule-gone', { deviceId: 'kept', ruleId: 'rule-gone' }),
    ]);

    await orphanedAlerts.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await collection('alerts').countDocuments()).toBe(9);

    const context = new MigrationContext(db(), false, new Date(AT));
    await orphanedAlerts.run(context);

    const left = await collection('alerts').find({}).toArray();
    const openIds = left
      .filter(row => row.resolvedAt === null)
      .map(row => row.id)
      .sort();
    expect(left.map(row => row.id).sort()).toEqual(['after-reclaim', 'cam-listed', 'cam-removed', 'of-kept', 'rule-gone', 'rule-off']);
    expect(openIds).toEqual(['after-reclaim', 'cam-listed', 'of-kept']);
    expect((await one<{ state: { triggered: boolean } }>('alarmRules', { id: 'rule-off' }))?.state.triggered).toBe(false);
    expect((await one<{ state: { triggered: boolean } }>('alarmRules', { id: 'rule-on' }))?.state.triggered).toBe(true);
    expect(context.stats).toMatchObject({ 'alerts.foreignDeleted': 3, 'alerts.stuckClosed': 3, 'alarmRules.disabledUntriggered': 1 });
  });
});

describe('the demo account', () => {
  it('takes the flag and its index off everything that was shown one by one, and picks no account', async () => {
    const names = ['devices', 'spaces', 'cameras', 'grows'];
    for (const name of names) {
      await collection(name).insertMany([{ id: 'shown', isDemo: true }, { id: 'plain', isDemo: false }, { id: 'never' }]);
      await collection(name).createIndex({ isDemo: 1 });
    }
    await collection('users').insertOne({ id: 'owner' });
    const left = async (name: string) => [
      (
        await collection(name)
          .find({ isDemo: { $exists: true } })
          .toArray()
      ).length,
      (await collection(name).indexes()).some(index => index.name === 'isDemo_1'),
    ];

    await demoAccount.run(new MigrationContext(db(), true, new Date(AT)));
    for (const name of names) expect(await left(name)).toEqual([2, true]);

    const context = new MigrationContext(db(), false, new Date(AT));
    await demoAccount.run(context);
    for (const name of names) expect(await left(name)).toEqual([0, false]);
    expect(context.stats).toMatchObject({ 'devices.demoFlagRemoved': 2, 'grows.demoFlagRemoved': 2 });
    expect(await one<Record<string, any>>('users', { id: 'owner' })).not.toHaveProperty('isDemo');

    // Interrupted and run again, or run on a database that has none of them.
    await demoAccount.run(new MigrationContext(db(), false, new Date(AT)));
  });

  it('runs where there is no collection yet', async () => {
    await demoAccount.run(new MigrationContext(db(), false, new Date(AT)));
  });
});

describe('films known by both ends of their span', () => {
  const BY_START = { cameraId: 1, kind: 1, window: 1, capturedAt: 1 } as const;
  const startsAt = new Date(AT - 7 * DAY);
  const endsAt = new Date(AT);
  const film = (id: string, window: string) => ({ id, kind: 'timelapse', cameraId: 'cam', window, capturedAt: startsAt, endsAt });

  it('gives the films somebody chose their end, drops the index that allowed one a start, and frees a grow of a film that is gone', async () => {
    await collection('media').insertMany([film('chosen', 'custom'), film('the-week', 'week')]);
    await collection('media').createIndex(BY_START, { unique: true });
    await collection('grows').insertMany([
      { id: 'filmed', filmMediaId: 'chosen' },
      { id: 'dead', filmMediaId: 'gone' },
    ]);
    const seen = async () => ({
      chosen: (await one<Record<string, any>>('media', { id: 'chosen' }))?.spanEndsAt ?? null,
      week: (await one<Record<string, any>>('media', { id: 'the-week' }))?.spanEndsAt ?? null,
      filmed: (await one<Record<string, any>>('grows', { id: 'filmed' }))?.filmMediaId,
      dead: (await one<Record<string, any>>('grows', { id: 'dead' }))?.filmMediaId,
      indexed: (await collection('media').indexes()).some(index => index.name === 'cameraId_1_kind_1_window_1_capturedAt_1'),
    });

    await filmsByTheirSpan.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await seen()).toEqual({ chosen: null, week: null, filmed: 'chosen', dead: 'gone', indexed: true });

    const context = new MigrationContext(db(), false, new Date(AT));
    await filmsByTheirSpan.run(context);
    const done = { chosen: endsAt, week: null, filmed: 'chosen', dead: null, indexed: false };
    expect(await seen()).toEqual(done);
    expect(context.stats).toMatchObject({ 'media.filmsGivenTheirSpan': 1, 'grows.filmGone': 1, 'media.startIndexDropped': 1 });

    await filmsByTheirSpan.run(new MigrationContext(db(), false, new Date(AT)));
    expect(await seen()).toEqual(done);
  });

  it('marks a film whose beginning has no pictures left, and none whose camera was added later, was off or took few', async () => {
    const phase = (id: string, cameraId: string) => ({ ...film(id, 'phase'), cameraId });
    await collection('cameras').insertMany([
      { id: 'swept', createdAt: new Date(AT - 90 * DAY) },
      { id: 'kept', createdAt: new Date(AT - 90 * DAY) },
      { id: 'late', createdAt: new Date(AT - 4 * DAY) },
      { id: 'off', createdAt: new Date(AT - 90 * DAY) },
      { id: 'seldom', createdAt: new Date(AT - 90 * DAY) },
    ]);
    const stills = (cameraId: string, from: number, count = 24) =>
      Array.from({ length: count }, (_, hour) => ({
        id: `${cameraId}-${from + hour}`,
        kind: 'still',
        cameraId,
        capturedAt: new Date(from + (hour * DAY) / count),
      }));
    await collection('media').insertMany([
      ...stills('swept', AT - 2 * DAY),
      ...stills('kept', AT - 7 * DAY),
      ...stills('late', AT - 4 * DAY),
      // Off on the film's first day, with pictures from before it and after it.
      ...stills('off', AT - 9 * DAY),
      ...stills('off', AT - 5 * DAY),
      ...stills('seldom', AT - 7 * DAY, 4),
      // What a diary holds and a grow's cover are spared by retention, so they say nothing about it.
      ...stills('swept', AT - 12 * DAY, 20).map((still, index) => ({ ...still, id: `held-${index}` })),
      phase('film-swept', 'swept'),
      phase('film-kept', 'kept'),
      phase('film-late', 'late'),
      phase('film-off', 'off'),
      phase('film-seldom', 'seldom'),
    ]);
    await collection('entries').insertMany([{ id: 'line', mediaIds: Array.from({ length: 19 }, (_, index) => `held-${index}`) }]);
    await collection('grows').insertOne({ id: 'grow', coverMediaId: 'held-19' });

    await filmsByTheirSpan.run(new MigrationContext(db(), false, new Date(AT)));

    expect(await collection('media').distinct('id', { picturesGone: true })).toEqual(['film-swept']);
  });

  /** MongoDB up to 4.4 drops no index of a collection while another one of it is being built, which mongoose does meanwhile. */
  it('waits with the drop while the new index is being built', async () => {
    await collection('media').createIndex(BY_START, { unique: true });
    let refused = 0;
    const building = Object.create(db(), {
      collection: {
        value: (name: string) => {
          const one = db().collection(name);
          const drop = one.dropIndex.bind(one);
          one.dropIndex = async index => {
            if (refused++ < 2) throw Object.assign(new Error('building'), { codeName: 'BackgroundOperationInProgressForNamespace' });
            return drop(index);
          };
          return one;
        },
      },
    });

    await filmsByTheirSpan.run(new MigrationContext(building, false, new Date(AT)));

    expect(refused).toBe(3);
    expect((await collection('media').indexes()).map(index => index.name)).toEqual(['_id_']);
  });

  it('runs where there is no collection yet', async () => {
    await filmsByTheirSpan.run(new MigrationContext(db(), false, new Date(AT)));
  });
});

describe('where a device stood', () => {
  const placementsOf = async (id: string) => (await one<Record<string, any>>('devices', { id }))?.placements;

  it('opens one placement for a device standing in a place, and none for one standing nowhere', async () => {
    const claimed = new Date(AT - 5 * DAY);
    const registered = new Date(AT - 90 * DAY);
    await collection('spaces').insertMany([
      { id: 'tent', kind: 'tent', archivedAt: null },
      { id: 'gone', kind: 'tent', archivedAt: new Date(AT - DAY) },
    ]);
    await collection('devices').insertMany([
      // Carried over from the old cloud: nothing recorded the claim.
      { id: 'carried-over', ownerId: 'ada', spaceId: 'tent', createdAt: registered, state: { claimedAt: null } },
      { id: 'claimed-since', ownerId: 'ada', spaceId: 'tent', createdAt: registered, state: { claimedAt: claimed } },
      { id: 'unclaimed', ownerId: null, spaceId: null, createdAt: registered, state: { claimedAt: null } },
      // An owner and no place: what a repair by hand left behind.
      { id: 'placeless', ownerId: 'ada', spaceId: null, createdAt: registered, state: { claimedAt: null } },
      { id: 'in-an-ended-place', ownerId: 'ada', spaceId: 'gone', createdAt: registered, state: { claimedAt: null } },
      {
        id: 'already-kept',
        ownerId: 'ada',
        spaceId: 'tent',
        createdAt: registered,
        placements: [{ spaceId: 'tent', startedAt: claimed, endedAt: null }],
      },
    ]);

    await devicePlacements.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await placementsOf('carried-over')).toBeUndefined();

    const context = new MigrationContext(db(), false, new Date(AT));
    await devicePlacements.run(context);

    expect(await placementsOf('carried-over')).toEqual([{ spaceId: 'tent', startedAt: registered, endedAt: null }]);
    expect(await placementsOf('claimed-since')).toEqual([{ spaceId: 'tent', startedAt: claimed, endedAt: null }]);
    expect(await placementsOf('unclaimed')).toEqual([]);
    expect(await placementsOf('placeless')).toEqual([]);
    expect(await placementsOf('in-an-ended-place')).toEqual([{ spaceId: 'gone', startedAt: registered, endedAt: null }]);
    expect(await placementsOf('already-kept')).toEqual([{ spaceId: 'tent', startedAt: claimed, endedAt: null }]);
    // The rows of the old database lying beside them have no place either, and are counted as standing nowhere.
    expect(context.stats).toMatchObject({ 'devices.placed': 3, 'devices.placedInAnEndedSpace': 1 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await devicePlacements.run(again);
    expect(again.stats).toEqual({ rejected: 0 });
  });

  it('gives every device the old database held its placement at the day it registered', async () => {
    await migrate();

    const tent = await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.controller });
    expect(tent?.placements).toEqual([{ spaceId: spaceIdOf(LEGACY_DEVICE_IDS.controller), startedAt: tent?.createdAt, endedAt: null }]);
    expect((await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.unnamed }))?.placements).toHaveLength(1);
    expect((await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.light }))?.placements).toEqual([]);
    expect(await collection('devices').countDocuments({ placements: { $exists: false } })).toBe(0);
  });
});

describe('rooms nothing is left in', () => {
  it('ends a room no place stands in with every way into it, its members´ too, and leaves one that holds a place or something of its own', async () => {
    const space = (id: string, kind: string, more: Record<string, unknown> = {}) => ({
      id,
      ownerId: 'ada',
      kind,
      name: id,
      roomId: null,
      archivedAt: null,
      ...more,
    });
    await collection('spaces').insertMany([
      space('room-empty', 'room'),
      space('room-of-ended-places', 'room'),
      space('room-with-a-tent', 'room'),
      space('room-with-a-member', 'room'),
      space('room-holding-a-device', 'room'),
      space('room-holding-a-camera', 'room'),
      space('room-holding-a-grow', 'room'),
      space('room-ended-before', 'room', { archivedAt: new Date(AT - DAY) }),
      space('tent', 'tent', { roomId: 'room-with-a-tent' }),
      space('ended-tent', 'tent', { roomId: 'room-of-ended-places', archivedAt: new Date(AT - DAY) }),
    ]);
    await collection('memberships').insertMany([
      { id: 'm1', spaceId: 'room-with-a-member', userId: 'ben', role: 'can_log' },
      { id: 'm2', spaceId: 'room-with-a-member', userId: 'cleo', role: 'can_manage' },
      { id: 'm3', spaceId: 'room-with-a-tent', userId: 'ben', role: 'can_log' },
    ]);
    await collection('devices').insertOne({ id: 'd1', spaceId: 'room-holding-a-device' });
    await collection('cameras').insertMany([
      { id: 'c1', spaceId: 'room-holding-a-camera', removedAt: null },
      { id: 'c2', spaceId: 'room-empty', removedAt: new Date(AT - DAY) },
    ]);
    await collection('grows').insertMany([
      { id: 'g1', endedAt: null, placements: [{ spaceId: 'room-holding-a-grow', endedAt: null }] },
      { id: 'g2', endedAt: new Date(AT - DAY), placements: [{ spaceId: 'room-empty', endedAt: null }] },
    ]);
    await collection('invites').insertMany([
      { id: 'i1', spaceId: 'room-empty' },
      { id: 'i2', spaceId: 'room-with-a-tent' },
    ]);
    await collection('shareLinks').insertMany([
      { id: 's1', subject: { type: 'space', id: 'room-empty' } },
      { id: 's2', subject: { type: 'space', id: 'tent' } },
    ]);
    const ended = async () =>
      (
        await collection('spaces')
          .find({ kind: 'room', archivedAt: { $ne: null } })
          .toArray()
      )
        .map(row => row.id)
        .sort();

    await emptyRooms.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await ended()).toEqual(['room-ended-before']);

    const context = new MigrationContext(db(), false, new Date(AT));
    await emptyRooms.run(context);

    // A room exists only while a place stands in it: the one with members and no place ends, and they go with it.
    expect(await ended()).toEqual(['room-empty', 'room-ended-before', 'room-of-ended-places', 'room-with-a-member']);
    expect((await collection('memberships').find({}).toArray()).map(row => row.id)).toEqual(['m3']);
    expect((await one<Record<string, any>>('spaces', { id: 'room-empty' }))?.archivedAt).toEqual(new Date(AT));
    expect((await one<Record<string, any>>('spaces', { id: 'room-ended-before' }))?.archivedAt).toEqual(new Date(AT - DAY));
    expect((await one<Record<string, any>>('spaces', { id: 'ended-tent' }))?.roomId).toBeNull();
    expect((await one<Record<string, any>>('spaces', { id: 'tent' }))?.roomId).toBe('room-with-a-tent');
    expect((await collection('invites').find({}).toArray()).map(row => row.id)).toEqual(['i2']);
    expect((await collection('shareLinks').find({}).toArray()).map(row => row.id)).toEqual(['s2']);
    expect(context.stats).toEqual({
      'rooms.ended': 3,
      'rooms.kept': 4,
      'memberships.endedWithARoom': 2,
      'spaces.takenOutOfAnEndedRoom': 1,
      rejected: 0,
    });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await emptyRooms.run(again);
    expect(again.stats).toEqual({ 'rooms.kept': 4, rejected: 0 });
  });
});

describe('one name, one place', () => {
  it('numbers the later places and rooms of a name, per owner, and leaves ended ones alone', async () => {
    let made = 0;
    const space = (id: string, ownerId: string, kind: string, name: string, more: Record<string, unknown> = {}) => ({
      id,
      ownerId,
      kind,
      name,
      archivedAt: null,
      createdAt: new Date(AT + made++ * 1000),
      ...more,
    });
    await collection('spaces').insertMany([
      // Two modules both named "Fridge" by their owner: the places made for them share the name.
      space('fridge-first', 'ada', 'fridge', 'Fridge'),
      space('fridge-second', 'ada', 'fridge', 'fridge '),
      // "Fridge 2" is taken by a place somebody called that, so the third takes the next number.
      space('fridge-two', 'ada', 'other', 'Fridge 2'),
      space('fridge-third', 'ada', 'tent', 'FRIDGE'),
      // A room may be called what a place is called; two rooms may not share a name.
      space('room-first', 'ada', 'room', 'Fridge'),
      space('room-second', 'ada', 'room', 'Fridge'),
      // Somebody else's, and one that has ended: neither takes part.
      space('bens', 'ben', 'fridge', 'Fridge'),
      space('ended', 'ada', 'fridge', 'Fridge', { archivedAt: new Date(AT - DAY) }),
      // What step 004 numbers by itself never collides.
      space('tent-1', 'ada', 'tent', 'Tent 1'),
      space('tent-2', 'ada', 'tent', 'Tent 2'),
    ]);
    const names = async () => Object.fromEntries((await collection('spaces').find({}).toArray()).map(row => [row.id, row.name]));
    const before = await names();

    await uniquePlaceNames.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await names()).toEqual(before);

    const context = new MigrationContext(db(), false, new Date(AT));
    await uniquePlaceNames.run(context);

    expect(await names()).toEqual({
      ...before,
      'fridge-second': 'fridge 3',
      'fridge-third': 'FRIDGE 4',
      'room-second': 'Fridge 2',
    });
    expect(context.stats).toEqual({ 'spaces.renamed': 2, 'rooms.renamed': 1, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await uniquePlaceNames.run(again);
    expect(again.stats).toEqual({ rejected: 0 });
  });

  it('renames nothing in what the old database becomes', async () => {
    await migrate();
    const before = (await collection('spaces').find({}).toArray()).map(row => row.name);

    const context = new MigrationContext(db(), false, new Date(AT + DAY));
    await uniquePlaceNames.run(context);

    expect(context.stats).toEqual({ rejected: 0 });
    expect((await collection('spaces').find({}).toArray()).map(row => row.name)).toEqual(before);
  });
});

describe('what a place took with it', () => {
  it('deletes the reminders of ended and vanished places and rooms, and no grow`s', async () => {
    await collection('spaces').insertMany([
      { id: 'tent', kind: 'tent', archivedAt: null },
      { id: 'ended-tent', kind: 'tent', archivedAt: new Date(AT - DAY) },
      { id: 'ended-room', kind: 'room', archivedAt: new Date(AT - DAY) },
    ]);
    await collection('reminders').insertMany([
      { id: 'kept', subject: { type: 'space', id: 'tent' } },
      { id: 'of-an-ended-tent', subject: { type: 'space', id: 'ended-tent' } },
      { id: 'of-an-ended-room', subject: { type: 'space', id: 'ended-room' } },
      { id: 'of-a-place-that-is-gone', subject: { type: 'space', id: 'gone' } },
      // A grow's reminder is the grow's, whatever the grow's id happens to be.
      { id: 'of-a-grow', subject: { type: 'grow', id: 'ended-tent' } },
    ]);
    const left = async () => (await collection('reminders').find({}).toArray()).map(row => row.id).sort();

    await remindersOfEndedPlaces.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await left()).toHaveLength(5);

    const context = new MigrationContext(db(), false, new Date(AT));
    await remindersOfEndedPlaces.run(context);
    expect(await left()).toEqual(['kept', 'of-a-grow']);
    expect(context.stats).toEqual({ 'reminders.endedWithAPlace': 3, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await remindersOfEndedPlaces.run(again);
    expect(again.stats).toEqual({ 'reminders.endedWithAPlace': 0, rejected: 0 });
  });

  /**
   * A grow's rhythms ended with it no more than a place's did: "alle 3 Tage" stood under Rhythmen after the harvest.
   * They rest from the day their grow ended, to come back with it (Chris, 2026-11-14); a gone grow's go.
   */
  it('rests the reminders of ended grows from their end, deletes those of vanished ones, and touches no place´s', async () => {
    await collection('grows').insertMany([
      { id: 'running', endedAt: null },
      { id: 'harvested', endedAt: new Date(AT - DAY) },
    ]);
    await collection('reminders').insertMany([
      { id: 'kept', subject: { type: 'grow', id: 'running' } },
      { id: 'of-a-harvested-grow', subject: { type: 'grow', id: 'harvested' } },
      { id: 'of-a-grow-that-is-gone', subject: { type: 'grow', id: 'gone' } },
      // A place's reminder is the place's, whatever the place's id happens to be.
      { id: 'of-a-place', subject: { type: 'space', id: 'harvested' } },
    ]);
    const rows = async () => Object.fromEntries((await collection('reminders').find({}).toArray()).map(row => [row.id, row.restingSince ?? null]));

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await restingRemindersOfEndedGrows.run(rehearsal);
    expect(rehearsal.stats).toEqual({ 'reminders.restingWithAGrow': 1, 'reminders.goneWithAGrow': 1, rejected: 0 });
    expect(await rows()).toEqual({ kept: null, 'of-a-harvested-grow': null, 'of-a-grow-that-is-gone': null, 'of-a-place': null });

    const context = new MigrationContext(db(), false, new Date(AT));
    await restingRemindersOfEndedGrows.run(context);
    expect(await rows()).toEqual({ kept: null, 'of-a-harvested-grow': new Date(AT - DAY), 'of-a-place': null });
    expect(context.stats).toEqual({ 'reminders.restingWithAGrow': 1, 'reminders.goneWithAGrow': 1, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await restingRemindersOfEndedGrows.run(again);
    expect(again.stats).toEqual({ 'reminders.restingWithAGrow': 0, 'reminders.goneWithAGrow': 0, rejected: 0 });
    expect(await rows()).toEqual({ kept: null, 'of-a-harvested-grow': new Date(AT - DAY), 'of-a-place': null });
  });

  it('puts an open alert where its device or its camera stands, and leaves one that is over where it happened', async () => {
    await collection('devices').insertMany([
      { id: 'moved', spaceId: 'new' },
      { id: 'stayed', spaceId: 'old' },
      { id: 'taken-out', spaceId: null },
    ]);
    await collection('cameras').insertMany([{ id: 'cam-moved', spaceId: 'new' }]);
    const alert = (id: string, fields: Record<string, unknown>) => ({
      id,
      deviceId: null,
      cameraId: null,
      spaceId: 'old',
      resolvedAt: null,
      ...fields,
    });
    await collection('alerts').insertMany([
      alert('open-of-moved', { deviceId: 'moved' }),
      alert('over-of-moved', { deviceId: 'moved', resolvedAt: new Date(AT - DAY) }),
      alert('open-of-stayed', { deviceId: 'stayed' }),
      alert('open-of-taken-out', { deviceId: 'taken-out' }),
      alert('open-of-a-camera', { cameraId: 'cam-moved' }),
      // Its controller is what it follows; a device that is gone is another step's.
      alert('open-of-a-gone-device', { deviceId: 'gone', cameraId: 'cam-moved' }),
    ]);
    const places = async () => Object.fromEntries((await collection('alerts').find({}).toArray()).map(row => [row.id, row.spaceId]));
    const before = await places();

    await openAlertsWhereTheDeviceStands.run(new MigrationContext(db(), true, new Date(AT)));
    expect(await places()).toEqual(before);

    const context = new MigrationContext(db(), false, new Date(AT));
    await openAlertsWhereTheDeviceStands.run(context);
    expect(await places()).toEqual({
      'open-of-moved': 'new',
      'over-of-moved': 'old',
      'open-of-stayed': 'old',
      'open-of-taken-out': null,
      'open-of-a-camera': 'new',
      'open-of-a-gone-device': 'old',
    });
    expect(context.stats).toEqual({ 'alerts.movedToTheirDevice': 3, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await openAlertsWhereTheDeviceStands.run(again);
    expect(again.stats).toEqual({ 'alerts.movedToTheirDevice': 0, rejected: 0 });
  });
});

/**
 * A place holds one climate (Chris, 2026-11-14): a second controller or fridge module in it was written to by
 * nothing and paused by no maintenance. The places that hold two from before are split.
 */
describe('one climate a place', () => {
  const placed = (spaceId: string, since: number) => [{ spaceId, startedAt: new Date(since), endedAt: null }];
  const controller = (id: string, spaceId: string, fields: Record<string, unknown> = {}) => ({
    id,
    type: 'controller',
    name: null,
    spaceId,
    configuration: null,
    state: { hardware: {} },
    placements: placed(spaceId, AT - 10 * DAY),
    createdAt: new Date(AT - 10 * DAY),
    ...fields,
  });

  it('gives the second controller or fridge module a place of its own, with what follows it, and keeps the lead', async () => {
    await collection('spaces').insertMany([
      {
        id: 'tent',
        ownerId: 'owner',
        kind: 'tent',
        name: 'Zelt',
        roomId: 'cellar',
        presetPrompt: 'never',
        retention: { climateDays: 90 },
        archivedAt: null,
      },
      { id: 'cellar', ownerId: 'owner', kind: 'room', name: 'Keller', roomId: null, archivedAt: null },
      { id: 'taken', ownerId: 'owner', kind: 'tent', name: 'Zelt 2', roomId: null, archivedAt: null },
      { id: 'cabinet', ownerId: 'owner', kind: 'fridge', name: 'Schrank', roomId: null, archivedAt: null },
      { id: 'ended', ownerId: 'owner', kind: 'tent', name: 'Alt', roomId: null, archivedAt: new Date(AT - DAY) },
    ]);
    await collection('devices').insertMany([
      // Two controllers in one tent: the older leads, the newer one has no name of its own.
      controller('first', 'tent'),
      controller('second', 'tent', { createdAt: new Date(AT - 5 * DAY), placements: placed('tent', AT - 5 * DAY) }),
      { ...controller('fan', 'tent'), type: 'fan' },
      // A controller and a fridge module: the module holds targets, so it is the lead whatever came first.
      controller('cabinet-controller', 'cabinet', { name: 'Schrankcontroller' }),
      controller('module', 'cabinet', {
        type: 'fridge',
        createdAt: new Date(AT - 2 * DAY),
        configuration: { day: { temperature: 24, humidity: 60 }, night: { temperature: 20, humidity: 55 }, daynight: { day: 6 * 3600, night: 0 } },
      }),
      controller('old-a', 'ended'),
      controller('old-b', 'ended'),
    ]);
    await collection('memberships').insertMany([
      { id: 'guest-in-tent', spaceId: 'tent', userId: 'guest', role: 'can_log', invitedBy: 'owner', inviteId: 'invite' },
    ]);
    await collection('cameras').insertMany([
      { id: 'terp-cam', deviceId: 'second', spaceId: 'tent', removedAt: null },
      { id: 'stream', deviceId: null, spaceId: 'tent', removedAt: null },
    ]);
    await collection('alerts').insertMany([
      { id: 'open-of-second', deviceId: 'second', cameraId: null, spaceId: 'tent', resolvedAt: null },
      { id: 'open-of-its-cam', deviceId: null, cameraId: 'terp-cam', spaceId: 'tent', resolvedAt: null },
      {
        id: 'over-of-second',
        deviceId: 'second',
        cameraId: null,
        spaceId: 'tent',
        startedAt: new Date(AT - 2 * DAY),
        resolvedAt: new Date(AT - DAY),
      },
      { id: 'open-of-first', deviceId: 'first', cameraId: null, spaceId: 'tent', resolvedAt: null },
    ]);
    const line = (id: string, fields: Record<string, unknown>) => ({
      id,
      kind: 'system',
      source: 'device',
      deviceId: 'second',
      spaceId: 'tent',
      growId: null,
      occurredAt: new Date(AT - DAY),
      ...fields,
    });
    await collection('entries').insertMany([
      line('rebooted', {}),
      line('its-alarm', { kind: 'alarm', source: 'alarm', growId: 'grow-in-tent' }),
      line('by-a-person', { kind: 'note', source: 'human', growId: 'grow-in-tent' }),
      line('a-phase-of-its-plan', { kind: 'phase', source: 'plan', growId: 'grow-in-tent' }),
      line('of-the-lead', { deviceId: 'first' }),
    ]);
    const where = async (name: string) => Object.fromEntries((await collection(name).find({}).toArray()).map(row => [row.id, row.spaceId]));
    const before = await where('devices');

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await oneClimateAPlace.run(rehearsal);
    expect(await where('devices')).toEqual(before);
    expect(await collection('spaces').countDocuments()).toBe(5);

    const context = new MigrationContext(db(), false, new Date(AT));
    await oneClimateAPlace.run(context);
    const devices = await where('devices');
    expect(devices).toMatchObject({ first: 'tent', fan: 'tent', module: 'cabinet', 'old-a': 'ended', 'old-b': 'ended' });
    const [second, moved] = await Promise.all(['second', 'cabinet-controller'].map(id => collection('spaces').findOne({ id: devices[id] })));
    // Named after the device, else the old place - numbered past what the owner has - and as the old place otherwise.
    expect(second).toMatchObject({
      ownerId: 'owner',
      kind: 'tent',
      name: 'Zelt 3',
      roomId: 'cellar',
      presetPrompt: 'never',
      retention: { climateDays: 90 },
    });
    expect(moved).toMatchObject({ kind: 'fridge', name: 'Schrankcontroller', roomId: null });
    // It was a climate of its own all along: its whole stay in the tent is the new place's, a first placement reaching back still.
    expect((await collection('devices').findOne({ id: 'second' }))!.placements).toEqual([
      { spaceId: devices.second, startedAt: new Date(AT - 5 * DAY), endedAt: null },
    ]);
    // Whoever saw the tent sees the new place, with the same role.
    expect(await collection('memberships').findOne({ spaceId: devices.second })).toMatchObject({ userId: 'guest', role: 'can_log', inviteId: null });
    expect(await where('cameras')).toEqual({ 'terp-cam': devices.second, stream: 'tent' });
    // Its alarms over that stay and what it wrote there go along; the grow, a person's lines and the phase stay.
    expect(await where('alerts')).toEqual({
      'open-of-second': devices.second,
      'open-of-its-cam': devices.second,
      'over-of-second': devices.second,
      'open-of-first': 'tent',
    });
    const lines = Object.fromEntries((await collection('entries').find({}).toArray()).map(row => [row.id, [row.spaceId, row.growId]]));
    expect(lines).toEqual({
      rebooted: [devices.second, null],
      'its-alarm': [devices.second, null],
      'by-a-person': ['tent', 'grow-in-tent'],
      'a-phase-of-its-plan': ['tent', 'grow-in-tent'],
      'of-the-lead': ['tent', null],
    });
    expect(context.stats).toEqual({
      'spaces.madeForASecondClimate': 2,
      'devices.movedToAPlaceOfTheirOwn': 2,
      'memberships.copiedToTheNewPlace': 1,
      'cameras.movedWithTheirDevice': 1,
      'alerts.movedWithTheirDevice': 3,
      'entries.movedWithTheirDevice': 2,
      rejected: 0,
    });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await oneClimateAPlace.run(again);
    expect(again.stats).toEqual({ rejected: 0 });
    expect(await collection('spaces').countDocuments()).toBe(7);
  });

  it('begins the new place where the stay in the old one began, and leaves what the device did before it came where it was', async () => {
    await collection('spaces').insertMany([
      { id: 'tent', ownerId: 'owner', kind: 'tent', name: 'Zelt', roomId: null, archivedAt: null },
      { id: 'balcony', ownerId: 'owner', kind: 'tent', name: 'Balkon', roomId: null, archivedAt: null },
    ]);
    const came = AT - 5 * DAY;
    await collection('devices').insertMany([
      controller('first', 'tent'),
      controller('second', 'tent', {
        name: 'Zweiter',
        placements: [
          { spaceId: 'balcony', startedAt: new Date(AT - 9 * DAY), endedAt: new Date(came) },
          { spaceId: 'tent', startedAt: new Date(came), endedAt: null },
        ],
      }),
    ]);
    await collection('alerts').insertMany([
      { id: 'on-the-balcony', deviceId: 'second', spaceId: 'balcony', startedAt: new Date(came - DAY), resolvedAt: new Date(came - DAY) },
      { id: 'in-the-tent-before-it-came', deviceId: 'second', spaceId: 'tent', startedAt: new Date(came - DAY), resolvedAt: new Date(came - DAY) },
      { id: 'in-the-tent', deviceId: 'second', spaceId: 'tent', startedAt: new Date(came + DAY), resolvedAt: new Date(came + DAY) },
      // Open since before it came, and moved with it into the tent: an open alert stands where its device stands.
      { id: 'open-since-the-balcony', deviceId: 'second', spaceId: 'tent', startedAt: new Date(came - DAY), resolvedAt: null },
    ]);

    await oneClimateAPlace.run(new MigrationContext(db(), false, new Date(AT)));
    const own = derivedId('one-climate-place', 'second');
    expect((await collection('devices').findOne({ id: 'second' }))!.placements).toEqual([
      { spaceId: 'balcony', startedAt: new Date(AT - 9 * DAY), endedAt: new Date(came) },
      { spaceId: own, startedAt: new Date(came), endedAt: null },
    ]);
    expect(Object.fromEntries((await collection('alerts').find({}).toArray()).map(row => [row.id, row.spaceId]))).toEqual({
      'on-the-balcony': 'balcony',
      'in-the-tent-before-it-came': 'tent',
      'in-the-tent': own,
      'open-since-the-balcony': own,
    });
  });

  it('puts right what its first version did: the new place holds the stay from where it began, once', async () => {
    const split = AT - 2 * DAY;
    const own = (deviceId: string) => derivedId('one-climate-place', deviceId);
    await collection('spaces').insertMany([
      { id: 'tent', ownerId: 'owner', kind: 'tent', name: 'Zelt', roomId: null, archivedAt: null, createdAt: new Date(AT - 30 * DAY) },
      { id: 'balcony', ownerId: 'owner', kind: 'tent', name: 'Balkon', roomId: null, archivedAt: null, createdAt: new Date(AT - 30 * DAY) },
      { id: 'later', ownerId: 'owner', kind: 'tent', name: 'Später', roomId: null, archivedAt: null, createdAt: new Date(AT - 30 * DAY) },
      ...['stayed', 'came', 'moved-on'].map(id => ({
        id: own(id),
        ownerId: 'owner',
        kind: 'tent',
        name: id,
        roomId: null,
        archivedAt: null,
        createdAt: new Date(split),
      })),
    ]);
    const firstVersion = (
      before: { spaceId: string; startedAt: number }[],
      after: { spaceId: string; startedAt: number; endedAt: number | null }[],
    ) => [
      ...before.map((one, index) => ({
        spaceId: one.spaceId,
        startedAt: new Date(one.startedAt),
        endedAt: new Date(before[index + 1]?.startedAt ?? split),
      })),
      ...after.map(one => ({
        spaceId: one.spaceId,
        startedAt: new Date(one.startedAt),
        endedAt: one.endedAt === null ? null : new Date(one.endedAt),
      })),
    ];
    await collection('devices').insertMany([
      controller('lead', 'tent'),
      // Stood in the tent from its claim on.
      controller('stayed', own('stayed'), {
        placements: firstVersion([{ spaceId: 'tent', startedAt: AT - 10 * DAY }], [{ spaceId: own('stayed'), startedAt: split, endedAt: null }]),
      }),
      // Came into the tent from the balcony before the split.
      controller('came', own('came'), {
        placements: firstVersion(
          [
            { spaceId: 'balcony', startedAt: AT - 10 * DAY },
            { spaceId: 'tent', startedAt: AT - 6 * DAY },
          ],
          [{ spaceId: own('came'), startedAt: split, endedAt: null }],
        ),
      }),
      // Moved on by its person after the split.
      controller('moved-on', 'later', {
        placements: firstVersion(
          [{ spaceId: 'tent', startedAt: AT - 10 * DAY }],
          [
            { spaceId: own('moved-on'), startedAt: split, endedAt: AT - DAY },
            { spaceId: 'later', startedAt: AT - DAY, endedAt: null },
          ],
        ),
      }),
    ]);
    await collection('alerts').insertMany([
      { id: 'over-in-the-tent', deviceId: 'stayed', spaceId: 'tent', startedAt: new Date(split - DAY), resolvedAt: new Date(split - DAY) },
      { id: 'over-on-the-balcony', deviceId: 'came', spaceId: 'balcony', startedAt: new Date(AT - 8 * DAY), resolvedAt: new Date(AT - 8 * DAY) },
      { id: 'of-the-lead', deviceId: 'lead', spaceId: 'tent', startedAt: new Date(split - DAY), resolvedAt: new Date(split - DAY) },
    ]);
    await collection('entries').insertMany([
      {
        id: 'offline-in-the-tent',
        kind: 'alarm',
        source: 'alarm',
        deviceId: 'stayed',
        spaceId: 'tent',
        growId: 'grow',
        occurredAt: new Date(split - DAY),
      },
      { id: 'after-it-moved-on', kind: 'system', source: 'device', deviceId: 'moved-on', spaceId: 'later', growId: null, occurredAt: new Date(AT) },
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await oneClimateAPlace.run(rehearsal);
    expect(rehearsal.stats).toEqual({
      'devices.givenTheirPastInTheirPlace': 3,
      'alerts.movedWithTheirDevice': 1,
      'entries.movedWithTheirDevice': 1,
      rejected: 0,
    });
    expect((await collection('devices').findOne({ id: 'stayed' }))!.placements).toHaveLength(2);

    const context = new MigrationContext(db(), false, new Date(AT));
    await oneClimateAPlace.run(context);
    const placements = async (id: string) => (await collection('devices').findOne({ id }))!.placements;
    expect(await placements('stayed')).toEqual([{ spaceId: own('stayed'), startedAt: new Date(AT - 10 * DAY), endedAt: null }]);
    expect(await placements('came')).toEqual([
      { spaceId: 'balcony', startedAt: new Date(AT - 10 * DAY), endedAt: new Date(AT - 6 * DAY) },
      { spaceId: own('came'), startedAt: new Date(AT - 6 * DAY), endedAt: null },
    ]);
    expect(await placements('moved-on')).toEqual([
      { spaceId: own('moved-on'), startedAt: new Date(AT - 10 * DAY), endedAt: new Date(AT - DAY) },
      { spaceId: 'later', startedAt: new Date(AT - DAY), endedAt: null },
    ]);
    expect(Object.fromEntries((await collection('alerts').find({}).toArray()).map(row => [row.id, row.spaceId]))).toEqual({
      'over-in-the-tent': own('stayed'),
      'over-on-the-balcony': 'balcony',
      'of-the-lead': 'tent',
    });
    expect(await collection('entries').findOne({ id: 'offline-in-the-tent' })).toMatchObject({ spaceId: own('stayed'), growId: null });
    expect(context.stats).toEqual(rehearsal.stats);

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await oneClimateAPlace.run(again);
    expect(again.stats).toEqual({ rejected: 0 });
    expect(await placements('came')).toHaveLength(2);
  });
});

describe('who set a phase', () => {
  it('gives a phase entered with a climate preset, and its line, to a person, and leaves the plan´s alone', async () => {
    const phase = (id: string, source: string, setBy: string | null = null) => ({ id, stage: 'vegetative', source, setBy });
    await collection('grows').insertMany([
      { id: 'grow', ownerId: 'owner', phases: [phase('by-a-preset', 'preset'), phase('by-the-plan', 'plan'), phase('by-hand', 'human', 'member')] },
      { id: 'named', ownerId: 'owner', phases: [phase('named-preset', 'preset', 'member')] },
      { id: 'nobodys', ownerId: null, phases: [phase('of-nobody', 'preset')] },
    ]);
    const line = (id: string, growId: string, phaseId: string, source: string) => ({
      id,
      growId,
      source,
      authorId: null,
      values: { kind: 'phase', phaseId, stage: 'vegetative', preset: null },
    });
    await collection('entries').insertMany([
      line('line-of-the-preset', 'grow', 'by-a-preset', 'preset'),
      line('line-of-the-plan', 'grow', 'by-the-plan', 'plan'),
      line('line-of-nobody', 'nobodys', 'of-nobody', 'preset'),
    ]);
    const phases = async () =>
      Object.fromEntries(
        (await collection('grows').find({}).toArray()).flatMap(grow =>
          (grow.phases as { id: string; source: string; setBy: string | null }[]).map(one => [one.id, [one.source, one.setBy]]),
        ),
      );
    const lines = async () => Object.fromEntries((await collection('entries').find({}).toArray()).map(row => [row.id, [row.source, row.authorId]]));
    const before = await phases();

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await handSetPhases.run(rehearsal);
    expect(await phases()).toEqual(before);
    expect(rehearsal.stats).toEqual({ 'phases.givenToTheirPerson': 2, 'entries.givenToTheirPerson': 1, rejected: 0 });

    const context = new MigrationContext(db(), false, new Date(AT));
    await handSetPhases.run(context);
    expect(await phases()).toEqual({
      'by-a-preset': ['human', 'owner'],
      'by-the-plan': ['plan', null],
      'by-hand': ['human', 'member'],
      // Where a person was stored, it is theirs.
      'named-preset': ['human', 'member'],
      'of-nobody': ['preset', null],
    });
    expect(await lines()).toEqual({
      'line-of-the-preset': ['human', 'owner'],
      'line-of-the-plan': ['plan', null],
      'line-of-nobody': ['preset', null],
    });
    expect(context.stats).toEqual({ 'phases.givenToTheirPerson': 2, 'entries.givenToTheirPerson': 1, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await handSetPhases.run(again);
    expect(again.stats).toEqual({ rejected: 0 });
    expect(await phases()).toEqual({ ...before, 'by-a-preset': ['human', 'owner'], 'named-preset': ['human', 'member'] });
  });
});

describe('devices', () => {
  it('parses the configuration and folds the update settings into one channel', async () => {
    await migrate();

    const tent = await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.controller });
    expect(tent?.configuration.day.temperature).toBe(27);
    expect(tent?.firmware).toEqual({ channel: 'beta', targetId: null });
    expect(tent?.spaceId).toBe(spaceIdOf(LEGACY_DEVICE_IDS.controller));
    expect(tent?.settings.ppfdLuxFactor).toBe(0.0185);
    expect(tent?.state.maintenanceUntil).toBeInstanceOf(Date);
    // The camera's credentials left the report that is served; the rest of what
    // the device said about itself is kept exactly as it said it.
    expect(tent?.state.hardware.webcam_pwd).toBeUndefined();
    expect(tent?.state.hardware.webcam_url).toBeUndefined();
    expect(tent?.state.hardware.webcam_did).toBe('TCAM0001');
    expect(tent?.state.hardware.socket_list0).toContain('light|A4CF12000011');

    const plug = await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.plug });
    expect(plug?.configuration).toBeNull();
    expect(plug?.firmware).toEqual({ channel: 'manual', targetId: 'fw-plug-1.2.0' });

    const light = await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.light });
    expect(light?.ownerId).toBeNull();
    expect(light?.spaceId).toBeNull();
  });
});

describe('the record of what a device aims at', () => {
  const recordOf = () =>
    collection<Document>('targetChanges')
      .find({}, { projection: { _id: 0, id: 0 } })
      .sort({ deviceId: 1 })
      .toArray();

  it('opens it for every device that states targets, with what it aims at when the migration runs', async () => {
    await migrate();

    const record = await recordOf();
    expect(record.map(row => row.deviceId)).toEqual(expect.arrayContaining([LEGACY_DEVICE_IDS.controller, LEGACY_DEVICE_IDS.fridge]));
    // A plug, a fan and a light state no targets, and have no band to draw.
    expect(record.map(row => row.deviceId)).not.toContain(LEGACY_DEVICE_IDS.plug);
    expect(record.find(row => row.deviceId === LEGACY_DEVICE_IDS.controller)).toEqual({
      deviceId: LEGACY_DEVICE_IDS.controller,
      at: expect.any(Date),
      targets: { day: { temperature: 27, humidity: 60 }, night: { temperature: 21, humidity: 55 }, co2: 900 },
    });
  });

  it('leaves a record that has begun alone, and writes nothing in a rehearsal', async () => {
    await migrate();
    const before = await recordOf();
    await collection('targetChanges').deleteMany({ deviceId: LEGACY_DEVICE_IDS.fridge });
    // The light windows' step adds a row with the cycle to every record it finds.
    const others = before.filter(row => row.deviceId !== LEGACY_DEVICE_IDS.fridge).length;

    await targetRecord.run(new MigrationContext(db(), true, new Date(AT + DAY)));
    expect(await recordOf()).toHaveLength(others);

    const context = new MigrationContext(db(), false, new Date(AT + DAY));
    await targetRecord.run(context);
    await context.flushAll();

    expect(await recordOf()).toHaveLength(others + 1);
    expect(context.stats).toMatchObject({ 'targetChanges.written': 1 });
    const fridge = (await recordOf()).find(row => row.deviceId === LEGACY_DEVICE_IDS.fridge);
    expect(fridge?.at).toEqual(new Date(AT + DAY));
  });
});

describe('the work modes', () => {
  it('holds a fridge to the figures the server decides, and remembers what every device goes back to', async () => {
    await migrate();

    const fridge = await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.fridge });
    // A day humidity of 60 % is a humid target: long runs, a band of five points, the short average.
    expect(fridge?.configuration.daynight).toEqual({
      day: 21600,
      night: 64800,
      maxDehumidifySeconds: 2700,
      targetHumidityDiff: 5,
      useLongHumidityAvg: 0,
      linearChange: 1,
    });
    expect(fridge?.configuration.co2).toEqual({ target: 900, sunsetOff: 1 });
    expect(fridge?.configuration.workmode).toBe('small');
    expect(fridge?.baseWorkmode).toBe('small');

    // A controller keeps its own tuning; only the mode it goes back to is written.
    const tent = await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.controller });
    expect(tent?.configuration.co2).toEqual({ target: 900, sunsetOff: true });
    expect(tent?.baseWorkmode).toBe('small');
    expect((await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.plug }))?.baseWorkmode).toBeNull();
  });

  it('clears the work mode and the server’s own figures out of a fridge’s steps, and the work mode out of a controller’s', async () => {
    await migrate();

    const fridge = await one<Record<string, any>>('plans', { deviceId: LEGACY_DEVICE_IDS.fridge });
    expect(fridge?.steps[0].settings.workmode).toBeUndefined();
    expect(fridge?.steps[0].settings.co2).toEqual({ target: 900 });
    // A drying step's light window did nothing, and is gone (`021-light-windows`).
    expect(fridge?.steps[0].settings.daynight).toBeUndefined();
    expect(fridge?.steps[0].lightHours ?? null).toBeNull();

    const tent = await one<Record<string, any>>('plans', { deviceId: LEGACY_DEVICE_IDS.controller });
    expect(tent?.steps.every((step: { settings: Document }) => step.settings.workmode === undefined)).toBe(true);
    expect(tent?.steps[2].settings.co2).toEqual({ target: 900, sunsetOff: true });

    const template = await one<Record<string, any>>('planTemplates', { ownerId: LEGACY_USER_IDS.ben, name: fixture.templates.duplicateName });
    expect(template?.steps[0].settings).toEqual({ day: { temperature: 26, humidity: 55 } });
  });

  it('writes nothing in a rehearsal, and nothing the second time', async () => {
    await migrate();
    await collection('devices').updateOne({ id: LEGACY_DEVICE_IDS.fridge }, { $set: { 'configuration.daynight.minimalDehumidifierOffTime': 60 } });

    await workModes.run(new MigrationContext(db(), true, new Date(AT + DAY)));
    expect((await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.fridge }))?.configuration.daynight.minimalDehumidifierOffTime).toBe(60);

    const context = new MigrationContext(db(), false, new Date(AT + DAY));
    await workModes.run(context);
    expect(context.stats).toMatchObject({ 'devices.written': 1, 'devices.heldTo': 1 });
    expect((await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.fridge }))?.configuration.daynight.minimalDehumidifierOffTime).toBe(
      240,
    );

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await workModes.run(again);
    expect(again.stats['devices.written'] ?? 0).toBe(0);
    expect(again.stats['plans.written'] ?? 0).toBe(0);
  });
});

describe('the light windows', () => {
  const HOUR = 3600;
  const recipe = (id: string, steps: Record<string, unknown>[]) =>
    collection('plans').insertOne({
      id,
      deviceId: `device-of-${id}`,
      steps: steps.map((step, index) => ({ id: `${id}-${index}`, stage: null, ...step })),
    });
  const stepsOf = async (id: string) => (await one<Record<string, any>>('plans', { id }))?.steps;

  it('turns a recipe´s carried window into its hours, and keeps the hour only where the recipe moves it', async () => {
    await migrate();
    // One hour throughout is only the hour the author's device happened to have.
    await recipe('one-hour', [
      { name: 'Veg', settings: { day: { temperature: 26 }, daynight: { day: 4 * HOUR, night: 22 * HOUR } } },
      { name: 'Flower', settings: { daynight: { day: 4 * HOUR, night: 16 * HOUR, linearChange: 1 } } },
    ]);
    // Switching on later to shorten the day, as a recipe that keeps 23:00 UTC does.
    await recipe('moves', [
      { name: 'Germination', settings: { workmode: 'breed', daynight: { day: 11 * HOUR, night: 23 * HOUR } } },
      { name: 'Veg', settings: { daynight: { day: 5 * HOUR, night: 23 * HOUR } } },
      { name: 'Flower', settings: { daynight: { day: 11 * HOUR, night: 23 * HOUR } } },
      { name: 'Late', settings: { daynight: { day: 11.5 * HOUR, night: 23 * HOUR } } },
      { name: 'Dry', stage: 'drying', settings: { workmode: 'dry', daynight: { day: 11 * HOUR, night: 23 * HOUR } } },
    ]);

    const context = new MigrationContext(db(), false, new Date(AT + DAY));
    await lightWindows.run(context);

    expect(await stepsOf('one-hour')).toMatchObject([
      { settings: { day: { temperature: 26 } }, lightHours: 18 },
      { settings: { daynight: { linearChange: 1 } }, lightHours: 12 },
    ]);
    expect((await stepsOf('one-hour'))[0].settings.daynight).toBeUndefined();

    const moves = await stepsOf('moves');
    // A step that runs no day loses a window that did nothing, and names no hours.
    expect(moves[0].settings).toEqual({ workmode: 'breed' });
    expect(moves[0].lightHours ?? null).toBeNull();
    expect(
      moves.slice(1, 4).map((step: { settings: { daynight: unknown }; lightHours: number }) => [step.settings.daynight, step.lightHours]),
    ).toEqual([
      [{ day: 5 * HOUR }, 18],
      [{ day: 11 * HOUR }, 12],
      [{ day: 11.5 * HOUR }, 11.5],
    ]);
    expect(moves[4].settings).toEqual({ workmode: 'dry' });
    expect(context.stats).toMatchObject({ 'plans.windowsAsHours': 2 });
  });

  it('holds a document´s window, records the cycle each device runs, and writes nothing the second time', async () => {
    await migrate();
    await collection('devices').insertMany([
      { id: 'fridge-at-midnight', type: 'fridge', configuration: { workmode: 'small', daynight: { day: 6 * HOUR, night: 0, linearChange: 1 } } },
      { id: 'tent-all-day', type: 'controller', configuration: { workmode: 'small', daynight: { day: 6 * HOUR, night: 6 * HOUR - 1 } } },
      { id: 'socket', type: 'plug', configuration: { daynight: { day: 6 * HOUR, night: 0 } } },
    ]);

    const context = new MigrationContext(db(), false, new Date(AT + DAY));
    await lightWindows.run(context);
    await context.flushAll();

    expect((await one<Record<string, any>>('devices', { id: 'fridge-at-midnight' }))?.configuration.daynight).toEqual({
      day: 6 * HOUR,
      night: 86399,
      linearChange: 1,
    });
    const allDay = (await one<Record<string, any>>('devices', { id: 'tent-all-day' }))?.configuration.daynight;
    expect(allDay.day).toBe(allDay.night + 1);
    expect(allDay.night).toBeGreaterThanOrEqual(2 * 24 * HOUR);
    expect((await one<Record<string, any>>('devices', { id: 'socket' }))?.configuration.daynight).toEqual({ day: 6 * HOUR, night: 0 });

    const cycle = await one<Record<string, any>>('targetChanges', { deviceId: 'fridge-at-midnight' });
    expect(cycle).toMatchObject({
      at: new Date(AT + DAY),
      cycle: { day: 6 * HOUR, night: 86399, workmode: 'small', sunrise: 15, sunset: 15, glides: true },
    });
    expect(await one('targetChanges', { deviceId: 'socket' })).toBeNull();
    // The migrated fridge's record carries its cycle from the first run on.
    const fridge = await collection<Record<string, any>>('targetChanges').find({ deviceId: LEGACY_DEVICE_IDS.fridge }).sort({ at: -1 }).toArray();
    expect(fridge[0].cycle).toMatchObject({ day: 21600, night: 64800, workmode: 'small' });

    const again = new MigrationContext(db(), false, new Date(AT + 2 * DAY));
    await lightWindows.run(again);
    expect(again.stats['devices.written'] ?? 0).toBe(0);
    expect(again.stats['plans.written'] ?? 0).toBe(0);
    expect(again.stats['targetChanges.written'] ?? 0).toBe(0);
  });
});

describe('germination in the dark', () => {
  const phase = (id: string, source: string, deviceId: string | null, stage = 'germination') => ({
    id,
    stage,
    preset: null,
    startedAt: new Date(AT - 10 * DAY),
    source,
    plantIds: null,
    deviceId,
    targets: null,
    setBy: null,
  });
  const phaseLine = (id: string, phaseId: string) => ({
    id,
    growId: 'grow-of-seeds',
    kind: 'phase',
    source: 'human',
    values: { kind: 'phase', phaseId, stage: 'germination', preset: null },
  });
  const stagesOf = async (name: string, id: string) =>
    ((await one<Record<string, any>>(name, { id }))?.[name === 'grows' ? 'phases' : 'steps'] ?? []).map((row: { stage: string }) => row.stage);

  it('names what ran the seedling climate under the light a seedling stage, and keeps germination where it was dark or only written down', async () => {
    await migrate();

    // The old app's germination step ran the lamp at 20 %: a seedling step, by the light it gave.
    const tent = await one<Record<string, any>>('plans', { deviceId: LEGACY_DEVICE_IDS.controller });
    expect(tent?.steps[0]).toMatchObject({ name: 'Germination', stage: 'seedling' });
    const template = await one<Record<string, any>>('planTemplates', { ownerId: LEGACY_USER_IDS.ada, name: fixture.templates.duplicateName });
    expect(template?.steps[0]).toMatchObject({ name: 'Germination', stage: 'seedling' });

    await collection('plans').insertMany([
      {
        id: 'plan-lit',
        deviceId: 'device-lit',
        steps: [
          { id: 'lit-1', stage: 'germination', preset: null, settings: { night: { temperature: 21 } } },
          { id: 'lit-2', stage: 'vegetative', preset: null, settings: {} },
        ],
      },
      {
        id: 'plan-dark',
        deviceId: 'device-dark',
        steps: [
          { id: 'dark-1', stage: 'germination', preset: null, settings: { workmode: 'breed', night: { temperature: 25 } } },
          { id: 'dark-2', stage: 'seedling', preset: null, settings: {} },
        ],
      },
    ]);
    await collection('planTemplates').insertOne({
      id: 'template-lit',
      steps: [{ id: 'template-1', stage: 'germination', preset: null, settings: {} }],
    });
    await collection('grows').insertOne({
      id: 'grow-of-seeds',
      phases: [
        phase('by-hand', 'human', 'device-lit'),
        phase('by-preset', 'preset', 'device-lit'),
        phase('by-lit-plan', 'plan', 'device-lit'),
        phase('by-dark-plan', 'plan', 'device-dark'),
        phase('in-veg', 'plan', 'device-lit', 'vegetative'),
      ],
    });
    await collection('entries').insertMany([phaseLine('line-by-hand', 'by-hand'), phaseLine('line-by-preset', 'by-preset')]);

    const context = new MigrationContext(db(), false, new Date(AT + DAY));
    await darkGermination.run(context);

    expect(await stagesOf('plans', 'plan-lit')).toEqual(['seedling', 'vegetative']);
    expect(await stagesOf('plans', 'plan-dark')).toEqual(['germination', 'seedling']);
    expect(await stagesOf('planTemplates', 'template-lit')).toEqual(['seedling']);
    expect(await stagesOf('grows', 'grow-of-seeds')).toEqual(['germination', 'seedling', 'seedling', 'germination', 'vegetative']);
    expect((await one<Record<string, any>>('entries', { id: 'line-by-preset' }))?.values).toEqual({
      kind: 'phase',
      phaseId: 'by-preset',
      stage: 'seedling',
      preset: null,
    });
    expect((await one<Record<string, any>>('entries', { id: 'line-by-hand' }))?.values.stage).toBe('germination');
    expect(context.stats).toMatchObject({
      'plans.germinationAsSeedling': 1,
      'planTemplates.germinationAsSeedling': 1,
      'grows.germinationAsSeedling': 2,
      'entries.germinationAsSeedling': 1,
    });

    const again = new MigrationContext(db(), false, new Date(AT + 2 * DAY));
    await darkGermination.run(again);
    expect(again.stats['plans.written'] ?? 0).toBe(0);
    expect(again.stats['planTemplates.written'] ?? 0).toBe(0);
    expect(again.stats['grows.written'] ?? 0).toBe(0);
    expect(again.stats['entries.written'] ?? 0).toBe(0);
  });
});

describe('the dryers', () => {
  const DRYER = 'dev-dryer-garage';

  it('carries an old database’s dryer across and deletes it with its class, its builds, its lines and its empty place', async () => {
    const at = new Date(AT - 30 * DAY);
    await collection('deviceclasses').insertOne({
      class_id: 'class-dryer',
      name: 'dryer',
      description: 'Dryer',
      concurrent: 5,
      maxfails: 10,
      firmware_id: 'fw-dryer-1.0.0',
    });
    await collection('devicefirmwares').insertOne({ firmware_id: 'fw-dryer-1.0.0', class_id: 'class-dryer', version: '1.0.0', createdAt: at });
    await collection('devicefirmwarebinaries').insertOne({ firmware_id: 'fw-dryer-1.0.0', name: 'firmware.bin', data: Buffer.from('dryer-image') });
    await collection('devices').insertOne({
      device_id: DRYER,
      username: `mqtt-${DRYER}`,
      class_id: 'class-dryer',
      device_type: 'dryer',
      owner_id: LEGACY_USER_IDS.ada,
      name: 'Trockenbox',
      configuration: '{"workmode":"dry","temperature":18,"humidity":60}',
      serialnumber: 9,
      lastseen: AT - DAY,
      current_firmware: 'fw-dryer-1.0.0',
    });
    await collection('devicelogs').insertOne({ device_id: DRYER, message: 'message-maintenance-on', severity: 0, time: at, categories: [] });
    await collection('claimcodes').insertOne({ claim_code: 'CLAIM-DRYER-01', device_id: DRYER });

    const report = await migrate();

    expect(await collection('devices').countDocuments({ type: 'dryer' })).toBe(0);
    expect(await collection('deviceClasses').countDocuments({ name: 'dryer' })).toBe(0);
    expect(await collection('firmwares').countDocuments({ classId: 'class-dryer' })).toBe(0);
    expect(await collection('firmwareBinaries').countDocuments({ firmwareId: 'fw-dryer-1.0.0' })).toBe(0);
    expect(await collection('entries').countDocuments({ deviceId: DRYER })).toBe(0);
    expect(await collection('claimCodes').countDocuments({ deviceId: DRYER })).toBe(0);
    expect((await one<Record<string, any>>('spaces', { id: spaceIdOf(DRYER) }))?.archivedAt).toBeInstanceOf(Date);

    // Everybody else's hardware is where it was.
    expect(await one('devices', { id: LEGACY_DEVICE_IDS.fridge })).not.toBeNull();
    expect(await one('deviceClasses', { name: 'fridge' })).not.toBeNull();
    expect((await one<Record<string, any>>('spaces', { id: spaceIdOf(LEGACY_DEVICE_IDS.fridge) }))?.archivedAt).toBeNull();
    // No store is configured in a spec, and the run says so rather than pretending.
    expect(report.applied.find(outcome => outcome.name === '020-retired-dryers')?.stats).toMatchObject({
      'readings.leftInTheStore': 1,
      'devices.deleted': 1,
      'spaces.ended': 1,
    });
  });

  it('asks the store the environment names to forget every reading of the device, and fails when it refuses', async () => {
    const asked: { url: string; authorization?: string; body: Record<string, string> }[] = [];
    let status = 204;
    const store = createServer((request, response) => {
      let body = '';
      request.on('data', chunk => (body += chunk));
      request.on('end', () => {
        asked.push({ url: request.url ?? '', authorization: request.headers.authorization, body: JSON.parse(body) });
        response.writeHead(status).end(status === 204 ? undefined : 'no such bucket');
      });
    });
    await new Promise<void>(resolve => store.listen(0, '127.0.0.1', resolve));
    const saved = { ...process.env };
    Object.assign(process.env, {
      INFLUXDB_URL: `http://127.0.0.1:${(store.address() as AddressInfo).port}`,
      INFLUXDB_TOKEN: 'store-token',
      INFLUXDB_ORG: 'growers',
      INFLUXDB_BUCKET: 'climate',
    });

    try {
      await readingsStore()!(DRYER);
      expect(asked).toEqual([
        {
          url: '/api/v2/delete?org=growers&bucket=climate',
          authorization: 'Token store-token',
          // Both measurements: the raw samples and the daily summaries made of them.
          body: { start: '1970-01-01T00:00:00Z', stop: '2200-01-01T00:00:00Z', predicate: `device_id="${DRYER}"` },
        },
      ]);

      status = 404;
      await expect(readingsStore()!(DRYER)).rejects.toThrow(/404 no such bucket/u);
    } finally {
      process.env = saved;
      await new Promise(resolve => store.close(resolve));
    }

    expect(readingsStore()).toBeNull();
  });

  describe('in a database already migrated', () => {
    const SHARED = 'sim-dryer-shared';
    const ALONE = 'sim-dryer-alone';
    const WITH_A_GUEST = 'sim-dryer-guest';
    const fridgeSpace = () => spaceIdOf(LEGACY_DEVICE_IDS.fridge);
    const space = (id: string) => ({ id, ownerId: LEGACY_USER_IDS.ada, kind: 'other', name: id, archivedAt: null, createdAt: new Date(AT) });
    const dryer = (id: string, spaceId: string) => ({
      id,
      type: 'dryer',
      classId: 'class-dryer',
      ownerId: LEGACY_USER_IDS.ada,
      spaceId,
      createdAt: new Date(AT),
    });

    let erased: string[];
    const erasing = () => async (deviceId: string) => {
      erased.push(deviceId);
    };

    beforeEach(async () => {
      await migrate();
      erased = [];

      await collection('deviceClasses').insertOne({ id: 'class-dryer', name: 'dryer', concurrentUpdates: 1, maxFailures: 0, firmwareIds: {} });
      await collection('firmwares').insertOne({ id: 'fw-dryer-2', classId: 'class-dryer', version: '2.0.0', createdAt: new Date(AT) });
      await collection('firmwareBinaries').insertOne({ id: 'bin-dryer-2', firmwareId: 'fw-dryer-2', name: 'firmware.bin', data: Buffer.from('x') });
      await collection('spaces').insertMany([space('space-dryer-alone'), space('space-dryer-guest')]);
      await collection('devices').insertMany([
        dryer(SHARED, fridgeSpace()),
        dryer(ALONE, 'space-dryer-alone'),
        dryer(WITH_A_GUEST, 'space-dryer-guest'),
      ]);
      await collection('memberships').insertOne({ id: 'membership-guest', spaceId: 'space-dryer-guest', userId: LEGACY_USER_IDS.ben });
      await collection('invites').insertOne({ id: 'invite-alone', spaceId: 'space-dryer-alone' });
      await collection('shareLinks').insertOne({ id: 'share-alone', subject: { type: 'space', id: 'space-dryer-alone' } });
      await collection('alarmRules').insertOne({ id: 'rule-dryer', deviceId: SHARED });
      await collection('alerts').insertOne({ id: 'alert-dryer', deviceId: SHARED, spaceId: fridgeSpace() });
      await collection('entries').insertMany([
        { id: 'line-dryer', deviceId: ALONE, spaceId: 'space-dryer-alone' },
        { id: 'note-fridge-place', deviceId: null, spaceId: fridgeSpace() },
      ]);
      await collection('plans').insertOne({ id: 'plan-dryer', deviceId: SHARED });
      await collection('targetChanges').insertOne({ id: 'targets-dryer', deviceId: SHARED });
      await collection('claimCodes').insertOne({ id: 'code-dryer', deviceId: ALONE, code: 'DRY001' });
      await collection('chartViews').insertOne({ id: 'view-both', definition: { deviceIds: [SHARED, LEGACY_DEVICE_IDS.fridge] } });
      await collection('cameras').insertOne({
        id: 'camera-dryer',
        deviceId: SHARED,
        spaceId: fridgeSpace(),
        removedAt: null,
        uid: 'TCAM9',
        secret: 's',
      });
    });

    it('deletes the dryers with their readings and everything they left, and keeps what is somebody else’s', async () => {
      const context = new MigrationContext(db(), false, new Date(AT + DAY));
      await retiredDryersWith(erasing).run(context);

      expect(erased.sort()).toEqual([ALONE, SHARED, WITH_A_GUEST].sort());
      expect(await collection('devices').countDocuments({ type: 'dryer' })).toBe(0);
      for (const name of ['alarmRules', 'alerts', 'plans', 'targetChanges', 'claimCodes']) {
        expect(await collection(name).countDocuments({ deviceId: { $in: [SHARED, ALONE, WITH_A_GUEST] } })).toBe(0);
      }
      expect(await one('entries', { id: 'line-dryer' })).toBeNull();
      expect(await one('entries', { id: 'note-fridge-place' })).not.toBeNull();
      expect((await one<Record<string, any>>('chartViews', { id: 'view-both' }))?.definition.deviceIds).toEqual([LEGACY_DEVICE_IDS.fridge]);
      expect(await one('cameras', { id: 'camera-dryer' })).toMatchObject({ deviceId: null, uid: null, secret: null, removedAt: new Date(AT + DAY) });
      expect(await collection('deviceClasses').countDocuments({ name: 'dryer' })).toBe(0);
      expect(await one('firmwares', { id: 'fw-dryer-2' })).toBeNull();
      expect(await one('firmwareBinaries', { id: 'bin-dryer-2' })).toBeNull();

      // The place it held alone ends, the one it shared with the fridge and the one somebody was invited into stay.
      expect((await one<Record<string, any>>('spaces', { id: 'space-dryer-alone' }))?.archivedAt).toEqual(new Date(AT + DAY));
      expect(await one('invites', { id: 'invite-alone' })).toBeNull();
      expect(await one('shareLinks', { id: 'share-alone' })).toBeNull();
      expect((await one<Record<string, any>>('spaces', { id: 'space-dryer-guest' }))?.archivedAt).toBeNull();
      expect((await one<Record<string, any>>('spaces', { id: fridgeSpace() }))?.archivedAt).toBeNull();
      expect(await one('devices', { id: LEGACY_DEVICE_IDS.fridge })).not.toBeNull();

      expect(context.stats).toMatchObject({ 'readings.erased': 3, 'devices.deleted': 3, 'spaces.ended': 1, 'cameras.released': 1 });
    });

    it('rehearses without a write and without asking the store, and finds nothing to do the second time', async () => {
      const rehearsal = new MigrationContext(db(), true, new Date(AT + DAY));
      await retiredDryersWith(erasing).run(rehearsal);
      expect(erased).toEqual([]);
      expect(await collection('devices').countDocuments({ type: 'dryer' })).toBe(3);
      expect(rehearsal.stats).toMatchObject({ 'readings.erased': 3, 'devices.deleted': 3, 'spaces.ended': 1 });

      await retiredDryersWith(erasing).run(new MigrationContext(db(), false, new Date(AT + DAY)));
      erased = [];
      const again = new MigrationContext(db(), false, new Date(AT + 2 * DAY));
      await retiredDryersWith(erasing).run(again);

      expect(erased).toEqual([]);
      expect(again.stats).toEqual({ rejected: 0 });
    });

    it('deletes nothing when the store refuses, so the next run finds the same dryers', async () => {
      const refusing = () => async () => {
        throw new Error('the store is down');
      };

      await expect(retiredDryersWith(refusing).run(new MigrationContext(db(), false, new Date(AT + DAY)))).rejects.toThrow('the store is down');
      expect(await collection('devices').countDocuments({ type: 'dryer' })).toBe(3);
      expect(await one('alarmRules', { id: 'rule-dryer' })).not.toBeNull();
    });
  });
});

describe('spaces', () => {
  it('makes one per claimed device, named and kinded after it', async () => {
    await migrate();

    expect(await one('spaces', { id: spaceIdOf(LEGACY_DEVICE_IDS.light) })).toBeNull();
    expect(await one<Record<string, any>>('spaces', { id: spaceIdOf(LEGACY_DEVICE_IDS.controller) })).toMatchObject({
      kind: 'tent',
      name: 'Tent',
      ownerId: LEGACY_USER_IDS.ada,
    });
    expect(await one<Record<string, any>>('spaces', { id: spaceIdOf(LEGACY_DEVICE_IDS.fridge) })).toMatchObject({ kind: 'fridge' });
  });

  /**
   * Two thirds of the fleet was never named, and the old screens showed the
   * device's id wherever a name belonged. An id is a name for a device and this
   * is a place: carrying it over would open the app, on the morning after the
   * upgrade, on a home screen of hex.
   */
  it('calls an unnamed device´s place what this app calls a new one', async () => {
    await migrate();

    const made = await one<Record<string, any>>('spaces', { id: spaceIdOf(LEGACY_DEVICE_IDS.unnamed) });

    expect(made).toMatchObject({ kind: 'tent', name: 'Tent 1', ownerId: LEGACY_USER_IDS.ada });
    expect(made?.name).not.toContain(LEGACY_DEVICE_IDS.unnamed);
  });
});

describe('the old app´s own heading', () => {
  /**
   * A client that had resolved the key wrote the English sentence in its place,
   * so the heading came over as though the grower had typed it - and a German
   * diary read "Plant log entry" above "Wurzel sichtbar, umgetopft in Jiffy".
   * It is the app's label, the same sentence on every line of that kind, and it
   * goes the way a lifecycle line's heading goes.
   */
  it('is dropped, and what somebody typed under it is kept', async () => {
    await migrate();

    const line = await one<Record<string, any>>('entries', { text: /Wurzel sichtbar/u });

    expect(line?.text).toBe('Wurzel sichtbar, umgetopft in Jiffy');
    expect(line?.text).not.toContain('Plant log entry');
    expect(await one('entries', { text: 'Plant log entry' })).toBeNull();
  });
});

describe('what a migrated grow measures', () => {
  /**
   * A name is its grower's own words from the moment it is written, and nothing
   * afterwards can tell a seeded one from a typed one - so the run has to be
   * told which language to write them in. The old account records none.
   */
  it('names the eight definitions in the language the run was given', async () => {
    await migrate();

    const grow = await one<Record<string, any>>('grows', {});
    const names = (grow?.measurements ?? []).map((measurement: { name: string }) => measurement.name);

    expect(names).toContain('Light measurement');
    expect(names).not.toContain('Lichtmessung');
  });

  it('writes the German names where the install says its growers are German', async () => {
    const context = new MigrationContext(db(), false, new Date(AT), 'de');
    await grows.run(context);
    await context.flushAll();

    const grow = await one<Record<string, any>>('grows', {});
    const measurements = (grow?.measurements ?? []) as { key: string; name: string; unit: string }[];

    expect(measurements.find(one => one.key === 'lightMeasurement')).toMatchObject({ name: 'Lichtmessung', unit: 'µmol' });
    expect(measurements.find(one => one.key === 'outsideTemperatureMeasurement')?.name).toBe('Außentemperatur');
  });
});

describe('plans', () => {
  it('takes the running plan off the device, with where it stands', async () => {
    await migrate();

    const plan = await one<Record<string, any>>('plans', { deviceId: LEGACY_DEVICE_IDS.controller });
    expect(plan?.id).toBe(planIdOf(LEGACY_DEVICE_IDS.controller));
    expect(plan?.steps).toHaveLength(4);
    expect(plan?.steps[2]).toMatchObject({ name: 'Vegetative', stage: 'vegetative', duration: { value: 4, unit: 'weeks' } });
    expect(plan?.steps[2].settings.day.temperature).toBe(27);
    expect(plan?.notify).toEqual({ mode: 'on_step', email: 'ada@example.test', writeEntries: true });
    expect(plan?.state).toMatchObject({ status: 'running', activeStepIndex: 2 });
    expect(plan?.state.stepStartedAt.getTime()).toBe(AT - 25 * DAY);
    expect(plan?.state.confirmationNotifiedAt).toBeInstanceOf(Date);
  });

  it('reads a plan that kept its steps and zeroed its clock as one that is not running', async () => {
    await migrate();

    const stopped = await one<Record<string, any>>('plans', { deviceId: LEGACY_DEVICE_IDS.fridge });
    expect(stopped?.steps).toHaveLength(2);
    expect(stopped?.state).toMatchObject({
      status: 'stopped',
      activeStepIndex: 0,
      stepStartedAt: null,
      lastAppliedAt: null,
      confirmationNotifiedAt: null,
    });
  });
});

describe('alarms', () => {
  it('becomes a rule each, and an open alert for the one that is standing triggered', async () => {
    await migrate();

    const warm = await one<Record<string, any>>('alarmRules', { id: fixture.alarms.triggered });
    expect(warm).toMatchObject({
      watch: { kind: 'reading', metric: 'temperature', upper: 31, lower: null },
      forSeconds: 300,
      severity: 'warning',
      enabled: true,
    });
    expect(warm?.delivery).toMatchObject({ mode: 'custom', custom: { channel: 'email', target: 'ada@example.test' } });
    expect(warm?.state).toMatchObject({ triggered: true, extremeValue: 33.4 });

    const webhook = await one<Record<string, any>>('alarmRules', { id: fixture.alarms.webhook });
    expect(webhook?.delivery.custom.webhook).toMatchObject({ method: 'POST', tunnel: true, reportErrors: true });
    expect(webhook?.delivery.custom.webhook.headers['X-Api-Key']).toBe('fixture-key');

    expect(await one<Record<string, any>>('alarmRules', { id: fixture.alarms.disabled })).toMatchObject({ enabled: false, severity: 'info' });

    const alerts = await collection<Record<string, any>>('alerts').find({ ruleId: fixture.alarms.triggered }).toArray();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      ruleId: fixture.alarms.triggered,
      deviceId: LEGACY_DEVICE_IDS.controller,
      spaceId: spaceIdOf(LEGACY_DEVICE_IDS.controller),
      resolvedAt: null,
      kind: 'threshold',
      severity: 'warning',
      value: null,
      extremeValue: 33.4,
    });
    // The episode began when the alarm last tripped, not when the migration ran.
    expect(alerts[0].startedAt.getTime()).toBe(AT - 2 * 60 * 60 * 1000);
  });

  it('leaves an alarm switched off whose flag is not a boolean', async () => {
    // The same cast the accounts turn on, and the one with the loudest
    // consequence: a rule that comes back enabled starts mailing whoever it
    // names the moment the server is up.
    await collection('devices').updateOne(
      { device_id: LEGACY_DEVICE_IDS.controller, 'alarms.alarmId': fixture.alarms.disabled },
      { $set: { 'alarms.$.disabled': 1 } },
    );

    await migrate();

    expect(await one<{ enabled: boolean }>('alarmRules', { id: fixture.alarms.disabled })).toMatchObject({ enabled: false });
  });

  it('carries an alarm on an output across as a rule on that output', async () => {
    await migrate();

    const outputs = fixture.alarms.outputs;
    const rule = (id: string) => one<Record<string, any>>('alarmRules', { id });

    // The fridge that has not stopped and the valve that is still open: on at
    // all is what trips them, so neither carries a band - and the threshold
    // left beside the valve, which nothing has ever read, is left behind.
    expect(await rule(outputs.running)).toMatchObject({
      watch: { kind: 'output_running', output: 'dehumidifier' },
      forSeconds: 3600,
      severity: 'warning',
    });
    expect(await rule(outputs.valve)).toMatchObject({ watch: { kind: 'output_running', output: 'co2', upper: null }, severity: 'info' });

    // The heater's thresholds were percentages of the fraction the device
    // reports, so they come back in the units the series is in.
    expect(await rule(outputs.heater)).toMatchObject({ watch: { kind: 'output_level', output: 'heater', upper: 0.8, lower: null } });

    // Every other output is compared against what it reports, unscaled.
    expect(await rule(outputs.fan)).toMatchObject({ watch: { kind: 'output_level', output: 'fan', upper: 11, lower: null }, forSeconds: 30 });
    expect(await rule(outputs.light)).toMatchObject({ watch: { kind: 'output_level', output: 'light', upper: 60, lower: 40 } });
  });

  it('opens an alert for an output alarm standing triggered, as for any other', async () => {
    await migrate();

    const alert = await one<Record<string, any>>('alerts', { ruleId: fixture.alarms.outputs.fan });
    expect(alert).toMatchObject({ deviceId: LEGACY_DEVICE_IDS.controller, resolvedAt: null, kind: 'threshold', extremeValue: 14 });
    expect(alert?.startedAt.getTime()).toBe(AT - 3 * 60 * 60 * 1000);
  });

  it('reads a threshold and a duration stored as text the way the release that wrote them read them', async () => {
    // The same cast as the flags above. Everything that ever read these
    // documents read them through a mongoose model, so `'31'` was 31 and the
    // alarm tripped at 31 degrees for years; read through the driver with a
    // strict typeof it comes back with no band and no duration at all, which is
    // a rule that can never trip and nothing said about it.
    await collection('devices').updateOne(
      { device_id: LEGACY_DEVICE_IDS.controller, 'alarms.alarmId': fixture.alarms.triggered },
      { $set: { 'alarms.$.upperThreshold': '31', 'alarms.$.thresholdSeconds': '300' } },
    );

    await migrate();

    expect(await one<Record<string, any>>('alarmRules', { id: fixture.alarms.triggered })).toMatchObject({
      watch: { kind: 'reading', metric: 'temperature', upper: 31 },
      forSeconds: 300,
    });
  });

  it('says so when a threshold is stored and cannot be read as a number', async () => {
    await collection('devices').updateOne(
      { device_id: LEGACY_DEVICE_IDS.controller, 'alarms.alarmId': fixture.alarms.triggered },
      { $set: { 'alarms.$.upperThreshold': 'warm' } },
    );

    const report = await migrate();
    const rejects = report.applied.find(outcome => outcome.name === '007-alarm-rules')?.rejects ?? [];

    // Written without its band rather than dropped, and named: a rule that
    // never fires again is not something to find out from the alarm that did
    // not come.
    expect(rejects).toContainEqual(
      expect.objectContaining({ id: fixture.alarms.triggered, dropped: false, detail: 'warm', reason: expect.stringContaining('upperThreshold') }),
    );
    expect(await one<Record<string, any>>('alarmRules', { id: fixture.alarms.triggered })).toMatchObject({ watch: { upper: null } });
  });

  it('rejects an alarm whose sensor is a name every object answers to', async () => {
    // `constructor` is a key of every plain object, so a table looked up by it
    // answers with a function rather than with nothing - and the rule that came
    // out of that named neither a reading nor an output and was never refused.
    await collection('devices').updateOne(
      { device_id: LEGACY_DEVICE_IDS.fridge },
      { $set: { alarms: [{ alarmId: 'alarm-fridge-prototype', sensorType: 'constructor', actionType: 'info', actionTarget: '' }] } },
    );

    const report = await migrate();
    const reject = report.applied.find(outcome => outcome.name === '007-alarm-rules')?.rejects.find(entry => entry.id === 'alarm-fridge-prototype');

    expect(reject?.reason).toContain('neither a reading nor an output');
    expect(await one('alarmRules', { id: 'alarm-fridge-prototype' })).toBeNull();
  });

  it('rejects an alarm on something that is neither a reading nor an output', async () => {
    await collection('devices').updateOne(
      { device_id: LEGACY_DEVICE_IDS.fridge },
      { $set: { alarms: [{ alarmId: 'alarm-fridge-nonsense', sensorType: 'pressure', actionType: 'info', actionTarget: '' }] } },
    );

    const report = await migrate();
    const reject = report.applied.find(outcome => outcome.name === '007-alarm-rules')?.rejects[0];

    expect(reject?.id).toBe('alarm-fridge-nonsense');
    expect(reject?.reason).toContain('neither a reading nor an output');
    expect(await one('alarmRules', { id: 'alarm-fridge-nonsense' })).toBeNull();
  });
});

describe('cameras', () => {
  it('makes the Terp Cam a camera of its own and keeps its secret out of the device', async () => {
    await migrate();

    const camera = await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.controller) });
    expect(camera).toMatchObject({ kind: 'terpcam_controller', did: 'TCAM0001', uid: 'UID0001TCAM', url: null, removedAt: null });
    expect(camera?.secret).toBe('fixture-cam-password');
    expect(camera?.entitlement.grant).toBe('migration');
    expect(camera?.entitlement.validUntil.getTime()).toBeGreaterThan(AT);
  });

  it('makes a camera of a device’s stream, and gives it the stills that came from it', async () => {
    await migrate();

    const fridge = await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.fridge) });
    expect(fridge).toMatchObject({
      kind: 'rtsp',
      deviceId: LEGACY_DEVICE_IDS.fridge,
      spaceId: spaceIdOf(LEGACY_DEVICE_IDS.fridge),
      url: 'rtsp://cam:secret@10.0.0.60:554/stream1',
      transport: 'tcp',
      tunnel: true,
      model: 'tapo_c200',
      maintenanceOff: true,
    });

    // The tent's own stream, and every picture its pipeline delivered.
    const tent = cameraIdOf(LEGACY_DEVICE_IDS.controller);
    const delivered = await collection<Record<string, any>>('media').find({ cameraId: tent }).toArray();
    expect(delivered.map(picture => picture.id).sort()).toEqual(
      [...fixture.images.stills, ...Object.values(fixture.images.timelapses), fixture.images.inline].sort(),
    );
  });

  it('keeps a stream read as RTSP over HTTP, which the old app offered beside TCP', async () => {
    await collection('devices').updateOne({ device_id: LEGACY_DEVICE_IDS.fridge }, { $set: { 'cloudSettings.rtspStreamTransport': 'https' } });

    await migrate();

    expect(await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.fridge) })).toMatchObject({ transport: 'https' });
  });

  it('gives a device that has stills but no stream a retired camera, so no picture loses its link', async () => {
    await migrate();

    const retired = await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.fan) });
    expect(retired?.removedAt).toBeInstanceOf(Date);

    for (const imageId of fixture.images.withoutCamera) {
      expect((await one<Record<string, any>>('media', { id: imageId }))?.cameraId).toBe(retired?.id);
    }
  });

  /**
   * Two thirds of the fleet was never named, and the camera took the device's
   * id when there was no name to take - so three of the ten cameras in the
   * restored database were drawn under a bare uuid on every screen that names
   * one. `004-spaces` argues the same case about the same device and gives its
   * place a name a person can read; a camera gets one too.
   */
  it('gives an unnamed device’s camera a name rather than the device’s id', async () => {
    await migrate();

    const camera = await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.unnamed) });
    expect(camera?.name).toBe('Camera 1');
    expect(camera?.kind).toBe('rtsp');

    // A name its owner typed is theirs and is left exactly as it stands.
    expect((await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.fridge) }))?.name).toBe('Cellar fridge');
  });

  it('dates a camera by the newest picture it delivered, so a quiet one does not read as one that never worked', async () => {
    await migrate();

    // The tent's newest still is a day old; the fridge has a stream and has
    // never delivered anything; the fan's camera is gone and its last picture is
    // thirty-nine days old. All three are quiet, and only one of them is a
    // camera nobody ever got a picture out of.
    const dated = async (deviceId: string) => (await one<Record<string, any>>('cameras', { id: cameraIdOf(deviceId) }))?.state.lastStillAt;

    expect(await dated(LEGACY_DEVICE_IDS.controller)).toEqual(new Date(AT - DAY));
    expect(await dated(LEGACY_DEVICE_IDS.fridge)).toBeNull();
    expect(await dated(LEGACY_DEVICE_IDS.fan)).toEqual(new Date(AT - 39 * DAY));
  });

  it('dates it by a picture and not by a film, which covers the hours after the last one', async () => {
    await migrate();

    const camera = await one<Record<string, any>>('cameras', { id: cameraIdOf(LEGACY_DEVICE_IDS.controller) });
    const film = await one<Record<string, any>>('media', { id: fixture.images.timelapses['1d'] });

    // The day's film runs on past the still the camera is dated by, so dating a
    // camera by everything its pipeline produced would claim it was delivering
    // twelve hours longer than it was.
    expect(film?.endsAt.getTime()).toBeGreaterThan(camera?.state.lastStillAt.getTime());
  });
});

describe('plan templates', () => {
  it('keeps two owners’ templates of one name, and hands the install’s own to an administrator', async () => {
    await migrate();

    const shared = await collection<Record<string, any>>('planTemplates').find({ name: fixture.templates.duplicateName }).toArray();
    expect(shared.map(template => template.ownerId).sort()).toEqual([LEGACY_USER_IDS.ada, LEGACY_USER_IDS.ben].sort());

    expect(await one<Record<string, any>>('planTemplates', { name: 'Photoperiod starter' })).toMatchObject({
      ownerId: LEGACY_USER_IDS.admin,
      isPublic: true,
    });
  });
});

describe('grows', () => {
  it('reconstructs a cycle per rollback or rename, with its phases in order and one placement', async () => {
    await migrate();

    const grows = await collection<Record<string, any>>('grows').find({}).sort({ startedAt: 1 }).toArray();
    expect(grows.map(grow => grow.name)).toEqual([fixture.grows.finished.name, fixture.grows.merged.name, fixture.grows.running.name]);

    const finished = grows.find(grow => grow.name === fixture.grows.finished.name)!;
    const startedAt = finished.phases.map((phase: any) => phase.startedAt.getTime());

    expect(finished.phases.map((phase: any) => phase.stage)).toEqual(['germination', 'seedling', 'vegetative', 'flowering', 'drying', 'curing']);
    expect(startedAt).toEqual([...startedAt].sort((left: number, right: number) => left - right));
    expect(finished.endedAt.getTime()).toBe(fixture.grows.finished.endedAt);
    expect(finished.placements).toHaveLength(1);
    expect(finished.placements[0]).toMatchObject({ spaceId: spaceIdOf(LEGACY_DEVICE_IDS.controller), plantIds: null });
    expect(finished.measurements).toHaveLength(8);
    expect(finished.slug).toMatch(/^blue-dream-/u);

    // Two plantings of one strain with no rollback between them are one grow.
    expect(grows.find(grow => grow.name === fixture.grows.merged.name)?.phases).toHaveLength(fixture.grows.merged.stages);
  });

  it('makes no grow of a running plan with no stage, and does not stop the run for it', async () => {
    const report = await migrate();
    const grows = report.applied.find(outcome => outcome.name === '010-grows');

    // A plan whose steps carry no stage is the ordinary shape of a plan - only
    // the guided onboarding's reference plans ever wrote one - and the old app
    // made no grow of it either. So it is a number in the step's own record
    // rather than a row that stops the boot, which no operator could act on
    // short of asserting a stage nobody chose.
    expect(grows?.rejectCount).toBe(0);
    expect(grows?.stats['grows.planWithoutStage']).toBe(1);
    expect(await collection('grows').countDocuments({ 'placements.spaceId': spaceIdOf(LEGACY_DEVICE_IDS.plug) })).toBe(0);

    // Everything else about that device comes across: the device, its space and
    // its plan standing on the step it was running.
    expect(await one('devices', { id: LEGACY_DEVICE_IDS.plug })).not.toBeNull();
    expect(await one('spaces', { id: spaceIdOf(LEGACY_DEVICE_IDS.plug) })).not.toBeNull();
    expect(await one<Record<string, any>>('plans', { deviceId: LEGACY_DEVICE_IDS.plug })).toMatchObject({
      state: { status: 'running', activeStepIndex: 1 },
    });
  });

  it('starts the day counter where the first lifecycle entry is', async () => {
    await migrate();

    const running = await one<Record<string, any>>('grows', { name: fixture.grows.running.name });
    // `day = floor((now - phases[0].startedAt) / 1 d) + 1`, from the ADR.
    const day = Math.floor((AT - running!.phases[0].startedAt.getTime()) / DAY) + 1;

    expect(running?.startedAt.getTime()).toBe(fixture.grows.running.startedAt);
    expect(running?.phases[0].startedAt.getTime()).toBe(fixture.grows.running.startedAt);
    expect(running?.endedAt).toBeNull();
    expect(day).toBe(41);
  });
});

/**
 * The step that widens a measurement's target into a band, run on its own over
 * grows the app itself wrote.
 *
 * It is the one step whose input is not the old database: a grow the migration
 * reconstructs carries the eight definitions with both ends already, and what
 * this step is for is the grow somebody has been running since before a target
 * was a range. So the grows are seeded here in the shape that release left
 * behind, and every shape it could have left behind is one case: the single
 * number, a definition with no target at all, a grow already carrying a band,
 * and a grow measuring nothing.
 */
describe('the band a measurement is aimed at', () => {
  const HEIGHT = { key: 'height', name: 'Height', unit: 'cm', perPlant: true, chart: true };
  const ACIDITY = { key: 'ph_input', name: 'pH in', unit: '', perPlant: false, chart: true };

  const seed = (id: string, measurements: Document[]): Promise<unknown> => collection<Document>('grows').insertOne({ id, name: id, measurements });

  const measurementsOf = async (id: string): Promise<Document[]> => (await one<{ measurements: Document[] }>('grows', { id }))?.measurements ?? [];

  const widen = async (dryRun = false): Promise<Record<string, number>> => {
    const context = new MigrationContext(db(), dryRun, new Date(AT));
    await measurementBand.run(context);

    return context.stats;
  };

  it('spreads the number that was aimed at over both ends, and drops the key it came from', async () => {
    await seed('grow-before-the-band', [
      { ...HEIGHT, target: 60 },
      { ...ACIDITY, target: null },
    ]);

    expect(await widen()).toMatchObject({ 'grows.measurementBandWidened': 1 });

    const [height, acidity] = await measurementsOf('grow-before-the-band');
    expect(height).toMatchObject({ key: 'height', targetMin: 60, targetMax: 60 });
    expect(height).not.toHaveProperty('target');
    // A definition nobody aimed anywhere keeps both ends open rather than
    // gaining a band it never had.
    expect(acidity).toMatchObject({ targetMin: null, targetMax: null });
    expect(acidity).not.toHaveProperty('target');
  });

  it('leaves a grow that already carries a band, and one that measures nothing, as they are', async () => {
    await seed('grow-with-a-band', [{ ...ACIDITY, targetMin: 6.2, targetMax: 6.5 }]);
    await seed('grow-measuring-nothing', []);
    await seed('grow-before-the-band', [{ ...HEIGHT, target: 60 }]);

    expect(await widen()).toMatchObject({ 'grows.measurementBandWidened': 1 });

    expect(await measurementsOf('grow-with-a-band')).toEqual([{ ...ACIDITY, targetMin: 6.2, targetMax: 6.5 }]);
    expect(await measurementsOf('grow-measuring-nothing')).toEqual([]);
  });

  it('does not empty the band of the definition standing beside an old target', async () => {
    await seed('grow-half-way', [
      { ...HEIGHT, target: 60 },
      { ...ACIDITY, targetMin: 6.2, targetMax: 6.5 },
    ]);

    await widen();

    const [height, acidity] = await measurementsOf('grow-half-way');
    expect(height).toMatchObject({ targetMin: 60, targetMax: 60 });
    expect(acidity).toMatchObject({ targetMin: 6.2, targetMax: 6.5 });
  });

  it('counts what it would widen in a rehearsal and writes none of it', async () => {
    await seed('grow-before-the-band', [{ ...HEIGHT, target: 60 }]);

    expect(await widen(true)).toMatchObject({ 'grows.measurementBandWidened': 1 });

    expect(await measurementsOf('grow-before-the-band')).toEqual([{ ...HEIGHT, target: 60 }]);
  });

  it('finds nothing left to do when it is run again', async () => {
    await seed('grow-before-the-band', [{ ...HEIGHT, target: 60 }]);
    await widen();
    const widened = await measurementsOf('grow-before-the-band');

    expect(await widen()).toMatchObject({ 'grows.measurementBandWidened': 0 });

    expect(await measurementsOf('grow-before-the-band')).toEqual(widened);
  });
});

/**
 * The camera passwords in the diary.
 *
 * An RTSP camera is opened with its credentials in the address, and a capture
 * that failed wrote ffmpeg's whole command line into the line about it - so a
 * migrated diary holds the password of every stream that ever failed, in the
 * parameter of a keyed line and in the free text of an unkeyed one alike. The
 * credentials here are invented; what is asserted is that none of that shape
 * survives, because the stored line is read on the rail, on a week card and in
 * the export's `diary.csv`.
 */
describe('the credentials a camera line carried', () => {
  const PASSWORD = 'sup3r-s3cret';
  // The shape, as a reader of the database would look for it rather than as the
  // redaction spells it, so this fails if the two ever drift apart.
  const CREDENTIALS = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]*@/i;

  const carrying = () =>
    collection<Document>('entries').countDocuments({
      $or: [{ text: { $regex: CREDENTIALS } }, { 'message.params': { $elemMatch: { $regex: CREDENTIALS } } }],
    });

  const strike = async (dryRun = false): Promise<Record<string, number>> => {
    const context = new MigrationContext(db(), dryRun, new Date(AT));
    await entryCredentials.run(context);

    return context.stats;
  };

  const seed = (id: string, line: Document): Promise<unknown> => collection<Document>('entries').insertOne({ id, kind: 'system', ...line });

  it('leaves no line of the whole migrated diary carrying a password', async () => {
    await migrate();

    expect(await collection('entries').countDocuments()).toBeGreaterThan(0);
    expect(await carrying()).toBe(0);
    expect(await collection<Document>('entries').countDocuments({ text: { $regex: PASSWORD } })).toBe(0);
    expect(await collection<Document>('entries').countDocuments({ 'message.params': { $elemMatch: { $regex: PASSWORD } } })).toBe(0);
  });

  it('keeps everything the line said apart from the password', async () => {
    await migrate();

    const keyed = await one<Document>('entries', {
      'message.key': 'message-rtsp-stream-error',
      'message.params': { $elemMatch: { $regex: /ffmpeg|refused/ } },
    });
    expect((keyed?.message as { params: string[] }).params[0]).toBe(
      'Error opening input rtsp://<credentials>@10.0.0.60:554/stream1: Connection refused',
    );

    const free = await one<Document>('entries', { text: { $regex: /ffmpeg failed/ } });
    expect(free?.text).toBe('Webcam error\n\nffmpeg failed on rtsp://<credentials>@10.0.0.60:554/stream1');
  });

  it('rewrites a line in either of the two fields that hold words, and invents no message for one that has none', async () => {
    await seed('line-with-a-key', {
      text: null,
      message: { key: 'message-rtsp-stream-error', params: [`opening rtsp://cam:${PASSWORD}@10.0.0.60:554/s1`] },
    });
    await seed('line-with-words', { text: `ffmpeg failed on rtsp://cam:${PASSWORD}@10.0.0.60:554/s1`, message: null });

    expect(await strike()).toMatchObject({ 'entries.credentialsRedacted': 2 });

    const keyed = await one<Document>('entries', { id: 'line-with-a-key' });
    expect((keyed?.message as { params: string[] }).params).toEqual(['opening rtsp://<credentials>@10.0.0.60:554/s1']);
    expect(keyed?.text).toBeNull();

    const words = await one<Document>('entries', { id: 'line-with-words' });
    expect(words?.text).toBe('ffmpeg failed on rtsp://<credentials>@10.0.0.60:554/s1');
    expect(words?.message).toBeNull();
  });

  it('leaves a line that carries no credential exactly as it is', async () => {
    const innocent = { text: 'Watered 2 l, rtsp://10.0.0.60:554/stream1 is fine', message: null };
    await seed('line-with-none', innocent);

    expect(await strike()).toMatchObject({ 'entries.credentialsRedacted': 0 });

    expect(await one<Document>('entries', { id: 'line-with-none' })).toMatchObject(innocent);
  });

  it('counts what it would strike in a rehearsal and writes none of it', async () => {
    const said = `opening rtsp://cam:${PASSWORD}@10.0.0.60:554/s1`;
    await seed('line-with-a-key', { text: null, message: { key: 'message-rtsp-stream-error', params: [said] } });

    expect(await strike(true)).toMatchObject({ 'entries.credentialsRedacted': 1 });

    expect(((await one<Document>('entries', { id: 'line-with-a-key' }))?.message as { params: string[] }).params).toEqual([said]);
  });

  it('finds nothing left to do when it is run again', async () => {
    await seed('line-with-words', { text: `ffmpeg failed on rtsp://cam:${PASSWORD}@10.0.0.60:554/s1`, message: null });
    await strike();
    const struck = await one<Document>('entries', { id: 'line-with-words' });

    expect(await strike()).toMatchObject({ 'entries.credentialsRedacted': 0 });

    expect(await one<Document>('entries', { id: 'line-with-words' })).toEqual(struck);
  });

  /** More rows than one batch holds, so the loop that ends when nothing matches is the thing under test. */
  it('rewrites every line of a diary larger than one batch', async () => {
    const many = Array.from({ length: 1200 }, (unused, index) => ({
      id: `line-${index}`,
      kind: 'system',
      text: `ffmpeg failed on rtsp://cam:${PASSWORD}@10.0.0.60:554/s${index}`,
      message: null,
    }));
    await collection<Document>('entries').insertMany(many);

    expect(await strike()).toMatchObject({ 'entries.credentialsRedacted': 1200 });

    expect(await carrying()).toBe(0);
  });
});

describe('entries', () => {
  it('writes one of every kind the transform produces', async () => {
    await migrate();

    const kinds = await collection('entries').distinct('kind');
    expect(kinds.sort()).toEqual(['alarm', 'measurement', 'note', 'phase', 'plan', 'system']);
  });

  it('reads the kind and the source off the categories', async () => {
    await migrate();

    const kinds = await collection<Record<string, any>>('entries').find({}).toArray();
    const byMessage = (key: string) => kinds.find(entry => entry.message?.key === key);

    expect(byMessage('message-alarm-triggered')).toMatchObject({ kind: 'alarm', source: 'alarm', severity: 'warning' });
    expect(byMessage('message-recipe-advanced')).toMatchObject({ kind: 'plan', source: 'plan' });
    expect(byMessage('message-recipe-advanced')?.values).toMatchObject({ planId: planIdOf(LEGACY_DEVICE_IDS.controller), stepIndex: 2 });
    expect(byMessage('message-co2-low')).toMatchObject({ kind: 'system', source: 'device', severity: 'warning' });
    expect(byMessage('message-co2-low')?.message.params).toEqual(['380']);
    expect(byMessage('message-rtsp-stream-error')).toMatchObject({ cameraId: cameraIdOf(LEGACY_DEVICE_IDS.fridge) });
  });

  it('keeps what a person wrote as text and points a photo entry at its pictures', async () => {
    await migrate();

    const note = await one<Record<string, any>>('entries', { text: 'Topped both plants and tied them down.' });
    expect(note).toMatchObject({ kind: 'note', source: 'human', authorId: LEGACY_USER_IDS.ada, mediaIds: fixture.images.photos });
    expect(note?.growId).not.toBeNull();
    expect(note?.spaceId).toBe(spaceIdOf(LEGACY_DEVICE_IDS.controller));
  });

  it('turns the fixed measurement fields into readings', async () => {
    await migrate();

    const measurement = await one<Record<string, any>>('entries', { kind: 'measurement', text: 'Weekly readings.' });
    const readings = Object.fromEntries(measurement!.values.readings.map((reading: any) => [reading.key, reading.value]));
    expect(readings).toMatchObject({ phMeasurement: 6.2, ecMeasurement: 1.6, co2FillingInitial: 425 });
  });

  it('writes a lifecycle entry as a phase entry naming the phase of its grow', async () => {
    await migrate();

    const phases = await collection<Record<string, any>>('entries').find({ kind: 'phase' }).toArray();
    const grow = await one<Record<string, any>>('grows', { name: fixture.grows.running.name });
    const phaseIds = new Set(grow?.phases.map((phase: any) => phase.id));

    // The app writes `['diary', <slug>]`, the plan engine the slug alone.
    expect(phases.filter(entry => entry.source === 'human').length).toBeGreaterThan(0);
    expect(phases.filter(entry => entry.source === 'plan').length).toBeGreaterThan(0);
    expect(phases.filter(entry => phaseIds.has(entry.values.phaseId))).toHaveLength(fixture.grows.running.stages);
  });

  /**
   * The stage is in the row's own values, so the old app's heading for the
   * change adds nothing and would stand in front of it on every migrated phase
   * line, in English whatever language the reader is in. The words under the
   * heading are the grower's and are the whole point of keeping the line.
   */
  it('keeps what somebody typed under a phase line and drops the heading the old app put on it', async () => {
    await migrate();

    const written = await one<Record<string, any>>('entries', { kind: 'phase', text: { $ne: null } });

    expect(written?.text).toBe('Am Freitag geerntet, hängt jetzt im Keller.');
    expect(await collection<Record<string, any>>('entries').countDocuments({ kind: 'phase', text: /Plant phase change/ })).toBe(0);
    expect(await collection<Record<string, any>>('entries').countDocuments({ kind: 'phase', message: { $ne: null } })).toBe(0);
  });

  it('carries every line that is still there, whatever the deleted flag says', async () => {
    // The app sets the flag on every diary entry it writes and deleting one
    // really removed the row, so a line carrying it is a line somebody kept -
    // and reading the flag as a deletion would empty a grower's whole diary.
    const report = await migrate();

    expect(await one<Record<string, any>>('entries', { text: 'Wrong device.' })).toMatchObject({ kind: 'note', source: 'human' });
    expect(await one<Record<string, any>>('entries', { 'message.key': 'message-device-configuration-updated' })).toMatchObject({ kind: 'system' });
    expect(await one<Record<string, any>>('entries', { 'message.key': 'message-recipe-step-manually-activated' })).toMatchObject({ kind: 'plan' });

    const rejects = report.applied.find(outcome => outcome.name === '011-entries')?.rejects ?? [];
    expect(rejects.some(reject => reject.reason.includes('author deleted'))).toBe(false);
  });
});

describe('media', () => {
  it('keeps the picture id, so the bytes stay where they are', async () => {
    await migrate();

    for (const imageId of fixture.images.stills) {
      expect(await one<Record<string, any>>('media', { id: imageId })).toMatchObject({
        kind: 'still',
        mime: 'image/jpeg',
        cameraId: cameraIdOf(LEGACY_DEVICE_IDS.controller),
      });
    }

    expect(await one<Record<string, any>>('media', { id: fixture.images.timelapses['1w'] })).toMatchObject({ kind: 'timelapse', window: 'week' });

    const photo = await one<Record<string, any>>('media', { id: fixture.images.photos[0] });
    expect(photo).toMatchObject({ kind: 'photo', cameraId: null, uploadedBy: LEGACY_USER_IDS.ada, spaceId: spaceIdOf(LEGACY_DEVICE_IDS.controller) });
    expect(photo?.growId).not.toBeNull();
  });

  it('refuses a picture whose format is a name every object answers to', async () => {
    // As with the alarm above: read off a plain object, `constructor` is a
    // format the table appears to know, and the row that came out of it carried
    // neither a kind nor a mime type and was never refused.
    const picture = fixture.images.stills[0];
    await collection('images').updateOne({ image_id: picture }, { $set: { format: 'constructor' } });

    const report = await migrate();
    const reject = report.applied.find(outcome => outcome.name === '012-media')?.rejects.find(entry => entry.id === picture);

    expect(reject?.reason).toContain('a format nothing knows');
    expect(await one('media', { id: picture })).toBeNull();
  });
});

describe('the lines a controller repeats until somebody fixes it', () => {
  const MINUTE = 60 * 1000;

  /** `howMany` of one repeated line, a minute apart, the newest of them a minute before the fixture's instant. */
  const repeat = async (deviceId: string, key: string, howMany: number): Promise<void> => {
    await collection('devicelogs').insertMany(
      Array.from({ length: howMany }, (unused, index) => ({
        device_id: deviceId,
        title: key,
        message: key,
        severity: 0,
        time: new Date(AT - (howMany - index) * MINUTE),
        categories: [],
        __v: 0,
      })),
    );
  };

  const repeats = (deviceId: string, key: string) => collection('entries').countDocuments({ deviceId, 'message.key': key });

  it('carries the newest hundred per device and leaves the rest behind, counted', async () => {
    await repeat(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-fail', 130);
    await repeat(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-deviate', 112);
    await repeat(LEGACY_DEVICE_IDS.fridge, 'message-ext-sensor-fail', 40);

    const outcome = (await migrate()).applied.find(applied => applied.name === '011-entries');

    // Thirty of the first and thirteen of the second - the fixture's own deviate
    // line is weeks older than these and counts with them, parameter and all. A
    // device that repeated itself fewer than a hundred times loses nothing, and
    // neither does anything else in the collection.
    expect(outcome?.stats['entries.repeatedLeftBehind']).toBe(43);
    expect(outcome?.rejectCount).toBe(0);
    expect(await repeats(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-fail')).toBe(100);
    expect(await repeats(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-deviate')).toBe(100);
    expect(await repeats(LEGACY_DEVICE_IDS.fridge, 'message-ext-sensor-fail')).toBe(40);

    // The newest hundred, rather than the first hundred the step met.
    const kept = await collection<{ occurredAt: Date }>('entries')
      .find({ deviceId: LEGACY_DEVICE_IDS.controller, 'message.key': 'message-ext-sensor-fail' })
      .toArray();
    expect(Math.min(...kept.map(entry => entry.occurredAt.getTime()))).toBe(AT - 100 * MINUTE);
  });

  it('leaves every other line exactly where it was', async () => {
    await repeat(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-fail', 130);

    await migrate();

    expect(await collection('entries').countDocuments()).toBe(fixture.counts.devicelogs + 100);
  });

  it('keeps the same hundred where the database has no $topN, as MongoDB 4.4 has not', async () => {
    await repeat(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-fail', 130);
    await repeat(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-deviate', 112);
    await repeat(LEGACY_DEVICE_IDS.fridge, 'message-ext-sensor-fail', 40);
    // Two lines in the same millisecond, which only the id behind the time tells apart.
    await collection('devicelogs').insertMany(
      [0, 1].map(() => ({
        device_id: LEGACY_DEVICE_IDS.controller,
        title: 'x',
        message: 'message-ext-sensor-fail:2',
        time: new Date(AT),
        categories: [],
      })),
    );

    const byGroup = (groups: Awaited<ReturnType<typeof newestRepeatedLines>>) =>
      Object.fromEntries(
        groups.map(group => [`${group._id.deviceId}|${group._id.key}`, { total: group.total, keep: group.keep.map(String).sort() }]),
      );
    const withTopN = byGroup(await newestRepeatedLines(collection('devicelogs'), true));

    expect(byGroup(await newestRepeatedLines(collection('devicelogs'), false))).toEqual(withTopN);
    expect(withTopN[`${LEGACY_DEVICE_IDS.controller}|message-ext-sensor-fail`]).toMatchObject({ total: 132 });
    expect(withTopN[`${LEGACY_DEVICE_IDS.controller}|message-ext-sensor-fail`].keep).toHaveLength(100);
  });

  it('keeps the same hundred on a second run, so a resumed run does not shift the window', async () => {
    await repeat(LEGACY_DEVICE_IDS.controller, 'message-ext-sensor-fail', 130);
    await migrate();

    const first = await collection('entries').distinct('id', { 'message.key': 'message-ext-sensor-fail' });
    await collection('migrations').deleteOne({ name: '011-entries' });
    await migrate();

    expect((await collection('entries').distinct('id', { 'message.key': 'message-ext-sensor-fail' })).sort()).toEqual(first.sort());
  });
});

describe('the documents no transform can take', () => {
  it('stops the run at the step that could not take them, and says which rows they were', async () => {
    // A report nobody has to read is not a safeguard: a rule that dropped every
    // diary line anybody had written reported each one and finished green.
    const run = new MigrationRunner(connection).run({ dryRun: false });

    await expect(run).rejects.toThrow(RejectedRows);
    await expect(run).rejects.toThrow(/devicefirmwarebinaries/u);

    // It stopped where it stopped: the steps before it are applied, the ones
    // after it have not run, and the collections they read are untouched.
    expect(await collection('migrations').countDocuments()).toBeGreaterThan(0);
    expect(await collection('migrations').countDocuments()).toBeLessThan(MIGRATION_STEPS.length);
    expect(await collection('entries').countDocuments()).toBe(0);
    expect(await collection('devicelogs').countDocuments()).toBe(fixture.counts.devicelogs);
  });

  it('stops again on the next run, rather than skipping the step it could not finish', async () => {
    await expect(new MigrationRunner(connection).run({ dryRun: false })).rejects.toThrow(RejectedRows);
    await expect(new MigrationRunner(connection).run({ dryRun: false })).rejects.toThrow(/devicefirmwarebinaries/u);
  });

  it('carries on from where it stopped once it is told the rows may be left behind', async () => {
    await expect(new MigrationRunner(connection).run({ dryRun: false })).rejects.toThrow(RejectedRows);

    const report = await migrate();

    expect(report.applied.length + report.alreadyApplied.length).toBe(MIGRATION_STEPS.length);
    expect(await collection('entries').countDocuments()).toBe(fixture.counts.devicelogs);
  });

  it('reports every one of them and runs to the end anyway', async () => {
    const report = await migrate();
    const rejects = report.applied.flatMap(outcome => outcome.rejects.map(reject => ({ step: outcome.name, ...reject })));

    expect(rejects.map(reject => `${reject.step} ${reject.source} ${reject.dropped ? 'dropped' : 'kept'}`)).toEqual([
      // A build's file from before the name was stored: OTA asks for a file by
      // name, so a row without one has never answered a request.
      '003-fleet devicefirmwarebinaries dropped',
      '003-fleet claimcodes dropped',
      // The configuration that is not JSON: the device is migrated without one.
      '005-devices devices kept',
    ]);

    const configuration = rejects.find(reject => reject.source === 'devices');
    expect(configuration?.id).toBe(LEGACY_DEVICE_IDS.fan);
    expect(configuration?.detail).toContain('"workmode":"small"');
    expect((await one<Record<string, any>>('devices', { id: LEGACY_DEVICE_IDS.fan }))?.configuration).toBeNull();

    expect(rejects.find(reject => reject.source === 'claimcodes')?.id).toBe(fixture.claimCodes.orphan);
    expect(await one('claimCodes', { code: fixture.claimCodes.orphan })).toBeNull();
    expect(await one<Record<string, any>>('claimCodes', { code: fixture.claimCodes.forLightDevice })).toMatchObject({
      deviceId: LEGACY_DEVICE_IDS.light,
    });
  });

  it('keeps every one of them in the record it wrote, with its count', async () => {
    await migrate();

    const record = await one<Record<string, any>>('migrations', { name: '003-fleet' });
    expect(record?.rejectCount).toBe(2);
    expect(record?.rejects).toHaveLength(2);
  });
});

describe('the collections that are not migrated', () => {
  it('moves them aside and counts what was left behind', async () => {
    const report = await migrate();
    const stats = report.applied.find(outcome => outcome.name === '013-retired-collections')?.stats;

    expect(stats?.['shares.leftBehind']).toBe(fixture.counts.shares);
    expect(await collection('shareLinks').countDocuments()).toBe(0);
    expect(await collection('chartViews').countDocuments()).toBe(0);
    expect(await names()).toEqual(expect.arrayContaining(['legacy_shares', 'legacy_chartpresets', 'legacy_passwordtokens']));
  });
});

describe('running the migrations twice', () => {
  it('leaves exactly the database the first run left', async () => {
    await migrate();
    const migrated = await snapshotOf(db());

    const second = await migrate();

    expect(second.applied).toEqual([]);
    expect(await snapshotOf(db())).toEqual(migrated);
  });

  it('rewrites the same documents rather than second ones when every step is made to run again', async () => {
    await migrate();
    const migrated = await snapshotOf(db(), { acrossRuns: true });

    // What the record says has run is the only thing keeping a step from
    // running again, so forgetting it is how every transform is made to repeat.
    await collection('migrations').deleteMany({});
    await migrate();

    expect(await snapshotOf(db(), { acrossRuns: true })).toEqual(migrated);
  });
});

describe('a run that was killed part-way', () => {
  it('continues where it stopped and ends where an uninterrupted run ends', async () => {
    const [resumed, uninterrupted] = [await migratedScratchDatabase('killed-run', '011-entries'), await migratedScratchDatabase('clean-run', null)];

    expect(resumed).toEqual(uninterrupted);
  });

  it('never touches the old data again once it has been moved aside', async () => {
    const restore = killPartWay('011-entries', 5);
    try {
      await expect(migrate()).rejects.toThrow(/killed part-way/u);
    } finally {
      restore();
    }

    // The rename happened, a few entries were written and the record was not.
    expect(await names()).toContain('legacy_devicelogs');
    expect(await collection('entries').countDocuments()).toBe(5);
    expect(await one('migrations', { name: '011-entries' })).toBeNull();

    await migrate();

    expect(await collection('legacy_devicelogs').countDocuments()).toBe(fixture.counts.devicelogs);
    expect(await collection('entries').countDocuments()).toBe(fixture.counts.devicelogs);
    expect(await collection('migrations').countDocuments()).toBe(MIGRATION_STEPS.length);
  });
});

/**
 * A run that stopped after `stopAfter`, which is the state a killed migration
 * leaves behind: the steps up to there recorded, the collections they read
 * moved aside, and every collection no step has reached still standing under its
 * own name with the only copy of its rows in it.
 */
const migrateUpTo = async (stopAfter: string): Promise<void> => {
  const all = [...MIGRATION_STEPS];
  const upTo = all.slice(0, all.findIndex(step => step.name === stopAfter) + 1);

  MIGRATION_STEPS.splice(0, MIGRATION_STEPS.length, ...upTo);
  try {
    await new MigrationRunner(connection).run({ dryRun: false, allowRejects: true });
  } finally {
    MIGRATION_STEPS.splice(0, MIGRATION_STEPS.length, ...all);
  }
};

const recordsFor = (steps: { name: string }[]): Record<string, unknown>[] =>
  steps.map(step => ({ id: `migration-${step.name}`, name: step.name, rejectCount: 0 }));

describe('a record that claims more than the database holds', () => {
  it('refuses when a step that says it ran has not run over this data', async () => {
    // A migration over a database with no old data in it moves nothing aside,
    // so its record survives a restore with no `legacy_*` standing beside what
    // was restored: one generation of the old shapes, and a record saying every
    // step has already run over them.
    for (const existing of await db().collections()) await existing.drop();
    await migrate();
    fixture = await seedLegacyDatabase(connection, AT);

    await expect(new MigrationRunner(connection).run({ dryRun: false, allowRejects: true })).rejects.toThrow(StaleMigrationRecord);
    expect(await collection('spaces').countDocuments()).toBe(0);
  });

  it('refuses the same way on a record of a run that only got part way', async () => {
    // The more dangerous of the two, and the one nothing caught: seven records
    // survive a restore exactly as fifteen do, but with steps still pending
    // the boot would transform the restored data from step eight on and then
    // *start*, serving accounts in a shape nobody can sign in to.
    await collection('migrations').insertMany(recordsFor(MIGRATION_STEPS.slice(0, 7)));

    const run = new MigrationRunner(connection).run({ dryRun: false, allowRejects: true });

    await expect(run).rejects.toThrow(StaleMigrationRecord);
    await expect(run).rejects.toThrow(new RegExp(`7 of ${MIGRATION_STEPS.length} migrations have already been applied`, 'u'));
    // Nothing was written: no step ran at all.
    expect(await collection('entries').countDocuments()).toBe(0);
  });

  it('says nothing about the collections a run that stopped part way has simply not reached', async () => {
    // Six old collections stand under their own names here, and that is what a
    // resumable run looks like rather than a record describing another database.
    await migrateUpTo('007-alarm-rules');

    await expect(new MigrationRunner(connection).refuseAStaleRecord()).resolves.toBeUndefined();
    await expect(new MigrationRunner(connection).run({ dryRun: false, allowRejects: true })).resolves.toBeDefined();
    expect(await collection('entries').countDocuments()).toBe(fixture.counts.devicelogs);
  });
});

/**
 * The state the field reports came out of, and the one the advice was wrong for.
 *
 * A dump taken before the upgrade and restored over a migrated database leaves
 * every old collection standing twice: the migration-day copy under `legacy_*`,
 * and the restore under its own name. The rollback has always refused it and
 * said why; the boot and the check said "drop `migrations` and `migrationLock`,
 * then start again", which on this database migrates the migration-day copy and
 * leaves the restore where it is.
 */
const restoreADumpOver = async (): Promise<void> => {
  await collection('devicelogs').insertOne({ device_id: LEGACY_DEVICE_IDS.controller, message: 'restored from a dump', __v: 0 });
  await collection('users').insertOne({ user_id: LEGACY_USER_IDS.ada, username: 'ada@example.test', __v: 0 });
};

describe('two generations of the old data at once', () => {
  it('refuses to start, and does not send anybody back round the same loop', async () => {
    await migrate();
    await restoreADumpOver();
    const before = await snapshotOf(db());

    const run = new MigrationRunner(connection).run({ dryRun: false, allowRejects: true });

    await expect(run).rejects.toThrow(TwoGenerationsOfOldData);
    await expect(run).rejects.toThrow(/two generations of the old data at once/u);
    // The advice that would lose the restore, said to be no way out rather than
    // said as the answer.
    await expect(run).rejects.toThrow(/on this database it is not the way out/u);
    await expect(run).rejects.toThrow(/Decide which of the two copies is authoritative and drop the other/u);

    expect(await snapshotOf(db())).toEqual(before);
  });

  it('refuses it whether or not there is a record to blame it on', async () => {
    // What following the old advice left behind: no record at all, nothing
    // pending, and a run that would have read `legacy_devicelogs` right past the
    // restore beside it.
    await migrate();
    await restoreADumpOver();
    await collection('migrations').drop();

    await expect(new MigrationRunner(connection).run({ dryRun: false, allowRejects: true })).rejects.toThrow(TwoGenerationsOfOldData);
    expect(await collection('devicelogs').countDocuments()).toBe(1);
    expect(await collection('legacy_devicelogs').countDocuments()).toBe(fixture.counts.devicelogs);
  });
});

describe('the date a camera first delivered', () => {
  const at = (days: number) => new Date(AT + days * DAY);
  const camera = (id: string, state: Record<string, unknown>) => ({ id, createdAt: at(0), state });
  const still = (id: string, cameraId: string, days: number) => ({ id, cameraId, kind: 'still', capturedAt: at(days) });
  const firstOf = async (id: string) => (await one<Record<string, any>>('cameras', { id }))?.state?.firstStillAt ?? null;

  it('dates a camera by its oldest still, else by its row, keeps a date it has and writes nothing the second time', async () => {
    await collection('cameras').insertMany([
      camera('with-stills', { lastStillAt: at(9) }),
      camera('thinned-away', { lastStillAt: at(9) }),
      camera('never-delivered', { lastStillAt: null }),
      camera('already-dated', { firstStillAt: at(1), lastStillAt: at(9) }),
    ]);
    await collection('media').insertMany([still('s2', 'with-stills', 2), still('s5', 'with-stills', 5), still('s0', 'already-dated', 0)]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await firstStill.run(rehearsal);
    expect(await firstOf('with-stills')).toBeNull();

    const context = new MigrationContext(db(), false, new Date(AT));
    await firstStill.run(context);
    expect(await firstOf('with-stills')).toEqual(at(2));
    expect(await firstOf('thinned-away')).toEqual(at(0));
    expect(await firstOf('never-delivered')).toBeNull();
    expect(await firstOf('already-dated')).toEqual(at(1));
    expect(context.stats).toEqual({ 'cameras.datedByStill': 1, 'cameras.datedByRow': 1, 'cameras.neverDelivered': 1, rejected: 0 });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await firstStill.run(again);
    expect(again.stats).toEqual({ 'cameras.neverDelivered': 1, rejected: 0 });
  });
});

describe('where the cameras stood', () => {
  const at = (days: number) => new Date(AT + days * DAY);
  const stay = (spaceId: string | null, from: number, to: number | null) => ({
    spaceId,
    startedAt: at(from),
    endedAt: to === null ? null : at(to),
  });
  const camera = (id: string, spaceId: string | null, more: object = {}) => ({
    id,
    createdAt: at(0),
    deviceId: null,
    spaceId,
    removedAt: null,
    ...more,
  });
  const film = (id: string, cameraId: string, from: number, to: number | null) => ({
    id,
    cameraId,
    kind: 'timelapse',
    capturedAt: at(from),
    endsAt: to === null ? null : at(to),
  });
  const still = (id: string, cameraId: string, days: number) => ({ id, cameraId, kind: 'still', capturedAt: at(days) });
  const stood = async (id: string) => (await one<Record<string, any>>('cameras', { id }))?.placements ?? null;
  const shows = async (id: string) => (await one<Record<string, any>>('media', { id }))?.filmedIn;

  it('is read off the device a camera went along with, else taken as where it stands, and says what each film shows', async () => {
    await collection('devices').insertMany([
      { id: 'moved', spaceId: 'new', placements: [stay('old', -5, 4), stay('new', 4, null)] },
      { id: 'left', spaceId: null, placements: [stay('old', -5, 4)] },
      { id: 'came-later', spaceId: 'new', placements: [stay('older', -9, -6), stay('new', 2, null)] },
    ]);
    await collection('cameras').insertMany([
      camera('along', 'new', { deviceId: 'moved' }),
      camera('nowhere-now', null, { deviceId: 'left' }),
      camera('before-its-device', 'new', { deviceId: 'came-later' }),
      camera('taken-away-before', 'old', { deviceId: 'moved', removedAt: at(3) }),
      camera('put-elsewhere', 'other', { deviceId: 'moved' }),
      camera('by-itself', 'tent'),
      camera('never-placed', null),
      camera('has-one', 'tent', { placements: [stay('tent', 1, null)] }),
    ]);
    await collection('media').insertMany([
      film('f-old', 'along', 1, 2),
      film('f-across', 'along', 3, 5),
      film('f-new', 'along', 5, null),
      film('f-alone', 'by-itself', 1, 2),
      film('f-nowhere', 'never-placed', 1, 2),
      still('a-still', 'along', 1),
      still('across-old', 'along', 3.5),
      still('across-new', 'along', 4.5),
    ]);

    const rehearsal = new MigrationContext(db(), true, at(9));
    await cameraPlacements.run(rehearsal);
    expect(await stood('along')).toBeNull();

    const context = new MigrationContext(db(), false, at(9));
    await cameraPlacements.run(context);
    expect(rehearsal.stats).toEqual(context.stats);
    expect(context.stats).toEqual({
      'cameras.movedWithTheirDevice': 2,
      'cameras.whereTheirDeviceStood': 2,
      'cameras.takenAsNeverMoved': 2,
      'cameras.standingNowhere': 1,
      'media.filmsPlaced': 5,
      'media.filmsAcrossAMove': 1,
      rejected: 0,
    });

    expect(await stood('along')).toEqual([stay('old', -5, 4), stay('new', 4, null)]);
    expect(await stood('nowhere-now')).toEqual([stay('old', -5, 4)]);
    expect(await stood('before-its-device')).toEqual([stay(null, 0, 2), stay('new', 2, null)]);
    expect(await stood('taken-away-before')).toEqual([stay('old', -5, null)]);
    expect(await stood('put-elsewhere')).toEqual([stay('other', 0, null)]);
    expect(await stood('by-itself')).toEqual([stay('tent', 0, null)]);
    expect(await stood('never-placed')).toEqual([stay(null, 0, null)]);
    expect(await stood('has-one')).toEqual([stay('tent', 1, null)]);

    expect([await shows('f-old'), await shows('f-across'), await shows('f-new')]).toEqual([['old'], ['old', 'new'], ['new']]);
    expect([await shows('f-alone'), await shows('f-nowhere')]).toEqual([['tent'], [null]]);
    expect(await shows('a-still')).toBeUndefined();

    const again = new MigrationContext(db(), false, at(10));
    await cameraPlacements.run(again);
    expect(Object.values(again.stats).filter(count => count !== 0)).toEqual([]);
  });

  it('counts a time nothing was taken in as no place of a film, unless its film is known to have lost pictures', async () => {
    const away = { placements: [stay('tent', 0, 4), stay(null, 4, 5), stay('tent', 5, null)] };
    await collection('cameras').insertMany([
      camera('given-up', 'tent', away),
      camera('used-outside', 'tent', away),
      camera('unplaced-at-first', 'tent', { placements: [stay(null, 0, 2), stay('tent', 2, null)] }),
    ]);
    await collection('media').insertMany([
      film('f-given-up', 'given-up', 3, 6),
      still('g1', 'given-up', 3.5),
      still('g2', 'given-up', 5.5),
      film('f-used-outside', 'used-outside', 3, 6),
      still('u1', 'used-outside', 3.5),
      still('u2', 'used-outside', 4.5),
      still('u3', 'used-outside', 5.5),
      { ...film('f-marked', 'given-up', 2, 6), picturesGone: true },
      film('f-first', 'unplaced-at-first', 1, 6),
      still('f1', 'unplaced-at-first', 3),
    ]);

    await cameraPlacements.run(new MigrationContext(db(), false, at(9)));

    expect([await shows('f-given-up'), await shows('f-first')]).toEqual([['tent'], ['tent']]);
    expect([await shows('f-used-outside'), await shows('f-marked')]).toEqual([
      ['tent', null],
      ['tent', null],
    ]);
  });

  describe('where a free camera´s stills go after thirty days', () => {
    const setting = { PREMIUM_ENFORCED: 'true', PREMIUM_FREE_RETENTION: 'true', PREMIUM_FREE_STILL_DAYS: '30' };
    const before = { ...process.env };
    beforeEach(() => void Object.assign(process.env, setting));
    afterEach(() => {
      for (const name of Object.keys(setting)) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    });

    /** On the sixtieth day everything before the thirtieth is gone; the film reaches from before it to after. */
    const filmOf = async (moved: number, ...stills: number[]) => {
      await collection('cameras').insertOne(camera('moved', 'tent', { placements: [stay('host', 0, moved), stay('tent', moved, null)] }));
      await collection('media').insertMany([
        { ...film('f-week', 'moved', 26, 33), window: 'week' },
        ...stills.map(day => still(`still-${day}`, 'moved', day)),
      ]);
      for (const step of [firstStill, filmsByTheirSpan, cameraPlacements]) await step.run(new MigrationContext(db(), false, at(60)));
      return shows('f-week');
    };

    it('keeps the place of a stay from before that, though the camera is dated by a still from after it', async () => {
      expect(await filmOf(28, 31)).toEqual(['host', 'tent']);
    });

    it('keeps it though an older still is left, which a diary holds', async () => {
      await collection('entries').insertOne({ id: 'line', mediaIds: ['still-20'] });
      expect(await filmOf(28, 20, 31)).toEqual(['host', 'tent']);
    });

    it('keeps it where only the end of the stay is younger, and leaves out one that is younger as a whole', async () => {
      expect(await filmOf(31, 32)).toEqual(['host', 'tent']);

      await collection('cameras').insertOne(
        camera('away', 'tent', { placements: [stay('tent', 0, 31), stay(null, 31, 32), stay('tent', 32, null)] }),
      );
      await collection('media').insertMany([film('f-away', 'away', 30.5, 33), still('a1', 'away', 30.6), still('a2', 'away', 32.5)]);
      await cameraPlacements.run(new MigrationContext(db(), false, at(60)));
      expect(await shows('f-away')).toEqual(['tent']);
    });
  });
});

describe('the stage rule for CO2 raised to 8000 ppm', () => {
  const rule = (id: string, origin: string, presetKey: string | null, upper: number) => ({
    id,
    origin,
    presetKey,
    watch: { kind: 'reading', metric: 'co2', output: null, upper, lower: null },
  });
  const upperOf = async (id: string) => (await one<Record<string, any>>('alarmRules', { id }))?.watch.upper;

  it('raises a stage rule still at 1500, leaves the grower´s own lines and writes nothing the second time', async () => {
    await collection('alarmRules').insertMany([
      rule('stage', 'preset', 'co2_high', 1500),
      rule('stage-moved', 'preset', 'co2_high', 2000),
      rule('own', 'human', null, 1500),
      rule('other-band', 'preset', 'too_humid', 1500),
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await co2AlarmAt8000.run(rehearsal);
    expect(await upperOf('stage')).toBe(1500);
    expect(rehearsal.stats).toEqual({ 'alarmRules.raised': 1, rejected: 0 });

    const context = new MigrationContext(db(), false, new Date(AT));
    await co2AlarmAt8000.run(context);
    expect(await upperOf('stage')).toBe(8000);
    expect(await upperOf('stage-moved')).toBe(2000);
    expect(await upperOf('own')).toBe(1500);
    expect(await upperOf('other-band')).toBe(1500);

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await co2AlarmAt8000.run(again);
    expect(again.stats).toEqual({ 'alarmRules.raised': 0, rejected: 0 });
  });
});

describe('the builds named on past update lines', () => {
  const line = (id: string, deviceId: string, params: string, firmware: Record<string, unknown> | null = null) => ({
    id,
    kind: 'system',
    deviceId,
    occurredAt: new Date(AT),
    message: { key: 'message-firmware-update-complete-with-ids', params: [params] },
    ...(firmware ? { firmware } : {}),
  });
  const firmwareOf = async (id: string) => (await one<Record<string, any>>('entries', { id }))?.firmware ?? null;

  it('looks the two builds up in the device´s class, leaves what it cannot name and writes nothing the second time', async () => {
    await collection('devices').insertMany([
      { id: 'fridge-1', classId: 'fridge' },
      { id: 'plug-1', classId: 'plug' },
      { id: 'unclassed', classId: null },
    ]);
    await collection('firmwares').insertMany([
      { id: 'fw-old', classId: 'fridge', version: '3b7a9d1-old' },
      { id: 'fw-new', classId: 'fridge', version: '9c1e2f4-new' },
      // The same version in another class is that class's build.
      { id: 'plug-new', classId: 'plug', version: '9c1e2f4-new' },
    ]);
    await collection('entries').insertMany([
      line('updated', 'fridge-1', '3b7a9d1-old -> 9c1e2f4-new'),
      line('plug-updated', 'plug-1', 'unknown -> 9c1e2f4-new'),
      line('by-id', 'fridge-1', 'fw-old -> fw-new'),
      line('gone', 'fridge-1', '3b7a9d1-old -> deleted-build'),
      line('already', 'fridge-1', '3b7a9d1-old -> 9c1e2f4-new', { id: 'fw-new', version: '9c1e2f4-new', previousId: null }),
      // A device with no class - or one deleted since - is looked up across the classes: a version only one has is
      // named, one two classes share is not.
      line('unclassed-one', 'unclassed', 'unknown -> 3b7a9d1-old'),
      line('unclassed-shared', 'unclassed', 'unknown -> 9c1e2f4-new'),
      line('deleted-device', 'gone-device', '3b7a9d1-old -> 9c1e2f4-new'),
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await buildsOfPastUpdates.run(rehearsal);
    expect(await firmwareOf('updated')).toBeNull();
    expect(rehearsal.stats).toEqual({ 'entries.updateBuildsNamed': 4, 'entries.updateBuildsUnknown': 3, rejected: 0 });

    const context = new MigrationContext(db(), false, new Date(AT));
    await buildsOfPastUpdates.run(context);
    expect(await firmwareOf('updated')).toEqual({ id: 'fw-new', version: '9c1e2f4-new', previousId: 'fw-old' });
    expect(await firmwareOf('plug-updated')).toEqual({ id: 'plug-new', version: '9c1e2f4-new', previousId: null });
    expect(await firmwareOf('by-id')).toEqual({ id: 'fw-new', version: '9c1e2f4-new', previousId: 'fw-old' });
    expect(await firmwareOf('gone')).toBeNull();
    expect(await firmwareOf('unclassed-one')).toEqual({ id: 'fw-old', version: '3b7a9d1-old', previousId: null });
    expect(await firmwareOf('unclassed-shared')).toBeNull();
    expect(await firmwareOf('deleted-device')).toBeNull();
    expect(await firmwareOf('already')).toEqual({ id: 'fw-new', version: '9c1e2f4-new', previousId: null });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await buildsOfPastUpdates.run(again);
    expect(again.stats).toEqual({ 'entries.updateBuildsNamed': 0, 'entries.updateBuildsUnknown': 3, rejected: 0 });
  });
  it('of a release that ran twice, names the build whose files were uploaded, and of two the last before the line', async () => {
    await collection('devices').insertMany([{ id: 'fridge-1', classId: 'fridge' }]);
    await collection('firmwares').insertMany([
      { id: 'fw-old', classId: 'fridge', version: '3b7a9d1-old', createdAt: new Date(AT - 3 * DAY) },
      // The first attempt failed before its files were up.
      { id: 'rerun-failed', classId: 'fridge', version: '5d5d5d5-rerun', createdAt: new Date(AT - 2 * DAY) },
      { id: 'rerun-done', classId: 'fridge', version: '5d5d5d5-rerun', createdAt: new Date(AT - DAY) },
      // Two that both went up: the one there when the line was written.
      { id: 'twice-first', classId: 'fridge', version: '6e6e6e6-twice', createdAt: new Date(AT - DAY) },
      { id: 'twice-after', classId: 'fridge', version: '6e6e6e6-twice', createdAt: new Date(AT + DAY) },
    ]);
    await collection('firmwareBinaries').insertMany(
      ['fw-old', 'rerun-done', 'twice-first', 'twice-after'].map(firmwareId => ({ id: `bin-${firmwareId}`, firmwareId, name: 'firmware.bin' })),
    );
    await collection('entries').insertMany([
      line('rerun', 'fridge-1', '3b7a9d1-old -> 5d5d5d5-rerun'),
      line('twice', 'fridge-1', '5d5d5d5-rerun -> 6e6e6e6-twice'),
    ]);

    await buildsOfPastUpdates.run(new MigrationContext(db(), false, new Date(AT)));
    expect(await firmwareOf('rerun')).toEqual({ id: 'rerun-done', version: '5d5d5d5-rerun', previousId: 'fw-old' });
    expect(await firmwareOf('twice')).toEqual({ id: 'twice-first', version: '6e6e6e6-twice', previousId: 'rerun-done' });
  });
});

describe('the places past guests still read', () => {
  const stay = (id: string, spaceId: string | null, more: Record<string, unknown> = {}) => ({
    id,
    spaceId,
    startedAt: new Date(AT - 9 * DAY),
    endedAt: null,
    plantIds: null,
    ...more,
  });
  const endsOf = async (id: string) =>
    ((await one<Record<string, any>>('grows', { id }))!.placements as { seenUntil?: Date | null }[]).map(row => row.seenUntil ?? null);

  it('closes the stays whose owner is no longer let in, with the time of the run, and nothing the second time', async () => {
    const earlier = new Date(AT - DAY);
    await collection('spaces').insertMany([
      { id: 'own-tent', ownerId: 'guest', roomId: null },
      { id: 'host-tent', ownerId: 'host', roomId: null },
      { id: 'host-shared', ownerId: 'host', roomId: null },
      { id: 'host-in-room', ownerId: 'host', roomId: 'host-room' },
    ] as never[]);
    await collection('memberships').insertMany([
      { id: 'm-1', userId: 'guest', spaceId: 'host-shared' },
      { id: 'm-2', userId: 'guest', spaceId: 'host-room' },
    ] as never[]);
    await collection('grows').insertMany([
      { id: 'moved-about', ownerId: 'guest', placements: [stay('a', 'own-tent'), stay('b', 'host-tent'), stay('c', null), stay('d', 'gone-tent')] },
      { id: 'let-in', ownerId: 'guest', placements: [stay('a', 'host-shared'), stay('b', 'host-in-room', { seenUntil: null })] },
      { id: 'closed-before', ownerId: 'guest', placements: [stay('a', 'host-tent', { seenUntil: earlier })] },
      { id: 'of-the-host', ownerId: 'host', placements: [stay('a', 'host-tent')] },
    ] as never[]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await endedAccess.run(rehearsal);
    expect(rehearsal.stats).toEqual({ 'grows.staysClosed': 2, 'users.codesDropped': 0, rejected: 0 });
    expect(await endsOf('moved-about')).toEqual([null, null, null, null]);

    await endedAccess.run(new MigrationContext(db(), false, new Date(AT)));
    expect(await endsOf('moved-about')).toEqual([null, new Date(AT), null, new Date(AT)]);
    expect(await endsOf('let-in')).toEqual([null, null]);
    expect(await endsOf('closed-before')).toEqual([earlier]);
    expect(await endsOf('of-the-host')).toEqual([null]);

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await endedAccess.run(again);
    expect(again.stats).toEqual({ 'grows.staysClosed': 0, 'users.codesDropped': 0, rejected: 0 });
    expect(await endsOf('moved-about')).toEqual([null, new Date(AT), null, new Date(AT)]);
  });
});

describe('the codes of accounts an administrator switched off', () => {
  it('go where the account was active once, and stay where it still waits for its own', async () => {
    const account = (id: string, isActive: boolean, activationCode: string | null) => ({ id, isActive, activationCode });
    await collection('users').insertMany([
      account('switched-off', false, 'code-1'),
      account('signed-in-once', false, 'code-2'),
      account('still-waiting', false, 'code-3'),
      account('active', true, 'code-4'),
    ] as never[]);
    await collection('spaces').insertMany([
      { id: 'tent-off', ownerId: 'switched-off', roomId: null },
      { id: 'tent-active', ownerId: 'active', roomId: null },
    ] as never[]);
    await collection('sessions').insertMany([{ id: 'session-1', userId: 'signed-in-once' }] as never[]);
    const codes = async () => Object.fromEntries((await collection('users').find({}).toArray()).map(row => [row.id, row.activationCode]));

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await endedAccess.run(rehearsal);
    expect(rehearsal.stats).toMatchObject({ 'users.codesDropped': 2 });
    expect((await codes())['switched-off']).toBe('code-1');

    await endedAccess.run(new MigrationContext(db(), false, new Date(AT)));
    expect(await codes()).toEqual({ 'switched-off': null, 'signed-in-once': null, 'still-waiting': 'code-3', active: 'code-4' });

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await endedAccess.run(again);
    expect(again.stats).toMatchObject({ 'users.codesDropped': 0 });
  });
});

describe('the keys addresses and usernames are compared by', () => {
  const account = (id: string, email: string, handle: string, more: Record<string, unknown> = {}) => ({
    id,
    email,
    handle,
    isActive: true,
    createdAt: new Date(AT),
    deletionStartedAt: null,
    ...more,
  });
  const keysOf = async (id: string) => {
    const row = await one<Record<string, any>>('users', { id });
    return [row?.email, row?.emailKey, row?.handle, row?.handleKey];
  };
  const run = async (dryRun = false) => {
    const context = new MigrationContext(db(), dryRun, new Date(AT));
    await accountNamesAndFormerOwners.run(context);
    return context.stats;
  };

  /** The runner over a database every step has run on, so that only what each start asks is left. */
  const start = async () => {
    const runner = new MigrationRunner(connection);
    await runner.run({ dryRun: false, allowRejects: true });
    await runner.finish();
  };
  const recordEveryStep = () => collection('migrations').insertMany(MIGRATION_STEPS.map(step => ({ name: step.name })));
  /** An account in the new shape stands under `users`, so the fixture's old rows have to be gone. */
  const emptied = async () => {
    for (const existing of await db().collections()) await existing.drop();
  };
  const allUsers = () => collection('users').find().sort({ id: 1 }).toArray();

  it('gives every account its own, whatever its spelling, changes no name and writes nothing the second time', async () => {
    await emptied();
    await collection('users').insertMany([
      account('plain', 'plain@test.invalid', 'plain'),
      account('capital', 'Capital@Test.invalid', 'Capital Name'),
      // The old shape, which only a dry run can meet under this name.
      { user_id: 'old', username: 'old@test.invalid' },
    ]);

    expect(await run(true)).toMatchObject({ 'users.keyed': 2, rejected: 0 });
    expect(await keysOf('plain')).toEqual(['plain@test.invalid', undefined, 'plain', undefined]);

    expect(await run()).toMatchObject({ 'users.keyed': 2 });
    expect(await keysOf('plain')).toEqual(['plain@test.invalid', 'plain@test.invalid', 'plain', 'plain']);
    expect(await keysOf('capital')).toEqual(['Capital@Test.invalid', 'capital@test.invalid', 'Capital Name', 'capital name']);
    expect(await run()).toEqual({ 'users.keyed': 0, 'devices.formerOwnersForgotten': 0, rejected: 0 });
  });

  const HOW_LONG = `created ${new Date(AT).toISOString().slice(0, 10)}`;
  it.each([
    {
      said: 'e-mail address',
      rows: [account('one', 'Max@test.invalid', 'first'), account('two', 'max@test.invalid', 'second', { isActive: false })],
      group: 'The same e-mail address. The unwanted account has to go:',
      ways: [
        '  db.users.updateOne({ id: "<unwanted id>" }, { $set: { email: "remove-<unwanted id>@example.invalid" } })',
        '  Then start again and delete that account under Admin (Verwaltung): only that takes along everything it owns.',
      ],
      way: { email: 'remove-two@example.invalid' },
    },
    {
      said: 'username',
      // Spacing is folded as case is; nothing refused such a name before the rule.
      rows: [account('one', 'first@test.invalid', 'Max M'), account('two', 'second@test.invalid', 'max  m', { isActive: false })],
      group: 'The same username. These may well be two people, so one of them needs another username:',
      ways: ['  db.users.updateOne({ id: "<id>" }, { $set: { handle: "<another username>" } })', '  Then start again.'],
      way: { handle: 'max-2' },
    },
  ])('refuses two accounts whose $said is one but for case or spacing, writes nothing, and goes on after the write it advises', async one => {
    await emptied();
    await collection('users').insertMany([...one.rows.map(row => ({ ...row })), account('three', 'three@test.invalid', 'three')]);
    await collection('devices').insertMany([
      { id: 'theirs', ownerId: 'one' },
      { id: 'given-up', ownerId: null, state: { released: { at: new Date(AT), by: 'given_up', ownerId: 'gone', name: 'My fan' } } },
    ]);
    const before = [await allUsers(), await collection('devices').find().sort({ id: 1 }).toArray()];
    const refused = [
      'Refusing to start: there are accounts whose e-mail address or username differs only in case or spacing.',
      'Both are unique whatever their case and spacing. No account has been changed.',
      '',
      one.group,
      `  account one: ${HOW_LONG}, active, owns 1 device`,
      `  account two: ${HOW_LONG}, not activated, owns 0 devices`,
      '',
      'While the previous version still runs, do it there under Admin (Verwaltung): delete the account, or change the username.',
      'Where it no longer runs, in the database:',
      ...one.ways,
      '',
      'The steps are in server/src/migrations/README.md, "Two accounts with one address or username".',
    ].join('\n');

    const runner = new MigrationRunner(connection);
    for (const attempt of [
      () => run(),
      () => run(true),
      () => runner.check(),
      () => runner.run({ dryRun: true }),
      () => runner.run({ dryRun: false, allowRejects: true }),
    ]) {
      const error = await attempt().then(
        () => null,
        reason => reason as Error,
      );
      expect(error).toBeInstanceOf(AccountsSharingAName);
      expect(error?.message).toBe(refused);
    }
    expect([await allUsers(), await collection('devices').find().sort({ id: 1 }).toArray()]).toEqual(before);
    expect(await collection('migrations').countDocuments()).toBe(0);

    await collection('users').updateOne({ id: 'two' }, { $set: one.way });
    expect(await run()).toMatchObject({ 'users.keyed': 3, 'devices.formerOwnersForgotten': 1 });
    await expect(runner.check()).resolves.toBeUndefined();
  });

  it('prints the refusal of the step itself as it is written, with nothing in front of it', async () => {
    await emptied();
    await recordEveryStep();
    await collection('migrations').deleteOne({ name: '045-account-names-and-former-owners' });
    // Let in after the run has asked, as an earlier step of the same run might.
    const index = MIGRATION_STEPS.findIndex(step => step.name === '045-account-names-and-former-owners');
    const original = MIGRATION_STEPS[index];
    MIGRATION_STEPS[index] = {
      name: original.name,
      run: async context => {
        await collection('users').insertMany([account('one', 'Max@test.invalid', 'first'), account('two', 'max@test.invalid', 'second')]);
        await original.run(context);
      },
    };
    try {
      await expect(new MigrationRunner(connection).run({ dryRun: false })).rejects.toThrow(AccountsSharingAName);
    } finally {
      MIGRATION_STEPS[index] = original;
    }
    expect(await collection('migrations').countDocuments({ name: original.name })).toBe(0);
  });

  it('on every start, fills what an earlier version of the server left out and corrects what it moved, by unique indexes', async () => {
    await emptied();
    await recordEveryStep();
    await collection('users').insertMany([
      account('kept', 'kept@test.invalid', 'kept', { emailKey: 'kept@test.invalid', handleKey: 'kept' }),
      account('swapped-1', 'B@test.invalid', 'b', { emailKey: 'a@test.invalid', handleKey: 'a' }),
      account('swapped-2', 'A@test.invalid', 'a', { emailKey: 'b@test.invalid', handleKey: 'b' }),
    ]);
    for (const [fields, options] of usersSchema.indexes()) await collection('users').createIndex(fields as never, options as never);
    // Made while an earlier version ran, which knows no keys: more than one of them stands under the indexes.
    await collection('users').insertMany([
      account('made-since', 'Since@test.invalid', 'Since'),
      account('made-later', 'Later@test.invalid', 'Later'),
    ]);

    await start();
    expect(await keysOf('made-since')).toEqual(['Since@test.invalid', 'since@test.invalid', 'Since', 'since']);
    expect(await keysOf('made-later')).toEqual(['Later@test.invalid', 'later@test.invalid', 'Later', 'later']);
    expect(await keysOf('swapped-1')).toEqual(['B@test.invalid', 'b@test.invalid', 'b', 'b']);
    expect(await keysOf('swapped-2')).toEqual(['A@test.invalid', 'a@test.invalid', 'a', 'a']);
    expect(await keysOf('kept')).toEqual(['kept@test.invalid', 'kept@test.invalid', 'kept', 'kept']);

    // And one it let in although another had the name.
    await collection('users').insertOne(account('twin', 'KEPT@test.invalid', 'twin'));
    await expect(start()).rejects.toThrow(AccountsSharingAName);
  });

  it('takes an account that is gone off the devices it had given up, and leaves one that is there', async () => {
    await collection('users').deleteMany({});
    await collection('devices').deleteMany({});
    await collection('users').insertOne(account('here', 'here@test.invalid', 'here'));
    const released = (ownerId: string | null, name: string | null) => ({ state: { released: { at: new Date(AT), by: 'given_up', ownerId, name } } });
    await collection('devices').insertMany([
      { id: 'of-nobody', ownerId: null, ...released('gone', 'My fan') },
      { id: 'of-somebody', ownerId: null, ...released('here', 'My lamp') },
      { id: 'never-released', ownerId: 'here', state: { released: null } },
    ]);
    const releasedOf = async (id: string) => (await one<{ id: string; state: { released: unknown } }>('devices', { id }))?.state.released;

    expect(await run(true)).toMatchObject({ 'devices.formerOwnersForgotten': 1 });
    expect(await releasedOf('of-nobody')).toMatchObject({ ownerId: 'gone' });

    expect(await run()).toMatchObject({ 'devices.formerOwnersForgotten': 1 });
    expect(await releasedOf('of-nobody')).toEqual({ at: new Date(AT), by: 'given_up', ownerId: null, name: null });
    expect(await releasedOf('of-somebody')).toMatchObject({ ownerId: 'here', name: 'My lamp' });
    expect(await releasedOf('never-released')).toBeNull();
    expect(await run()).toMatchObject({ 'devices.formerOwnersForgotten': 0 });
  });
});

describe('046 configuration changed at', () => {
  const changedAtOf = async (id: string) => (await one<Record<string, any>>('devices', { id }))?.configurationChangedAt ?? null;

  it('dates every stored configuration with the run, none that is empty or dated already, and nothing the second time', async () => {
    const dated = new Date(AT - DAY);
    await collection('devices').deleteMany({});
    await collection('devices').insertMany([
      { id: 'undated', configuration: { day: { temperature: 24 } } },
      { id: 'dated', configuration: { day: { temperature: 24 } }, configurationChangedAt: dated },
      { id: 'none', configuration: null },
    ]);

    const rehearsal = new MigrationContext(db(), true, new Date(AT));
    await configurationChangedAt.run(rehearsal);
    expect(await changedAtOf('undated')).toBeNull();
    expect(rehearsal.stats).toEqual({ 'devices.configurationDated': 1, rejected: 0 });

    await configurationChangedAt.run(new MigrationContext(db(), false, new Date(AT)));
    expect(await changedAtOf('undated')).toEqual(new Date(AT));
    expect(await changedAtOf('dated')).toEqual(dated);
    expect(await changedAtOf('none')).toBeNull();

    const again = new MigrationContext(db(), false, new Date(AT + DAY));
    await configurationChangedAt.run(again);
    expect(again.stats).toEqual({ 'devices.configurationDated': 0, rejected: 0 });
  });
});
