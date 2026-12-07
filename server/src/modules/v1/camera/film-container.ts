import { execFile } from 'node:child_process';

/**
 * How a film is packed so that Safari - on an iPhone, an iPad and a Mac - plays
 * it, which is the one browser that is particular about it.
 *
 * - **`hvc1`, not `hev1`.** ffmpeg names an H.265 track `hev1` unless told
 *   otherwise, and Apple's player refuses a track of that name outright: the
 *   film loaded, showed no picture and never started. Renaming it is enough -
 *   the same bytes under `hvc1` play (checked with AVFoundation, the player
 *   under Safari, on a film of a real camera).
 * - **4:2:0.** A JPEG may carry its colour at full resolution (4:4:4 or 4:2:2),
 *   and libx265 then writes the range-extension profile, which no Apple device
 *   decodes. The camera stills are 4:2:0, a still from another camera need not be.
 * - **The index first** (`+faststart`). Not needed - ranges are served - but a
 *   film whose index sits behind tens of megabytes of picture has to be asked
 *   for twice before it can start.
 */
export const APPLE_PLAYABLE = ['-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-movflags', '+faststart'];

/** Enough of a film's start to read its first boxes; the boxes before the index are a few dozen bytes once a film is repacked. */
export const HEAD_BYTES = 256;

/**
 * Whether a film is packed the way `APPLE_PLAYABLE` packs it, read off its
 * first bytes: its index (`moov`) comes before its picture (`mdat`). No film
 * this server wrote before had it there - ffmpeg puts the index last unless
 * told otherwise - and every film written since has, so it tells the two apart
 * without reading the film.
 */
export const isRepacked = (head: Buffer): boolean => {
  for (let at = 0; at + 8 <= head.length;) {
    const size = head.readUInt32BE(at);
    const type = head.toString('latin1', at + 4, at + 8);
    if (type === 'moov') return true;
    if (type === 'mdat') return false;
    // 1 is a 64-bit size, 0 "to the end of the file": neither is a box the index could follow within the head.
    if (size < 8) return false;
    at += size;
  }
  return false;
};

interface Track {
  codec: string;
  pixelFormat: string;
}

/** The film's picture, as ffprobe reads it; null where there is none. */
export const videoTrackOf = (path: string): Promise<Track | null> =>
  new Promise(resolve =>
    execFile(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt', '-of', 'csv=p=0', path],
      { timeout: 60_000 },
      (error, stdout) => {
        const [codec, pixelFormat] = String(stdout).trim().split(',');
        resolve(error || !codec ? null : { codec, pixelFormat: pixelFormat ?? '' });
      },
    ),
  );

/**
 * What ffmpeg is told to repack a film written before `APPLE_PLAYABLE`: the
 * track copied and renamed where its picture is 4:2:0, encoded again where it
 * is not - no Apple device would play it however it is named - and a film
 * that is no H.265 (the old app's) only given its index first, which is also
 * what marks it as done.
 */
export const repackArguments = (track: Track): string[] => {
  if (track.codec !== 'hevc') return ['-c', 'copy', '-movflags', '+faststart'];
  if (track.pixelFormat === 'yuv420p' || track.pixelFormat === 'yuvj420p') return ['-c', 'copy', '-tag:v', 'hvc1', '-movflags', '+faststart'];
  return ['-c:v', 'libx265', '-crf', '30', ...APPLE_PLAYABLE];
};
