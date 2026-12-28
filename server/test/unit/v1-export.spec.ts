import { jest } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceSeries } from '@fg2/shared-types/v1';
import { media as mediaShape } from '@fg2/shared-types/v1-schemas';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { ImageStore } from '@database/image-store';
import type { MediaDocument } from '@database/schemas/v1/media.schema';
import { DataService, SeriesRequest } from '@modules/data/data.service';
import type { CamerasService } from '@modules/v1/camera/cameras.service';
import { EntitlementService } from '@modules/v1/camera/entitlement.service';
import { MediaDeliveryService } from '@modules/v1/camera/media-delivery.service';
import { MediaPresentationService } from '@modules/v1/camera/media-presentation.service';
import { MediaService } from '@modules/v1/camera/media.service';
import { csvRows } from '@modules/v1/grow/export-csv';
import { unzip } from '../support/zip';
import { demo, session, visitor } from './support/callers';
import { seriesOf } from './support/fake-data';
import { accessOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';
import { movedOn, standingIn } from './support/placed';

/**
 * Exporting: the job, the zip it leaves behind, and the fact that the zip is
 * nobody's but the person who asked for it.
 *
 * The archive is read back twice rather than taken on trust. It is written by
 * hand - there is no zip library in this server - so the spec walks the central
 * directory itself, inflates what was deflated and checks the checksum the
 * archive claims against the bytes that come out; and then, where the machine
 * has one, it hands the same file to a real `unzip`, which shares none of the
 * writer's assumptions. A hand reader can only ever confirm that the spec and
 * the writer agree, and what a grower has is an unzip.
 */

/**
 * Whether the archive can be handed to somebody else's reader. Skipping the
 * second opinion where there is no `unzip` is only acceptable because
 * everything it is a second opinion about is asserted by hand as well.
 */
const canUnzip = ((): boolean => {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });

    return true;
  } catch {
    return false;
  }
})();

/**
 * A write of the archive that fails, armed by the one case that needs it. A
 * full disk cannot be arranged in a spec, and what matters is the half of a
 * failed write that used to end the server: the `error` event node raises on
 * the stream beside the callback the writer is waiting on.
 */
let writeFails: Error | null = null;

// The module itself, from outside jest's registry: importing it in the factory
// below would be the factory asking for what the factory answers.
const fs: typeof import('node:fs') = createRequire(import.meta.url)('node:fs');

jest.unstable_mockModule('node:fs', () => ({
  ...fs,
  default: fs,
  createWriteStream: (...args: Parameters<typeof fs.createWriteStream>) => {
    const stream = fs.createWriteStream(...args);
    const failure = writeFails;
    if (failure) setImmediate(() => stream.emit('error', failure));

    return stream;
  },
}));

const OWNER = 'user-owner';
const MEMBER = 'user-member';
const STRANGER = 'user-stranger';

const TENT = 'tent-1';
const CONTROLLER = 'device-controller';
const CAMERA = 'camera-mine';
const GROW = 'grow-spring';

const ORIGIN = new Date('2026-06-08T12:00:00.000Z');
const ENDED = new Date('2026-06-10T12:00:00.000Z');
const PHOTO_TAKEN = new Date('2026-06-09T09:00:00.000Z');

/** Asked for now, because how fresh a finished export is, is measured against the clock the build ran on. */
const NOW = new Date();

const db = useV1TestDatabase();
let access: AccessService;
let store: ImageStore;
let media: MediaService;
let exports: InstanceType<typeof ExportService>;

// The builder is loaded after the mock above, because an ES module is linked
// before the file importing it runs and a static import would take the real
// `node:fs` with it.
let ExportService: typeof import('@modules/v1/grow/export.service').ExportService;

const fakeData = {
  series: async (deviceId: string, request: SeriesRequest): Promise<DeviceSeries> =>
    seriesOf(deviceId, request, { metric: name => (name === 'temperature' ? 23.5 : null), output: output => (output === 'light' ? 1 : null) }),
} as unknown as DataService;

const archiveOf = async (id: string): Promise<Map<string, Buffer>> => unzip(await media.download(id));

const world = async (): Promise<void> => {
  await db.users.create([
    { id: OWNER, email: 'owner@test.invalid', handle: 'owner', passwordHash: 'x' },
    { id: MEMBER, email: 'member@test.invalid', handle: 'mia', passwordHash: 'x' },
    { id: STRANGER, email: 'stranger@test.invalid', handle: 'greenthumb', passwordHash: 'x' },
  ]);
  await db.spaces.create({ id: TENT, ownerId: OWNER, kind: 'tent', name: 'Tent 1', roomId: null });
  await db.memberships.create({ id: 'membership-member', spaceId: TENT, userId: MEMBER, role: 'can_manage' });
  await db.devices.create({ id: CONTROLLER, type: 'controller', ownerId: OWNER, ...standingIn(TENT), configuration: null, createdAt: ORIGIN });

  await db.grows.create({
    id: GROW,
    ownerId: OWNER,
    name: 'Spring run #3',
    type: 'photoperiod',
    slug: 'spring-run-3',
    startedAt: ORIGIN,
    endedAt: ENDED,
    phases: [
      {
        id: 'phase-veg',
        stage: 'vegetative',
        preset: null,
        startedAt: ORIGIN,
        source: 'human',
        plantIds: null,
        deviceId: null,
        targets: null,
        setBy: OWNER,
      },
    ],
    placements: [{ id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: null, plantIds: null }],
    measurements: [{ key: 'height', name: 'Height', unit: 'cm', perPlant: true, targetMin: null, targetMax: null, chart: true }],
  });
  await db.plants.create({ id: 'plant-1', growId: GROW, strain: 'Amnesia', label: 'Amnesia 1', status: 'active', createdAt: ORIGIN });

  const picture = await media.storeBytes(
    { kind: 'photo', mime: 'image/jpeg', growId: GROW, uploadedBy: OWNER, capturedAt: PHOTO_TAKEN },
    Buffer.from('not really a jpeg, but bytes all the same'),
  );

  await db.entries.create([
    {
      id: 'entry-measure',
      createdAt: new Date('2026-06-09T09:00:00.000Z'),
      kind: 'measurement',
      occurredAt: new Date('2026-06-09T09:00:00.000Z'),
      source: 'human',
      authorId: OWNER,
      growId: GROW,
      plantIds: ['plant-1'],
      values: { kind: 'measurement', readings: [{ key: 'height', value: 21, plantId: 'plant-1' }] },
      mediaIds: [],
    },
    {
      id: 'entry-photo',
      createdAt: new Date('2026-06-09T10:00:00.000Z'),
      kind: 'photo',
      occurredAt: new Date('2026-06-09T10:00:00.000Z'),
      source: 'human',
      authorId: OWNER,
      growId: GROW,
      // A comma and a quote, which is what a CSV has to survive.
      text: 'Topped, "hard", above node 5',
      values: { kind: 'photo' },
      mediaIds: [picture.id],
    },
    {
      id: 'entry-in-the-tent',
      createdAt: new Date('2026-06-09T11:00:00.000Z'),
      kind: 'note',
      occurredAt: new Date('2026-06-09T11:00:00.000Z'),
      source: 'human',
      authorId: OWNER,
      spaceId: TENT,
      values: { kind: 'note' },
      mediaIds: [],
    },
  ]);

  await db.shareLinks.create({
    id: 'link-1',
    token: 'a-week-of-it',
    kind: 'view',
    subject: { type: 'grow', id: GROW },
    createdBy: OWNER,
    range: { startsAt: null, endsAt: null },
  });

  // The rest of what an account has, and beside each of them the same thing
  // belonging to somebody else, so that every assertion about what is in the
  // archive has one about what is not.
  await db.cameras.create([
    { id: CAMERA, ownerId: OWNER, kind: 'terpcam_controller', name: 'Tent cam', deviceId: CONTROLLER, spaceId: TENT, createdAt: ORIGIN },
    { id: 'camera-theirs', ownerId: STRANGER, kind: 'rtsp', name: 'Their cam', createdAt: ORIGIN },
  ]);
  await db.alarmRules.create({
    id: 'rule-too-warm',
    deviceId: CONTROLLER,
    name: 'Too warm',
    watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
    severity: 'critical',
    createdAt: ORIGIN,
  });
  await db.alerts.create({
    id: 'alert-1',
    ruleId: 'rule-too-warm',
    deviceId: CONTROLLER,
    kind: 'threshold',
    severity: 'critical',
    startedAt: ORIGIN,
  });
  await db.reminders.create({
    id: 'reminder-water',
    subject: { type: 'space', id: TENT },
    kind: 'water',
    label: 'Water',
    everyDays: 3,
    createdBy: OWNER,
  });
  await db.plans.create({
    id: 'plan-1',
    deviceId: CONTROLLER,
    name: 'Spring plan',
    steps: [{ id: 'step-1', name: 'Stretch', stage: 'vegetative', duration: { value: 2, unit: 'weeks' }, settings: { day: { temperature: 26 } } }],
  });

  // What a camera holds: stills, which belong to the camera and to nothing
  // else, and the film made from them. Neither carries a grow or a space, so an
  // export that looks for pictures by grow finds none of either.
  const rendered = {
    status: 'ready' as const,
    framesPerSecond: 25,
    watermark: false,
    aspect: '16_9' as const,
    overlays: { dayCounter: false, climate: false, entries: false },
    includeLightsOff: false,
    secondCameraId: null,
    startedAt: ORIGIN,
    endedAt: ENDED,
    error: null,
  };

  await media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId: CAMERA, capturedAt: ORIGIN }, Buffer.from('a still'));
  await media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId: CAMERA, capturedAt: ENDED }, Buffer.from('another still'));
  await media.storeBytes(
    { kind: 'timelapse', mime: 'video/mp4', cameraId: CAMERA, capturedAt: ORIGIN, endsAt: ENDED, window: 'week', render: rendered },
    Buffer.from('the week of it, as a film'),
  );
  // Queued rather than rendered: a row with no bytes behind it yet.
  await media.storeBytes(
    {
      kind: 'timelapse',
      mime: 'video/mp4',
      cameraId: CAMERA,
      capturedAt: new Date('2026-06-11T12:00:00.000Z'),
      window: 'day',
      render: { ...rendered, status: 'queued', startedAt: null, endedAt: null },
    },
    Buffer.from(''),
  );

  // Somebody else's, in the same database: theirs to export and never ours.
  await db.spaces.create({ id: 'tent-theirs', ownerId: STRANGER, kind: 'tent', name: 'Their tent', roomId: null });
  await db.grows.create({
    id: 'grow-theirs',
    ownerId: STRANGER,
    name: 'Their run',
    type: 'photoperiod',
    slug: 'their-run',
    startedAt: ORIGIN,
    phases: [],
    placements: [],
    measurements: [],
  });
  await media.storeBytes(
    { kind: 'timelapse', mime: 'video/mp4', cameraId: 'camera-theirs', capturedAt: ORIGIN, window: 'week', render: rendered },
    Buffer.from('their week, as a film'),
  );
};

beforeAll(async () => {
  ({ ExportService } = await import('@modules/v1/grow/export.service'));
});

afterEach(() => {
  writeFails = null;
  // The builder wakes itself when an export is asked for; a spec that left that
  // timer behind would keep the run open after its last assertion.
  exports.onApplicationShutdown();
});

beforeEach(async () => {
  await db.reset();
  access = accessOn(db);
  store = new ImageStore(db.connection);
  media = new MediaService(db.media, db.grows, store, db.entries);
  exports = new ExportService(
    db.grows,
    db.plants,
    db.entries,
    db.spaces,
    db.devices,
    db.users,
    db.cameras,
    db.alarmRules,
    db.alerts,
    db.reminders,
    db.plans,
    db.memberships,
    db.media,
    media,
    new MediaDeliveryService(media, {} as CamerasService, { enforced: false } as EntitlementService, new MediaPresentationService()),
    fakeData,
    access,
  );
  await world();
});

describe('the job', () => {
  it('is a media row of its own kind, queued, and about no grow anybody else can reach', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);

    expect(asked.queued).toBe(true);
    expect(mediaShape.parse(asked.media)).toBeTruthy();
    expect(asked.media).toMatchObject({ kind: 'export', mime: 'application/zip', uploadedBy: OWNER, bytes: 0 });
    expect(asked.media.exportJob).toMatchObject({ status: 'queued', scope: 'grow', growId: GROW });
    // It names no grow and no space of its own: that is what keeps a link onto
    // the grow, and the grow's own public address, from reaching it.
    expect(asked.media.growId).toBeNull();
    expect(asked.media.spaceId).toBeNull();
    expect(asked.media.cameraId).toBeNull();
  });

  it('answers the job already in flight rather than starting a second', async () => {
    const first = await exports.ask(OWNER, 'grow', GROW, NOW);
    const again = await exports.ask(OWNER, 'grow', GROW, NOW);

    expect(again.queued).toBe(false);
    expect(again.media.id).toBe(first.media.id);
    expect(await db.media.countDocuments({ kind: 'export' })).toBe(1);
  });

  it('deletes the last file as soon as a new one is asked for', async () => {
    const first = await exports.ask(OWNER, 'grow', GROW, NOW);
    const ofTheAccount = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();
    await exports.drain();
    expect(await exports.state(OWNER, 'grow', GROW)).toMatchObject({ media: { id: first.media.id, exportJob: { status: 'ready' } } });

    const second = await exports.ask(OWNER, 'grow', GROW, new Date(NOW.getTime() + 60 * 1000));
    expect(second.queued).toBe(true);
    expect(await media.byId(first.media.id)).toBeNull();
    await expect(media.download(first.media.id)).rejects.toThrow();
    await exports.drain();

    expect(await exports.state(OWNER, 'grow', GROW)).toMatchObject({ media: { id: second.media.id, exportJob: { status: 'ready' } } });
    expect(await exports.state(OWNER, 'account', null)).toMatchObject({ media: { id: ofTheAccount.media.id } });
    expect(await exports.state(STRANGER, 'grow', GROW)).toEqual({ media: null });
  });

  it('is given up while it waits or is built, and leaves nothing of itself', async () => {
    await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.cancel(OWNER, 'grow', GROW);
    expect(await exports.state(OWNER, 'grow', GROW)).toEqual({ media: null });

    const second = await exports.ask(OWNER, 'grow', GROW, NOW);
    const read = jest.spyOn(media, 'ofGrow').mockImplementationOnce(async () => {
      await exports.cancel(OWNER, 'grow', GROW);
      return [];
    });
    await exports.drain();
    expect(read).toHaveBeenCalled();
    expect(await exports.state(OWNER, 'grow', GROW)).toEqual({ media: null });
    await expect(media.download(second.media.id)).rejects.toThrow();

    // And the next one is built as if nothing had been, and is past being given up.
    const third = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();
    await exports.cancel(OWNER, 'grow', GROW);
    expect(await exports.state(OWNER, 'grow', GROW)).toMatchObject({ media: { id: third.media.id, exportJob: { status: 'ready' } } });
  });

  it('keeps nothing of a build given up while its file was stored', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);

    const fill = media.fill.bind(media);
    jest.spyOn(media, 'fill').mockImplementationOnce(async (...given) => {
      await exports.cancel(OWNER, 'grow', GROW);
      return fill(...given);
    });
    await exports.drain();

    expect(await exports.state(OWNER, 'grow', GROW)).toEqual({ media: null });
    await expect(media.download(asked.media.id)).rejects.toThrow();
  });

  it('is deleted a day after it was built, its file with it', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();
    const built = (await media.byId(asked.media.id))!.exportJob!.endedAt!;
    const later = (hours: number) => new Date(built.getTime() + hours * 60 * 60 * 1000);

    await exports.sweep(later(24));
    expect(await exports.state(OWNER, 'grow', GROW)).toMatchObject({ media: { id: asked.media.id } });

    // What is still to be built is not old, however long ago it was asked for.
    const waiting = await exports.ask(OWNER, 'account', null, NOW);
    await exports.sweep(later(25));
    expect(await exports.state(OWNER, 'grow', GROW)).toEqual({ media: null });
    await expect(media.download(asked.media.id)).rejects.toThrow();
    expect(await exports.state(OWNER, 'account', null)).toMatchObject({ media: { id: waiting.media.id } });
  });

  it('records why a build failed rather than leaving the job queued for ever', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    jest.spyOn(media, 'fill').mockRejectedValueOnce(new Error('the disk is full'));

    await exports.drain();

    const row = await media.byId(asked.media.id);
    expect(row?.exportJob).toMatchObject({ status: 'failed', error: 'the disk is full' });
    expect(row?.exportJob?.endedAt).toBeInstanceOf(Date);
    expect(await exports.state(OWNER, 'grow', GROW)).toMatchObject({ media: { id: asked.media.id } });

    // Trying again is the end of the failure, whatever becomes of the try.
    await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.cancel(OWNER, 'grow', GROW);
    expect(await exports.state(OWNER, 'grow', GROW)).toEqual({ media: null });
  });

  // The half of a failed write that arrives as an event on the stream rather
  // than at the writer waiting on it. Nothing listened for that one, so a full
  // disk under one grower's export ended the process and every other request
  // with it; it belongs on the job, like every other reason a build failed.
  it('keeps a failed write on the job rather than letting it end the server', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    writeFails = new Error('ENOSPC: no space left on device');

    await exports.drain();

    const row = await media.byId(asked.media.id);
    expect(row?.exportJob).toMatchObject({ status: 'failed', error: 'ENOSPC: no space left on device' });
    expect(row?.bytes).toBe(0);
    // The API is still there to answer the next person.
    await expect(exports.ask(STRANGER, 'account', null, NOW)).resolves.toMatchObject({ queued: true });
  });

  it('waits on a build that is running and starts a new one where the build died', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    const renderingSince = (startedAt: Date) =>
      media.setExportJob(asked.media.id, { status: 'rendering', scope: 'grow', growId: GROW, startedAt, endedAt: null, error: null });

    await renderingSince(new Date(NOW.getTime() - 60 * 1000));
    expect(await exports.ask(OWNER, 'grow', GROW, NOW)).toMatchObject({ queued: false, media: { id: asked.media.id } });

    // Nothing is writing this one any more: the server that was went down an
    // hour ago and left the row saying it was.
    await renderingSince(new Date(NOW.getTime() - 60 * 60 * 1000));
    const again = await exports.ask(OWNER, 'grow', GROW, NOW);
    expect(again.queued).toBe(true);
    expect(again.media.id).not.toBe(asked.media.id);
  });

  it('builds an abandoned job again on the next pass rather than waiting to be asked', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await media.setExportJob(asked.media.id, {
      status: 'rendering',
      scope: 'grow',
      growId: GROW,
      startedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      endedAt: null,
      error: null,
    });

    await exports.drain();

    const row = await media.byId(asked.media.id);
    expect(row?.exportJob?.status).toBe('ready');
    expect(row?.bytes).toBeGreaterThan(0);
  });
});

describe('what is in the zip', () => {
  it('holds the grow, its plants, its diary, its readings, its climate and its pictures', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const row = await media.byId(asked.media.id);
    expect(row?.exportJob?.status).toBe('ready');
    expect(row?.bytes).toBeGreaterThan(0);

    const files = await archiveOf(asked.media.id);
    const photo = `photos/${PHOTO_TAKEN.toISOString().slice(0, 10)}-${(await db.media.findOne({ kind: 'photo' }).lean())!.id}.jpg`;
    const still = 'cameras/Tent cam/2026-06-08_12-00-00+0000.jpg';
    expect([...files.keys()].sort()).toEqual([still, 'climate.csv', 'diary.csv', 'grow.csv', 'measurements.csv', photo, 'plants.csv'].sort());

    expect(files.get('measurements.csv')!.toString('utf8')).toContain('height,Height,cm,21,Amnesia 1');
    expect(files.get('plants.csv')!.toString('utf8')).toContain('Amnesia 1,Amnesia,active');
    expect(files.get('climate.csv')!.toString('utf8')).toContain(',device-controller,23.5');
    expect(files.get(photo)!.toString('utf8')).toBe('not really a jpeg, but bytes all the same');
  });

  it('holds what the cameras saw where the grow stood, a folder per camera', async () => {
    await db.spaces.create({ id: 'tent-2', ownerId: OWNER, kind: 'tent', name: 'Tent 2', roomId: null });
    await db.users.updateOne({ id: OWNER }, { $set: { 'preferences.timezone': 'Europe/Berlin' } });
    await db.grows.updateOne(
      { id: GROW },
      {
        $set: {
          placements: [
            { id: 'placement-1', spaceId: TENT, startedAt: ORIGIN, endedAt: new Date('2026-06-09T12:00:00.000Z'), plantIds: null },
            { id: 'placement-2', spaceId: 'tent-2', startedAt: new Date('2026-06-09T12:00:00.000Z'), endedAt: null, plantIds: null },
          ],
        },
      },
    );
    await db.cameras.create([
      // Named like the first one but for what a folder cannot be called, and taken away since.
      { id: 'camera-rtsp', ownerId: OWNER, kind: 'rtsp', name: '../tent cam', spaceId: 'tent-2', createdAt: ENDED, removedAt: ENDED },
      { id: 'camera-elsewhere', ownerId: OWNER, kind: 'rtsp', name: 'Balcony', spaceId: 'tent-3', createdAt: ORIGIN },
    ]);
    const taken = (cameraId: string, at: string) =>
      media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId, capturedAt: new Date(at) }, Buffer.from(at));
    await taken(CAMERA, '2026-06-08T11:59:30.000Z');
    await taken(CAMERA, '2026-06-08T12:00:30.000Z');
    await taken(CAMERA, '2026-06-08T13:00:10.000Z');
    await taken(CAMERA, '2026-06-09T13:00:00.000Z');
    await taken('camera-rtsp', '2026-06-09T11:00:00.000Z');
    await taken('camera-rtsp', '2026-06-09T12:30:00.000Z');
    await taken('camera-elsewhere', '2026-06-09T12:30:00.000Z');

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    expect([...files.keys()].filter(name => name.startsWith('cameras/')).sort()).toEqual([
      'cameras/-tent cam/2026-06-09_14-30-00+0200.jpg',
      'cameras/Tent cam/2026-06-08_14-00-00+0200.jpg',
      'cameras/Tent cam/2026-06-08_14-00-30+0200.jpg',
      'cameras/Tent cam/2026-06-08_15-00-10+0200.jpg',
    ]);
    expect(files.get('cameras/Tent cam/2026-06-08_15-00-10+0200.jpg')!.toString('utf8')).toBe('2026-06-08T13:00:10.000Z');
  });

  it('carries the pictures of a camera that moved on from its time where the grow stood', async () => {
    await db.cameras.updateOne({ id: CAMERA }, { $set: movedOn(TENT, new Date('2026-06-08T18:00:00.000Z'), 'somewhere-else') });
    const taken = (at: string) =>
      media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId: CAMERA, capturedAt: new Date(at) }, Buffer.from(at));
    await taken('2026-06-08T17:00:00.000Z');
    await taken('2026-06-08T19:00:00.000Z');

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const names = [...(await archiveOf(asked.media.id)).keys()].filter(name => name.startsWith('cameras/'));
    expect(names).toContain('cameras/Tent cam/2026-06-08_17-00-00+0000.jpg');
    expect(names).not.toContain('cameras/Tent cam/2026-06-08_19-00-00+0000.jpg');
  });

  /** Films as the timelapse builder leaves them: what they are of, where they were filmed and what they are named after. */
  const filmed = (over: Partial<Pick<MediaDocument, 'capturedAt' | 'endsAt' | 'window' | 'spanEndsAt' | 'filmedIn'>>, name: string) =>
    media.storeBytes(
      { kind: 'timelapse', mime: 'video/mp4', cameraId: CAMERA, filmedIn: [TENT], capturedAt: ORIGIN, endsAt: ENDED, window: 'day', ...over },
      Buffer.from(name),
    );
  const filmsIn = (files: Map<string, Buffer>): Record<string, string> =>
    Object.fromEntries(
      [...files]
        .filter(([name]) => name.startsWith('films/'))
        .map(([name, body]): [string, string] => [name, body.toString('utf8')])
        .sort(([one], [other]) => one.localeCompare(other)),
    );

  it('holds every film of the grow, a folder per camera, and none of the grow before it', async () => {
    await db.users.updateOne({ id: OWNER }, { $set: { 'preferences.timezone': 'Europe/Berlin' } });
    const midnight = (day: number) => new Date(Date.UTC(2026, 5, day, -2));
    // The days are the calendar's: the first began before the grow did.
    await filmed({ capturedAt: midnight(7), endsAt: midnight(8) }, 'the day before');
    await filmed({ capturedAt: midnight(8), endsAt: midnight(9) }, 'the first day');
    // Made while the account's clock was still UTC's.
    await filmed({ capturedAt: new Date('2026-06-09T00:00:00.000Z'), endsAt: new Date('2026-06-10T00:00:00.000Z') }, 'the second day');
    await filmed({ window: 'week', capturedAt: midnight(8), endsAt: midnight(15) }, 'the week');
    await filmed({ window: 'phase', spanEndsAt: ENDED }, 'the phase');
    await filmed({ window: 'phase' }, 'the phase, asked for');
    await filmed({ window: 'grow', spanEndsAt: ENDED }, 'the grow');
    // The grow that stood there before went on into this one's first hour.
    await filmed({ window: 'phase', capturedAt: midnight(1), endsAt: new Date(ORIGIN.getTime() + 3600_000), spanEndsAt: ORIGIN }, 'another phase');
    await filmed({ window: 'day', capturedAt: midnight(10), endsAt: midnight(11), filmedIn: ['tent-3'] }, 'another place');

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    expect(filmsIn(await archiveOf(asked.media.id))).toEqual({
      'films/Tent cam/day_2026-06-08.mp4': 'the first day',
      'films/Tent cam/day_2026-06-09.mp4': 'the second day',
      'films/Tent cam/grow_2026-06-08_2026-06-10.mp4': 'the grow',
      'films/Tent cam/phase_2026-06-08_2026-06-10.mp4': expect.stringMatching(/^the phase/),
      'films/Tent cam/phase_2026-06-08_2026-06-10 (2).mp4': expect.stringMatching(/^the phase/),
      'films/Tent cam/week_2026-06-08.mp4': 'the week',
    });
  });

  it('holds the film the grow is told under once, whichever camera it is of', async () => {
    const own = await filmed({ window: 'grow' }, 'the grow');
    await db.grows.updateOne({ id: GROW }, { $set: { filmMediaId: own.id } });
    const first = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();
    const files = await archiveOf(first.media.id);
    expect(filmsIn(files)).toEqual({ 'films/Tent cam/grow_2026-06-08_2026-06-10.mp4': 'the grow' });
    expect([...files.keys()].filter(name => name.startsWith('photos/'))).toHaveLength(1);

    await db.media.updateOne({ id: own.id }, { $set: { cameraId: 'camera-gone' } });
    const second = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();
    expect(filmsIn(await archiveOf(second.media.id))).toEqual({ [`films/2026-06-08-${own.id}.mp4`]: 'the grow' });
  });

  /** The grow stays in its host's place after its keeper has lost their access to it, and the file ends where that did. */
  it('holds the climate and the pictures of a place its keeper was a guest of up to the end of their access, and nothing newer', async () => {
    const access = new Date('2026-06-09T06:00:00.000Z');
    await db.spaces.updateOne({ id: TENT }, { $set: { ownerId: STRANGER } });
    await db.grows.updateOne({ id: GROW }, { $set: { 'placements.0.seenUntil': access } });
    await media.storeBytes(
      { kind: 'still', mime: 'image/jpeg', cameraId: CAMERA, capturedAt: new Date('2026-06-09T08:00:00.000Z') },
      Buffer.from('later'),
    );
    await filmed({ endsAt: access }, 'as far as they saw');
    await filmed({ window: 'month' }, 'on past it');

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();
    const files = await archiveOf(asked.media.id);

    expect([...files.keys()].filter(name => name.startsWith('cameras/'))).toEqual(['cameras/Tent cam/2026-06-08_12-00-00+0000.jpg']);
    expect(Object.values(filmsIn(files))).toEqual(['as far as they saw']);
    const measured = files
      .get('climate.csv')!
      .toString('utf8')
      .split('\n')
      .slice(1)
      .flatMap(row => (row === '' ? [] : [Date.parse(row.split(',')[0])]));
    expect(measured.length).toBeGreaterThan(0);
    expect(Math.max(...measured)).toBeLessThanOrEqual(access.getTime());
  });

  it('gives two cameras of one name a folder each', async () => {
    await db.cameras.create({ id: 'camera-twin', ownerId: OWNER, kind: 'rtsp', name: 'tent cam', spaceId: TENT, createdAt: ENDED });
    await media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId: 'camera-twin', capturedAt: PHOTO_TAKEN }, Buffer.from('the twin'));

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    expect(files.get('cameras/tent cam (2)/2026-06-09_09-00-00+0000.jpg')!.toString('utf8')).toBe('the twin');
  });

  it('quotes a diary line that carries commas and quotes of its own', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const diary = (await archiveOf(asked.media.id)).get('diary.csv')!.toString('utf8');
    expect(diary).toContain('"Topped, ""hard"", above node 5"');
    // The line written in the tent belongs to no grow and is in the account's
    // export rather than in this one.
    expect(diary).not.toContain('entry-in-the-tent');
  });

  it('writes words that begin as a formula as words, and leaves a figure below zero a figure', () => {
    const rows = csvRows([['=HYPERLINK("https://example.test")', '+1+1', '-1 leaf', '@home', '-4', -4, 'pH = 6', null]]).toString('utf8');

    expect(rows).toBe(`"'=HYPERLINK(""https://example.test"")",'+1+1,'-1 leaf,'@home,-4,-4,pH = 6,\r\n`);
  });

  /** A settings line keeps an empty place for the mode a device holds none of; the sheet left a double space there. */
  it('writes a device´s line as its key and parameters, without the empty ones', async () => {
    await db.entries.create({
      id: 'entry-settings',
      kind: 'system',
      occurredAt: new Date('2026-06-09T12:00:00.000Z'),
      source: 'device',
      authorId: OWNER,
      growId: GROW,
      deviceId: CONTROLLER,
      severity: 'info',
      message: { key: 'message-device-configuration-updated', params: ['day.temperature: 24 → 25', '', 'controller'] },
      values: { kind: 'system' },
      mediaIds: [],
    });

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const diary = (await archiveOf(asked.media.id)).get('diary.csv')!.toString('utf8');
    expect(diary).toContain(',message-device-configuration-updated day.temperature: 24 → 25 controller,');
  });

  it('leaves out a picture whose bytes are gone, and says which', async () => {
    const picture = (await db.media.findOne({ kind: 'photo' }).lean())!;
    await store.delete([picture.id]);

    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    // One unreadable photo is one photo missing, not a season lost.
    expect((await media.byId(asked.media.id))?.exportJob?.status).toBe('ready');
    const files = await archiveOf(asked.media.id);
    const besideCameras = [...files.keys()].filter(name => !name.startsWith('cameras/'));
    expect(besideCameras.sort()).toEqual(['climate.csv', 'diary.csv', 'grow.csv', 'measurements.csv', 'photos/missing.csv', 'plants.csv'].sort());
    expect(files.get('photos/missing.csv')!.toString('utf8')).toContain(picture.id);
  });

  (canUnzip ? it : it.skip)("opens in a reader that shares none of the writer's assumptions", async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    await exports.drain();

    const directory = await mkdtemp(join(tmpdir(), 'export-spec-'));
    const file = join(directory, 'export.zip');
    try {
      await writeFile(file, await media.download(asked.media.id));
      execFileSync('unzip', ['-t', file], { stdio: 'ignore' });

      const listed = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
      expect(listed.sort()).toEqual([...(await archiveOf(asked.media.id)).keys()].sort());
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('exports the whole account as its own rows and a folder per grow', async () => {
    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([
        'account.json',
        'account.csv',
        'spaces.csv',
        'devices.csv',
        'cameras.csv',
        'alarms.csv',
        'alerts.csv',
        'tasks.csv',
        'plans.csv',
        'diary.csv',
        `climate/${CONTROLLER}.csv`,
        'grows/spring-run-3/diary.csv',
        'grows/spring-run-3/climate.csv',
      ]),
    );
    expect(files.get('account.csv')!.toString('utf8')).toContain('owner,owner@test.invalid');
    expect(files.get('diary.csv')!.toString('utf8')).toContain('entry-in-the-tent');
    expect(files.get('grows/spring-run-3/diary.csv')!.toString('utf8')).toContain('entry-measure');
  });

  it('hands over everything the privacy screen promises: the settings, the hardware, the alarms, the tasks and the plans', async () => {
    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);

    // The settings are JSON because they are nested, and the two secrets of an
    // account are in none of it.
    const settings = JSON.parse(files.get('account.json')!.toString('utf8'));
    expect(settings).toMatchObject({ handle: 'owner', email: 'owner@test.invalid', privacy: { hideWeights: true, hideCounts: true }, retention: {} });
    expect(files.get('account.json')!.toString('utf8')).not.toContain('passwordHash');
    expect(files.get('account.json')!.toString('utf8')).not.toContain('activationCode');

    expect(files.get('spaces.csv')!.toString('utf8')).toContain('Tent 1,tent');
    // A tent says who it is shared with, which is half of what a tent is now.
    expect(files.get('spaces.csv')!.toString('utf8')).toContain('mia');
    expect(files.get('cameras.csv')!.toString('utf8')).toContain('Tent cam,terpcam_controller');
    expect(files.get('alarms.csv')!.toString('utf8')).toContain('Too warm,');
    expect(files.get('alarms.csv')!.toString('utf8')).toContain('reading,temperature,,,30');
    expect(files.get('alerts.csv')!.toString('utf8')).toContain('threshold,critical');
    expect(files.get('tasks.csv')!.toString('utf8')).toContain('Water,water,Tent 1,3');
    expect(files.get('plans.csv')!.toString('utf8')).toContain('Spring plan,');
    expect(files.get('plans.csv')!.toString('utf8')).toContain('Stretch,vegetative,,2 weeks');
    // A device that never belonged to a grow would otherwise have no climate
    // anywhere in the archive.
    expect(files.get(`climate/${CONTROLLER}.csv`)!.toString('utf8')).toContain(`,${CONTROLLER},23.5`);
  });

  /**
   * The films were the half of "export everything" that was in no export at
   * all: a film belongs to its camera, and every query the builder had asked
   * for pictures by grow.
   */
  it('carries every finished film of every camera the account owns, and none of a stranger´s', async () => {
    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    const films = [...files.keys()].filter(name => name.startsWith('films/'));

    expect(films).toHaveLength(1);
    expect(files.get(films[0])!.toString('utf8')).toBe('the week of it, as a film');
    // A film still waiting for the composer has no bytes behind it, so it is
    // not a file; and a stranger's is not this account's to be handed.
    expect([...files.values()].map(body => body.toString('utf8'))).not.toContain('their week, as a film');
  });

  /**
   * The stills are the one thing the account's zip cannot carry, so it says so in a
   * figure rather than by their absence. A grower counting their pictures back
   * is owed the difference, which is the rule the missing list already follows.
   */
  it('counts the single stills it does not carry, per camera, and says why in the zip itself', async () => {
    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    const stills = files.get('stills.csv')!.toString('utf8');

    expect(stills).toContain('Tent cam,2,');
    expect(stills).not.toContain('Their cam');
    expect(files.get('README.txt')!.toString('utf8')).toContain('stills.csv');

    // The bytes of a still stay in the app, which is what the figure is about.
    expect([...files.values()].map(body => body.toString('utf8'))).not.toContain('a still');
  });

  /**
   * The other thing the zip does not carry whole is the raw climate: the rows
   * are minute means of a device that reports every five seconds, and the
   * README said "every reading each device ever sent" about them. A promise is
   * checked here rather than left to a reader of the copy, because the words
   * and the step live in one file and only one of them was ever wrong.
   */
  it('says the climate is averaged by the minute rather than claiming every reading', async () => {
    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();

    const readme = (await archiveOf(asked.media.id)).get('README.txt')!.toString('utf8');

    expect(readme).toContain('a row a minute');
    expect(readme).toContain('the minute ending at the instant in measuredAt');
    expect(readme).not.toContain('every reading each device ever sent');

    // The worse half of the averaging: a relay arrives as the share of the
    // minute it was on, which is a figure the device never sent.
    expect(readme).toContain('out_dehumidifier of 0.67');
  });

  it('writes the climate in the order it was measured across a change of the device, in the digits the app writes', async () => {
    const { climateRows } = await import('@modules/v1/grow/export-csv');
    const series = (deviceId: string, at: string[], temperature: number, vpd: number, heater: number, light: number): DeviceSeries => ({
      deviceId,
      startsAt: at[0],
      endsAt: at[at.length - 1],
      stepSeconds: 60,
      metrics: [
        { metric: 'temperature', points: at.map(measuredAt => ({ measuredAt, value: temperature })) },
        { metric: 'co2', points: at.map(measuredAt => ({ measuredAt, value: null })) },
        { metric: 'vpd', points: at.map(measuredAt => ({ measuredAt, value: vpd })) },
      ],
      outputs: [
        { output: 'heater', points: at.map(measuredAt => ({ measuredAt, value: heater })) },
        { output: 'light', points: at.map(measuredAt => ({ measuredAt, value: light })) },
      ],
    });
    // The device standing there now is read first; the one it replaced measured before it, to an instant with milliseconds.
    const rows = climateRows(
      [
        series('device-new', ['2026-11-12T22:10:00Z', '2026-11-12T22:11:00Z'], 28.04, 0.2, 0.5449999999999999, 59.6),
        series('device-old', ['2026-11-12T22:09:00Z', '2026-11-12T22:09:16.502Z'], 18.240000000000002, 0.9349, 0.31999999999999995, 0),
      ],
      ['temperature', 'co2', 'vpd'],
      ['heater', 'light'],
    );

    expect(rows).toEqual([
      ['2026-11-12T22:09:00Z', 'device-old', 18.2, null, 0.93, 0.32, 0],
      ['2026-11-12T22:09:16.502Z', 'device-old', 18.2, null, 0.93, 0.32, 0],
      ['2026-11-12T22:10:00Z', 'device-new', 28, null, 0.2, 0.54, 60],
      ['2026-11-12T22:11:00Z', 'device-new', 28, null, 0.2, 0.54, 60],
    ]);
  });

  it('holds nothing of anybody else´s, however much of it sits in the same database', async () => {
    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    const everything = [...files.entries()].map(([name, body]) => `${name}\n${body.toString('utf8')}`).join('\n');

    // A stranger's grow, their tent and their camera are each one query away
    // from this account's own, and the boundary is ownership rather than
    // reach.
    expect([...files.keys()].filter(name => name.startsWith('grows/'))).toEqual(expect.not.arrayContaining([expect.stringContaining('their-run')]));
    expect(everything).not.toContain('grow-theirs');
    expect(everything).not.toContain('Their tent');
    expect(everything).not.toContain('camera-theirs');
    expect(everything).not.toContain('Their cam');
  });

  it('holds no line and no picture of a device from before it was this account´s', async () => {
    const claimedAt = new Date('2026-06-09T12:00:00.000Z');
    await db.devices.updateOne({ id: CONTROLLER }, { $set: { 'state.claimedAt': claimedAt, 'state.readsFrom': claimedAt } });
    const theirs = await media.storeBytes({ kind: 'photo', mime: 'image/jpeg', uploadedBy: STRANGER, capturedAt: ORIGIN }, Buffer.from('theirs'));
    const line = { kind: 'system', source: 'device', deviceId: CONTROLLER, values: { kind: 'system' } } as const;
    await db.entries.create([
      { ...line, id: 'entry-theirs', occurredAt: new Date('2026-06-09T11:59:00.000Z'), mediaIds: [theirs.id] },
      { ...line, id: 'entry-since', occurredAt: new Date('2026-06-09T12:01:00.000Z') },
    ]);

    const asked = await exports.ask(OWNER, 'account', null, NOW);
    await exports.drain();
    const files = await archiveOf(asked.media.id);
    const diary = files.get('diary.csv')!.toString('utf8');

    expect(diary).toContain('entry-since');
    expect(diary).not.toContain('entry-theirs');
    expect([...files.keys()].filter(name => name.includes(theirs.id))).toEqual([]);
  });

  it('is not widened by a membership: what this account may manage is not what it owns', async () => {
    // The member may read, log in and manage the owner's tent and everything
    // standing in it, and owns none of it.
    const asked = await exports.ask(MEMBER, 'account', null, NOW);
    await exports.drain();

    const files = await archiveOf(asked.media.id);
    const everything = [...files.entries()].map(([name, body]) => `${name}\n${body.toString('utf8')}`).join('\n');

    expect(files.get('account.json')!.toString('utf8')).toContain('member@test.invalid');
    expect([...files.keys()].filter(name => name.startsWith('grows/'))).toEqual([]);
    expect(everything).not.toContain('Tent 1');
    expect(everything).not.toContain('Tent cam');
    expect(everything).not.toContain('Spring plan');
    // Not even the line the member wrote themselves in somebody else's tent:
    // it is on the owner's timeline, and the owner is who exports it.
    expect(everything).not.toContain('entry-in-the-tent');
  });
});

describe('whose export it is', () => {
  it('is readable by the account that asked for it', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);

    await expect(access.access(session(OWNER), subjectRef('media', asked.media.id), 'view')).resolves.toMatchObject({ grantee: 'owner' });
  });

  it('tells a member, a stranger, a link holder and a demo session nothing, not even that it exists', async () => {
    const asked = await exports.ask(OWNER, 'grow', GROW, NOW);
    const subject = subjectRef('media', asked.media.id);

    // The member may manage the grow and the link reaches every picture of it;
    // an export is neither the grow's nor a picture of it.
    await expect(access.access(session(MEMBER), subject, 'view')).resolves.toBeNull();
    await expect(access.access(session(STRANGER), subject, 'view')).resolves.toBeNull();
    await expect(access.access(visitor('a-week-of-it'), subject, 'view')).resolves.toBeNull();
    await expect(access.access(demo(OWNER), subject, 'view')).resolves.toBeNull();
  });

  it('is found only by the account that asked for it, so one job id says nothing about another', async () => {
    await exports.ask(OWNER, 'grow', GROW, NOW);

    const asStranger = await exports.ask(STRANGER, 'grow', GROW, NOW);
    expect(asStranger.queued).toBe(true);
    expect(await db.media.countDocuments({ kind: 'export' })).toBe(2);
  });
});
