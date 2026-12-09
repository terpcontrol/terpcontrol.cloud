import { jest } from '@jest/globals';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ImageStore } from '@database/image-store';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { runFfmpeg } from '@modules/v1/camera/ffmpeg';
import { FILM_FORMAT, FILM_UNREADABLE } from '@modules/v1/camera/film-container';
import { MediaService } from '@modules/v1/camera/media.service';
import { TimelapseService } from '@modules/v1/camera/timelapse.service';
import { useV1TestDatabase } from './support/v1-database';

/**
 * Films every browser plays. Safari refused an H.265 track named `hev1`, and
 * Windows plays no H.265 at all without a graphics chip and a Store extension
 * for it, so films are H.264, 4:2:0, with their index first. The films stored
 * before - H.265 with the index last, then H.265 packed for Safari - are
 * encoded again in place once, and their rows say so: a start that finds every
 * film done reads nothing from the image store.
 *
 * These run the real ffmpeg, as the other timelapse specs do.
 */

const CAMERA = { id: 'a-camera' } as CameraDocument;
const DAY = new Date('2026-09-17T00:00:00.000Z');

const db = useV1TestDatabase();
let store: ImageStore;
let media: MediaService;
let timelapse: TimelapseService;
let directory: string;

beforeEach(async () => {
  await db.reset();
  directory = await mkdtemp(join(tmpdir(), 'timelapse-playable-'));
  store = new ImageStore(db.connection);
  media = new MediaService(db.media, db.grows, store, db.entries);
  timelapse = new TimelapseService(undefined as never, media, undefined as never, undefined as never);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const repackOldFilms = () => (timelapse as unknown as { repackOldFilms: () => Promise<void> }).repackOldFilms();

/** A still with its colour at full resolution, as a camera other than a Terp Cam may deliver it. */
const fullColourStill = () =>
  sharp({ create: { width: 320, height: 180, channels: 3, background: '#3a6' } })
    .jpeg({ chromaSubsampling: '4:4:4' })
    .toBuffer();

/** The track's profile, name and pixel format, as ffprobe reads them. */
const trackOf = (path: string): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_tag_string,profile,pix_fmt', '-of', 'csv=p=0', path],
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    ),
  );

/** The quality x264 was told to keep (`-crf`), as it notes it in the film's own settings. */
const crfOf = async (path: string): Promise<number | null> => {
  const settings = /crf=([0-9.]+)/.exec((await readFile(path)).toString('latin1'));
  return settings ? Number(settings[1]) : null;
};

/** Whether the film's index (`moov`) comes before its picture (`mdat`) among its top-level boxes. */
const indexFirst = async (path: string): Promise<boolean> => {
  const bytes = await readFile(path);
  for (let at = 0; at + 8 <= bytes.length; at += bytes.readUInt32BE(at)) {
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (type === 'moov') return true;
    if (type === 'mdat' || bytes.readUInt32BE(at) < 8) return false;
  }
  return false;
};

/** A film of 14 full-colour stills, encoded with nothing else said than `args`. */
async function filmOf(args: string[]): Promise<string> {
  const still = await fullColourStill();
  for (let index = 1; index <= 14; index++) await writeFile(join(directory, `${index}.jpeg`), still);
  const film = join(directory, 'stored.mp4');
  const { error, stderr } = await runFfmpeg(['-framerate', '25', '-f', 'image2', '-i', `${directory}/%d.jpeg`, '-f', 'mp4', ...args, film], {
    loglevel: 'error',
    timeoutMs: 60_000,
    maxBuffer: 1024 * 1024,
  });
  if (error) throw new Error(stderr);
  return film;
}

/** A film stored as the server stored them before it said their format. */
const storedFilm = (path: string): Promise<MediaDocument> =>
  media.storeFile({ kind: 'timelapse', mime: 'video/mp4', cameraId: CAMERA.id, capturedAt: DAY, window: 'day', quality: 'hd' }, path);

const rowOf = (id: string) => db.media.findOne({ id }).lean<MediaDocument>();

/** The film's bytes as the store holds them now. */
const bytesOf = async (id: string): Promise<string> => {
  const path = join(directory, `${id}.mp4`);
  await media.copyToFile(id, path);
  return path;
};

it('writes a film every browser plays: H.264, 4:2:0, the index first - even of stills in full colour', async () => {
  const still = await fullColourStill();
  const frames = Array.from({ length: 14 }, (_, index) => ({ id: `still-${index}`, capturedAt: new Date(Date.UTC(2026, 9, 4, 12, index * 2)) }));
  const stills = { copyToFile: (_id: string, path: string) => writeFile(path, still) };
  const builder = new TimelapseService(undefined as never, stills as never, undefined as never, undefined as never);
  const encode = (builder as unknown as { encode: (...args: unknown[]) => Promise<boolean> }).encode.bind(builder);

  let track = '';
  let first = false;
  let crf: number | null = null;
  await encode(CAMERA, frames, { quality: 'hd', watermark: false, compose: null }, async (path: string) => {
    track = await trackOf(path);
    first = await indexFirst(path);
    crf = await crfOf(path);
  });

  expect(track).toMatch(/^High,avc1,yuvj?420p$/);
  expect(first).toBe(true);
  // 31 smeared the edges of leaves visibly.
  expect(crf).toBe(23);
});

it.each([
  // As this server wrote them first: libx265 and nothing else said - `hev1`, full colour, the index last.
  ['the first H.265 films', ['-vcodec', 'libx265', '-crf', '30'], /^Rext,hev1,yuvj?444p$/],
  // As the Safari fix wrote them: H.265 named `hvc1`, the index first - which Windows still does not play.
  [
    'the H.265 films packed for Safari',
    ['-vcodec', 'libx265', '-crf', '30', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-movflags', '+faststart'],
    /^Main,hvc1,yuvj?420p$/,
  ],
])('encodes %s again, in place, and reads nothing from the store the next time', async (_, args, before) => {
  const film = await filmOf(args);
  expect(await trackOf(film)).toMatch(before);
  const row = await storedFilm(film);

  await repackOldFilms();

  const after = await rowOf(row.id);
  expect(after?.filmFormat).toBe(FILM_FORMAT);
  const repacked = await bytesOf(row.id);
  expect(await trackOf(repacked)).toMatch(/^High,avc1,yuvj?420p$/);
  expect(await indexFirst(repacked)).toBe(true);
  // As fine as a new film: at 31 a film lost much of what the H.265 one still had.
  expect(await crfOf(repacked)).toBe(23);
  expect(after?.bytes).toBe((await readFile(repacked)).length);

  const read = jest.spyOn(store, 'read');
  const copied = jest.spyOn(store, 'copyToFile');
  await repackOldFilms();
  expect(read).not.toHaveBeenCalled();
  expect(copied).not.toHaveBeenCalled();
});

it("copies an H.264 film of the old app's and only puts its index first", async () => {
  const film = await filmOf(['-vcodec', 'libx264', '-crf', '40', '-pix_fmt', 'yuv420p', '-profile:v', 'main']);
  expect(await indexFirst(film)).toBe(false);
  const row = await storedFilm(film);

  await repackOldFilms();

  expect((await rowOf(row.id))?.filmFormat).toBe(FILM_FORMAT);
  const repacked = await bytesOf(row.id);
  // Copied, not encoded again: the profile it was written with is still there.
  expect(await trackOf(repacked)).toMatch(/^Main,avc1,yuvj?420p$/);
  expect(await indexFirst(repacked)).toBe(true);
});

it('leaves a film nothing can read as it is, and does not fetch it again on the next start', async () => {
  const film = join(directory, 'broken.mp4');
  await writeFile(film, 'not a film');
  const row = await storedFilm(film);

  await repackOldFilms();

  expect((await rowOf(row.id))?.filmFormat).toBe(FILM_UNREADABLE);
  expect(await readFile(await bytesOf(row.id), 'utf8')).toBe('not a film');

  const copied = jest.spyOn(store, 'copyToFile');
  await repackOldFilms();
  expect(copied).not.toHaveBeenCalled();
});

it('leaves the films it wrote itself alone', async () => {
  const film = await filmOf(['-vcodec', 'libx265', '-crf', '30']);
  await media.storeFile(
    { kind: 'timelapse', mime: 'video/mp4', cameraId: CAMERA.id, capturedAt: DAY, window: 'day', quality: 'hd', filmFormat: FILM_FORMAT },
    film,
  );

  const copied = jest.spyOn(store, 'copyToFile');
  await repackOldFilms();
  expect(copied).not.toHaveBeenCalled();
});
