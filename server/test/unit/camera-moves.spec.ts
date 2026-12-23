import { jest } from '@jest/globals';
import { AccessService } from '@common/v1/access.service';
import { AccessContext, SubjectType } from '@common/v1/access.types';
import { placeAt, placeCameras, seenBeside, staysOf } from '@common/v1/camera-placements';
import { ImageStore } from '@database/image-store';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { stillsOfDays } from '@modules/v1/diary/diary-pictures';
import { CamerasController } from '@modules/v1/camera/cameras.controller';
import { MediaService } from '@modules/v1/camera/media.service';
import { StillDaylightService } from '@modules/v1/camera/still-daylight.service';
import { framesOf, shownCameras } from '@modules/v1/timeline/frames';
import { session, visitor } from './support/callers';
import { accessOn, devicesOn } from './support/services';
import { useV1TestDatabase } from './support/v1-database';

/**
 * A camera that moves leaves its pictures where they were taken: with the old
 * place and its people. Two tents of one owner with a guest each, and a camera
 * that hung in the first for ten days and hangs in the second since.
 */

const DAY = 24 * 3600 * 1000;
const START = Date.parse('2026-06-01T00:00:00.000Z');
const at = (days: number): Date => new Date(START + days * DAY);

const OWNER = 'user-owner';
const FIRST_GUEST = 'user-first';
const SECOND_GUEST = 'user-second';
const BOTH_GUEST = 'user-both';
const FIRST = 'tent-first';
const SECOND = 'tent-second';
const DEVICE = 'device-1';
const CAMERA = 'camera-1';
const MOVED = 10;

const db = useV1TestDatabase();
let access: AccessService;
let media: MediaService;

const camera = async (): Promise<CameraDocument> => (await db.cameras.findOne({ id: CAMERA }).lean<CameraDocument>())!;
const move = (spaceId: string | null, days: number) => placeCameras(db.cameras, { id: CAMERA }, spaceId, at(days));
const record = async () =>
  (await camera()).placements.map(({ spaceId, startedAt, endedAt }) => [
    spaceId,
    (startedAt.getTime() - START) / DAY,
    endedAt && (endedAt.getTime() - START) / DAY,
  ]);

const made = (spaceId: string | null) =>
  db.cameras.create({ id: CAMERA, ownerId: OWNER, kind: 'terpcam_controller', name: 'Cam', deviceId: DEVICE, spaceId, createdAt: at(0) });
const still = (id: string, days: number) =>
  db.media.create({ id, kind: 'still', mime: 'image/jpeg', bytes: 1, cameraId: CAMERA, capturedAt: at(days), monochrome: false });
const film = (id: string, from: number, to: number, filmedIn: (string | null)[] | null) =>
  db.media.create({
    id,
    kind: 'timelapse',
    mime: 'video/mp4',
    bytes: 1,
    cameraId: CAMERA,
    window: 'custom',
    capturedAt: at(from),
    endsAt: at(to),
    spanEndsAt: at(to),
    filmedIn,
  });
const sees = async (ctx: AccessContext, type: SubjectType, id: string) => (await access.access(ctx, { type, id }, 'view')) !== null;
const seen = async (ctx: AccessContext, ...ids: string[]) => {
  const answers = await Promise.all(ids.map(async id => ((await sees(ctx, 'media', id)) ? [id] : [])));
  return answers.flat();
};

beforeEach(async () => {
  await db.reset();
  access = accessOn(db);
  media = new MediaService(db.media, db.grows, new ImageStore(db.connection), db.entries);

  await db.spaces.create([
    { id: FIRST, ownerId: OWNER, kind: 'tent', name: 'First', roomId: null },
    { id: SECOND, ownerId: OWNER, kind: 'tent', name: 'Second', roomId: null },
  ]);
  await db.memberships.create([
    { id: 'm1', spaceId: FIRST, userId: FIRST_GUEST, role: 'can_manage' },
    { id: 'm2', spaceId: SECOND, userId: SECOND_GUEST, role: 'can_manage' },
    { id: 'm3', spaceId: FIRST, userId: BOTH_GUEST, role: 'can_log' },
    { id: 'm4', spaceId: SECOND, userId: BOTH_GUEST, role: 'can_manage' },
  ]);
});

describe('where a camera stood', () => {
  it('is on record from the first place on, and closed and opened by a move', async () => {
    await made(FIRST);
    expect(await record()).toEqual([[FIRST, 0, null]]);

    await move(SECOND, MOVED);
    expect(await record()).toEqual([
      [FIRST, 0, MOVED],
      [SECOND, MOVED, null],
    ]);
    expect((await camera()).spaceId).toBe(SECOND);
    expect(placeAt(await camera(), at(-3))).toBe(FIRST);
    expect(placeAt(await camera(), at(MOVED))).toBe(SECOND);
  });

  it('goes on as if nothing had happened where a move is taken back within minutes', async () => {
    await made(FIRST);
    await move(SECOND, MOVED);
    await move(FIRST, MOVED + 2 / 24 / 60);

    expect(await record()).toEqual([[FIRST, 0, null]]);
  });

  it('is nowhere before its first place and between two, and keeps the first where a camera without a place gets one', async () => {
    await made(null);
    await move(FIRST, 2);
    await move(null, 4);
    await move(FIRST, 6);

    expect(staysOf(await camera(), { startsAt: at(0), endsAt: at(9) })).toEqual([
      { spaceId: null, startsAt: at(0), endsAt: at(2) },
      { spaceId: FIRST, startsAt: at(2), endsAt: at(4) },
      { spaceId: null, startsAt: at(4), endsAt: at(6) },
      { spaceId: FIRST, startsAt: at(6), endsAt: at(9) },
    ]);
  });

  it('follows the device it hangs off', async () => {
    await db.devices.create({ id: DEVICE, type: 'controller', ownerId: OWNER, spaceId: FIRST });
    await made(FIRST);
    await devicesOn(db, access).update(DEVICE, { spaceId: SECOND });

    expect((await camera()).placements.map(stay => [stay.spaceId, stay.endedAt === null])).toEqual([
      [FIRST, false],
      [SECOND, true],
    ]);
  });

  it('is where it stands, for a row nothing was recorded of', async () => {
    expect(placeAt({ spaceId: FIRST }, at(1))).toBe(FIRST);
  });
});

describe('the pictures of a camera that moved', () => {
  beforeEach(async () => {
    await made(FIRST);
    await move(SECOND, MOVED);
    await still('before', 5);
    await still('after', 15);
    await film('film-before', 1, 9, [FIRST]);
    await film('film-after', 11, 16, [SECOND]);
    await film('film-across', 8, 12, [FIRST, SECOND]);
    await film('film-unplaced', 11, 13, null);
  });

  const ALL = ['before', 'after', 'film-before', 'film-after', 'film-across', 'film-unplaced'];

  it('are the people´s of the place they were taken in, and all of them its owner´s', async () => {
    expect(await seen(session(OWNER), ...ALL)).toEqual(ALL);
    expect(await seen(session(FIRST_GUEST), ...ALL)).toEqual(['before', 'film-before']);
    expect(await seen(session(SECOND_GUEST), ...ALL)).toEqual(['after', 'film-after']);
    expect(await seen(session(BOTH_GUEST), ...ALL)).toEqual(['before', 'after', 'film-before', 'film-after', 'film-across']);
  });

  it('are managed by who manages where they were taken, a film across both by who manages both', async () => {
    const manages = async (userId: string, id: string) => (await access.access(session(userId), { type: 'media', id }, 'manage')) !== null;
    expect(await manages(FIRST_GUEST, 'before')).toBe(true);
    expect(await manages(SECOND_GUEST, 'before')).toBe(false);
    expect(await manages(BOTH_GUEST, 'film-across')).toBe(false);
    expect(await manages(BOTH_GUEST, 'film-after')).toBe(true);
  });

  it('go through a link on the place they were taken in, and on a grow that stood there', async () => {
    await db.grows.create({
      id: 'grow-1',
      ownerId: OWNER,
      name: 'Grow',
      type: 'photoperiod',
      slug: 'grow',
      placements: [{ id: 'p1', spaceId: FIRST, startedAt: at(0), endedAt: null, plantIds: null }],
      startedAt: at(0),
    });
    await db.shareLinks.create(
      [
        { id: 'l1', subject: { type: 'space' as const, id: FIRST } },
        { id: 'l2', subject: { type: 'space' as const, id: SECOND } },
        { id: 'l3', subject: { type: 'grow' as const, id: 'grow-1' } },
      ].map(link => ({ ...link, token: link.id, kind: 'view' as const, includeCameras: true, createdBy: OWNER })),
    );

    expect(await seen(visitor('l1'), ...ALL)).toEqual(['before', 'film-before']);
    expect(await seen(visitor('l2'), ...ALL)).toEqual(['after', 'film-after']);
    expect(await seen(visitor('l3'), ...ALL)).toEqual(['before', 'film-before']);
  });

  it('are, for somebody whose access to the place has ended, those of their grow there until then, and none the camera took elsewhere', async () => {
    const GUEST = 'user-guest';
    await db.grows.create({
      id: 'grow-1',
      ownerId: GUEST,
      name: 'Grow',
      type: 'photoperiod',
      slug: 'grow',
      placements: [{ id: 'p1', spaceId: FIRST, startedAt: at(3), endedAt: null, plantIds: null, seenUntil: at(8) }],
      startedAt: at(3),
    });
    await still('before-the-grow', 2);
    await still('after-the-access', 9);
    await film('film-seen', 4, 7, [FIRST]);
    await film('film-past-the-access', 4, 9, [FIRST]);

    const all = [...ALL, 'before-the-grow', 'after-the-access', 'film-seen', 'film-past-the-access'];
    expect(await seen(session(GUEST), ...all)).toEqual(['before', 'film-seen']);
  });

  it('are listed on the camera to those who may see them, and the camera opens for the people where it stands', async () => {
    const page = { limit: 50 } as never;
    const controller = new CamerasController(null as never, media, null as never, null as never, access, null as never, null as never, db.spaces);
    const lists = async (userId: string) => {
      const grant = await access.require(session(userId), { type: 'camera', id: CAMERA }, 'view');
      const [stills, films] = await Promise.all([controller.frames(CAMERA, page, grant), controller.timelapses(CAMERA, page, grant)]);
      return [...stills.items, ...films.items].map(one => one.id);
    };

    expect((await lists(OWNER)).sort()).toEqual([...ALL].sort());
    expect(await lists(SECOND_GUEST)).toEqual(['after', 'film-after']);
    expect(await lists(BOTH_GUEST)).toEqual(['after', 'before', 'film-after', 'film-across', 'film-before']);
    expect(await sees(session(FIRST_GUEST), 'camera', CAMERA)).toBe(false);
  });

  it('are the frames of the place´s own Verlauf, wherever the camera went', async () => {
    const window = { startsAt: at(0), endsAt: at(20) };
    const told = async (spaceId: string, during = window) => {
      const cameras = await shownCameras(db.cameras, [spaceId], true, during);
      return [...(await framesOf(db.media, cameras, window, 20))].map(([id, frames]) => [id, frames.map(frame => frame.mediaId)]);
    };

    expect(await told(FIRST)).toEqual([[CAMERA, ['before']]]);
    expect(await told(SECOND)).toEqual([[CAMERA, ['after']]]);
    expect(await told(FIRST, { startsAt: at(12), endsAt: at(20) })).toEqual([]);
  });

  it('say of the day only what they saw where they were taken', async () => {
    const daylight = new StillDaylightService(db.cameras, db.media);
    const window = { startsAt: at(0), endsAt: at(20), stepSeconds: 3600 };
    const [first, second] = [await daylight.dayIn(FIRST, window), await daylight.dayIn(SECOND, window)];
    const shortly = (days: number) => at(days).getTime() + 60_000;

    expect([first(shortly(5)), second(shortly(5))]).toEqual([true, null]);
    expect([first(shortly(15)), second(shortly(15))]).toEqual([null, true]);
  });

  it('are a grow´s for the days both stood in the same place', async () => {
    const [beside] = seenBeside(
      [await camera()],
      [
        { spaceId: FIRST, startedAt: at(2), endedAt: at(12) },
        { spaceId: SECOND, startedAt: at(12), endedAt: null },
      ],
    );

    expect(beside.stays.map(stay => [stay.spaceId, stay.startsAt > at(0) && (stay.startsAt.getTime() - START) / DAY])).toEqual([
      [FIRST, false],
      [SECOND, 12],
    ]);
    expect(beside.stays[0].endsAt).toEqual(at(MOVED));
  });
});

describe('the picture of each day of a diary', () => {
  const DAYS = 20;
  const EVERY = 10;
  const wholeTime = { startsAt: at(0), endsAt: at(DAYS) };
  const days = Array.from({ length: DAYS }, (_, day) => ({ key: day, startsAt: at(day), endsAt: at(day + 1), nearest: at(day + 0.5) }));

  it.each([
    ['two cameras that never moved', [[wholeTime], [wholeTime]]],
    [
      'a camera that was there twice',
      [
        [
          { startsAt: at(0), endsAt: at(8) },
          { startsAt: at(9), endsAt: at(DAYS) },
        ],
      ],
    ],
  ])('is found without reading the rest of the days, of %s', async (_, stays) => {
    const perDay = (24 * 60) / EVERY;
    const views = stays.map((spans, index) => ({ id: `camera-${index}`, stays: spans }));
    await db.media.createIndexes();
    await db.media.insertMany(
      views.flatMap(({ id }) =>
        Array.from({ length: DAYS * perDay }, (_still, index) => ({
          id: `${id}-${index}`,
          kind: 'still',
          mime: 'image/jpeg',
          bytes: 1,
          cameraId: id,
          capturedAt: at(index / perDay),
        })),
      ),
    );
    const find = jest.spyOn(db.media, 'find');

    const found = await stillsOfDays(db.media, views, days, wholeTime);

    const asked = find.mock.calls[0][0];
    find.mockRestore();
    expect(found.get(3)?.capturedAt).toEqual(at(3.5));
    const { executionStats } = (await db.media.find(asked).explain('executionStats')) as unknown as {
      executionStats: { totalKeysExamined: number; nReturned: number };
    };
    // Three hours a day of every camera, and for each stretch the key its walk ends on.
    expect(executionStats.nReturned).toBeGreaterThanOrEqual((DAYS - 1) * 18 * views.length);
    expect(executionStats.totalKeysExamined).toBeLessThanOrEqual(executionStats.nReturned + 2 * DAYS * views.length);
  });
});
