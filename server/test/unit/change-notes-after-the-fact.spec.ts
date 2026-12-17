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
  news = new NewsService(notes, db.entries, {} as DevicesService, fleet);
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
  it('goes to the first build of each of its device types made from when it went live, once', async () => {
    const compressor = note('compressor-rest', { area: ['firmware'], devices: ['fridge', 'plug'], date: LIVE });

    expect(await fleet.attachAfterTheFact([compressor])).toBe(2);
    expect(await changesOf('fridge-before')).toEqual([]);
    expect(await changesOf('fridge-first')).toEqual(['compressor-rest']);
    expect(await changesOf('fridge-later')).toEqual([]);
    expect(await changesOf('plug-later')).toEqual(['compressor-rest']);

    // Every boot reads the bundle again.
    expect(await fleet.attachAfterTheFact([compressor])).toBe(0);
    expect(await changesOf('fridge-first')).toEqual(['compressor-rest']);
  });

  it('waits for a build where none was made since', async () => {
    const late = note('late', { area: ['firmware'], devices: ['fridge'], date: '2026-12-15T00:00:00Z' });

    expect(await fleet.attachAfterTheFact([late])).toBe(0);
    await db.firmwares.create(build('fridge-next', 'class-fridge', '2026-12-16T00:00:00Z'));
    expect(await fleet.attachAfterTheFact([late])).toBe(1);
    expect(await changesOf('fridge-next')).toEqual(['late']);
  });

  it('leaves a class that already has it on a build, the release´s or an earlier boot´s', async () => {
    await db.firmwares.updateOne({ id: 'fridge-later' }, { $set: { changes: [note('carried')] } });

    expect(await fleet.attachAfterTheFact([note('carried', { area: ['firmware'], devices: ['fridge'], date: LIVE })])).toBe(0);
    expect(await changesOf('fridge-first')).toEqual([]);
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
