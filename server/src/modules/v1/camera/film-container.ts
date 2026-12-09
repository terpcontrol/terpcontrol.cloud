import { execFile } from 'node:child_process';

/**
 * How a film is encoded and packed so that every browser plays it: Safari on
 * an iPhone, an iPad and a Mac, and Chrome, Edge and Firefox on Windows.
 *
 * - **H.264, not H.265.** Windows plays H.265 only with a graphics chip that
 *   decodes it and, in Edge and Firefox, the HEVC extension from the Microsoft
 *   Store, which costs money and is not there on a new PC: the film loaded and
 *   stayed black. H.264 plays in every browser. At `-crf 31` a film looks as the
 *   H.265 one at `-crf 30` did and is about a quarter larger (a real grow day,
 *   758 stills at 1920x1080: 14.2 MB instead of 11.3 MB, the same SSIM).
 * - **4:2:0.** A JPEG may carry its colour at full resolution (4:4:4 or 4:2:2),
 *   and the encoder then writes a profile (High 4:4:4) that no browser decodes.
 *   The camera stills are 4:2:0, a still from another camera need not be.
 * - **`avc1`**, the name Safari wants. ffmpeg writes it for H.264 anyway; for
 *   H.265 it wrote `hev1`, which Safari refused outright - said here so that a
 *   change of codec does not lose it again.
 * - **The index first** (`+faststart`). Not needed - ranges are served - but a
 *   film whose index sits behind tens of megabytes of picture has to be asked
 *   for twice before it can start.
 */
export const PLAYABLE_EVERYWHERE = ['-vcodec', 'libx264', '-crf', '31', '-pix_fmt', 'yuv420p', '-tag:v', 'avc1', '-movflags', '+faststart'];

/** Enough of a film's start to read its index down to the name of its track; that lies a few hundred bytes in once the index is first. */
export const HEAD_BYTES = 4096;

/** The boxes from the top of a film down to the one that names its track. */
const TO_THE_TRACK = ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd'];

/**
 * The name of a film's first track (`avc1`, `hvc1`, `hev1`), read off its
 * first bytes by walking its boxes; null where the index does not lie within
 * them - ffmpeg puts it last unless told otherwise.
 */
export const trackNameOf = (head: Buffer): string | null => {
  let from = 0;
  let to = head.length;

  for (const wanted of TO_THE_TRACK) {
    let found = false;
    for (let at = from; at + 8 <= to;) {
      const size = head.readUInt32BE(at);
      const type = head.toString('latin1', at + 4, at + 8);
      if (type === 'mdat') return null;
      if (type === wanted) {
        // `stsd` is a full box: version and flags, then the number of entries, then the first entry.
        from = at + 8 + (wanted === 'stsd' ? 8 : 0);
        to = Math.min(at + (size < 8 ? head.length : size), head.length);
        found = true;
        break;
      }
      // 1 is a 64-bit size, 0 "to the end of the file": neither is a box the index could follow within the head.
      if (size < 8) return null;
      at += size;
    }
    if (!found) return null;
  }

  return from + 8 <= head.length ? head.toString('latin1', from + 4, from + 8) : null;
};

/**
 * Whether a film is encoded and packed the way `PLAYABLE_EVERYWHERE` does it:
 * an H.264 track with its index first. No film this server wrote before was -
 * they were H.265, the first ones with the index last - and every film written
 * since is, so it tells them apart without reading the film.
 */
export const playsEverywhere = (head: Buffer): boolean => trackNameOf(head) === 'avc1';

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
 * What ffmpeg is told to repack a film written before `PLAYABLE_EVERYWHERE`:
 * an H.264 track in 4:2:0 (the old app's) is copied and only given its index
 * first, anything else - the H.265 films, H.264 in full colour - is encoded
 * again.
 */
export const repackArguments = (track: Track): string[] => {
  if (track.codec === 'h264' && (track.pixelFormat === 'yuv420p' || track.pixelFormat === 'yuvj420p'))
    return ['-c', 'copy', '-tag:v', 'avc1', '-movflags', '+faststart'];
  return PLAYABLE_EVERYWHERE;
};
