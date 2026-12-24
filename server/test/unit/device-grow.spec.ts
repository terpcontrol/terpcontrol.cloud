import { EntryWriterService } from '@common/v1/entry-writer.service';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { DeviceGrowPushService } from '@modules/device-protocol/device-grow-push.service';
import { DeviceIngestService } from '@modules/device-protocol/device-ingest.service';
import { DevicePublisherService } from '@modules/device-protocol/device-publisher.service';
import { HardwareReportService } from '@modules/device-protocol/hardware-report.service';
import { parseAct } from '@modules/device-protocol/grow-acts';
import { DeviceGrowService, handleOf } from '@modules/v1/diary/device-grow.service';
import { EntryWritesService } from '@modules/v1/diary/entry-writes.service';
import { MaintenancePort } from '@modules/v1/diary/maintenance.port';
import { documentsOf, recordingMqtt } from './support/device-stack';
import { accessOn, growsOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';

/**
 * The grow cards on a device's display (docs/device-protocol.md 8.7 and 6.4).
 *
 * The world: a tent with two grows - a small one standing there longest and a bigger one - a reminder about each and
 * one about the tent, a fridge standing in the tent, its owner writing German. What is asserted is which grow the
 * display is sent, which tasks, how a line from the knob becomes an entry nobody wrote, and that the command goes
 * only to a device that asked for it and only when what it says has changed.
 */

const OWNER = 'user-owner';
const SPACE = 'space-1';
const SMALL = 'grow-small';
const BIG = 'grow-big';
const DEVICE = 'device-1';

const DAY_MS = 24 * 60 * 60 * 1000;
const STARTED_AT = new Date(Date.now() - 34 * DAY_MS);

const db = useV1TestDatabase();
let entries: EntryWritesService;
let grow: DeviceGrowService;

const act = (line: string) => {
  const parsed = parseAct(line);
  if (!parsed) throw new Error(`not an act line: ${line}`);
  return parsed;
};

const device = async () => (await db.devices.findOne({ id: DEVICE }).lean())!;

const seed = async (): Promise<void> => {
  await db.spaces.create({ id: SPACE, ownerId: OWNER, kind: 'tent', name: 'The tent', roomId: null });
  await db.users.create({
    id: OWNER,
    email: 'owner@example.invalid',
    passwordHash: 'x',
    handle: 'owner',
    preferences: { locale: 'de', timezone: 'Europe/Berlin' },
  });

  const placed = (id: string, startedAt: Date) => [{ id: `placement-${id}`, spaceId: SPACE, startedAt, endedAt: null, plantIds: null }];
  await db.grows.create([
    {
      id: SMALL,
      ownerId: OWNER,
      name: 'Kleiner Nebengrow',
      type: 'photoperiod',
      slug: 'small',
      startedAt: STARTED_AT,
      phases: [{ id: 'phase-s', stage: 'vegetative', startedAt: STARTED_AT, source: 'human', plantIds: null, deviceId: null, setBy: OWNER }],
      placements: placed('s', STARTED_AT),
    },
    {
      id: BIG,
      ownerId: OWNER,
      name: 'Amnesia Haze – Frühjahr 2027 mit Überlänge',
      type: 'photoperiod',
      slug: 'big',
      startedAt: STARTED_AT,
      phases: [
        {
          id: 'phase-b',
          stage: 'flowering',
          startedAt: new Date(STARTED_AT.getTime() + 20 * DAY_MS),
          source: 'human',
          plantIds: null,
          deviceId: null,
          setBy: OWNER,
        },
      ],
      placements: placed('b', new Date(STARTED_AT.getTime() + DAY_MS)),
      scheme: {
        origin: { type: 'asset', assetId: 'biobizz', version: '2026-01' },
        strength: 1,
        waterEc: null,
        plantType: 'soil',
        flipWeek: 4,
        edited: false,
        // In flower for two weeks: the scheme's flowering weeks 2 and 3, whichever the owner's midnight makes it.
        grid: [5, 6].map(week => ({
          week,
          stage: 'flowering' as const,
          amounts: [{ productKey: 'bio_bloom', name: 'Bio·Bloom', value: 2, unit: 'ml/l' }],
        })),
      },
    },
  ]);
  await db.plants.create([
    { id: 'plant-s1', growId: SMALL, strain: 'A', label: 'A 1' },
    { id: 'plant-b1', growId: BIG, strain: 'B', label: 'B 1' },
    { id: 'plant-b2', growId: BIG, strain: 'B', label: 'B 2' },
    { id: 'plant-b3', growId: BIG, strain: 'B', label: 'B 3' },
  ]);
  await db.reminders.create([
    {
      id: 'reminder-water',
      subject: { type: 'grow', id: BIG },
      kind: 'water',
      label: 'Gießen',
      everyDays: 2,
      onceAt: null,
      assigneeId: null,
      defaults: { kind: 'water', litres: 1.5 },
      createdBy: OWNER,
      createdAt: new Date(Date.now() - 5 * DAY_MS),
    },
    {
      id: 'reminder-filter',
      subject: { type: 'space', id: SPACE },
      kind: 'chore',
      label: 'Filter prüfen',
      everyDays: null,
      onceAt: new Date(Date.now() - 2 * DAY_MS - 60_000),
      assigneeId: null,
      createdBy: OWNER,
    },
    {
      id: 'reminder-later',
      subject: { type: 'grow', id: SMALL },
      kind: 'chore',
      label: 'Next week',
      everyDays: null,
      onceAt: new Date(Date.now() + 6 * DAY_MS),
      assigneeId: null,
      createdBy: OWNER,
    },
  ]);
  await db.devices.create({
    id: DEVICE,
    type: 'fridge',
    ownerId: OWNER,
    spaceId: SPACE,
    state: { lastSeenAt: new Date(), hardware: { caps: 'socket_override,socket_timer,light_override,light_hold,grow' } },
  });
};

beforeEach(async () => {
  await db.reset();
  const maintenance: MaintenancePort = { startMaintenance: async () => undefined };
  entries = new EntryWritesService(
    db.entries,
    db.grows,
    db.plants,
    db.devices,
    db.reminders,
    db.users,
    accessOn(db),
    new EntryWriterService(db.entries),
    maintenance,
    db.spaces,
    growsOn(db, accessOn(db)),
  );
  grow = new DeviceGrowService(db.grows, db.plants, db.reminders, db.entries, db.users, entries);
  await seed();
});

describe('reading an act line', () => {
  it('reads its parts', () => {
    expect(parseAct('act:7f3a.12,1797430812,41,water,1.5')).toEqual({
      key: '7f3a.12',
      at: new Date(1797430812 * 1000),
      rev: 41,
      what: 'water',
      args: ['1.5'],
    });
  });

  it('gives no instant for a clock that was never set', () => {
    expect(parseAct('act:7f3a.1,12,0,note,1')?.at).toBeNull();
  });

  it('is nothing for anything else', () => {
    expect(parseAct('message-device-booted:SW')).toBeNull();
    expect(parseAct('act:7f3a.1,1797430812,1,dance')).toBeNull();
    expect(parseAct('act:,1797430812,1,water')).toBeNull();
  });
});

describe('what the display is sent', () => {
  it('shows the grow with the most plants in the place, in the code page it can draw', async () => {
    const push = await grow.pushFor(await device());

    // Flowering since day 21: day 35 is the third week of it.
    expect(push?.g).toEqual({ n: 'Amnesia Haze ? Frühj', d: 35, s: 3, w: 3 });
  });

  it('says the stage of the plants in the place, where most of the grow went its own way elsewhere', async () => {
    const day = 24 * 60 * 60 * 1000;
    const moved = new Date(Date.now() - day);
    await db.plants.deleteOne({ id: 'plant-s1' });
    await db.grows.updateOne(
      { id: BIG },
      {
        $set: {
          placements: [
            { id: 'placement-stayed', spaceId: SPACE, startedAt: moved, endedAt: null, plantIds: ['plant-b1'] },
            { id: 'placement-moved', spaceId: null, startedAt: moved, endedAt: null, plantIds: ['plant-b2', 'plant-b3'] },
          ],
        },
        $push: {
          phases: {
            id: 'phase-dry',
            stage: 'drying',
            startedAt: moved,
            source: 'human',
            plantIds: ['plant-b2', 'plant-b3'],
            deviceId: null,
            setBy: OWNER,
          },
        },
      },
    );

    expect((await grow.pushFor(await device()))?.g).toMatchObject({ d: 35, s: 3, w: 3 });
  });

  it('lists what is due by the end of the day, soonest first, with the amount a watering suggests', async () => {
    const push = await grow.pushFor(await device());

    expect(push?.t).toEqual([
      // Every two days since five days ago, never done: due three days ago.
      [expect.any(String), 'w', 'Gießen', 1.5, 3],
      [handleOf('reminder-filter'), 'c', 'Filter prüfen', 0, 2],
    ]);
    expect(push?.tn).toBe(2);
  });

  it('carries the owner’s offset from UTC', async () => {
    const winter = new Date('2027-01-15T12:00:00Z');
    expect((await grow.pushFor(await device(), winter))?.off).toBe(60);
  });

  it('is nothing for a device that stands in no place', async () => {
    await db.devices.updateOne({ id: DEVICE }, { $set: { spaceId: null } });
    expect(await grow.pushFor(await device())).toBeNull();
  });
});

describe('a line from the knob', () => {
  const now = () => new Date();
  const epoch = () => Math.floor(Date.now() / 1000) - 60;

  it('writes a watering for the place, by nobody, and closes the watering that is due', async () => {
    // Read once: a second may pass before the check.
    const at = epoch();
    await grow.act(await device(), act(`act:ab.1,${at},1,water,2.5`), now());

    const [entry] = await db.entries.find({ kind: 'water' }).lean();
    expect(entry).toMatchObject({ source: 'device', authorId: null, deviceId: DEVICE, spaceId: SPACE, growId: null, values: { litres: 2.5 } });
    expect(entry?.taskId).toMatch(/^reminder-water:/);
    expect(entry?.occurredAt.getTime()).toBe(at * 1000);
  });

  it('takes a feed’s doses from the grow shown', async () => {
    await grow.act(await device(), act(`act:ab.2,${epoch()},1,feed,2`), now());

    const [entry] = await db.entries.find({ kind: 'feed' }).lean();
    expect(entry?.values).toMatchObject({ litres: 2, doses: [{ productKey: 'bio_bloom', amount: 4 }] });
  });

  it('writes a canned training in the owner’s language', async () => {
    await grow.act(await device(), act(`act:ab.3,${epoch()},1,training,2`), now());

    expect(await db.entries.findOne({ kind: 'training' }).lean()).toMatchObject({ text: 'Getoppt', authorId: null });
  });

  it('writes a time it cannot believe as now', async () => {
    const before = Date.now();
    await grow.act(await device(), act(`act:ab.4,${Math.floor(Date.now() / 1000) + 3600},1,note,1`), now());

    expect((await db.entries.findOne({ kind: 'note' }).lean())?.occurredAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('ticks a task off by its handle, once', async () => {
    const handle = handleOf('reminder-filter');
    await grow.act(await device(), act(`act:ab.5,${epoch()},1,done,${handle}`), now());
    await grow.act(await device(), act(`act:ab.6,${epoch()},1,done,${handle}`), now());

    const done = await db.entries.find({ taskId: 'reminder-filter' }).lean();
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ kind: 'note', text: 'Filter prüfen', source: 'device', authorId: null, spaceId: SPACE });
  });

  it('writes a ticked watering with the amount the grower set', async () => {
    const push = await grow.pushFor(await device());
    const watering = push!.t.find(task => task[1] === 'w')!;
    await grow.act(await device(), act(`act:ab.7,${epoch()},1,done,${watering[0]},3`), now());

    expect(await db.entries.findOne({ kind: 'water' }).lean()).toMatchObject({ growId: BIG, values: { litres: 3 } });
  });

  it('writes a quick entry for the grow where only one stands in the place, so it is in its diary', async () => {
    await db.grows.updateOne({ id: SMALL }, { $set: { 'placements.0.endedAt': new Date() } });
    await grow.act(await device(), act(`act:ab.9,${epoch()},1,training,1`), now());

    expect(await db.entries.findOne({ kind: 'training' }).lean()).toMatchObject({ growId: BIG, spaceId: SPACE, authorId: null });
  });

  it('ticks a watering with what the reminder carries beside the amount turned', async () => {
    await db.reminders.updateOne(
      { id: 'reminder-water' },
      { $set: { defaults: { kind: 'water', litres: 1.5, readings: [{ key: 'ph', value: 6.2, plantId: null }] } } },
    );
    const push = await grow.pushFor(await device());
    const watering = push!.t.find(task => task[1] === 'w')!;
    await grow.act(await device(), act(`act:ab.10,${epoch()},1,done,${watering[0]},2`), now());

    expect((await db.entries.findOne({ kind: 'water' }).lean())?.values).toMatchObject({ litres: 2, readings: [{ key: 'ph', value: 6.2 }] });
  });

  it('drops a line that waited while the device was put into this place', async () => {
    await db.devices.updateOne(
      { id: DEVICE },
      { $set: { placements: [{ spaceId: SPACE, startedAt: new Date(Date.now() - 30_000), endedAt: null }] } },
    );
    await grow.act(await device(), act(`act:ab.11,${epoch()},1,note,1`), now());

    expect(await db.entries.countDocuments()).toBe(0);
  });

  it('leaves a handle that is no longer open alone', async () => {
    await grow.act(await device(), act(`act:ab.8,${epoch()},1,done,zzz`), now());
    expect(await db.entries.countDocuments()).toBe(0);
  });
});

describe('the command on the wire', () => {
  const pushes = () => {
    const { mqtt, published } = recordingMqtt();
    return { service: new DeviceGrowPushService(db.devices, mqtt, grow), published };
  };

  it('goes only to a device that announced it', async () => {
    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.hardware': { caps: 'socket_override' } } });
    const { service, published } = pushes();

    expect(await service.push(await device(), { force: true })).toBe(false);
    expect(published).toHaveLength(0);
  });

  it('is sent with a revision, and again only when what it says changes', async () => {
    const { service, published } = pushes();

    await service.run();
    await service.run();
    expect(documentsOf(published)).toEqual([expect.objectContaining({ action: 'grow', rev: 1 })]);

    await db.reminders.deleteOne({ id: 'reminder-filter' });
    await service.run();
    expect(documentsOf(published).map(command => command.rev)).toEqual([1, 2]);
  });

  it('tells a device that left its place, once, to show nothing', async () => {
    const { service, published } = pushes();
    await service.run();
    await db.devices.updateOne({ id: DEVICE }, { $set: { spaceId: null } });
    await service.run();
    await service.run();

    expect(documentsOf(published)).toEqual([expect.objectContaining({ rev: 1, g: expect.any(Object) }), { action: 'grow', rev: 2, none: true }]);
    expect((await device()).state.growPush).toBeNull();
  });

  it('answers a line with a fresh push, and takes a line sent twice once', async () => {
    const { service, published } = pushes();
    const line = `act:cd.1,${Math.floor(Date.now() / 1000)},1,water,1`;

    await service.act(await device(), line);
    await service.act(await device(), line);

    expect(await db.entries.countDocuments({ kind: 'water' })).toBe(1);
    expect(documentsOf(published).filter(command => command.action === 'grow')).toHaveLength(1);
  });
});

describe('the device’s log topic', () => {
  const stack = () => {
    const { mqtt, published } = recordingMqtt();
    const writer = new EntryWriterService(db.entries);
    const publisher = new DevicePublisherService(db.devices, mqtt);
    const modules = { get: () => null } as never;
    const configuration = new DeviceConfigurationService(db.devices, db.users, db.targetChanges, publisher, writer, null, modules);
    const pushes = new DeviceGrowPushService(db.devices, mqtt, grow);
    const ingest = new DeviceIngestService(
      db.devices,
      db.cameras,
      db.targetChanges,
      mqtt,
      publisher,
      new HardwareReportService(db.devices, db.cameras),
      writer,
      null,
      null,
      null,
      null,
      null,
      configuration,
      pushes,
    );
    const log = (message: string) => ingest.handle(`/devices/${DEVICE}/log`, JSON.stringify({ severity: 0, message }));
    return { log, published };
  };

  it('takes an act line as what it says, never as a line of the diary', async () => {
    const { log } = stack();
    await log(`act:ef.1,${Math.floor(Date.now() / 1000)},1,note,1`);

    const written = await db.entries.find().lean();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ kind: 'note', text: 'Alles gut', source: 'device' });
  });

  it('sends the push as soon as a device announces the screens', async () => {
    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.hardware': {} } });
    const { log, published } = stack();
    await log('hardware-info:caps=socket_override,grow');

    expect(documentsOf(published)).toEqual([expect.objectContaining({ action: 'grow', rev: 1 })]);
  });
});
