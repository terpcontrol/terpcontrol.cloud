import type { Model } from 'mongoose';
import { MODEL_V1 } from '@database/models';
import { StoredChangeNote, changeNotesSchema } from '@database/schemas/v1/change-notes.schema';
import { DevicesService } from '@modules/v1/device/devices.service';
import { FleetService } from '@modules/v1/fleet/fleet.service';
import { BundledNote, NewsService } from '@modules/v1/news/news.service';
import { useV1TestDatabase } from './support/v1-database';

/** Change notes written after their change went live (`date`, changelog/README.md). */

const db = useV1TestDatabase();
let notes: Model<StoredChangeNote>;
let fleet: FleetService;
let news: NewsService;

const LIVE = '2026-12-10T12:00:00.000Z';
const NOW = new Date('2026-12-18T09:00:00.000Z');
/** Where the reader's hold of the device begins: bought second-hand on the 12th. */
const HELD_FROM = '2026-12-12T00:00:00.000Z';

const note = (id: string, over: Partial<BundledNote> = {}): BundledNote => ({
  id,
  type: 'fixed',
  important: false,
  action: null,
  text: `${id} text`,
  ...over,
});

const build = (id: string, classId: string, createdAt: string, changes: BundledNote[] = []) => ({
  id,
  classId,
  name: id,
  version: id,
  createdAt: new Date(createdAt),
  wasStable: false,
  changes,
});

const changesOf = async (id: string) => (await db.firmwares.findOne({ id }).lean())?.changes.map(change => change.id);

beforeEach(async () => {
  await db.reset();
  notes = db.connection.models[MODEL_V1.changeNote] ?? db.connection.model<StoredChangeNote>(MODEL_V1.changeNote, changeNotesSchema);
  await notes.deleteMany({});
  fleet = new FleetService(db.devices, db.deviceClasses, db.firmwares, db.firmwares as never);
  news = new NewsService(
    notes,
    db.entries,
    { heldLines: async () => ({ $or: [{ deviceId: 'fridge-1', occurredAt: { $gte: new Date(HELD_FROM) } }] }) } as unknown as DevicesService,
    fleet,
  );
  await db.deviceClasses.create([
    { id: 'class-fridge', name: 'fridge', maxFailures: 3, concurrentUpdates: 10 },
    { id: 'class-plug', name: 'plug', maxFailures: 3, concurrentUpdates: 10 },
  ]);
  await db.firmwares.create([
    build('fridge-before', 'class-fridge', '2026-12-09T08:00:00Z'),
    build('fridge-first', 'class-fridge', '2026-12-10T12:05:00Z'),
    build('fridge-later', 'class-fridge', '2026-12-12T08:00:00Z'),
    build('plug-later', 'class-plug', '2026-12-14T08:00:00Z'),
  ]);
});

describe('a firmware note written after the fact', () => {
  const COMMIT = '04a20f50c0ffee0000000000000000000000beef';
  const compressor = note('compressor-rest', { area: ['firmware'], devices: ['fridge', 'plug'], date: LIVE, commit: COMMIT });

  beforeEach(async () => {
    await db.firmwares.create([
      // A queued release of an earlier merge, finished after this change went live: it does not hold the change.
      build('0aaaaaa-earlier-merge', 'class-fridge', '2026-12-10T12:01:00Z'),
      build('04a20f5-compressor', 'class-fridge', '2026-12-10T12:09:00Z'),
      build('04a20f5-compressor-plug', 'class-plug', '2026-12-10T12:10:00Z'),
    ]);
  });

  it('goes to the build of each of its device types made from its commit, once', async () => {
    expect(await fleet.attachAfterTheFact([compressor])).toBe(2);
    expect(await changesOf('04a20f5-compressor')).toEqual(['compressor-rest']);
    expect(await changesOf('04a20f5-compressor-plug')).toEqual(['compressor-rest']);
    expect(await changesOf('0aaaaaa-earlier-merge')).toEqual([]);
    expect(await changesOf('fridge-first')).toEqual([]);

    // Every boot reads the bundle again.
    expect(await fleet.attachAfterTheFact([compressor])).toBe(0);
    expect(await changesOf('04a20f5-compressor')).toEqual(['compressor-rest']);
  });

  it('stays unattached where its commit made no build of the class, rather than land on one without the change', async () => {
    const other = note('elsewhere', { area: ['firmware'], devices: ['fridge'], date: LIVE, commit: 'ffffffff00000000000000000000000000000000' });

    expect(await fleet.attachAfterTheFact([other])).toBe(0);
    expect(await changesOf('fridge-first')).toEqual([]);
  });

  it('leaves a class that already has it on a build, the release´s or an earlier boot´s', async () => {
    await db.firmwares.updateOne({ id: 'fridge-later' }, { $set: { changes: [note('compressor-rest')] } });

    expect(await fleet.attachAfterTheFact([compressor])).toBe(1);
    expect(await changesOf('04a20f5-compressor')).toEqual([]);
    expect(await changesOf('04a20f5-compressor-plug')).toEqual(['compressor-rest']);
  });
});

describe('What´s new about a device´s updates', () => {
  const updated = (id: string, from: string, to: string, occurredAt: string) =>
    db.entries.create({
      id,
      kind: 'system',
      source: 'device',
      authorId: null,
      deviceId: 'fridge-1',
      occurredAt: new Date(occurredAt),
      message: { key: 'message-firmware-update-complete-with-ids', params: [`${from} -> ${to}`] },
      values: { kind: 'system' },
      firmware: { id: to, version: to, previousId: from },
    });

  beforeEach(async () => {
    await db.firmwares.updateOne({ id: 'fridge-later' }, { $set: { changes: [note('knob')] } });
  });

  it('leaves out what the device´s last owner saw', async () => {
    await updated('before-the-sale', 'fridge-first', 'fridge-later', '2026-12-11T08:00:00Z');

    expect((await news.news({} as never, NOW)).items).toEqual([]);
  });

  it('lists a step forward with the notes it brought, and leaves a step back out', async () => {
    await updated('forward', 'fridge-first', 'fridge-later', '2026-12-13T08:00:00Z');
    await updated('back', 'fridge-later', 'fridge-first', '2026-12-14T08:00:00Z');

    const { items } = await news.news({} as never, NOW);

    expect(items.map(item => [item.id, item.notes.map(one => one.id)])).toEqual([['forward', ['knob']]]);
  });
});

describe('an app note written after the fact', () => {
  it('goes live at the moment its change did, and when its words change later, then', async () => {
    await news.publish([note('dated', { area: ['app'], date: LIVE }), note('undated', { area: ['app'] })], NOW);
    const at = async (id: string) => (await notes.findOne({ id }).lean())?.publishedAt.toISOString();

    expect(await at('dated')).toBe(LIVE);
    expect(await at('undated')).toBe(NOW.toISOString());

    const later = new Date('2026-12-20T09:00:00.000Z');
    await news.publish([note('dated', { area: ['app'], date: LIVE, text: 'reworded' })], later);
    expect(await at('dated')).toBe(later.toISOString());
  });
});
