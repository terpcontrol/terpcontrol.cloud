import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { TimelapseCreate } from '@fg2/shared-types/v1';
import { RENDER_FAILURE_TEXT } from '@fg2/shared-types/v1-schemas';
import { CameraStay, placeCameras, staysIn } from '@common/v1/camera-placements';
import { ImageStore } from '@database/image-store';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { CamerasService } from '@modules/v1/camera/cameras.service';
import { EntitlementService } from '@modules/v1/camera/entitlement.service';
import { MediaService } from '@modules/v1/camera/media.service';
import { partsOfWeeks, periodAround } from '@modules/v1/camera/film-periods';
import { SeriesReader } from '@modules/v1/camera/series-reader';
import { StillDeletionService } from '@modules/v1/camera/still-deletion.service';
import { TimelapseContextService } from '@modules/v1/camera/timelapse-context.service';
import { TimelapseService } from '@modules/v1/camera/timelapse.service';
import { standingIn } from './support/placed';
import { useV1TestDatabase } from './support/v1-database';

/**
 * A film from the moment it is asked for until it plays, over a database with
 * its indexes: one cut off by a restart, one that failed, one a later one takes
 * the place of, and whose film a grow's is. Only ffmpeg is stood in for.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TENT = 'a-tent';

const PREMIUM = {
  enforced: false,
  freeStillWidth: 0,
  freeRetention: false,
  freeStillDays: 0,
  freeTimelapseDays: 0,
  extendUrl: '',
  priceLabel: '',
};

const WEEK_FILM = { window: 'week' as const, frameIntervalMs: 14 * MINUTE, refreshMs: 4 * HOUR };
const DAY_FILM = { window: 'day' as const, frameIntervalMs: 2 * MINUTE, refreshMs: HOUR };

interface Builder {
  request: TimelapseService['request'];
  remake: TimelapseService['remake'];
  drainTheQueue(): Promise<void>;
  sweep(camera: CameraDocument): Promise<void>;
  framesFor(...asked: unknown[]): Promise<{ all: unknown[]; frames: unknown[] }>;
  context: TimelapseContextService;
  buildRolling(camera: CameraDocument, rolling: typeof DAY_FILM | typeof WEEK_FILM, zone: string | null): Promise<void>;
  filmPartsOfWeeks(camera: CameraDocument): Promise<void>;
  filmPhases(camera: CameraDocument, pastOnesUntil?: number): Promise<void>;
  pass(): Promise<void>;
  writeFilm(directory: string, film: string): Promise<void>;
  renderQueued(): void;
}

const db = useV1TestDatabase();
let media: MediaService;
let builder: Builder;
let camera: CameraDocument;
let picture: Buffer;
/** How often a film was encoded. */
let encoded: number;
let premium: typeof PREMIUM;
let series: SeriesReader | null;

const camerasOn = (): CamerasService =>
  new CamerasService(db.cameras, db.devices, db.memberships, new EntitlementService(premium), db.users, db.alerts);

/** A server just started: it knows of nothing the one before it was at. */
const start = (): Builder => {
  const cameras = camerasOn();
  const context = new TimelapseContextService(db.grows, db.entries, db.devices, db.spaces, db.memberships, series);
  const started = new TimelapseService(cameras, media, new EntitlementService(premium), context) as unknown as Builder;
  started.renderQueued = () => undefined;
  started.writeFilm = async (_directory, path) => writeFile(path, `film ${++encoded}`);
  return started;
};

const failing = async (): Promise<void> => {
  encoded++;
  throw new Error('no space left on the disk');
};

/** Pictures every `every` from one instant to before another. */
const pictures = async (from: number, to: number, every: number): Promise<void> => {
  const times = Array.from({ length: Math.max(0, Math.ceil((to - from) / every)) }, (_, index) => from + index * every);
  // Side by side, some at a time: a film of a month is of thousands of them.
  while (times.length > 0) {
    await Promise.all(
      times.splice(0, 50).map(at => media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId: 'a-camera', capturedAt: new Date(at) }, picture)),
    );
  }
};

const ask = (body: TimelapseCreate) => builder.request(camera, body, async () => null);
const make = async (body: TimelapseCreate): Promise<MediaDocument> => {
  const { film } = await ask(body);
  await builder.drainTheQueue();
  return (await media.byId(film.id))!;
};
const iso = (at: number): string => new Date(at).toISOString();
const films = () => db.media.find({ kind: 'timelapse' }).sort({ createdAt: 1 }).lean<MediaDocument[]>();
const statuses = async () => (await films()).map(film => film.render?.status ?? 'builder');
const midnight = (daysAgo: number): number => new Date(Date.now() - daysAgo * DAY).setUTCHours(0, 0, 0, 0);

beforeAll(async () => {
  picture = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#3a5' } })
    .jpeg()
    .toBuffer();
});

beforeEach(async () => {
  await db.reset();
  await db.media.createIndexes();
  // A grow's stay is told by who may see its place, so the places have to be there.
  await db.spaces.create([TENT, 'another-tent', 'a-third'].map(id => ({ id, ownerId: 'an-owner', kind: 'tent' as const, name: id })));
  encoded = 0;
  premium = PREMIUM;
  series = null;
  media = new MediaService(db.media, db.grows, new ImageStore(db.connection), db.entries);
  await db.cameras.create([
    { id: 'a-camera', ownerId: 'an-owner', kind: 'rtsp', ...standingIn(TENT), name: 'Cam', entitlement: { validUntil: null, grant: null } },
  ]);
  camera = (await db.cameras.findOne({ id: 'a-camera' }).lean<CameraDocument>())!;
  builder = start();
});

describe('a film cut off by a restart', () => {
  it('is made after the start, over what the first try may have left of it', async () => {
    const from = midnight(1);
    await pictures(from + 6 * HOUR, from + 8 * HOUR, 5 * MINUTE);
    const { film } = await ask({ window: 'day', startsAt: iso(from + HOUR) });
    // The server ended with the film's bytes stored and its row not told.
    await media.setRender(film.id, { ...film.render!, status: 'rendering', startedAt: new Date() });
    await new ImageStore(db.connection).upload(film.id, Buffer.from('half a film'));

    builder = start();
    await builder.drainTheQueue();

    expect(await films()).toEqual([expect.objectContaining({ id: film.id, bytes: 6, render: expect.objectContaining({ status: 'ready' }) })]);
    expect((await media.download(film.id)).toString()).toBe('film 1');
  });

  it('is queued again at the start only, never from under the render that is making it', async () => {
    const from = midnight(1);
    await pictures(from + 6 * HOUR, from + 8 * HOUR, 5 * MINUTE);
    await builder.drainTheQueue();
    const { film } = await ask({ window: 'day', startsAt: iso(from + HOUR) });
    await media.setRender(film.id, { ...film.render!, status: 'rendering', startedAt: new Date() });

    await builder.drainTheQueue();

    expect(await statuses()).toEqual(['rendering']);
  });
});

describe('a film every try at which ends with the server', () => {
  it('is given up after the third, says so, is left alone by the builder and is made by a tap', async () => {
    const from = midnight(1);
    await pictures(from + 6 * HOUR, from + 8 * HOUR, 5 * MINUTE);
    await pictures(midnight(0), midnight(0) + 1, 1);
    const day: TimelapseCreate = { window: 'day', startsAt: iso(from + HOUR) };
    await ask(day);

    let begun = 0;
    for (let starts = 0; starts < 5; starts++) {
      builder = start();
      await new Promise<void>(resolve => {
        builder.writeFilm = () => {
          begun++;
          resolve();
          return new Promise(() => undefined);
        };
        void builder.drainTheQueue().then(resolve);
      });
    }
    expect(begun).toBe(3);
    expect((await films()).map(film => [film.render?.status, film.render?.error])).toEqual([['failed', RENDER_FAILURE_TEXT.gaveUp]]);

    builder = start();
    await builder.buildRolling(camera, DAY_FILM, null);
    expect(encoded).toBe(0);
    expect((await make(day)).render?.status).toBe('ready');
  });
});

describe('a film that failed', () => {
  const yesterday = async (): Promise<TimelapseCreate> => {
    const from = midnight(1);
    await pictures(from + 6 * HOUR, from + 8 * HOUR, 5 * MINUTE);
    return { window: 'day', startsAt: iso(from + HOUR) };
  };

  it('is made by the next tap of the same button', async () => {
    const day = await yesterday();
    const works = builder.writeFilm;
    builder.writeFilm = failing;
    expect((await make(day)).render?.status).toBe('failed');

    builder.writeFilm = works;
    const again = await ask(day);
    await builder.drainTheQueue();

    expect(again.queued).toBe(true);
    expect(await statuses()).toEqual(['ready']);
  });

  it('is made by the builder, which tries one that fails for it too once a day and not on every pass', async () => {
    const day = await yesterday();
    await pictures(midnight(0), midnight(0) + 1, 1);
    const works = builder.writeFilm;
    builder.writeFilm = failing;
    await make(day);
    encoded = 0;

    await builder.buildRolling(camera, DAY_FILM, null);
    await builder.buildRolling(camera, DAY_FILM, null);
    expect(encoded).toBe(1);
    expect(await statuses()).toEqual(['failed']);

    builder = start();
    builder.writeFilm = works;
    await builder.buildRolling(camera, DAY_FILM, null);
    expect(await statuses()).toEqual(['builder']);
  });
});

describe('a finished day', () => {
  it('is encoded once, though pictures follow its last frame closer than two frames lie apart', async () => {
    const end = midnight(0);
    await pictures(end - HOUR, end + 1, 30_000);

    for (let pass = 0; pass < 3; pass++) await builder.buildRolling(camera, DAY_FILM, null);

    expect(encoded).toBe(1);
  });
});

describe('a phase filmed again', () => {
  const now = Date.now();
  const phase = (endsAt: number): TimelapseCreate => ({ window: 'phase', startsAt: iso(now - 20 * DAY), endsAt: iso(endsAt) });

  it('is filmed to where it has come since, and answered as it is while no picture is missing in it', async () => {
    await pictures(now - 20 * DAY, now, 6 * HOUR);
    const early = await make(phase(now - 10 * DAY));

    const later = await ask(phase(now));
    expect(later.queued).toBe(true);
    // The film of ten days plays until the new one is made.
    expect((await films()).map(film => [film.id, film.render?.status])).toEqual([
      [early.id, 'ready'],
      [later.film.id, 'queued'],
    ]);
    expect((await ask(phase(now + 1))).film.id).toBe(later.film.id);

    await builder.drainTheQueue();
    expect(await films()).toEqual([expect.objectContaining({ id: later.film.id, endsAt: new Date(now), replaces: null })]);
    expect((await ask(phase(now + MINUTE))).queued).toBe(false);
  });
});

describe('a phase filmed on once retention has taken its beginning', () => {
  const now = Date.now();
  const phase = (over: Partial<TimelapseCreate> = {}): TimelapseCreate => ({
    window: 'phase',
    startsAt: iso(now - 20 * DAY),
    endsAt: iso(now),
    ...over,
  });
  const swept = async (): Promise<void> => {
    premium = { ...PREMIUM, enforced: true, freeRetention: true, freeStillDays: 7 };
    builder = start();
    await builder.sweep(camera);
  };

  it('keeps the film that has it, also once the switch is off again, and refuses another version of it', async () => {
    await pictures(now - 20 * DAY, now - 8 * DAY, 6 * HOUR);
    const whole = await make(phase({ endsAt: iso(now - 8 * DAY) }));
    await pictures(now - 8 * DAY, now, 6 * HOUR);
    await swept();

    for (const switchedOn of [true, false]) {
      if (!switchedOn) premium = PREMIUM;
      builder = start();
      expect(await ask(phase())).toMatchObject({ film: { id: whole.id }, queued: false });
      await expect(ask(phase({ framesPerSecond: 24 }))).rejects.toMatchObject({ problem: { status: 422, code: 'pictures_gone' } });
    }
    expect(media.serialise((await films())[0]).picturesGone).toBe(true);
    // A range of one's own that begins later is another film.
    expect((await make(phase({ window: 'custom', startsAt: iso(now - 6 * DAY) }))).render?.status).toBe('ready');
    expect((await media.byId(whole.id))?.render?.status).toBe('ready');
  });

  it('keeps it also where the pictures went while the longer one waited', async () => {
    await pictures(now - 20 * DAY, now - 8 * DAY, 6 * HOUR);
    const whole = await make(phase({ endsAt: iso(now - 8 * DAY) }));
    await pictures(now - 8 * DAY, now, 6 * HOUR);
    const longer = await ask(phase());
    await swept();

    await builder.drainTheQueue();

    expect((await films()).map(film => [film.id, film.render?.status, film.render?.error])).toEqual([
      [whole.id, 'ready', null],
      [longer.film.id, 'failed', RENDER_FAILURE_TEXT.picturesGone],
    ]);
  });
});

describe('the sweep of a camera with more stills than one batch', () => {
  const now = Date.now();
  const rows = (count: number, cameraId: string, from: number) =>
    db.media.collection.insertMany(
      Array.from({ length: count }, (_, index) => ({
        id: `${cameraId}-${from + index}`,
        kind: 'still',
        mime: 'image/jpeg',
        bytes: 1,
        cameraId,
        createdAt: new Date(from),
        capturedAt: new Date(from + index * MINUTE),
      })) as never,
    );
  const film = (id: string, cameraId: string, secondCameraId: string | null) =>
    db.media.collection.insertOne({
      id,
      kind: 'timelapse',
      window: 'phase',
      cameraId,
      capturedAt: new Date(now - 20 * DAY),
      endsAt: new Date(now - 15 * DAY),
      render: { status: 'ready', secondCameraId },
    } as never);

  beforeEach(async () => {
    premium = { ...PREMIUM, enforced: true, freeRetention: true, freeStillDays: 7 };
    builder = start();
    await rows(1200, 'a-camera', now - 20 * DAY);
    await film('its-own', 'a-camera', null);
    await film('beside', 'another', 'a-camera');
    await film('not-its', 'a-third', null);
  });

  it('marks its films once, before the first still goes, so also where it stops half way', async () => {
    const lose = media.losePicturesBefore.bind(media);
    let marks = 0;
    media.losePicturesBefore = async (...asked) => {
      expect(await db.media.countDocuments({ kind: 'still' })).toBe(1200);
      marks++;
      return lose(...asked);
    };
    const remove = media.deleteMany.bind(media);
    let batches = 0;
    media.deleteMany = async ids => {
      if (++batches === 2) throw new Error('the server stopped');
      return remove(ids);
    };

    await expect(builder.sweep(camera)).rejects.toThrow('the server stopped');

    expect(await db.media.countDocuments({ kind: 'still' })).toBe(700);
    expect((await db.media.distinct('id', { picturesGone: true })).sort()).toEqual(['beside', 'its-own']);

    media.deleteMany = remove;
    marks = 0;
    media.losePicturesBefore = async (...asked) => {
      marks++;
      return lose(...asked);
    };
    await builder.sweep(camera);
    expect(await db.media.countDocuments({ kind: 'still' })).toBe(0);
    expect(marks).toBe(1);
  });

  it('finds them without a walk over the stills', async () => {
    const mongo = db.connection.db!;
    await mongo.command({ profile: 2 });
    await media.losePicturesBefore('a-camera', new Date(now - 7 * DAY));
    await mongo.command({ profile: 0 });

    const [read] = await mongo
      .collection('system.profile')
      .find({ op: 'update', ns: `${mongo.databaseName}.media` })
      .toArray();
    await mongo.dropCollection('system.profile');
    expect(read).toMatchObject({ nModified: 2 });
    expect(read.docsExamined).toBeLessThan(10);
  });
});

describe('a film whose place is not taken yet', () => {
  const now = Date.now();
  const phase = (over: Partial<TimelapseCreate> = {}): TimelapseCreate => ({
    window: 'phase',
    startsAt: iso(now - 20 * DAY),
    endsAt: iso(now),
    ...over,
  });

  beforeEach(() => pictures(now - 20 * DAY, now, 6 * HOUR));

  it('is what a version asked for at that moment replaces, and that version is made', async () => {
    await make(phase({ endsAt: iso(now - 10 * DAY) }));
    const { film: longer } = await ask(phase());
    const takePlace = media.takePlace.bind(media);
    let slower: MediaDocument | null = null;
    media.takePlace = async film => {
      slower ??= (await ask(phase({ framesPerSecond: 24 }))).film;
      return takePlace(film);
    };

    await builder.drainTheQueue();
    expect((await films()).map(film => [film.id, film.render?.status])).toEqual([
      [longer.id, 'ready'],
      [slower!.id, 'queued'],
    ]);
    await builder.drainTheQueue();
    expect((await films()).map(film => film.id)).toEqual([slower!.id]);
  });

  it('plays after a stop in between, and takes it at the next start', async () => {
    const early = await make(phase({ endsAt: iso(now - 10 * DAY) }));
    const { film: longer } = await ask(phase());
    const takePlace = media.takePlace;
    media.takePlace = async () => Promise.reject(new Error('the server stopped'));
    await builder.drainTheQueue();
    expect((await films()).map(film => [film.id, film.render?.status])).toEqual([
      [early.id, 'ready'],
      [longer.id, 'ready'],
    ]);

    media.takePlace = takePlace;
    builder = start();
    await builder.drainTheQueue();
    expect(await films()).toEqual([expect.objectContaining({ id: longer.id, replaces: null })]);
  });
});

describe('films that begin at the same instant', () => {
  const from = midnight(20);
  const starting = (body: Partial<TimelapseCreate>): TimelapseCreate => ({ window: 'custom', startsAt: iso(from), ...body });

  it('stand beside each other where they end at different ones, and one of the same span replaces the other', async () => {
    await pictures(from, from + 7 * DAY, 2 * HOUR);
    const two = await make(starting({ endsAt: iso(from + 2 * DAY) }));
    const five = await make(starting({ endsAt: iso(from + 5 * DAY) }));
    expect((await films()).map(film => film.id)).toEqual([two.id, five.id]);
    expect((await ask(starting({ endsAt: iso(from + 2 * DAY) }))).film.id).toBe(two.id);

    const slower = await make(starting({ endsAt: iso(from + 2 * DAY), framesPerSecond: 24 }));
    expect((await films()).map(film => film.id)).toEqual([five.id, slower.id]);
  });
});

describe('the film of a whole grow', () => {
  const now = Date.now();
  const grow = (id: string, from: number, to: number | null) => ({
    id,
    ownerId: 'an-owner',
    name: id,
    type: 'photoperiod' as const,
    slug: id,
    startedAt: new Date(from),
    endedAt: to === null ? null : new Date(to),
    phases: [],
    placements: [{ id: `${id}-place`, spaceId: TENT, plantIds: null, startedAt: new Date(from), endedAt: to === null ? null : new Date(to) }],
  });
  const filmOf = (id: string) => db.grows.findOne({ id }).then(found => found?.filmMediaId ?? null);
  const whole = (over: Partial<TimelapseCreate> = {}): TimelapseCreate => ({
    window: 'grow',
    startsAt: iso(now - 30 * DAY),
    endsAt: iso(now - 5 * DAY),
    ...over,
  });

  beforeEach(() => pictures(now - 30 * DAY, now, 12 * HOUR));

  it('is that grow´s, also where a younger one shared the place, and nobody´s where no grow begins with it', async () => {
    await db.grows.create([grow('older', now - 30 * DAY, now - 5 * DAY), grow('younger', now - 20 * DAY, null)]);

    const film = await make(whole());
    expect([await filmOf('older'), await filmOf('younger')]).toEqual([film.id, null]);

    await make(whole({ startsAt: iso(now - 25 * DAY) }));
    expect([await filmOf('older'), await filmOf('younger')]).toEqual([film.id, null]);
  });

  it('stays the grow´s until a new version is made, and also where that fails', async () => {
    await db.grows.create([grow('older', now - 30 * DAY, now - 5 * DAY)]);
    const first = await make(whole());

    const works = builder.writeFilm;
    builder.writeFilm = failing;
    const failed = await make(whole({ framesPerSecond: 24 }));
    expect(failed.render?.status).toBe('failed');
    expect(await filmOf('older')).toBe(first.id);
    expect((await media.download(first.id)).toString()).toBe('film 1');

    builder.writeFilm = works;
    const second = await make(whole({ framesPerSecond: 24 }));
    expect((await films()).map(film => film.id)).toEqual([second.id]);
    expect(await filmOf('older')).toBe(second.id);
  });

  it('stays with the grow where the new one does not become it, and goes once that one does', async () => {
    await db.grows.create([grow('older', now - 30 * DAY, now - 5 * DAY)]);
    const first = await make(whole());

    const attach = builder.context.attachGrowFilm;
    builder.context.attachGrowFilm = async () => undefined;
    const second = await make(whole({ framesPerSecond: 24 }));
    expect((await films()).map(film => [film.id, film.render?.status])).toEqual([
      [first.id, 'ready'],
      [second.id, 'ready'],
    ]);
    expect(await filmOf('older')).toBe(first.id);
    builder.context.attachGrowFilm = attach;

    builder = start();
    await builder.drainTheQueue();
    expect((await films()).map(film => film.id)).toEqual([second.id]);
    expect(await filmOf('older')).toBe(second.id);
  });

  it('is named by no grow once it is deleted', async () => {
    await db.grows.create([grow('older', now - 30 * DAY, now - 5 * DAY)]);
    const film = await make(whole());

    await media.delete(film.id);

    expect(await filmOf('older')).toBeNull();
  });

  it('is one film again after stills of both versions were deleted while the new one waited', async () => {
    await db.grows.create([grow('older', now - 30 * DAY, now - 5 * DAY)]);
    const first = await make(whole());
    const waiting = await ask(whole({ framesPerSecond: 24 }));

    await builder.remake(first);
    await builder.drainTheQueue();

    expect((await films()).map(film => film.id)).toEqual([waiting.film.id]);
    expect(await filmOf('older')).toBe(waiting.film.id);
  });
});

describe('a film of a tent whose controller left it at night', () => {
  it('keeps the pictures taken after that, and leaves out those of the nights before', async () => {
    const now = Date.now();
    const left = now - 10 * DAY;
    await db.devices.collection.insertOne({
      id: 'the-controller',
      type: 'controller',
      ownerId: 'an-owner',
      createdAt: new Date(now - 90 * DAY),
      spaceId: 'elsewhere',
      configuration: { workmode: 'small', day: { temperature: 26, humidity: 60 }, night: { temperature: 20, humidity: 55 } },
      placements: [
        { spaceId: TENT, startedAt: new Date(now - 90 * DAY), endedAt: new Date(left) },
        { spaceId: 'elsewhere', startedAt: new Date(left), endedAt: null },
      ],
    } as never);
    // Twelve hours of night, the last of them just before it left.
    const dark = (at: number): boolean => Math.floor((left - at) / (12 * HOUR)) % 2 === 0;
    series = {
      series: async (_deviceId: string, { startsAt, endsAt }: { startsAt: Date; endsAt: Date }) => {
        const points = [];
        for (let at = startsAt.getTime() + HOUR; at < endsAt.getTime(); at += 2 * HOUR)
          points.push({ measuredAt: iso(at), value: dark(at) ? 0 : 80 });
        return { metrics: [], outputs: [{ output: 'light', points }] };
      },
    } as unknown as SeriesReader;
    builder = start();
    await pictures(now - 20 * DAY, now, 2 * HOUR);
    const framesFor = builder.framesFor.bind(builder);
    let taken: Date[] = [];
    builder.framesFor = async (...asked) => {
      const answer = await framesFor(...asked);
      taken = (answer.frames as { capturedAt: Date }[]).map(frame => frame.capturedAt);
      return answer;
    };

    await make({ window: 'phase', startsAt: iso(now - 20 * DAY), endsAt: iso(now) });

    // Of twelve pictures a day all but the two within reach of the last night's readings, and half of those before.
    expect(taken.filter(at => at.getTime() >= left).length).toBeGreaterThanOrEqual(117);
    const before = taken.filter(at => at.getTime() < left).length;
    expect(before).toBeGreaterThan(50);
    expect(before).toBeLessThan(70);
  });
});

describe('the climate in a film of a camera that hangs off no device', () => {
  const span = { startsAt: new Date('2026-08-01T00:00:00.000Z'), endsAt: new Date('2026-08-03T00:00:00.000Z') };
  const wants = { dayCounter: false, climate: true, captions: false, light: true };
  const TARGETS = { workmode: 'small', day: { temperature: 26, humidity: 60 }, night: { temperature: 20, humidity: 55 } };

  const readFrom = async (hangingOff: string | null = null): Promise<unknown[]> => {
    const asked: unknown[] = [];
    const series = {
      series: async (deviceId: string, { startsAt, endsAt }: { startsAt: Date; endsAt: Date }) => {
        asked.push({ deviceId, startsAt, endsAt });
        return { metrics: [], outputs: [] };
      },
    } as unknown as SeriesReader;
    await new TimelapseContextService(db.grows, db.entries, db.devices, db.spaces, db.memberships, series).contextFor(
      { deviceId: hangingOff },
      [{ spaceId: TENT, ...span }],
      span,
      wants,
    );
    return asked;
  };

  it('is the one of the device that steers the place, from when it stood there, and not of the first one claimed', async () => {
    const came = new Date('2026-08-02T00:00:00.000Z');
    const device = (id: string, type: string, month: number, more: object) => ({
      id,
      type,
      ownerId: 'an-owner',
      createdAt: new Date(Date.UTC(2026, month, 1)),
      ...more,
    });
    await db.devices.collection.insertMany([
      device('a-lamp', 'light', 0, { ...standingIn(TENT), configuration: { limit: 80 } }),
      device('the-controller', 'controller', 1, {
        configuration: TARGETS,
        spaceId: TENT,
        placements: [
          { spaceId: 'elsewhere', startedAt: new Date(0), endedAt: came },
          { spaceId: TENT, startedAt: came, endedAt: null },
        ],
      }),
    ] as never);

    expect(await readFrom()).toEqual([{ deviceId: 'the-controller', startsAt: came, endsAt: span.endsAt }]);

    await db.devices.deleteOne({ id: 'the-controller' });
    expect(await readFrom()).toEqual([{ deviceId: 'a-lamp', ...span }]);
  });

  it('is not the one of the device the camera hangs off where that one did not stand in the place then', async () => {
    const device = (id: string, spaceId: string) => ({ id, type: 'controller', ownerId: 'an-owner', createdAt: new Date(0), ...standingIn(spaceId) });
    await db.devices.collection.insertMany([device('stayed', TENT), device('its-own-now', 'elsewhere')] as never);

    expect(await readFrom('its-own-now')).toEqual([{ deviceId: 'stayed', ...span }]);

    await db.devices.deleteOne({ id: 'stayed' });
    expect(await readFrom('its-own-now')).toEqual([]);
  });
});

describe('the films of a camera that moved', () => {
  const OTHER = 'another-tent';
  const told = async () => (await films()).map(film => [film.window, film.capturedAt.getTime(), film.endsAt?.getTime(), film.filmedIn]);
  const moveTo = async (spaceId: string, when: number): Promise<void> => {
    await placeCameras(db.cameras, { id: 'a-camera' }, spaceId, new Date(when));
    camera = (await db.cameras.findOne({ id: 'a-camera' }).lean<CameraDocument>())!;
  };

  it('are one a place for the day it moved in, each from when the camera came there', async () => {
    const day = midnight(1);
    await pictures(day + 6 * HOUR, day + 18 * HOUR, 10 * MINUTE);
    await pictures(midnight(0), midnight(0) + 1, 1);
    await moveTo(OTHER, day + 12 * HOUR);

    await builder.buildRolling(camera, DAY_FILM, null);
    await builder.buildRolling(camera, DAY_FILM, null);

    expect((await told()).sort()).toEqual([
      ['day', day, day + 12 * HOUR - 10 * MINUTE, [TENT]],
      ['day', day + 12 * HOUR, day + 18 * HOUR - 10 * MINUTE, [OTHER]],
    ]);
    expect(encoded).toBe(2);

    // The day asked for by its button is the place's the picture on the screen was taken in, and both are there.
    for (const [at, place] of [
      [day + HOUR, TENT],
      [day + 13 * HOUR, OTHER],
    ] as const) {
      const { film, queued } = await ask({ window: 'day', startsAt: iso(at) });
      expect([film.filmedIn, queued]).toEqual([[place], false]);
    }
  });

  it('are made again in the first place too, though the camera was only just in the second when the day ended', async () => {
    const day = midnight(1);
    await pictures(day + 6 * HOUR, day + 17 * HOUR, 10 * MINUTE);
    await moveTo(OTHER, day + 23 * HOUR);
    const works = builder.writeFilm;
    builder.writeFilm = failing;
    const failed = await make({ window: 'day', startsAt: iso(day + 7 * HOUR) });
    expect([failed.filmedIn, failed.render?.status]).toEqual([[TENT], 'failed']);

    builder.writeFilm = works;
    const again = await make({ window: 'day', startsAt: iso(failed.capturedAt.getTime()) });
    expect([again.filmedIn, again.render?.status]).toEqual([[TENT], 'ready']);
    expect(await films()).toHaveLength(1);
  });

  it('name only the places a picture was taken in: not where the camera stood for a while without one', async () => {
    const now = midnight(0);
    await pictures(now - 10 * DAY, now - 5 * DAY, 4 * HOUR);
    await pictures(now - 4 * DAY, now, 4 * HOUR);
    await placeCameras(db.cameras, { id: 'a-camera' }, null, new Date(now - 5 * DAY));
    await moveTo(TENT, now - 4 * DAY);
    const span: TimelapseCreate = { window: 'custom', startsAt: iso(now - 10 * DAY), endsAt: iso(now) };

    expect((await make(span)).filmedIn).toEqual([TENT]);

    await pictures(now - 5 * DAY + HOUR, now - 5 * DAY + 2 * HOUR, HOUR);
    await db.media.deleteMany({ kind: 'timelapse' });
    expect((await make(span)).filmedIn).toEqual([TENT, null]);
  });

  it('take the place of a film from before they were cut where the camera moved', async () => {
    const day = midnight(0);
    await pictures(day, day + 2 * MINUTE, 2000);
    await moveTo(OTHER, day + MINUTE);
    await media.queue({
      kind: 'timelapse',
      mime: 'video/mp4',
      cameraId: 'a-camera',
      capturedAt: new Date(day),
      window: 'day',
      filmedIn: [TENT, OTHER],
    });

    await builder.buildRolling(camera, { ...DAY_FILM, frameIntervalMs: 0 }, null);

    expect((await told()).map(([, , , filmedIn]) => filmedIn)).toEqual([[TENT], [OTHER]]);
  });

  it('show their owner a span of both places, and a guest of one only the part taken there', async () => {
    const now = midnight(0);
    await pictures(now - 10 * DAY, now, 4 * HOUR);
    await moveTo(OTHER, now - 5 * DAY);
    const span: TimelapseCreate = { window: 'custom', startsAt: iso(now - 10 * DAY), endsAt: iso(now) };
    const withStays = (seen: CameraStay[]) => builder.request(camera, span, async () => null, seen);

    expect((await make(span)).filmedIn).toEqual([TENT, OTHER]);

    // The guest may not see that film, so nor put one in its place; a span nobody filmed is filmed where the guest may look.
    await expect(withStays(staysIn(camera, [OTHER]))).rejects.toThrow(/places you do not see/);
    await db.media.deleteMany({ kind: 'timelapse' });
    const { film, queued } = await withStays(staysIn(camera, [OTHER]));
    await builder.drainTheQueue();
    expect([film.filmedIn, queued]).toEqual([[OTHER], true]);
    expect((await media.byId(film.id))?.lengthSeconds).toBe(Math.round((5 * 6) / 25));

    await db.media.deleteMany({ kind: 'timelapse' });
    await expect(withStays([])).rejects.toThrow(/too few for a film/);
  });

  it('of a whole grow follow the grow and leave out where the camera hung without it', async () => {
    const now = midnight(0);
    const start = now - 20 * DAY;
    await pictures(start, now, 4 * HOUR);
    await moveTo(OTHER, now - 12 * DAY);
    await moveTo('a-third', now - 4 * DAY);
    await db.grows.create({
      id: 'the-grow',
      ownerId: 'an-owner',
      name: 'The grow',
      type: 'photoperiod',
      slug: 'the-grow',
      startedAt: new Date(start),
      placements: [
        { id: 'p1', spaceId: OTHER, plantIds: null, startedAt: new Date(start), endedAt: new Date(now - 4 * DAY) },
        { id: 'p2', spaceId: 'a-third', plantIds: null, startedAt: new Date(now - 4 * DAY), endedAt: null },
      ],
    });

    const film = await make({ window: 'grow', startsAt: iso(start), endsAt: iso(now) });

    expect(film.filmedIn).toEqual([OTHER, 'a-third']);
    expect(film.lengthSeconds).toBe(Math.round((12 * 6) / 25));
    expect((await db.grows.findOne({ id: 'the-grow' }).lean())?.filmMediaId).toBe(film.id);
  });

  it('are made again of the place they show, and only where a still deleted was taken there', async () => {
    const now = midnight(0);
    await pictures(now - 10 * DAY, now, 4 * HOUR);
    await moveTo(OTHER, now - 5 * DAY);
    const span: TimelapseCreate = { window: 'custom', startsAt: iso(now - 10 * DAY), endsAt: iso(now) };
    const { film } = await builder.request(camera, span, async () => null, staysIn(camera, [TENT]));
    await builder.drainTheQueue();
    const deletion = new StillDeletionService(media, builder as unknown as TimelapseService, camerasOn());
    const on = (daysAgo: number) => ({ startsAt: iso(now - daysAgo * DAY), endsAt: iso(now - daysAgo * DAY + 9 * HOUR) });

    expect((await deletion.preview(camera, on(2))).films).toEqual([]);
    expect((await deletion.preview(camera, on(8))).films).toEqual([expect.objectContaining({ id: film.id, remade: true })]);
    // Of a span reaching over both, somebody who manages one of them deletes only what was taken there.
    expect((await deletion.preview(camera, { startsAt: iso(now - 10 * DAY), endsAt: iso(now) }, staysIn(camera, [OTHER]))).stills).toBe(5 * 6);

    await deletion.delete(camera, on(8));
    await builder.drainTheQueue();
    expect((await films()).map(one => [one.filmedIn, one.lengthSeconds])).toEqual([[[TENT], Math.round((5 * 6 - 3) / 25)]]);
  });
});

describe('the film of the part of a week a grow stood there for', () => {
  // The last whole week, and the one before it.
  const thisWeek = periodAround('week', new Date(), null).startsAt.getTime();
  const lastWeek = thisWeek - 7 * DAY;
  const weekBefore = lastWeek - 7 * DAY;
  const last = 3 * HOUR;
  const startAgain = start;

  type Stay = [spaceId: string, from: number, to: number | null];
  const stood = async (stays: Stay[], endedAt: number | null, id = 'a-grow'): Promise<void> => {
    await db.grows.create({
      id,
      ownerId: 'an-owner',
      name: id,
      type: 'photoperiod',
      slug: id,
      startedAt: new Date(stays[0][1]),
      endedAt: endedAt === null ? null : new Date(endedAt),
      placements: stays.map(([spaceId, from, to], index) => ({
        id: `${id}-stay-${index}`,
        spaceId,
        startedAt: new Date(from),
        endedAt: to === null ? null : new Date(to),
        plantIds: null,
      })),
      phases: [],
    });
  };
  const began = (at: number, id = 'a-grow', spaceId = TENT): Promise<void> => stood([[spaceId, at, null]], null, id);
  const spans = async (): Promise<[number, number][]> =>
    (await films())
      .filter(film => film.window === 'week' && film.capturedAt.getTime() < thisWeek)
      .map((film): [number, number] => [film.capturedAt.getTime(), film.endsAt!.getTime()])
      .sort(([one, end], [other, otherEnd]) => one - other || end - otherEnd);
  const week = (from: number) => pictures(from, from + 7 * DAY, last);
  const pass = async () => {
    await builder.buildRolling(camera, WEEK_FILM, null);
    await builder.filmPartsOfWeeks(camera);
  };

  // The builder walks back from the open week, whose film is none of these.
  beforeEach(() => pictures(thisWeek, thisWeek + 1, 1));

  it('has one from the grow´s start beside the week´s own, each made once', async () => {
    const start = lastWeek + 2 * DAY + 3 * HOUR;
    await week(lastWeek);
    await began(start);
    await began(lastWeek + 4 * DAY, 'elsewhere', 'another-tent');

    await pass();
    const both = [
      [lastWeek, thisWeek - last],
      [start, thisWeek - last],
    ];
    expect(await spans()).toEqual(both);

    const made = encoded;
    builder = startAgain();
    await pass();
    expect(encoded).toBe(made);
    expect(await spans()).toEqual(both);
  });

  it('has it also where that week was filmed long before, and again where the start is moved', async () => {
    await week(weekBefore);
    await week(lastWeek);
    await pass();
    const weeks = await spans();
    expect(weeks).toHaveLength(2);

    await began(weekBefore + 3 * DAY);
    await pass();
    expect(await spans()).toEqual([weeks[0], [weekBefore + 3 * DAY, lastWeek - last], weeks[1]]);

    const moved = new Date(weekBefore + 4 * DAY);
    await db.grows.updateOne({ id: 'a-grow' }, { $set: { startedAt: moved, 'placements.0.startedAt': moved } });
    await pass();
    expect(await spans()).toEqual(expect.arrayContaining([...weeks, [moved.getTime(), lastWeek - last]]));
  });

  it('loses nothing where the grow´s cannot be made, and is not tried again on every pass', async () => {
    await week(lastWeek);
    await began(thisWeek - 9 * HOUR, 'at-the-end');
    await began(lastWeek + 3 * DAY, 'in-the-middle');
    await builder.buildRolling(camera, WEEK_FILM, null);
    const works = builder.writeFilm;
    let tries = 0;
    builder.writeFilm = () => {
      tries++;
      return failing();
    };

    await pass();
    await pass();

    expect(tries).toBe(1);
    expect(await spans()).toEqual([[lastWeek, thisWeek - last]]);
    // A day later, or after a restart.
    builder = startAgain();
    builder.writeFilm = works;
    await pass();
    expect(await spans()).toEqual([
      [lastWeek, thisWeek - last],
      [lastWeek + 3 * DAY, thisWeek - last],
    ]);
  });

  it('has none where no film runs across the start, or retention may have taken its pictures', async () => {
    await week(lastWeek);
    await began(lastWeek + 3 * DAY);
    await builder.filmPartsOfWeeks(camera);
    expect(await spans()).toEqual([]);

    await builder.buildRolling(camera, WEEK_FILM, null);
    premium = { ...PREMIUM, enforced: true, freeRetention: true, freeStillDays: 1 };
    builder = startAgain();
    await builder.filmPartsOfWeeks(camera);
    expect(await spans()).toEqual([[lastWeek, thisWeek - last]]);
  });

  it('does not stand in for the week´s own where that one is gone', async () => {
    await week(lastWeek);
    await began(lastWeek + 3 * DAY);
    await pass();
    const both = await spans();
    await media.delete((await films()).find(film => film.capturedAt.getTime() === lastWeek)!.id);

    await pass();

    expect(await spans()).toEqual(both);
  });

  it('is the week´s own where somebody asks for that week, though a grow´s part begins with it', async () => {
    await week(lastWeek);
    await stood([[TENT, weekBefore, null]], lastWeek + 3 * DAY);
    await pass();
    const own = (await films()).find(film => film.window === 'week' && film.capturedAt.getTime() === lastWeek && !film.spanEndsAt)!;

    const { film, queued } = await ask({ window: 'week', startsAt: iso(lastWeek + 5 * DAY) });
    expect([film.id, queued]).toEqual([own.id, false]);
    expect(await spans()).toHaveLength(2);
  });

  it('ends with the grow in the week it ended in, which keeps its last stay open', async () => {
    const end = lastWeek + 2 * DAY + HOUR;
    await week(weekBefore);
    await week(lastWeek);
    await stood([[TENT, weekBefore, null]], end);

    await pass();
    await pass();

    // None of the week before, which the grow stood there for all of.
    expect(await spans()).toEqual([
      [weekBefore, lastWeek - last],
      [lastWeek, lastWeek + 2 * DAY],
      [lastWeek, thisWeek - last],
    ]);
    expect((await media.page({ cameraId: 'a-camera', kind: 'timelapse', window: 'week' }, {})).items.map(film => film.partOfWeek)).toEqual(
      expect.arrayContaining([true, undefined]),
    );
  });

  it('is one of each place in the week it moved in, and one from its start to its end in a week that holds both', async () => {
    const moved = lastWeek + 3 * DAY;
    await week(lastWeek);
    await stood(
      [
        ['another-tent', weekBefore, moved],
        [TENT, moved, null],
      ],
      null,
      'came',
    );
    await stood(
      [
        [TENT, weekBefore, moved - DAY],
        ['another-tent', moved - DAY, null],
      ],
      null,
      'left',
    );
    await stood([[TENT, lastWeek + DAY, null]], lastWeek + 6 * DAY, 'short');

    await pass();

    expect(await spans()).toEqual([
      [lastWeek, moved - DAY - last],
      [lastWeek, thisWeek - last],
      [lastWeek + DAY, lastWeek + 6 * DAY - last],
      [moved, thisWeek - last],
    ]);
  });

  it('is not made where the week´s own shows nothing but the grow: its camera came later, or was gone before the end', async () => {
    await pictures(lastWeek + 2 * DAY, lastWeek + 5 * DAY, last);
    await placeCameras(db.cameras, { id: 'a-camera' }, 'a-third', new Date(weekBefore));
    await placeCameras(db.cameras, { id: 'a-camera' }, TENT, new Date(lastWeek + 2 * DAY));
    camera = (await db.cameras.findOne({ id: 'a-camera' }).lean<CameraDocument>())!;
    await stood([[TENT, lastWeek + DAY, null]], lastWeek + 6 * DAY);

    await pass();

    expect(await spans()).toEqual([[lastWeek + 2 * DAY, lastWeek + 5 * DAY - last]]);
  });

  it('is made again of its own part where stills of it are deleted', async () => {
    const start = lastWeek + 3 * DAY;
    await week(lastWeek);
    await began(start);
    await pass();
    const ofTheGrow = (await films()).find(film => film.capturedAt.getTime() === start)!;

    expect(await builder.remake(ofTheGrow)).toBe(true);
    await builder.drainTheQueue();

    expect(await spans()).toEqual([
      [lastWeek, thisWeek - last],
      [start, thisWeek],
    ]);
  });

  it('ends where the grow did also when it is made again', async () => {
    const end = lastWeek + 3 * DAY;
    await week(lastWeek);
    await stood([[TENT, weekBefore, null]], end);
    await pass();

    expect(await builder.remake((await films()).find(film => film.spanEndsAt !== null)!)).toBe(true);
    await builder.drainTheQueue();
    await pass();

    expect(await spans()).toEqual([
      [lastWeek, end],
      [lastWeek, thisWeek - last],
    ]);
  });
});

describe('what a stay holds of the weeks it does not fill', () => {
  const at = (text: string): Date => new Date(text);
  const parts = (startsAt: string, endsAt: string | null) =>
    partsOfWeeks([{ startsAt: at(startsAt), endsAt: endsAt === null ? null : at(endsAt) }], 'Europe/Berlin').map(part => [
      part.startsAt.toISOString(),
      part.endsAt.toISOString(),
    ]);

  it('is the week it begins in and the one it ends in, on the owner´s calendar', () => {
    // Berlin leaves summer time on the last Sunday of October.
    expect(parts('2026-10-21T10:00:00.000Z', '2026-11-04T10:00:00.000Z')).toEqual([
      ['2026-10-21T10:00:00.000Z', '2026-10-25T23:00:00.000Z'],
      ['2026-11-01T23:00:00.000Z', '2026-11-04T10:00:00.000Z'],
    ]);
    expect(parts('2026-11-03T10:00:00.000Z', '2026-11-04T10:00:00.000Z')).toEqual([['2026-11-03T10:00:00.000Z', '2026-11-04T10:00:00.000Z']]);
    expect(parts('2026-11-03T10:00:00.000Z', null)).toEqual([['2026-11-03T10:00:00.000Z', '2026-11-08T23:00:00.000Z']]);
  });

  it('is nothing of a stay from one Monday to another, nor of one that ends before it begins', () => {
    expect(parts('2026-11-01T23:00:00.000Z', '2026-11-15T23:00:00.000Z')).toEqual([]);
    expect(parts('2026-11-04T10:00:00.000Z', '2026-11-03T10:00:00.000Z')).toEqual([]);
  });
});

describe('the film the builder keeps of a phase', () => {
  const now = Date.now();
  const begun = midnight(20) + 9 * HOUR;
  const bloom = midnight(8) + 15 * HOUR;
  const every = 2 * HOUR;

  type Phase = [id: string, from: number, plantIds?: string[]];
  type Stay = [spaceId: string, from: number, to: number | null, plantIds?: string[]];
  const grow = async (phases: Phase[], stays: Stay[] = [[TENT, begun, null]], endedAt: number | null = null, id = 'a-grow'): Promise<void> => {
    await db.grows.create({
      id,
      ownerId: 'an-owner',
      name: id,
      type: 'photoperiod',
      slug: id,
      startedAt: new Date(stays[0][1]),
      endedAt: endedAt === null ? null : new Date(endedAt),
      placements: stays.map(([spaceId, from, to, plantIds], index) => ({
        id: `${id}-stay-${index}`,
        spaceId,
        startedAt: new Date(from),
        endedAt: to === null ? null : new Date(to),
        plantIds: plantIds ?? null,
      })),
      phases: phases.map(([phaseId, from, plantIds]) => ({
        id: phaseId,
        stage: 'vegetative' as const,
        preset: null,
        startedAt: new Date(from),
        plantIds: plantIds ?? null,
        source: 'human' as const,
      })),
    });
  };
  const kept = async (window: 'phase' | 'grow' = 'phase'): Promise<[number, number][]> =>
    (await db.media.find({ window, spanEndsAt: { $ne: null } }).lean<MediaDocument[]>())
      .map((film): [number, number] => [film.capturedAt.getTime(), film.endsAt!.getTime()])
      .sort(([one, end], [other, otherEnd]) => one - other || end - otherEnd);
  /** The last picture of a row of them from one instant to before another. */
  const lastOf = (from: number, to: number): number => from + Math.floor((to - 1 - from) / every) * every;
  const still = (at: number, lit: boolean | null) =>
    media.storeBytes({ kind: 'still', mime: 'image/jpeg', cameraId: 'a-camera', capturedAt: new Date(at), lit }, picture);

  it('is of each phase from its first instant to its last, and made once', async () => {
    await pictures(begun, now, every);
    await grow([
      ['veg', begun],
      ['bloom', bloom],
    ]);

    await builder.filmPhases(camera);
    expect(await kept()).toEqual([
      [begun, lastOf(begun, bloom)],
      [bloom, lastOf(begun, now)],
    ]);
    // And of the whole of it.
    expect(await kept('grow')).toEqual([[begun, lastOf(begun, now)]]);
    expect((await films()).map(film => film.filmedIn)).toEqual([[TENT], [TENT], [TENT]]);
    expect((await films()).map(film => [media.serialise(film).keptOfPhase, media.serialise(film).keptOfGrow])).toEqual([
      [true, undefined],
      [true, undefined],
      [undefined, true],
    ]);

    builder = start();
    await builder.filmPhases(camera);
    expect(encoded).toBe(3);
  });

  it('is made of the phase still going also where a pass has no time left for those that are over', async () => {
    await pictures(begun, now, every);
    await grow([
      ['veg', begun],
      ['bloom', bloom],
    ]);

    await builder.filmPhases(camera, now - 1);
    expect(await kept()).toEqual([[bloom, lastOf(begun, now)]]);
    await builder.filmPhases(camera);
    expect(await kept()).toHaveLength(2);
  });

  it('shows nothing of a place the camera was taken to while it was made', async () => {
    const moved = now - 4 * DAY;
    await pictures(begun, now, every);
    await grow([['veg', begun]]);
    const move = () =>
      db.cameras.updateOne(
        { id: 'a-camera' },
        {
          $set: {
            spaceId: 'another-tent',
            placements: [
              { spaceId: TENT, startedAt: new Date(begun - DAY), endedAt: new Date(moved) },
              { spaceId: 'another-tent', startedAt: new Date(moved), endedAt: null },
            ],
          },
        },
      );
    const write = builder.writeFilm;
    builder.writeFilm = async (...args: Parameters<typeof write>) => {
      await move();
      return write(...args);
    };

    await builder.filmPhases(camera);
    expect(await kept()).toEqual([]);
    builder.writeFilm = write;
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([[begun, lastOf(begun, moved)]]);

    // One that shows it all the same is made again.
    await db.media.updateOne({ window: 'phase' }, { $set: { endsAt: new Date(now) } });
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([[begun, lastOf(begun, moved)]]);
  });

  it('says from when a camera shows it that came as the phase was nearly over, and is cut by that', async () => {
    const came = now - 2 * DAY;
    await grow([['veg', midnight(80)]], [[TENT, midnight(80), null]]);
    await pictures(came, now, HOUR);

    await builder.filmPhases(camera);
    expect(await films()).toEqual([expect.objectContaining({ capturedAt: new Date(midnight(80)), framesFrom: new Date(came), lengthSeconds: 2 })]);
  });

  it('is not made of a phase that has hardly begun, which holds back no film of a phase that is gone', async () => {
    await pictures(begun, now, every);
    await grow([['veg', begun]]);
    await builder.filmPhases(camera);
    expect(await kept()).toHaveLength(1);

    // Corrected: the plants came long before, and stood in no picture at first.
    const late = now - 20 * HOUR;
    await db.grows.updateOne({ id: 'a-grow' }, { $set: { 'phases.0.startedAt': new Date(late), startedAt: new Date(late) } });
    await db.media.deleteMany({ kind: 'still', capturedAt: { $lt: new Date(late) } });
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([]);
  });

  it('shows the nights where the camera is set to, and is made again once that is changed', async () => {
    for (let at = begun; at < bloom; at += every) await still(at, Math.floor((at - begun) / every) % 2 === 0);
    await grow([['veg', begun]], [[TENT, begun, bloom]], bloom);
    const seconds = async (): Promise<number[]> => {
      // The document given is from before the change, as one a pass has read is.
      await builder.filmPhases(camera);
      return (await films()).map(film => film.lengthSeconds!);
    };

    const [days] = await seconds();
    await db.cameras.updateOne({ id: 'a-camera' }, { $set: { phaseFilmNights: true } });
    const [whole] = await seconds();
    expect(whole).toBeGreaterThan(days * 1.5);
    expect(await seconds()).toEqual([whole]);
    expect(encoded).toBe(2);

    await db.cameras.updateOne({ id: 'a-camera' }, { $set: { phaseFilmNights: false } });
    expect(await seconds()).toEqual([days]);
  });

  it('goes on with a phase still going, not with every picture, and ends with it', async () => {
    const until = now - 2 * DAY;
    await pictures(begun, until, every);
    await grow([['veg', begun]]);
    await builder.filmPhases(camera);
    expect(encoded).toBe(1);

    // Eighteen days in, it is made again every seven hours.
    await still(lastOf(begun, until) + 4 * HOUR, null);
    await builder.filmPhases(camera);
    expect(encoded).toBe(1);
    await still(lastOf(begun, until) + 8 * HOUR, null);
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([[begun, lastOf(begun, until) + 8 * HOUR]]);

    const ended = until + DAY;
    await db.grows.updateOne({ id: 'a-grow' }, { $set: { endedAt: new Date(ended) } });
    await still(ended + HOUR, null);
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([[begun, lastOf(begun, until) + 8 * HOUR]]);
    expect((await films()).map(film => film.spanEndsAt)).toEqual([new Date(ended)]);
  });

  it('follows a phase whose start is put elsewhere, and goes with a grow that is deleted', async () => {
    await pictures(begun, now, every);
    await grow([
      ['veg', begun],
      ['bloom', bloom],
    ]);
    await builder.filmPhases(camera);

    const earlier = bloom - 3 * DAY;
    await db.grows.updateOne({ id: 'a-grow', 'phases.id': 'bloom' }, { $set: { 'phases.$.startedAt': new Date(earlier) } });
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([
      [begun, lastOf(begun, earlier)],
      [earlier, lastOf(begun, now)],
    ]);

    await db.grows.deleteOne({ id: 'a-grow' });
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([]);
  });

  it('stays, though its phase was moved, until the one in its place is made', async () => {
    await pictures(begun, now, every);
    await grow([['veg', begun]]);
    await builder.filmPhases(camera);
    const before = await kept();

    const later = new Date(begun + DAY);
    await db.grows.updateOne({ id: 'a-grow' }, { $set: { 'phases.0.startedAt': later } });
    const works = builder.writeFilm;
    builder.writeFilm = failing;
    await builder.filmPhases(camera);
    await builder.filmPhases(camera);
    expect(await kept()).toEqual(before);
    // The phase moved, and the grow, which is more than its phase now.
    expect(encoded).toBe(3);

    builder = start();
    builder.writeFilm = works;
    await builder.filmPhases(camera);
    expect(await kept()).toEqual([[later.getTime(), before[0][1]]]);
  });

  it('leaves a film somebody asked for of the same phase alone', async () => {
    await pictures(begun, now, every);
    await grow([['veg', begun]]);
    const asked = await make({ window: 'phase', startsAt: iso(begun), endsAt: iso(now), overlays: { dayCounter: true } });

    await builder.filmPhases(camera);
    await db.grows.deleteOne({ id: 'a-grow' });
    expect(await films()).toHaveLength(2);
    await builder.filmPhases(camera);

    expect((await films()).map(film => film.id)).toEqual([asked.id]);
  });

  it('is one a place where the grow moved, only of what stood in front of the camera, and one for grows side by side', async () => {
    const moved = begun + 6 * DAY;
    await pictures(begun, now, every);
    await grow(
      [['veg', begun]],
      [
        [TENT, begun, moved],
        ['another-tent', moved, null],
      ],
    );
    await grow([['veg', begun]], [[TENT, begun, moved]], moved, 'beside');
    // Of a split, only the plants that went into the phase count.
    await grow(
      [
        ['veg', moved],
        ['split', moved + 2 * DAY, ['gone']],
      ],
      [
        ['a-third', moved, null, ['gone']],
        [TENT, moved, null, ['stayed']],
      ],
      null,
      'split',
    );

    await builder.filmPhases(camera);

    expect(await kept()).toEqual([
      [begun, lastOf(begun, moved)],
      [moved, lastOf(begun, now)],
    ]);
  });

  it('is made of a camera that is off the account too, of a grow long over', async () => {
    await pictures(begun, bloom + 6 * DAY, every);
    await grow(
      [
        ['veg', begun],
        ['bloom', bloom],
      ],
      [[TENT, begun, null]],
      bloom + 5 * DAY,
    );
    await db.cameras.updateOne({ id: 'a-camera' }, { $set: { removedAt: new Date(bloom + 6 * DAY) } });

    await builder.pass();

    expect(await kept()).toEqual([
      [begun, lastOf(begun, bloom)],
      [bloom, lastOf(begun, bloom + 5 * DAY)],
    ]);
  });

  it('leaves out the nights, as the picture says or else the light of the place, but not of a phase kept in the dark', async () => {
    const lights = (at: number): boolean => new Date(at).getUTCHours() >= 6;
    // The first pictures say nothing of the light themselves.
    for (let at = begun; at < bloom; at += every) await still(at, at < begun + 5 * DAY ? null : lights(at));
    for (let at = bloom; at < now; at += every) await still(at, at < bloom + DAY && lights(at));
    await grow([
      ['veg', begun],
      ['dry', bloom],
    ]);
    await db.devices.create({ id: 'a-controller', deviceId: 'a-controller', type: 'controller', ...standingIn(TENT) } as never);
    series = {
      series: async (_deviceId, { startsAt, endsAt, stepSeconds }) => {
        const points = [];
        for (let at = startsAt.getTime(); at < endsAt.getTime(); at += stepSeconds! * 1000)
          points.push({ measuredAt: iso(at), value: lights(at) ? 100 : 0 });
        return { metrics: [], outputs: [{ output: 'light', points }] } as never;
      },
    };
    builder = start();

    await builder.filmPhases(camera);

    const pictured = (from: number, to: number, counts: (at: number) => boolean): number => {
      let count = 0;
      for (let at = from; at < to; at += every) if (counts(at)) count++;
      return Math.round(count / 25);
    };
    const [veg, dry] = (await films())
      .filter(film => film.window === 'phase')
      .sort((one, other) => one.capturedAt.getTime() - other.capturedAt.getTime());
    expect(veg.lengthSeconds).toBe(pictured(begun, bloom, lights));
    expect(veg.lengthSeconds).toBeLessThan(pictured(begun, bloom, () => true));
    expect(dry.lengthSeconds).toBe(pictured(bloom, now, () => true));
    // The whole grow goes phase by phase: the days of the one, and of the other every second picture.
    const whole = (await films()).find(film => film.window === 'grow')!;
    let shown = 0;
    for (let at = begun; at < bloom; at += every) if (lights(at)) shown++;
    let dark = 0;
    for (let at = bloom; at < now; at += every) dark++;
    // The first pictures of the bloom are the row's own, and every other of them is shown.
    expect(whole.lengthSeconds).toBe(Math.round((shown + Math.ceil(dark / 2)) / 25));
  });

  it('is made again as it was where stills of it are deleted, and kept where retention took its pictures', async () => {
    await pictures(begun, now, every);
    await grow([
      ['veg', begun],
      ['bloom', bloom],
    ]);
    await builder.filmPhases(camera);
    const both = await kept();

    const works = (builder as unknown as { work: { schedule: (name: string, work: () => Promise<void>) => void } }).work;
    const woken: (() => Promise<void>)[] = [];
    works.schedule = (_name, work) => void woken.push(work);
    expect(await builder.remake((await films()).find(film => film.window === 'phase' && film.capturedAt.getTime() === begun)!)).toBe(true);
    expect(await kept()).toEqual([both[1]]);
    await Promise.all([...woken.map(work => work()), builder.filmPhases(camera)]);
    expect(await kept()).toEqual(both);
    expect(encoded).toBe(4);
    expect(await builder.remake((await films()).find(film => film.window === 'grow')!)).toBe(true);
    await Promise.all([...woken.map(work => work()), builder.filmPhases(camera)]);
    expect(await kept('grow')).toEqual([[begun, both[1][1]]]);
    expect(encoded).toBe(5);

    premium = { ...PREMIUM, enforced: true, freeRetention: true, freeStillDays: 10 };
    builder = start();
    await builder.sweep(camera);
    const made = encoded;
    await builder.filmPhases(camera);
    expect(encoded).toBe(made);
    expect(await kept()).toEqual(both);
  });

  it('of a whole grow goes through its places at one pace, and is made for Premium alone', async () => {
    const moved = now - 10 * DAY;
    const from = midnight(100);
    await grow(
      [
        ['veg', from],
        ['bloom', midnight(50)],
      ],
      [
        [TENT, from, moved],
        ['another-tent', moved, null],
      ],
    );
    await db.cameras.updateOne(
      { id: 'a-camera' },
      {
        $set: {
          spaceId: 'another-tent',
          placements: [
            { spaceId: TENT, startedAt: new Date(from - DAY), endedAt: new Date(moved) },
            { spaceId: 'another-tent', startedAt: new Date(moved), endedAt: null },
          ],
        },
      },
    );
    await pictures(now - 30 * DAY, now, 20 * 60 * 1000);

    premium = { ...PREMIUM, enforced: true };
    builder = start();
    await builder.filmPhases(camera);
    expect(await kept('grow')).toEqual([]);
    expect(await kept()).toHaveLength(2);

    premium = PREMIUM;
    builder = start();
    await builder.filmPhases(camera);
    const [before, after] = (await films()).filter(film => film.window === 'grow').sort((one, other) => +one.capturedAt - +other.capturedAt);
    expect([before.filmedIn, after.filmedIn]).toEqual([[TENT], ['another-tent']]);
    // Twenty days and ten: alone, each would have every picture it can hold.
    expect(before.lengthSeconds! / after.lengthSeconds!).toBeCloseTo(2, 0);
    const ofBloomThere = (await films()).find(film => film.window === 'phase' && film.filmedIn![0] === 'another-tent')!;
    expect(after.lengthSeconds).toBeLessThan(ofBloomThere.lengthSeconds!);

    // Without Premium since, the film there is stays.
    premium = { ...PREMIUM, enforced: true };
    builder = start();
    await builder.filmPhases(camera);
    expect(await kept('grow')).toHaveLength(2);
  });

  it('of a whole grow is made again of a place it left as the grow goes on, and stands once it is over', async () => {
    const from = midnight(30);
    const moved = midnight(20);
    const left = async () => (await films()).find(film => film.window === 'grow' && film.capturedAt.getTime() === from)!;
    await grow(
      [['veg', from]],
      [
        [TENT, from, moved],
        ['another-tent', moved, null],
      ],
    );
    await pictures(from, moved, 20 * 60 * 1000);
    await db.cameras.updateOne(
      { id: 'a-camera' },
      { $set: { spaceId: null, placements: [{ spaceId: TENT, startedAt: new Date(from - DAY), endedAt: new Date(moved) }] } },
    );

    // As the pass right after the move had left it.
    await builder.filmPhases(camera);
    const later = await left();
    await db.media.updateOne({ id: later.id }, { $set: { framesEvery: later.framesEvery! / 1.2 } });
    const made = encoded;
    await builder.filmPhases(camera);
    expect(encoded).toBe(made);

    await db.media.updateOne({ id: later.id }, { $set: { framesEvery: later.framesEvery! / 3, lengthSeconds: 29 } });
    await builder.filmPhases(camera);
    expect(encoded).toBe(made + 1);
    expect(await left()).toMatchObject({ lengthSeconds: later.lengthSeconds });

    // Over a little later than when it was last made: once more, and then no more.
    await db.media.updateOne({ window: 'grow' }, { $set: { framesEvery: later.framesEvery! / 1.2 } });
    await db.grows.updateOne({ id: 'a-grow' }, { $set: { endedAt: new Date(now) } });
    await builder.filmPhases(camera);
    await builder.filmPhases(camera);
    expect(encoded).toBe(made + 2);
  });

  it('of a whole grow is not made again once retention took the pictures it begins with', async () => {
    const from = midnight(30);
    const moved = midnight(20);
    await grow(
      [['veg', from]],
      [
        [TENT, from, moved],
        ['another-tent', moved, null],
      ],
    );
    await pictures(from, moved, HOUR);
    await db.cameras.updateOne(
      { id: 'a-camera' },
      { $set: { spaceId: null, placements: [{ spaceId: TENT, startedAt: new Date(from - DAY), endedAt: new Date(moved) }] } },
    );
    await builder.filmPhases(camera);
    const whole = async () => (await films()).find(film => film.window === 'grow')!;
    const before = await whole();

    // Premium lapsed for a while and the older pictures went, then it came back and the grow went on.
    await media.losePicturesBefore('a-camera', new Date(from + 5 * DAY));
    await db.media.deleteMany({ kind: 'still', capturedAt: { $lt: new Date(from + 5 * DAY) } });
    await db.media.updateOne({ id: before.id }, { $set: { framesEvery: before.framesEvery! / 3 } });
    builder = start();
    const made = encoded;
    await builder.filmPhases(camera);
    expect(encoded).toBe(made);
    expect(await whole()).toMatchObject({ id: before.id, lengthSeconds: before.lengthSeconds });

    // The phase and the stay end elsewhere: the films are those of the new spans as they are.
    const of = async () => (await films()).map(film => [film.id, film.window, film.framesFrom, film.lengthSeconds]);
    const stood = await of();
    const later = new Date(moved + 12 * HOUR);
    await db.grows.updateOne({ id: 'a-grow' }, { $set: { 'placements.0.endedAt': later, 'placements.1.startedAt': later } });
    await builder.filmPhases(camera);
    expect(await of()).toEqual(stood);
    expect(encoded).toBe(made);
    expect((await whole()).spanEndsAt).toEqual(later);
  });

  it('that retention took pictures of stays with the grow it is of, and gives way where what is left shows more', async () => {
    const from = midnight(40);
    const ended = midnight(25);
    await db.cameras.updateOne({ id: 'a-camera' }, { $set: { placements: [{ spaceId: TENT, startedAt: new Date(from), endedAt: null }] } });
    await grow([['veg', from]], [[TENT, from, null]], ended, 'short');
    await grow([['veg', from]], [[TENT, from, null]], null, 'long');
    // Whole days, so that what is counted in days below does not turn on the hour the suite runs at.
    await pictures(from, midnight(3), HOUR);
    await builder.filmPhases(camera);
    const lengths = async () => (await kept()).map(([begins, ends]) => Math.round((ends - begins) / DAY));
    expect(await lengths()).toEqual([15, 37]);

    const sweep = async (before: number) => {
      await media.losePicturesBefore('a-camera', new Date(before));
      await db.media.deleteMany({ kind: 'still', capturedAt: { $lt: new Date(before) } });
    };
    await sweep(ended);
    await db.grows.updateOne({ id: 'long' }, { $set: { endedAt: new Date(now - DAY) } });
    const made = encoded;
    builder = start();
    await builder.filmPhases(camera);
    await builder.filmPhases(camera);
    expect(encoded).toBe(made);
    expect(await lengths()).toEqual([15, 37]);

    // Of the short one's days nothing is left, of the days since much more than it shows: a grow it is the only film of.
    await db.grows.deleteOne({ id: 'long' });
    await db.grows.updateOne({ id: 'short' }, { $set: { endedAt: null } });
    await db.media.deleteMany({ window: 'phase', endsAt: { $gt: new Date(ended) } });
    builder = start();
    await builder.filmPhases(camera);
    expect((await films()).map(film => [film.framesFrom, film.window])).toEqual([[new Date(ended), 'phase']]);
  });

  it('loses nothing to retention from before its first picture', async () => {
    const came = now - 10 * DAY;
    await grow([['veg', midnight(80)]], [[TENT, midnight(80), null]]);
    await pictures(came, now, HOUR);
    await builder.filmPhases(camera);
    await media.losePicturesBefore('a-camera', new Date(came - DAY));
    expect((await films())[0].picturesGone).toBeUndefined();
    await media.losePicturesBefore('a-camera', new Date(came + DAY));
    expect((await films())[0].picturesGone).toBe(true);
  });

  it('of a whole grow that is over is not made again as retention takes the pictures of the first place', async () => {
    const from = midnight(30);
    const moved = midnight(15);
    await grow(
      [['veg', from]],
      [
        [TENT, from, moved],
        ['another-tent', moved, null],
      ],
      now,
    );
    await db.cameras.updateOne(
      { id: 'a-camera' },
      {
        $set: {
          spaceId: 'another-tent',
          placements: [
            { spaceId: TENT, startedAt: new Date(from - DAY), endedAt: new Date(moved) },
            { spaceId: 'another-tent', startedAt: new Date(moved), endedAt: null },
          ],
        },
      },
    );
    await pictures(from, now, HOUR);
    await builder.filmPhases(camera);
    const made = encoded;
    for (const day of [1, 2, 3]) {
      await media.losePicturesBefore('a-camera', new Date(from + day * DAY));
      await db.media.deleteMany({ kind: 'still', capturedAt: { $lt: new Date(from + day * DAY) } });
      builder = start();
      await builder.filmPhases(camera);
    }
    expect(encoded).toBe(made);
  });

  it('of a whole grow goes on past a split, where most of the plants remained', async () => {
    const split = begun + 6 * DAY;
    await pictures(begun, now, every);
    await grow(
      [
        ['veg', begun],
        ['bloom', bloom],
      ],
      [
        [TENT, begun, split],
        ['another-tent', split, null, ['gone']],
        [TENT, split, null, ['stayed']],
      ],
    );
    await builder.filmPhases(camera);
    expect(await kept('grow')).toEqual([[begun, lastOf(begun, now)]]);
  });

  it('of a whole grow whose camera came late lasts as long as the pictures there are allow', async () => {
    await grow(
      [
        ['veg', midnight(100)],
        ['bloom', midnight(80)],
      ],
      [[TENT, midnight(100), null]],
    );
    await pictures(now - 10 * DAY, now, 20 * 60 * 1000);
    await builder.filmPhases(camera);
    const [phase, whole] = ['phase', 'grow'].map(async window => (await films()).find(film => film.window === window)!.lengthSeconds!);
    expect(await whole).toBe(await phase);
  });

  it('is made of a whole grow of one phase a place, whose own films go at a pace each', async () => {
    const moved = begun + 8 * DAY;
    await pictures(begun, now, every);
    await db.cameras.updateOne(
      { id: 'a-camera' },
      {
        $set: {
          placements: [
            { spaceId: TENT, startedAt: new Date(begun - DAY), endedAt: new Date(moved) },
            { spaceId: 'another-tent', startedAt: new Date(moved), endedAt: null },
          ],
        },
      },
    );
    await grow(
      [
        ['bloom', begun],
        ['dry', moved],
      ],
      [
        [TENT, begun, moved],
        ['another-tent', moved, null],
      ],
    );
    await builder.filmPhases(camera);
    expect(await kept('grow')).toEqual([
      [begun, lastOf(begun, moved)],
      [moved, lastOf(begun, now)],
    ]);
  });

  it('is not made of a whole grow where the films of its phases show the same', async () => {
    await pictures(begun, now, every);
    await grow([['veg', begun]]);
    await builder.filmPhases(camera);
    expect(await kept()).toHaveLength(1);
    expect(await kept('grow')).toEqual([]);
  });
});
