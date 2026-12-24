import type { Model } from 'mongoose';
import { MODEL_V1 } from '@database/models';
import { StoredChangeNote, changeNotesSchema } from '@database/schemas/v1/change-notes.schema';
import { StoredFirmwareBinary, firmwareBinariesSchema } from '@database/schemas/v1/firmware-binaries.schema';
import { FleetService } from '@modules/v1/fleet/fleet.service';
import { BundledNote, NewsService } from '@modules/v1/news/news.service';
import { useV1TestDatabase } from './support/v1-database';

/** Change notes written after their change went live (`date`, changelog/README.md). */

const db = useV1TestDatabase();
let notes: Model<StoredChangeNote>;
let binaries: Model<StoredFirmwareBinary>;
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
  binaries =
    db.connection.models[MODEL_V1.firmwareBinary] ?? db.connection.model<StoredFirmwareBinary>(MODEL_V1.firmwareBinary, firmwareBinariesSchema);
  await binaries.deleteMany({});
  fleet = new FleetService(db.devices, db.deviceClasses, db.firmwares, binaries);
  news = new NewsService(notes, fleet);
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
  const LATER = '1bbbbbb0c0ffee0000000000000000000000beef';
  const compressor = note('compressor-rest', { area: ['firmware'], devices: ['fridge', 'plug'], date: LIVE, commits: [COMMIT] });
  const uploaded = (...ids: string[]) =>
    binaries.create(ids.map(firmwareId => ({ id: `bin-${firmwareId}`, firmwareId, name: 'firmware.bin', data: Buffer.from('x') })));

  beforeEach(async () => {
    await db.firmwares.create([
      // A queued release of an earlier merge, finished after this change went live: it does not hold the change.
      build('0aaaaaa-earlier-merge', 'class-fridge', '2026-12-10T12:01:00Z'),
      build('04a20f5-compressor', 'class-fridge', '2026-12-10T12:09:00Z'),
      build('04a20f5-compressor-plug', 'class-plug', '2026-12-10T12:10:00Z'),
    ]);
    await uploaded('0aaaaaa-earlier-merge', '04a20f5-compressor', '04a20f5-compressor-plug');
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
    const other = note('elsewhere', { area: ['firmware'], devices: ['fridge'], date: LIVE, commits: ['ffffffff00000000000000000000000000000000'] });

    expect(await fleet.attachAfterTheFact([other])).toBe(0);
    expect(await changesOf('fridge-first')).toEqual([]);
  });

  it('gives the notes on builds the device types they are for, where a release left them without', async () => {
    const ALL = ['fridge', 'controller', 'plug', 'fan', 'light'];
    await db.firmwares.create([build('aaaaaaa-one', 'class-plug', '2026-12-11T10:00:00Z', [note('menu'), note('own', { devices: ['plug'] })])]);

    await news.takeIn([note('menu', { area: ['firmware'], devices: ALL }), note('own', { area: ['firmware'], devices: ['fridge'] })], NOW);
    const changes = (await db.firmwares.findOne({ id: 'aaaaaaa-one' }).lean())!.changes;
    // What a build was given stays as it was given.
    expect(changes.map(change => [change.id, change.devices])).toEqual([
      ['menu', ALL],
      ['own', ['plug']],
    ]);
    // Once given, a second boot changes nothing.
    expect(await fleet.giveDevices([note('menu', { devices: ALL })])).toBe(0);
  });

  it('attaches a note written after the fact with the device types it is for', async () => {
    await db.firmwares.create([build('04a20f5-x', 'class-fridge', '2026-12-10T12:09:00Z')]);
    await binaries.create([{ id: 'bin-x', firmwareId: '04a20f5-x', name: 'firmware.bin', data: Buffer.from('x') }]);
    await fleet.attachAfterTheFact([note('typed', { devices: ['fridge'], date: LIVE, commits: ['04a20f50c0ffee0000000000000000000000beef'] })]);
    expect((await db.firmwares.findOne({ id: '04a20f5-x' }).lean())!.changes[0].devices).toEqual(['fridge']);
  });

  it('takes a note turned internal back from What´s new and from the builds', async () => {
    await news.publish([note('small-thing', { area: ['app'] }), note('big-thing', { area: ['app'] })], NOW);
    await db.firmwares.create([build('aaaaaaa-one', 'class-plug', '2026-12-11T10:00:00Z', [note('small-fw'), note('kept')])]);

    await news.takeIn(
      [
        note('small-thing', { area: ['app'], type: 'internal' as never }),
        note('small-fw', { area: ['firmware'], type: 'internal' as never }),
        note('big-thing', { area: ['app'] }),
      ],
      NOW,
    );
    expect((await notes.find({}).lean()).map(one => one.id)).toEqual(['big-thing']);
    expect(await changesOf('aaaaaaa-one')).toEqual(['kept']);

    // A second boot with the same bundle takes nothing more.
    expect(await fleet.withdraw(['small-fw'])).toBe(0);
  });

  it('between two builds, leaves out a note the earlier holds already in the same words, not one in new words', async () => {
    const twice = note('twice');
    await db.firmwares.create([
      build('aaaaaaa-one', 'class-plug', '2026-12-11T10:00:00Z', [twice]),
      build('bbbbbbb-two', 'class-plug', '2026-12-11T11:00:00Z', [twice, note('new')]),
      build('ccccccc-three', 'class-plug', '2026-12-11T12:00:00Z', [{ ...twice, text: 'twice, said better' }]),
      build('ddddddd-four', 'class-plug', '2026-12-11T13:00:00Z', [{ ...twice, text: 'twice, said better', action: 'Pair it again.' }]),
    ]);
    const [one, two, three, four] = await Promise.all(
      ['aaaaaaa-one', 'bbbbbbb-two', 'ccccccc-three', 'ddddddd-four'].map(id => db.firmwares.findOne({ id }).lean() as never),
    );
    expect((await fleet.notesBetween(one, two)).notes.map(n => n.id)).toEqual(['new']);
    expect((await fleet.notesBetween(two, one)).notes.map(n => n.id)).toEqual(['new']);
    expect((await fleet.notesBetween(one, three)).notes.map(n => n.text)).toEqual(['twice, said better', 'new text']);
    // Same words, now with something to do: that is a change.
    expect((await fleet.notesBetween(three, four)).notes.map(n => n.action)).toEqual(['Pair it again.']);
  });

  it('passes over a build whose release failed before its files were up, for the later release that brought the change', async () => {
    await db.firmwares.create([
      build('04a20f5-compressor-light', 'class-light', '2026-12-10T12:11:00Z'),
      build('1bbbbbb-next-light', 'class-light', '2026-12-10T13:00:00Z'),
    ]);
    await db.deviceClasses.create({ id: 'class-light', name: 'light', maxFailures: 3, concurrentUpdates: 10 });
    await uploaded('1bbbbbb-next-light');

    expect(await fleet.attachAfterTheFact([note('relay', { area: ['firmware'], devices: ['light'], date: LIVE, commits: [COMMIT, LATER] })])).toBe(1);
    expect(await changesOf('04a20f5-compressor-light')).toEqual([]);
    expect(await changesOf('1bbbbbb-next-light')).toEqual(['relay']);
  });

  it('leaves a class that already has it on a build, the release´s or an earlier boot´s', async () => {
    await db.firmwares.updateOne({ id: 'fridge-later' }, { $set: { changes: [note('compressor-rest')] } });

    expect(await fleet.attachAfterTheFact([compressor])).toBe(1);
    expect(await changesOf('04a20f5-compressor')).toEqual([]);
    expect(await changesOf('04a20f5-compressor-plug')).toEqual(['compressor-rest']);
  });
});

describe('a translation that comes after its note', () => {
  const de = (text: string, action: string | null = null) => ({ de: { text, action } });

  it('reaches What´s new without being told again, and the builds that say the same', async () => {
    await news.publish([note('charts', { area: ['app'] }), note('reworded', { area: ['app'], text: 'old words' })], NOW);
    await db.firmwares.create([
      build('aaaaaaa-one', 'class-plug', '2026-12-11T10:00:00Z', [note('knob', { text: 'first said' }), note('menu')]),
      build('bbbbbbb-two', 'class-plug', '2026-12-11T11:00:00Z', [note('knob')]),
    ]);
    const bundled = [
      note('charts', { area: ['app'], translations: de('Kurven') }),
      note('reworded', { area: ['app'], text: 'new words', translations: de('neue Worte') }),
      note('knob', { area: ['firmware'], translations: de('Knopf') }),
    ];
    const later = new Date('2026-12-20T09:00:00.000Z');
    await news.takeIn(bundled, later);

    const items = (await news.news(later)).items;
    expect(items.map(({ at, notes: told }) => [at, told.map(one => [one.id, one.translations])])).toEqual([
      [later.toISOString(), [['reworded', de('neue Worte')]]],
      [NOW.toISOString(), [['charts', de('Kurven')]]],
    ]);
    const said = async (id: string) => (await db.firmwares.findOne({ id }).lean())!.changes.map(change => change.translations ?? null);
    // The older build said it in other words, which this is no translation of.
    expect(await said('aaaaaaa-one')).toEqual([null, null]);
    expect(await said('bbbbbbb-two')).toEqual([de('Knopf')]);

    // A second boot finds everything as it is; a corrected translation is taken in the same way.
    expect(await fleet.giveTranslations(bundled)).toBe(0);
    await news.takeIn([note('charts', { area: ['app'], translations: de('Kurven, besser') })], new Date('2026-12-21T09:00:00.000Z'));
    expect((await notes.findOne({ id: 'charts' }).lean())!).toMatchObject({ translations: de('Kurven, besser'), publishedAt: NOW });
  });

  it('is no change between two builds', async () => {
    await db.firmwares.create([
      build('aaaaaaa-one', 'class-plug', '2026-12-11T10:00:00Z', [note('twice')]),
      build('bbbbbbb-two', 'class-plug', '2026-12-11T11:00:00Z', [
        note('twice', { translations: de('zweimal') }),
        note('new', { translations: de('neu') }),
      ]),
    ]);
    const [one, two] = await Promise.all(['aaaaaaa-one', 'bbbbbbb-two'].map(id => db.firmwares.findOne({ id }).lean() as never));
    expect((await fleet.notesBetween(one, two)).notes).toEqual([expect.objectContaining({ id: 'new', translations: de('neu') })]);
  });
});

describe('what an update brought', () => {
  const fridge = { classId: 'class-fridge', state: { firmwareId: 'fridge-later' } } as never;
  const ref = (id: string, createdAt: string) => ({ id, version: id, createdAt: new Date(createdAt).toISOString() });

  beforeEach(async () => {
    await db.firmwares.updateOne({ id: 'fridge-first' }, { $set: { changes: [note('fan'), note('knob', { text: 'knob, first said' })] } });
    await db.firmwares.updateOne({ id: 'fridge-later' }, { $set: { changes: [note('knob'), note('heater', { important: true })] } });
  });

  it('is every change since the class´s last stable build made before it, combined, whichever build the device ran before', async () => {
    await db.firmwares.updateOne({ id: 'fridge-before' }, { $set: { wasStable: true } });
    // A stable build made later is not what this one came after.
    await db.firmwares.create([{ ...build('fridge-newest', 'class-fridge', '2026-12-13T08:00:00Z'), wasStable: true }]);

    const changes = await fleet.changesBetween(fridge, 'fridge-later', { since: 'stable', previous: 'fridge-first' });

    expect(changes).toMatchObject({
      direction: 'newer',
      since: 'stable',
      from: ref('fridge-before', '2026-12-09T08:00:00Z'),
      to: ref('fridge-later', '2026-12-12T08:00:00Z'),
    });
    expect(changes.notes.map(one => one.text)).toEqual(['heater text', 'knob text', 'fan text']);
  });

  it('is, where the class had no stable build before it, what changed against the build the device ran before', async () => {
    const changes = await fleet.changesBetween(fridge, 'fridge-later', { since: 'stable', previous: 'fridge-first' });

    expect(changes).toMatchObject({ direction: 'newer', since: 'previous', from: ref('fridge-first', '2026-12-10T12:05:00Z') });
    expect(changes.notes.map(one => one.id)).toEqual(['heater', 'knob']);
  });

  it('is the build´s own notes where neither is there: no build before named, or one of another class', async () => {
    for (const previous of [undefined, 'plug-later', 'fridge-later']) {
      const changes = await fleet.changesBetween(fridge, 'fridge-later', { since: 'stable', previous });
      expect(changes).toMatchObject({ direction: 'unknown', since: 'own', from: null });
      expect(changes.notes.map(one => one.id)).toEqual(['heater', 'knob']);
    }
  });

  it('is a build´s own notes when asked for those, whatever the device runs', async () => {
    const changes = await fleet.changesBetween(fridge, 'fridge-first', { since: 'own' });

    expect(changes).toMatchObject({ direction: 'unknown', since: 'own', from: null, to: ref('fridge-first', '2026-12-10T12:05:00Z') });
    expect(changes.notes.map(one => one.id)).toEqual(['fan', 'knob']);
  });
});

describe('What´s new', () => {
  it('lists the app´s releases, important notes first, and nothing a build brought', async () => {
    await db.firmwares.updateOne({ id: 'fridge-later' }, { $set: { changes: [note('knob')] } });
    await news.publish([note('charts', { area: ['app'] }), note('sign-in', { area: ['app'], important: true })], NOW);

    const { items } = await news.news(NOW);

    expect(items).toEqual([
      {
        id: `app-${NOW.toISOString()}`,
        at: NOW.toISOString(),
        notes: [expect.objectContaining({ id: 'sign-in' }), expect.objectContaining({ id: 'charts' })],
      },
    ]);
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
