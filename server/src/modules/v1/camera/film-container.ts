import { execFile } from 'node:child_process';

/**
 * How a film is encoded and packed so that every browser plays it: Safari on
 * an iPhone, an iPad and a Mac, and Chrome, Edge and Firefox on Windows.
 *
 * - **H.264, not H.265.** Windows plays H.265 only with a graphics chip that
 *   decodes it and, in Edge and Firefox, the HEVC extension from the Microsoft
 *   Store, which costs money and is not there on a new PC: the film loaded and
 *   stayed black. H.264 plays in every browser.
 * - **`-crf 23` for a new film**, x264's own default. At 31 - which matched
 *   the H.265 films at 30 - the edges of leaves smeared visibly (VMAF 75 against
 *   the stills); at 23 a film is close to its stills (VMAF 95) and about three
 *   times as large: a real grow day, 758 stills at 1920x1080, ~40 MB instead of
 *   14 MB. 20 (VMAF 98) would make the film as large as its stills.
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
export const PLAYABLE_EVERYWHERE = ['-vcodec', 'libx264', '-crf', '23', '-pix_fmt', 'yuv420p', '-tag:v', 'avc1', '-movflags', '+faststart'];

/**
 * How an H.265 film stored before is encoded again (`repackArguments`): as a
 * new film, but at `-crf 31`. Its picture lost its detail when it was first
 * encoded; a finer setting would make the film larger and bring none of it
 * back, and 31 keeps what is there as well as the H.265 film at 30 did.
 */
export const REPACKED_FILM = ['-vcodec', 'libx264', '-crf', '31', '-pix_fmt', 'yuv420p', '-tag:v', 'avc1', '-movflags', '+faststart'];

/**
 * The format a film row says its bytes are in (`MediaDocument.filmFormat`):
 * `FILM_FORMAT` is what `PLAYABLE_EVERYWHERE` writes. A row without one holds
 * a film from before - H.265 or the old app's - which the builder encodes again
 * once (`repackOldFilms`). The row says it rather than the film's own first
 * bytes so that a start reads nothing from the image store once every film
 * is done: reading them was a request to GridFS or S3 per film on every start.
 * A later change of format takes the next number, and the films stored before
 * it are encoded again in the same way.
 */
export const FILM_FORMAT = 1;

/** A film ffprobe or ffmpeg could not read when it was to be repacked: left as it is, and not fetched again on every start. */
export const FILM_UNREADABLE = 0;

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
 * again (`REPACKED_FILM`).
 */
export const repackArguments = (track: Track): string[] => {
  if (track.codec === 'h264' && (track.pixelFormat === 'yuv420p' || track.pixelFormat === 'yuvj420p'))
    return ['-c', 'copy', '-tag:v', 'avc1', '-movflags', '+faststart'];
  return REPACKED_FILM;
};
