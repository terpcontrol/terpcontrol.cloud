import { jest } from '@jest/globals';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { runFfmpeg } from '@modules/v1/camera/ffmpeg';
import { HEAD_BYTES, playsEverywhere, trackNameOf } from '@modules/v1/camera/film-container';
import { TimelapseService } from '@modules/v1/camera/timelapse.service';

/**
 * Films every browser plays. Safari refused an H.265 track named `hev1`, and
 * Windows plays no H.265 at all without a graphics chip and a Store extension
 * for it, so films are H.264, 4:2:0, with their index first. The films stored
 * before - H.265 with the index last, then H.265 packed for Safari - are
 * encoded again in place once.
 *
 * These run the real ffmpeg, as the other timelapse specs do.
 */

const CAMERA = { id: 'a-camera' } as CameraDocument;

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'timelapse-apple-'));
});
afterEach(() => rm(directory, { recursive: true, force: true }));

/** A still with its colour at full resolution, as a camera other than a Terp Cam may deliver it. */
const fullColourStill = () =>
  sharp({ create: { width: 320, height: 180, channels: 3, background: '#3a6' } })
    .jpeg({ chromaSubsampling: '4:4:4' })
    .toBuffer();

/** The track's name, profile and pixel format, as ffprobe reads them. */
const trackOf = (path: string): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_tag_string,profile,pix_fmt', '-of', 'csv=p=0', path],
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    ),
  );

const head = async (path: string): Promise<Buffer> => (await readFile(path)).subarray(0, HEAD_BYTES);

/** The service with a store of one film, held in a file of this spec's own. */
function withStoredFilm(path: string) {
  const media = {
    storedFilmIds: async () => ['a-film'],
    read: (_id: string, range: { start: number; end: number }) =>
      Readable.from(
        (async function* () {
          yield (await readFile(path)).subarray(range.start, range.end + 1);
        })(),
      ),
    copyToFile: async (_id: string, target: string) => writeFile(target, await readFile(path)),
    replaceFile: jest.fn(async (_id: string, source: string): Promise<boolean> => {
      await writeFile(path, await readFile(source));
      return true;
    }),
  };
  const timelapse = new TimelapseService(undefined as never, media as never, undefined as never, undefined as never);
  const repackOldFilms = (timelapse as unknown as { repackOldFilms: () => Promise<void> }).repackOldFilms.bind(timelapse);
  return { media, repackOldFilms };
}

/** A film of 14 full-colour stills, encoded with nothing else said than `args`. */
async function filmOf(name: string, args: string[]): Promise<string> {
  const still = await fullColourStill();
  for (let index = 1; index <= 14; index++) await writeFile(join(directory, `${index}.jpeg`), still);
  const film = join(directory, name);
  const { error, stderr } = await runFfmpeg(['-framerate', '25', '-f', 'image2', '-i', `${directory}/%d.jpeg`, '-f', 'mp4', ...args, film], {
    loglevel: 'error',
    timeoutMs: 60_000,
    maxBuffer: 1024 * 1024,
  });
  if (error) throw new Error(stderr);
  return film;
}

it('writes a film every browser plays: H.264, 4:2:0, the index first - even of stills in full colour', async () => {
  const still = await fullColourStill();
  const frames = Array.from({ length: 14 }, (_, index) => ({ id: `still-${index}`, capturedAt: new Date(Date.UTC(2026, 9, 4, 12, index * 2)) }));
  const media = { copyToFile: (_id: string, path: string) => writeFile(path, still) };
  const timelapse = new TimelapseService(undefined as never, media as never, undefined as never, undefined as never);
  const encode = (timelapse as unknown as { encode: (...args: unknown[]) => Promise<boolean> }).encode.bind(timelapse);

  let track = '';
  let first: Buffer | null = null;
  await encode(CAMERA, frames, { quality: 'hd', watermark: false, compose: null }, async (path: string) => {
    track = await trackOf(path);
    first = await head(path);
  });

  expect(track).toMatch(/^High,avc1,yuvj?420p$/);
  expect(first && trackNameOf(first)).toBe('avc1');
  expect(first && playsEverywhere(first)).toBe(true);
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
])('encodes %s again, in place, and leaves them alone the next time', async (_, args, before) => {
  const film = await filmOf('old.mp4', args);
  expect(await trackOf(film)).toMatch(before);
  expect(playsEverywhere(await head(film))).toBe(false);

  const { media, repackOldFilms } = withStoredFilm(film);
  await repackOldFilms();

  expect(media.replaceFile).toHaveBeenCalledTimes(1);
  expect(await trackOf(film)).toMatch(/^High,avc1,yuvj?420p$/);
  expect(playsEverywhere(await head(film))).toBe(true);

  await repackOldFilms();
  expect(media.replaceFile).toHaveBeenCalledTimes(1);
});

it("copies an H.264 film of the old app's and only puts its index first", async () => {
  const film = await filmOf('old-app.mp4', ['-vcodec', 'libx264', '-crf', '40', '-pix_fmt', 'yuv420p', '-profile:v', 'main']);
  expect(trackNameOf(await head(film))).toBeNull();

  const { media, repackOldFilms } = withStoredFilm(film);
  await repackOldFilms();

  expect(media.replaceFile).toHaveBeenCalledTimes(1);
  // Copied, not encoded again: the profile it was written with is still there.
  expect(await trackOf(film)).toMatch(/^Main,avc1,yuvj?420p$/);
  expect(playsEverywhere(await head(film))).toBe(true);
});
