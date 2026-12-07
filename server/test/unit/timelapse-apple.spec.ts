import { jest } from '@jest/globals';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { runFfmpeg } from '@modules/v1/camera/ffmpeg';
import { HEAD_BYTES, isRepacked } from '@modules/v1/camera/film-container';
import { TimelapseService } from '@modules/v1/camera/timelapse.service';

/**
 * Films an iPhone, an iPad and a Mac play. Safari refuses an H.265 track named
 * `hev1`, which is what ffmpeg writes unless told otherwise, and every film
 * stored before was one. New films are packed for it, and the old ones are
 * repacked in place once.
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

/** A film as this server wrote them before: libx265 and nothing else said. */
async function oldFilm(): Promise<string> {
  const still = await fullColourStill();
  for (let index = 1; index <= 14; index++) await writeFile(join(directory, `${index}.jpeg`), still);
  const film = join(directory, 'old.mp4');
  const { error, stderr } = await runFfmpeg(
    ['-framerate', '25', '-f', 'image2', '-i', `${directory}/%d.jpeg`, '-f', 'mp4', '-vcodec', 'libx265', '-crf', '30', film],
    { loglevel: 'error', timeoutMs: 60_000, maxBuffer: 1024 * 1024 },
  );
  if (error) throw new Error(stderr);
  return film;
}

it('writes a film as Safari plays it: hvc1, 4:2:0, the index first - even of stills in full colour', async () => {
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

  // The range is full where the stills' was (`yuvj420p`), which Apple plays as it plays the limited one.
  expect(track).toMatch(/^Main,hvc1,yuvj?420p$/);
  expect(first && isRepacked(first)).toBe(true);
});

it('repacks a film stored before, in place, and leaves it alone the next time', async () => {
  const film = await oldFilm();
  expect(await trackOf(film)).toMatch(/^Rext,hev1,yuvj?444p$/);
  expect(isRepacked(await head(film))).toBe(false);

  const { media, repackOldFilms } = withStoredFilm(film);
  await repackOldFilms();

  expect(media.replaceFile).toHaveBeenCalledTimes(1);
  expect(await trackOf(film)).toMatch(/^Main,hvc1,yuvj?420p$/);
  expect(isRepacked(await head(film))).toBe(true);

  await repackOldFilms();
  expect(media.replaceFile).toHaveBeenCalledTimes(1);
});
