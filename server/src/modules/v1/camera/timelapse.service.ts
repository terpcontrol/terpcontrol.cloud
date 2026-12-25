import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { tmpdir } from 'node:os';
import { join } from 'path';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { MediaQuality, SeriesPoint, TimelapseCreate } from '@fg2/shared-types/v1';
import { RENDER_FAILURE_TEXT } from '@fg2/shared-types/v1-schemas';
import { logger } from '@utils/logger';
import { BackgroundWork } from '@common/background-work';
import { CameraStay, placesOf, staysIn, staysOf } from '@common/v1/camera-placements';
import { badRequest, forbidden, unprocessable } from '@common/v1/problem';
import { Span } from '@common/v1/range';
import { isDuplicateKey } from '@database/duplicate-key';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { isKept, isRolling, partsOfWeeks, periodAround, periodBefore, RollingWindow, SHORTEST_FILM_SECONDS, STILL_GOING } from './film-periods';
import { CamerasService } from './cameras.service';
import { EntitlementService } from './entitlement.service';
import { runFfmpeg } from './ffmpeg';
import { FILM_FORMAT, FILM_UNREADABLE, PLAYABLE_EVERYWHERE, repackArguments, videoTrackOf } from './film-container';
import { GrowStay } from '../grow/grow-phases';
import { FilmSpan, LitPosition, MediaPosition, MediaService } from './media.service';
import { THINNING_TIERS } from './still-thinning';
import { TimelapseContextService } from './timelapse-context.service';
import {
  DEFAULT_ASPECT,
  DEFAULT_OVERLAYS,
  FrameSize,
  INK,
  OverlayFrame,
  PANEL,
  TEXT_FAMILY,
  composeFrame,
  overlayLayer,
  sizeFor,
  wasDark,
} from './timelapse-overlays';

/**
 * Rolls a camera's stills up into the films a client plays back, renders the
 * ones somebody asked for, and thins the stills themselves out as they age - a
 * year of full-resolution frames every thirty seconds is not worth keeping once
 * the films made from them exist.
 *
 * Everything here is per camera, so two cameras in one tent each keep their own
 * day, week and month - and per place: a camera that moves begins its films
 * anew, because a film shows a place to the people of that place. Only a film
 * somebody asked for may show several, and is then for whoever has them all.
 *
 * A week a grow stood in a place for only a part of - it began, ended or moved
 * in it - has a second film, of that part (Chris, 2026-12-24): whoever reads a
 * grow from outside is played only what lies wholly inside one of its stays,
 * and the week's own shows the days around it too. That one is left as it is,
 * so nothing it shows can be lost by it.
 *
 * Every phase of a grow has a film too, from its first instant to its last, kept
 * up to the day while it goes on (Chris, 2026-12-25): no week begins or ends
 * where a phase does, so a chapter of the diary told by weeks showed days of the
 * phases around it. A camera taken off the account has those films as well.
 *
 * So has the grow as a whole: the films of its phases one after another are no film of it, as each is cut to a minute of
 * its own, so two weeks of drying played as long as two months of flowering. Asked for, such a film is part of Premium,
 * and so is the one kept: without it the phases are played.
 */

const MS_IN_A_DAY = 24 * 60 * 60 * 1000;

const BUILD_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How long a film somebody just asked for waits before the queue is taken. The
 * builder's own beat is hourly, which is right for the rolling films and far
 * too slow for a person watching the job they started, so a render that is
 * queued wakes the drain; the hourly pass keeps its place either way.
 */
const QUEUE_WAKE_MS = 2000;
const THIN_INTERVAL_MS = MS_IN_A_DAY;

/** How long the builder leaves a film alone that failed for it too: one that always fails costs an encode a day, not one an hour. */
const RETRY_INTERVAL_MS = MS_IN_A_DAY;

/** How many pictures a sweep removes in one round trip. */
const DELETE_BATCH = 500;

/** What a still is kept for when nothing says otherwise, which is what this server has always kept. */
const STILL_RETENTION_DAYS = 3 * 365;

/** What a film plays at unless it was asked for at another rate; a request at this rate is the plain film. */
const DEFAULT_FRAME_RATE = 25;

/** Half a second of film. Fewer frames than this is a flicker, not a timelapse. */
const MINIMUM_FRAMES = Math.ceil(DEFAULT_FRAME_RATE / 2);

/** The least a film kept of a phase or a grow is made of: a shorter one is told nowhere, and would only stand where one can be made. */
const MINIMUM_PHASE_FRAMES = Math.ceil((SHORTEST_FILM_SECONDS - 0.5) * DEFAULT_FRAME_RATE);

const DAY_FRAME_INTERVAL_MS = 2 * 60 * 1000;

/**
 * The three rolling films. The weekly and monthly ones cover far more frames
 * than the daily one, so rebuilding them every time a single new still arrives
 * wastes CPU for little visible benefit: each is only rebuilt once enough new
 * frames have arrived since the last rebuild.
 */
const ROLLING: { window: RollingWindow; frameIntervalMs: number; refreshMs: number }[] = [
  { window: 'day', frameIntervalMs: DAY_FRAME_INTERVAL_MS, refreshMs: 60 * 60 * 1000 },
  { window: 'week', frameIntervalMs: 7 * DAY_FRAME_INTERVAL_MS, refreshMs: 4 * 60 * 60 * 1000 },
  { window: 'month', frameIntervalMs: 30 * DAY_FRAME_INTERVAL_MS, refreshMs: 12 * 60 * 60 * 1000 },
];

const WEEKLY = ROLLING.find(rolling => rolling.window === 'week')!;

/**
 * How much of an open phase goes by before its film is made again: a sixtieth of what it has lasted, no sooner than a
 * day's film and no later than a month's. It is read and encoded whole every time, and the longer it is the less an hour
 * adds to it.
 */
const phaseRefreshMs = (lastedMs: number): number => Math.min(Math.max(lastedMs / 60, 60 * 60 * 1000), 12 * 60 * 60 * 1000);

/** How long one pass makes films of phases that are over; an install new to them has years of those, and the next day's film waits for the pass to end. */
const PAST_PHASES_MS = 15 * 60 * 1000;

/** The least share of a phase's pictures taken in the light for its film to show those alone; drying hangs in the dark. */
const LIT_SHARE = 1 / 4;

/** How much of a phase the light output is read for at once, where a still does not say itself whether it was lit: finer steps than a phase whole. */
const LIGHT_READ_MS = 3 * MS_IN_A_DAY;

/** How many queued renders one pass takes on: a render is minutes of ffmpeg, and the rolling films wait behind it. */
const RENDERS_PER_PASS = 3;

/** What ffmpeg is told; `size` is the shape a composed film was asked for and is absent on the rolling ones. */
interface FfmpegOptions {
  quality: MediaQuality;
  watermark: string | null;
  framesPerSecond?: number;
  size?: FrameSize;
  /** Frames of more than one size, each fitted into this one rather than stretched to the first. */
  fit?: FrameSize;
}

/**
 * What one film is made of. `compose` is what the composer adds: the camera
 * shown beside this one - `null` for a film of one - and the layer drawn over
 * each frame.
 */
interface EncodeOptions extends Omit<FfmpegOptions, 'watermark'> {
  watermark: boolean;
  compose: {
    beside: MediaPosition[] | null;
    layer: (frame: OverlayFrame) => string | null;
    tolerance: number;
  } | null;
}

/** The pictures a diary holds on to, asked for at most once by the sweeps of one pass. */
type Held = () => Promise<Set<string>>;

/**
 * The longer edge an `sd` render is scaled to, which is its width for a camera
 * the right way round and its height for one turned into portrait. `hd` keeps
 * the frames at the size the camera delivered them.
 */
const SD_EDGE = 1280;

@Injectable()
export class TimelapseService implements OnModuleInit, OnApplicationShutdown {
  private lastThinningRun = 0;
  // The hourly pass and a film somebody just asked for both drain the queue,
  // and a job read by both would be rendered twice.
  private draining = false;
  // The films a stopped server left half made are queued again once per start.
  private resumed = false;
  // When the builder last tried a film whose row says it failed, by its id.
  private readonly retried = new Map<string, number>();
  // The films stored before they played in every browser are repacked once per start; see `repackOldFilms`.
  private repacked = false;
  // The films of phases being made, one camera after another.
  private filmingPhases: Promise<void> = Promise.resolve();
  private readonly work = new BackgroundWork();
  // Counted up whenever stills of a camera are deleted, so a film encoded from
  // frames read before that is not stored after it.
  private readonly erasures = new Map<string, number>();

  constructor(
    private readonly cameras: CamerasService,
    private readonly media: MediaService,
    private readonly entitlement: EntitlementService,
    private readonly context: TimelapseContextService,
  ) {}

  public onModuleInit(): void {
    this.work.loop('The timelapse builder', () => this.pass(), 60_000, BUILD_INTERVAL_MS);
  }

  public onApplicationShutdown(): void {
    logger.info('Stopping the timelapse builder');
    this.work.stop();
  }

  /** A film was asked for: the queue is taken now rather than on the next hourly pass. */
  public renderQueued(): void {
    this.work.schedule('A film somebody asked for', () => this.drainTheQueue(), QUEUE_WAKE_MS);
  }

  /** The films kept of this camera's phases are not what they should be any more: they are looked at now, not on the next pass. */
  public phasesToFilm(camera: CameraDocument): void {
    const film = async (): Promise<void> => {
      // The time it may take is counted from when it is its turn.
      await this.filmingPhases;
      await this.filmPhases(camera, Date.now() + PAST_PHASES_MS);
    };
    this.work.schedule('The films of the phases of one camera', film, QUEUE_WAKE_MS);
  }

  private async pass(): Promise<void> {
    // What somebody is waiting for goes first; the rolling films are nobody's
    // stopwatch.
    await this.drainTheQueue();

    const shouldThin = Date.now() - this.lastThinningRun >= THIN_INTERVAL_MS;
    const held = this.heldOnce();

    for (const camera of await this.cameras.all()) {
      // As in the poller: a pass walks every camera and runs ffmpeg as it
      // goes, so it has to notice the server stopping around it.
      if (this.work.isStopped) break;

      if (camera.removedAt === null) {
        const zone = await this.cameras.zoneOf(camera);
        for (const rolling of ROLLING) {
          await this.buildRolling(camera, rolling, zone);
        }
      }

      // A camera that is gone keeps its pictures, so they are still thinned
      // and still swept: what stops is only the rolling films.
      await this.sweep(camera, held);
      if (shouldThin) await this.thin(camera, held);
    }

    if (shouldThin) this.lastThinningRun = Date.now();

    const pastPhasesUntil = Date.now() + PAST_PHASES_MS;
    // Of a camera that is gone too: its pictures are kept, and the diary of what it saw is read on.
    for (const camera of await this.cameras.all()) {
      if (this.work.isStopped) break;
      await this.filmPartsOfWeeks(camera);
      await this.filmPhases(camera, pastPhasesUntil);
    }

    // Last: encoding the stored films again takes hours on a large install the
    // first time, and the rolling films, thinning and sweeps should not wait
    // for it.
    if (!this.repacked && !this.work.isStopped) {
      await this.repackOldFilms();
      this.repacked = true;
    }
  }

  // -------------------------------------------------------------------------
  // The rolling day, week and month
  // -------------------------------------------------------------------------

  /**
   * Rebuilds this camera's film of the given window, walking back through the
   * periods until it meets one that is already up to date. The open period is
   * the one that keeps growing, so only it is held to the refresh interval; a
   * period that has closed is rebuilt once, as soon as it is complete.
   */
  private async buildRolling(camera: CameraDocument, rolling: (typeof ROLLING)[number], zone: string | null): Promise<void> {
    const open = periodAround(rolling.window, new Date(), zone);

    for (let period = open; ; period = periodBefore(rolling.window, period, zone)) {
      let built = false;
      for (const spaceId of placesOf(staysOf(camera, period))) {
        if (this.work.isStopped) return;
        if (await this.buildRollingIn(spaceId, camera, rolling, period, period === open)) built = true;
      }
      if (!built) return;
    }
  }

  /**
   * The films of the weeks a grow stood in a place for only a part of, each of that part, beside the week's own. Every
   * stay is looked at on every pass, as its ends may have been put into another week. Only where the week's own runs
   * across an end of the part: one that does not shows nothing but the grow, was never made, or was swept.
   */
  private async filmPartsOfWeeks(camera: CameraDocument): Promise<void> {
    const zone = await this.cameras.zoneOf(camera);
    const keptSince = this.stillsKeptSince(camera);

    for (const spaceId of placesOf(staysOf(camera))) {
      if (spaceId === null) continue;
      for (const part of partsOfWeeks(await this.context.growStaysIn(spaceId), zone)) {
        if (this.work.isStopped) return;
        const isOpen = part.endsAt.getTime() > Date.now();
        // A part that is over is looked at once a day: what could not be filmed of it is not tried every hour.
        const tried = `${camera.id} ${spaceId} ${part.startsAt.toISOString()} ${part.endsAt.toISOString()}`;
        if (part.startsAt <= keptSince || (!isOpen && Date.now() - (this.retried.get(tried) ?? 0) < RETRY_INTERVAL_MS)) continue;
        if (!(await this.media.hasFilmAcross(camera.id, 'week', spaceId, [part.startsAt, part.endsAt]))) continue;

        if (!isOpen) this.retried.set(tried, Date.now());
        try {
          await this.buildRollingIn(spaceId, camera, WEEKLY, part, isOpen, true);
        } catch (error) {
          logger.error(`The film of a grow's part of a week could not be made for camera ${camera.id}: ${error}`);
        }
      }
    }
  }

  /**
   * The film of every phase a grow went through in front of this camera, one per place it stood in meanwhile. Phases are
   * put right afterwards - begun a day earlier, taken back, the grow deleted -, so each pass works out anew which films
   * there should be, and one that is of no phase any more goes. Those of phases that are over are begun only up to
   * `pastOnesUntil`, and the rest left to the next pass. The film of every whole grow is kept the same way.
   */
  private async filmPhases(camera: CameraDocument, pastOnesUntil = Infinity): Promise<void> {
    // The hourly pass, stills just deleted and a setting may all ask for them, and a film made twice at once would be
    // stored twice. The camera is read again after the wait: its setting may have been changed meanwhile.
    const before = this.filmingPhases;
    const filming = before.then(async () => this.filmPhasesNow((await this.cameras.byId(camera.id)) ?? camera, pastOnesUntil));
    this.filmingPhases = filming.catch(() => undefined);
    return filming;
  }

  private async filmPhasesNow(camera: CameraDocument, pastOnesUntil: number): Promise<void> {
    const keptSince = this.keptSince(camera);
    const wanted = new Map<string, readonly CameraStay[]>();
    const spans: KeptStretch[] = [];

    for (const spaceId of placesOf(staysOf(camera))) {
      if (spaceId === null) continue;
      const now = new Date();
      const phases = (await this.context.phasesIn(spaceId, now)).map(stay => ({ ...stay, window: 'phase' as const, grow: null }));
      const grows = (await this.context.wholeGrowsIn(spaceId, now)).map(stay => ({ ...stay, window: 'grow' as const, grow: stay }));
      for (const { startsAt, endsAt, window, grow } of [...phases, ...grows]) {
        if (this.work.isStopped) return;
        const period = { startsAt, endsAt: endsAt ?? STILL_GOING };
        const stays = staysIn(camera, [spaceId], period);
        if (stays.length === 0) continue;

        const span = { cameraId: camera.id, window, capturedAt: stays[0].startsAt, spanEndsAt: period.endsAt };
        // Two grows side by side that went through a phase together share its film.
        const key = keyOfKept(span);
        if (wanted.has(key)) continue;
        wanted.set(key, stays);
        spans.push({ spaceId, span, period, stays, grow, isOver: endsAt !== null });
      }
    }

    await this.keepWhatIsGone(camera.id, spans);
    for (const { spaceId, span, period, stays, grow, isOver } of spans) {
      if (this.work.isStopped) return;
      // Made again it would lack the pictures retention has taken, or be swept at once.
      if (span.capturedAt <= keptSince) continue;
      if (isOver && Date.now() >= pastOnesUntil) continue;
      if (span.window === 'grow' && !this.entitlement.isEntitled(camera)) continue;

      try {
        await this.filmPhase(camera, spaceId, span, period, stays, grow);
      } catch (error) {
        logger.error(`The film of a ${span.window} could not be made for camera ${camera.id}: ${error}`);
      }
    }

    await this.dropFilmsOfNoPhase(camera, wanted, keptSince);
  }

  /**
   * A phase or a grow that ends, or whose end is put elsewhere, is another span, whose film is made anew. Of one retention
   * has taken pictures of, that would lack its beginning: it is the film of the new span as it is, where it is of no other
   * any more, shows nothing past this one, and shows as much as the pictures there still are.
   */
  private async keepWhatIsGone(cameraId: string, spans: readonly KeptStretch[]): Promise<void> {
    const films = await this.media.keptFilmsOf(cameraId);
    const wanted = new Set(spans.map(({ span }) => keyOfKept(span)));
    const there = new Set(films.map(keyOfKept));
    const gone = films
      .filter(film => film.picturesGone && film.endsAt && !wanted.has(keyOfKept(film)))
      .sort((one, other) => other.endsAt!.getTime() - one.endsAt!.getTime());
    if (gone.length === 0) return;

    for (const { span, spaceId, stays } of spans) {
      if (there.has(keyOfKept(span))) continue;
      const over = stays[stays.length - 1].endsAt;
      const film = gone.find(
        one =>
          one.window === span.window &&
          one.capturedAt.getTime() === span.capturedAt.getTime() &&
          one.filmedIn?.includes(spaceId) &&
          one.endsAt! <= over,
      );
      if (!film) continue;
      const still = { cameraId, kind: 'still' as const, stays };
      const [first, [newest]] = await Promise.all([this.media.firstPosition(still), this.media.latestPositions(still, 1)]);
      const left = first && newest ? newest.capturedAt.getTime() - first.capturedAt.getTime() : 0;
      if (left > film.endsAt!.getTime() - (film.framesFrom ?? film.capturedAt).getTime()) continue;

      gone.splice(gone.indexOf(film), 1);
      await this.media.moveSpanEnd(film.id, span.spanEndsAt);
    }
  }

  /** `grow` is the grow it is the whole of, null for a phase. */
  private async filmPhase(
    camera: CameraDocument,
    spaceId: string,
    span: FilmSpan & { spanEndsAt: Date },
    period: Span,
    stays: readonly CameraStay[],
    grow: GrowStay | null,
  ): Promise<void> {
    const withNights = camera.phaseFilmNights === true;
    const tried = triedAs(camera.id, span, withNights);
    // Over for this camera also where it was taken elsewhere, or off the account, while the phase goes on.
    const over = stays[stays.length - 1].endsAt;
    const isOpen = camera.removedAt === null && over.getTime() > Date.now();

    const filmed = grow && (await this.filmedFor(grow.stays));

    for (let again = true; again && !this.work.isStopped;) {
      again = false;
      const [newest] = await this.media.latestPositions({ cameraId: camera.id, kind: 'still', stays }, 1);
      const first = await this.media.firstPosition({ cameraId: camera.id, kind: 'still', stays });
      if (!newest || !first) return;

      const [existing] = await this.media.filmsOfSpan(span);
      // From its first picture on: a camera hung up as the phase was nearly over would else show a few frames of it.
      const lasted = newest.capturedAt.getTime() - first.capturedAt.getTime();
      const interval = frameIntervalOf(filmed ?? lasted, DEFAULT_FRAME_RATE);
      const due = isOpen ? Math.max(phaseRefreshMs(lasted), interval) : interval;
      const reaches = existing ? coveredBy(existing) : null;
      // Made again it would lack its beginning, which retention has taken; only one that shows another place goes all the same.
      if (existing?.picturesGone && reaches && reaches < over) return;
      const reached = (existing?.withNights === true) === withNights ? reaches : null;
      // One that runs past the camera's stay was made as the camera was moved, and shows the place it came to.
      const covered = reached && reached < over && !(grow && outOfPace(existing, interval, grow.over)) ? reached : null;
      if (covered && newest.capturedAt.getTime() - covered.getTime() < due) return;
      if (Date.now() - (this.retried.get(tried) ?? 0) < (isOpen ? due : RETRY_INTERVAL_MS)) return;
      this.retried.set(tried, Date.now());

      const erasure = this.erasureOf(camera.id);
      const { all, frames } = await this.framesOfPhase(camera, stays, interval, grow?.phasesFrom ?? []);
      if (frames.length < MINIMUM_PHASE_FRAMES) return;
      const quality = this.entitlement.isEntitled(camera) ? 'hd' : 'sd';
      const made = await this.encode(camera, frames, { quality, watermark: this.entitlement.watermarks(camera), compose: null }, async path => {
        // As with the rolling films: stills deleted while it was encoded may be in it.
        if (this.erasureOf(camera.id) !== erasure) {
          again = true;
          return;
        }
        if (!(await this.stoodSo(camera.id, spaceId, period, stays))) return;

        await this.media.deleteMany((await this.media.filmsOfSpan(span)).map(film => film.id));
        await this.media.storeFile(
          {
            kind: 'timelapse',
            mime: 'video/mp4',
            cameraId: span.cameraId,
            window: span.window,
            capturedAt: span.capturedAt,
            spanEndsAt: span.spanEndsAt,
            withNights,
            ...(grow ? { framesEvery: interval } : {}),
            framesFrom: frames[0].capturedAt,
            filmedIn: [spaceId],
            // The last picture looked at, also where it was dark and left out: the film has come that far.
            endsAt: all[all.length - 1].capturedAt,
            quality,
            lengthSeconds: Math.round(frames.length / DEFAULT_FRAME_RATE),
            filmFormat: FILM_FORMAT,
          },
          path,
        );
      });
      if (made) this.retried.delete(tried);
    }
  }

  /**
   * How long a grow was filmed, by whichever camera in whichever of its places: what the films of it share a minute by.
   * Counted from its first picture, as a grow of months whose camera came for the last weeks would else be a few seconds.
   */
  private async filmedFor(grow: GrowStay['stays']): Promise<number> {
    const cameras = await this.cameras.everIn(grow.map(stay => stay.spaceId));
    const filters = cameras.flatMap(({ id, ...camera }) =>
      grow.flatMap(({ spaceId, startsAt, endsAt }) => {
        const stays = staysIn(camera, [spaceId], { startsAt, endsAt: endsAt ?? STILL_GOING });
        return stays.length > 0 ? [{ cameraId: id, kind: 'still' as const, stays }] : [];
      }),
    );
    const ends = await Promise.all(
      filters.flatMap(filter => [this.media.firstPosition(filter), this.media.latestPositions(filter, 1).then(([one]) => one)]),
    );
    const times = ends.flatMap(one => (one ? [one.capturedAt.getTime()] : []));
    return times.length > 0 ? Math.max(...times) - Math.min(...times) : 0;
  }

  /**
   * Whether the camera still stood as it did when the frames of a film were chosen. A pass takes long, and one moved
   * meanwhile delivered pictures of another place, which are not for everybody who may see this one: the film is left to
   * the next pass.
   */
  private async stoodSo(cameraId: string, spaceId: string | null, period: Span, stays: readonly CameraStay[]): Promise<boolean> {
    const camera = await this.cameras.byId(cameraId);
    const now = camera ? staysIn(camera, [spaceId], period) : [];
    return (
      now.length === stays.length && now.every((stay, index) => +stay.startsAt === +stays[index].startsAt && +stay.endsAt === +stays[index].endsAt)
    );
  }

  /**
   * The films kept of a stretch that is no phase any more: its start or end was put elsewhere, it ended, the grow went.
   * One stays as long as a phase it reaches into has no film of its own yet, or where it could not be made again. The
   * same goes for those of whole grows, which stand in for no phase's nor a phase's for theirs.
   */
  private async dropFilmsOfNoPhase(camera: CameraDocument, wanted: ReadonlyMap<string, readonly CameraStay[]>, keptSince: Date): Promise<void> {
    const films = await this.media.keptFilmsOf(camera.id);
    const there = new Set(films.map(keyOfKept));
    const missing = [...wanted].filter(([key]) => !there.has(key));

    for (const film of films) {
      if (wanted.has(keyOfKept(film)) || film.capturedAt <= keptSince) continue;
      const reachesInto = missing
        .filter(([key]) => key.startsWith(`${film.window} `))
        .map(([, stays]) => stays)
        .filter(stays => stays.some(stay => film.capturedAt < stay.endsAt && (film.endsAt ?? film.capturedAt) > stay.startsAt));
      // A phase with too few pictures never gets a film, and holds none back.
      const coming = await Promise.all(reachesInto.map(stays => this.filmable(camera.id, stays, 0, MINIMUM_PHASE_FRAMES)));
      if (!coming.includes(true)) await this.media.delete(film.id);
    }
  }

  /**
   * The frames of a phase: those taken in the light, so weeks of days do not flicker through as many nights - and all of
   * them where the camera is set to show the nights, or the light was hardly ever on, as while drying. `all` is what
   * they were chosen from.
   *
   * A whole grow's are chosen phase by phase (`phasesFrom`), so its drying is in it; of a phase shown with its nights
   * every other one, or a day of it would play twice as long as one of the phases shown without.
   */
  private async framesOfPhase(
    camera: CameraDocument,
    stays: readonly Span[],
    interval: number,
    phasesFrom: readonly Date[],
  ): Promise<{ all: MediaPosition[]; frames: MediaPosition[] }> {
    const all = await this.framesOf(camera.id, stays, interval);
    if (camera.phaseFilmNights) return { all, frames: all };

    const dark = await this.takenInTheDark(camera, all);
    const litOf = (frames: MediaPosition[]) => frames.filter(frame => !dark.has(frame.id));
    const mostlyDark = (frames: MediaPosition[], least: number) => litOf(frames).length < Math.max(least, frames.length * LIT_SHARE);

    const phases = [-Infinity, ...phasesFrom.map(Number)].map((from, index) =>
      all.filter(({ capturedAt }) => +capturedAt >= from && +capturedAt < (phasesFrom[index]?.getTime() ?? Infinity)),
    );
    if (phasesFrom.length === 0 || phases.every(phase => mostlyDark(phase, 1))) {
      return { all, frames: mostlyDark(all, MINIMUM_PHASE_FRAMES) ? all : litOf(all) };
    }

    return { all, frames: phases.flatMap(phase => (mostlyDark(phase, 1) ? phase.filter((_, index) => index % 2 === 0) : litOf(phase))) };
  }

  /** Those of some stills taken with the light off: as each says itself, else as the light output of the place does. */
  private async takenInTheDark(camera: CameraDocument, stills: readonly LitPosition[]): Promise<Set<string>> {
    const dark = new Set(stills.filter(still => still.lit === false).map(still => still.id));
    const unsaid = stills.filter(still => (still.lit ?? null) === null);

    for (let from = 0; from < unsaid.length;) {
      const startsAt = unsaid[from].capturedAt;
      const until = new Date(startsAt.getTime() + LIGHT_READ_MS);
      const after = unsaid.findIndex((still, index) => index >= from && still.capturedAt >= until);
      const some = unsaid.slice(from, after === -1 ? undefined : after);
      const span = { startsAt, endsAt: until };
      const { light, lightReachMs } = await this.context.contextFor(camera, staysOf(camera, span), span, {
        dayCounter: false,
        climate: false,
        captions: false,
        light: true,
        // Taken for lit, the nights would stay in the film of a phase that is over.
        orFail: true,
      });
      for (const still of some) if (wasDark(still.capturedAt, light, lightReachMs)) dark.add(still.id);
      from += some.length;
    }

    return dark;
  }

  /**
   * The film of one period in one of the places the camera stood in, from when it came there; whether it had to be made.
   * `isPart` says the period is a grow's part of a week, whose film is told from the week's own by its `spanEndsAt`.
   */
  private async buildRollingIn(
    spaceId: string | null,
    camera: CameraDocument,
    rolling: (typeof ROLLING)[number],
    period: Span,
    isOpen: boolean,
    isPart = false,
  ): Promise<boolean> {
    for (let again = true; again;) {
      if (this.work.isStopped) return false;
      again = false;

      const { startsAt, endsAt } = period;
      const stays = staysIn(camera, [spaceId], period);
      if (stays.length === 0) return false;
      const ofThisSpan = {
        cameraId: camera.id,
        window: rolling.window,
        capturedAt: stays[0].startsAt,
        spanEndsAt: isPart ? endsAt : null,
      };
      const existing = isPart
        ? ((await this.media.filmsOfSpan(ofThisSpan))[0] ?? null)
        : await this.media.oldestOfAPeriod({ cameraId: camera.id, window: rolling.window, from: startsAt, before: endsAt, showing: [spaceId] });
      const [newest] = await this.media.latestPositions({ cameraId: camera.id, kind: 'still', stays }, 1);
      if (!newest) return false;

      // A film stored without the instant of its last frame is left alone:
      // there is nothing to compare against. One whose end still lies ahead was
      // asked for before the span was over and covers what was there when it
      // was rendered.
      const coveredUntil = existing ? coveredBy(existing) : null;
      const failed = existing !== null && existing.render?.status === 'failed';
      // One given up may be what stopped the server: only a tap tries it again.
      if (existing?.render?.error === RENDER_FAILURE_TEXT.gaveUp) return false;
      const stale =
        !existing ||
        (failed && Date.now() - (this.retried.get(existing.id) ?? 0) >= RETRY_INTERVAL_MS) ||
        (!failed &&
          coveredUntil !== null &&
          // A closed period ends at its last frame, and a still closer to it than two frames lie apart would be none.
          newest.capturedAt.getTime() - coveredUntil.getTime() >= (isOpen ? rolling.refreshMs : rolling.frameIntervalMs));

      if (!stale) return false;

      const erasure = this.erasureOf(camera.id);
      const frames = await this.framesOf(camera.id, stays, rolling.frameIntervalMs);
      // HD is entitled; a free camera renders at the resolution it always has.
      const quality = this.entitlement.isEntitled(camera) ? 'hd' : 'sd';
      await this.encode(camera, frames, { quality, watermark: this.entitlement.watermarks(camera), compose: null }, async path => {
        // Stills deleted while it was encoded may be in it: the period is looked at again instead.
        if (this.erasureOf(camera.id) !== erasure) {
          again = true;
          return;
        }
        if (!(await this.stoodSo(camera.id, spaceId, period, stays))) return;

        // The film it replaces goes first: `media` is unique on camera, kind,
        // window and instant, and its delete hook takes the old bytes with it.
        // So does one from before films were cut where the camera moved.
        const standing = (await this.media.filmsOfSpan(ofThisSpan)).map(film => film.id);
        await this.media.deleteMany([...new Set([...(existing ? [existing.id] : []), ...standing])]);

        await this.media.storeFile(
          {
            kind: 'timelapse',
            mime: 'video/mp4',
            ...ofThisSpan,
            filmedIn: [spaceId],
            endsAt: frames[frames.length - 1]?.capturedAt ?? null,
            quality,
            lengthSeconds: Math.round(frames.length / DEFAULT_FRAME_RATE),
            filmFormat: FILM_FORMAT,
          },
          path,
        );
      });
      if (failed && !again) this.retried.set(existing.id, Date.now());
    }

    return true;
  }

  // -------------------------------------------------------------------------
  // What somebody asked for
  // -------------------------------------------------------------------------

  /**
   * A film of a span somebody asked for: the one already there when it is the
   * same film and still current, otherwise a render queued for the builder.
   * `beside` decides the camera shown beside this one, and is asked only once
   * the span and what the film may cost have been decided. `seen` is the time
   * the camera stood where the caller may look; nothing where that is all of it.
   */
  public async request(
    camera: CameraDocument,
    body: TimelapseCreate,
    beside: () => Promise<string | null>,
    seen?: readonly CameraStay[],
  ): Promise<{ film: MediaDocument; queued: boolean }> {
    const span = spanOf(body, await this.cameras.zoneOf(camera));
    const entitled = this.entitlement.isEntitled(camera);

    // Refused rather than quietly rendered smaller: somebody who asked for HD
    // and was handed SD without a word would think that is what HD looks like.
    if (body.quality === 'hd' && !entitled) {
      throw badRequest('needs_entitlement', 'Rendering in HD is part of Premium. Without it the film is rendered at the standard size.');
    }
    if (body.window === 'grow' && !entitled) {
      throw badRequest('needs_entitlement', 'A film of a whole grow is part of Premium.');
    }

    const secondCameraId = await beside();
    const render: MediaDocument['render'] = {
      status: 'queued',
      framesPerSecond: body.framesPerSecond ?? DEFAULT_FRAME_RATE,
      watermark: this.entitlement.watermarks(camera),
      aspect: body.aspect ?? DEFAULT_ASPECT,
      overlays: { ...DEFAULT_OVERLAYS, ...(body.overlays ?? {}) },
      includeLightsOff: body.includeLightsOff ?? false,
      secondCameraId,
      startedAt: null,
      endedAt: null,
      error: null,
    };

    const quality = body.quality ?? 'sd';
    const composed = isComposed(render, quality);
    const window = composed && isRolling(body.window) ? 'custom' : body.window;

    // A day, a phase and a grow are known by where they begin; a range of
    // somebody's choosing by both its ends.
    const filmedIn = await this.placesToFilm(body, camera, span, seen ? staysIn(camera, placesOf(seen), span) : staysOf(camera, span));
    const stays = staysIn(camera, filmedIn, span);
    const ofThisSpan = {
      cameraId: camera.id,
      window,
      // A day's film begins where the camera came to the place, as the builder's does.
      capturedAt: isRolling(window) ? (stays[0]?.startsAt ?? span.startsAt) : span.startsAt,
      spanEndsAt: window === 'custom' ? span.endsAt : null,
    };
    const films = await this.media.filmsOfSpan(ofThisSpan);
    // What somebody may not see they may not replace either: it shows a place that is not theirs.
    const held = seen && placesOf(seen);
    if (held && films.some(film => !film.filmedIn?.every(spaceId => held.includes(spaceId)))) {
      throw forbidden('film_of_other_places', 'There is a film of that span already, and it shows places you do not see.');
    }

    const existing = films.find(film => film.render?.status !== 'failed') ?? null;

    // A span that is still going - today, this week, a phase asked for up to
    // now - is filmed up to its last picture, so the film of it is the one
    // asked for while it still reaches the newest picture; once the camera has
    // gone on, a tap films the rest. The builder carries a closed day or week
    // to its end by itself.
    const closed = isRolling(window) && span.endsAt.getTime() <= Date.now();
    const current = existing !== null && isDeepStrictEqual(existing.filmedIn, filmedIn) && (closed || (await this.reachesTheNewest(existing, stays)));

    if (existing && current && (!composed || sameFilm(existing, render, quality))) {
      return { film: existing, queued: false };
    }

    const standing = isRolling(window) ? null : (films.find(film => (film.render?.status ?? 'ready') === 'ready') ?? null);
    if (standing?.picturesGone) {
      if (!composed || sameFilm(standing, render, quality)) return { film: standing, queued: false };

      throw unprocessable('pictures_gone', 'Some pictures of the film of that span may be gone, so it is kept as it is.');
    }

    // A span that leaves the film nothing - too few pictures, or every one taken in the dark - is said now, by the
    // render's own rule, rather than by a render that fails after somebody was told it was being made.
    const light = render.includeLightsOff
      ? null
      : await this.context.contextFor(camera, stays, span, { dayCounter: false, climate: false, captions: false, light: true });
    const { all, frames } = await this.framesFor(camera.id, stays, span, render.framesPerSecond, light);
    const nothing = frames.length >= MINIMUM_FRAMES ? null : whyNoFilm(all.length, frames.length);
    if (nothing === RENDER_FAILURE_TEXT.allDark) {
      throw unprocessable(
        'all_dark',
        'Every picture in that span was taken with the light off. To keep them, request the film with the lights-off frames.',
      );
    }
    if (nothing !== null) {
      throw unprocessable('too_few_pictures', `That span holds fewer than ${MINIMUM_FRAMES} pictures, which is too few for a film.`);
    }

    // A film that plays stays until the new one is made: the page plays it
    // meanwhile, a grow's public page too, and it is all there is where the new
    // one fails. A day's or a week's goes at once, since the builder and the
    // diary read those as one a period; the builder makes one that failed again.
    if (isRolling(window)) await this.media.deleteMany(films.map(film => film.id));
    else await this.media.deleteUnfinishedFilms(films.filter(film => film.id !== standing?.id).map(film => film.id));

    // Two taps on the same button are two requests, and the second may reach
    // the read above before the first has written its row. The index is what
    // decides which of them makes the film; the one it turns away answers the
    // row that won, which is what asking for a film that exists answers anyway.
    let queued: MediaDocument;
    try {
      queued = await this.media.queue({
        kind: 'timelapse',
        mime: 'video/mp4',
        ...ofThisSpan,
        filmedIn,
        endsAt: span.endsAt,
        replaces: standing?.id ?? null,
        quality,
        render,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;

      const [won] = await this.media.filmsOfSpan(ofThisSpan);
      if (!won) throw error;

      return { film: won, queued: false };
    }

    // The builder's own pass is hourly; a film somebody is waiting for is taken
    // from the queue at once, so the job on their screen starts rather than
    // sitting in `queued` for the rest of the hour.
    this.renderQueued();
    return { film: queued, queued: true };
  }

  /**
   * The places a film somebody asked for shows, out of where the camera stood in its span. A day, a week and a month are
   * the builder's own films, of one place each: the one of the instant asked for, else the last. A phase's and a grow's
   * follow the grow, so a camera that moved along with it is shown in both places, and one that came from another tent
   * only since it came. A stay without a picture shows nothing, and would only keep the film from the people of the rest.
   */
  private async placesToFilm(
    { window, startsAt }: TimelapseCreate,
    camera: CameraDocument,
    span: Span,
    stays: readonly CameraStay[],
  ): Promise<(string | null)[]> {
    if (isRolling(window) && startsAt) {
      const at = new Date(startsAt);
      const then = stays.find(stay => at >= stay.startsAt && at < stay.endsAt);
      if (then) return [then.spaceId];
    }

    const pictured = stays.length > 1 ? await this.withPictures(camera, stays) : stays;
    if (isRolling(window)) return pictured.slice(-1).map(stay => stay.spaceId);

    const places = placesOf(pictured);
    return window === 'custom' ? places : this.context.placesOfGrow(places, span);
  }

  /** The stays a still is left of, or all of them where none is left of any. */
  private async withPictures(camera: CameraDocument, stays: readonly CameraStay[]): Promise<readonly CameraStay[]> {
    const stills = await Promise.all(stays.map(stay => this.media.latestPositions({ cameraId: camera.id, kind: 'still', stays: [stay] }, 1)));
    const pictured = stays.filter((_, index) => stills[index].length > 0);
    return pictured.length > 0 ? pictured : stays;
  }

  /**
   * Whether a film covers its span up to the newest picture in it, or
   * nearly - a film being made is the one asked for, and a ready one stays it
   * for a few minutes of pictures, so a second tap does not render again.
   */
  private async reachesTheNewest(film: MediaDocument, stays: readonly Span[]): Promise<boolean> {
    if (film.render?.status === 'queued' || film.render?.status === 'rendering') return true;

    const [newest] = await this.media.latestPositions({ cameraId: film.cameraId!, kind: 'still', stays }, 1);
    const covered = coveredBy(film);
    return !newest || (covered !== null && newest.capturedAt.getTime() - covered.getTime() < STILL_FRESH_FILM_MS);
  }

  /**
   * The renders that are waiting. A row is queued by `request` and drained here,
   * so the route answers at once and the person polls the row.
   */
  private async drainTheQueue(): Promise<void> {
    if (this.draining) return;

    this.draining = true;
    try {
      if (!this.resumed) {
        const left = await this.media.requeueRendering();
        this.resumed = true;
        if (left > 0) logger.warn(`${left} films were left half made and are queued again`);
        for (const film of await this.media.filmsWithoutTheirPlace()) {
          const camera = film.cameraId ? await this.cameras.byId(film.cameraId) : null;
          if (camera) await this.takePlace(film, camera, { startsAt: film.capturedAt, endsAt: film.endsAt ?? new Date() });
        }
      }
      for (const job of await this.media.queued(RENDERS_PER_PASS)) {
        if (this.work.isStopped) return;
        await this.render(job);
      }
    } finally {
      this.draining = false;
    }
  }

  /** The grow is told of its new film before the old one goes, so its page never names one that is not there. */
  private async takePlace(film: MediaDocument, camera: CameraDocument, span: Span): Promise<void> {
    if (film.window === 'grow') await this.context.attachGrowFilm(filmedDuring(camera, film, span), span, film.id);
    await this.media.takePlace(film);
  }

  private async render(job: MediaDocument): Promise<void> {
    // Queued is a render's own status, so both are there; a camera deleted since
    // the request is the one thing that can be missing.
    const queued = job.render;
    const camera = job.cameraId ? await this.cameras.byId(job.cameraId) : null;
    if (!queued) return;
    if (!camera) {
      await this.media.setRender(job.id, { ...queued, status: 'failed', endedAt: new Date(), error: RENDER_FAILURE_TEXT.cameraGone });
      return;
    }

    // Every later write carries the instant this one set, because each of them
    // replaces the whole object: rebuilding it from the queued row would take
    // back the moment the render started.
    const render = { ...queued, startedAt: new Date(), error: null };
    await this.media.beginRender(job.id, { ...render, status: 'rendering' });

    const endsAt = job.endsAt ?? new Date();
    const span = { startsAt: job.capturedAt, endsAt };
    const stays = filmedDuring(camera, job, span);
    const open = endsAt.getTime() > Date.now();
    let filled = false;

    try {
      const quality = job.quality ?? 'sd';
      const overlays = render.overlays;
      const context = {
        ...(await this.context.contextFor(camera, stays, span, {
          dayCounter: overlays.dayCounter,
          climate: overlays.climate,
          captions: overlays.entries,
          // Leaving the dark frames out is what reads the light output; a film
          // that keeps them asks for nothing.
          light: !render.includeLightsOff,
        })),
        // The day counter's word and the climate's figures are written as the owner reads the app.
        language: overlays.dayCounter || overlays.climate ? await this.cameras.languageOf(camera) : undefined,
        zone: overlays.dayCounter ? await this.cameras.zoneOf(camera) : null,
      };

      const frameInterval = frameIntervalOf(span.endsAt.getTime() - span.startsAt.getTime(), render.framesPerSecond);
      const { all, frames } = await this.framesFor(camera.id, stays, span, render.framesPerSecond, render.includeLightsOff ? null : context);
      const second = render.secondCameraId ? await this.cameras.byId(render.secondCameraId) : null;
      const beside = second ? await this.framesOf(second.id, filmedDuring(second, job, span), 0) : [];

      let kept = false;
      const built = await this.encode(
        camera,
        frames,
        {
          quality,
          watermark: render.watermark,
          framesPerSecond: render.framesPerSecond,
          size: sizeFor(render.aspect, quality),
          // A frame is only drawn on where something was asked for; a plain
          // film of one camera keeps the path that copies bytes and nothing else.
          compose:
            overlays.dayCounter || overlays.climate || overlays.entries || render.secondCameraId !== null
              ? {
                  beside: render.secondCameraId === null ? null : beside,
                  layer: (frame: OverlayFrame) => overlayLayer(frame, overlays, context),
                  tolerance: frameInterval,
                }
              : null,
        },
        async path => {
          // The film it was to replace lost pictures since the request, and this one may lack them.
          kept = job.replaces ? (await this.media.byId(job.replaces))?.picturesGone === true : false;
          if (kept) return;

          // A render cut off by a stop may have left bytes under this id already.
          filled = await this.media.replaceFile(job.id, path, {
            lengthSeconds: Math.round(frames.length / render.framesPerSecond),
            filmFormat: FILM_FORMAT,
            framesFrom: frames[0].capturedAt,
            // In the one write with its bytes: a request in between would take a film that is made for one that is not.
            render: { ...render, status: 'ready', endedAt: new Date() },
            // A film of a span still going ends at its last frame, as the
            // rolling ones do: that is what lets the hourly pass carry a day
            // film asked for this morning on into the evening, and a later tap
            // ask for the rest, instead of both reading the day as done.
            ...(open && frames.length > 0 ? { endsAt: frames[frames.length - 1].capturedAt } : {}),
          });
        },
      );

      if (filled) await this.takePlace(job, camera, span);
      if (!built || kept) {
        const error = kept ? RENDER_FAILURE_TEXT.picturesGone : whyNoFilm(all.length, frames.length);
        await this.media.setRender(job.id, { ...render, status: 'failed', endedAt: new Date(), error });
      }
    } catch (e) {
      // The film is made: what failed after it is tried again at the next start (`filmsWithoutTheirPlace`).
      if (filled) {
        logger.error(`Film ${job.id} is made and did not take its place: ${e}`);
        return;
      }
      await this.media.setRender(job.id, { ...render, status: 'failed', endedAt: new Date(), error: String((e as Error)?.message ?? e) });
    }
  }

  // -------------------------------------------------------------------------
  // Stills deleted
  // -------------------------------------------------------------------------

  /** Stills of this camera were deleted: a rolling film encoded from frames read before is not stored. */
  public stillsErased(cameraId: string): void {
    this.erasures.set(cameraId, this.erasureOf(cameraId) + 1);
  }

  private erasureOf(cameraId: string): number {
    return this.erasures.get(cameraId) ?? 0;
  }

  /**
   * The stretches a film covers, which is what it is made again of: the time
   * its camera stood where it shows, from its start to the end of a rolling
   * window's period - or of a grow's part of it -, else the span it was asked for. None for a film that never said where it
   * ends, or whose camera is gone.
   */
  public async stretchesOf(film: MediaDocument): Promise<Span[]> {
    const camera = film.cameraId ? await this.cameras.byId(film.cameraId) : null;
    if (!camera) return [];
    if (film.window && isRolling(film.window)) {
      const endsAt = film.spanEndsAt ?? periodAround(film.window, film.capturedAt, await this.cameras.zoneOf(camera)).endsAt;
      return filmedDuring(camera, film, { startsAt: film.capturedAt, endsAt });
    }

    return film.endsAt ? filmedDuring(camera, film, { startsAt: film.capturedAt, endsAt: film.endsAt }) : [];
  }

  /** Whether some stretches hold stills enough for a film. */
  private async filmable(cameraId: string, stretches: readonly Span[], without = 0, atLeast = MINIMUM_FRAMES): Promise<boolean> {
    const stills = await this.media.count({ cameraId, kind: 'still', stays: stretches });
    return stills - without >= atLeast;
  }

  /** Whether a film is made again once stills of it are deleted, `without` of them being about to go. */
  public async remakes(film: MediaDocument, stretches: readonly Span[], without = 0): Promise<boolean> {
    const camera = film.cameraId && film.window ? await this.cameras.byId(film.cameraId) : null;
    if (!camera) return false;
    if (!isKept(film)) return camera.removedAt === null && this.filmable(camera.id, stretches, without);

    // What retention has taken of it cannot be shown again.
    return (
      film.capturedAt > this.keptSince(camera) &&
      (film.window !== 'grow' || this.entitlement.isEntitled(camera)) &&
      this.filmable(camera.id, stretches, without, MINIMUM_PHASE_FRAMES)
    );
  }

  /**
   * A film that holds deleted stills goes at once, and is queued anew as it was
   * made - the plain film of its span where the builder made it - from the
   * stills that are left. The builder does not do it by itself: it walks back
   * only as far as the first film that is up to date. One it keeps of a phase or a grow it does, and
   * is only woken. Answers whether it is
   * made again; not where too few stills are left or the camera is gone.
   */
  public async remake(film: MediaDocument): Promise<boolean> {
    await this.media.delete(film.id);

    const camera = film.cameraId ? await this.cameras.byId(film.cameraId) : null;
    const stretches = await this.stretchesOf(film);
    if (!camera || !film.window || !(await this.remakes(film, stretches))) return false;
    if (isKept(film)) {
      // A try that failed is not waited out: the film it left standing is gone now.
      for (const withNights of [true, false]) this.retried.delete(triedAs(camera.id, film, withNights));
      this.phasesToFilm(camera);
      return true;
    }

    const render: NonNullable<MediaDocument['render']> = {
      ...(film.render ?? {
        framesPerSecond: DEFAULT_FRAME_RATE,
        watermark: this.entitlement.watermarks(camera),
        aspect: DEFAULT_ASPECT,
        overlays: DEFAULT_OVERLAYS,
        // The builder's films keep the frames taken in the dark.
        includeLightsOff: true,
        secondCameraId: null,
      }),
      status: 'queued',
      startedAt: null,
      endedAt: null,
      error: null,
    };

    try {
      await this.media.queue({
        kind: 'timelapse',
        mime: film.mime,
        cameraId: camera.id,
        capturedAt: film.capturedAt,
        endsAt: stretches[stretches.length - 1].endsAt,
        window: film.window,
        filmedIn: film.filmedIn,
        spanEndsAt: film.spanEndsAt,
        replaces: film.replaces,
        quality: film.quality,
        render,
      });
    } catch (error) {
      // Somebody asked for the same film in the meantime, and that one is made from what is left.
      if (!isDuplicateKey(error)) throw error;
    }

    this.renderQueued();
    return true;
  }

  // -------------------------------------------------------------------------
  // Frames and ffmpeg
  // -------------------------------------------------------------------------

  /**
   * The frames a film of a span is made of: enough for a film of a sensible length however long the span is, and
   * those taken in the dark left out where the light it was read with (`lit`) is given.
   */
  private async framesFor(
    cameraId: string,
    stays: readonly Span[],
    span: Span,
    framesPerSecond: number,
    lit: { light: SeriesPoint[]; lightReachMs: number } | null,
  ): Promise<{ all: MediaPosition[]; frames: MediaPosition[] }> {
    const all = await this.framesOf(cameraId, stays, frameIntervalOf(span.endsAt.getTime() - span.startsAt.getTime(), framesPerSecond));

    return { all, frames: lit === null ? all : all.filter(frame => !wasDark(frame.capturedAt, lit.light, lit.lightReachMs)) };
  }

  /** The stills of some stretches, no closer together than `minIntervalMs`, oldest first. */
  private async framesOf(cameraId: string, stays: readonly Span[], minIntervalMs: number): Promise<LitPosition[]> {
    const kept = spacedBy(minIntervalMs);
    const frames: LitPosition[] = [];

    for await (const still of this.media.positions({ cameraId, kind: 'still', stays })) {
      if (kept(still)) frames.push(still);
    }

    return frames;
  }

  /**
   * Encode the frames and hand the finished file to `store`. Frames and film
   * stay on disk from beginning to end - a day of full-resolution stills is tens
   * of megabytes as a film and far more as frames, and neither the store nor
   * ffmpeg needs any of it in memory. Answers whether a film was produced.
   */
  private async encode(
    camera: CameraDocument,
    frames: MediaPosition[],
    options: EncodeOptions,
    store: (path: string) => Promise<void>,
  ): Promise<boolean> {
    if (frames.length < MINIMUM_FRAMES) return false;

    const directory = await mkdtemp(join(tmpdir(), `timelapse-${camera.id}-`));
    const film = join(directory, 'result.mp4');

    try {
      let written = 0;
      // A camera turned during the span delivered frames of two shapes, and
      // ffmpeg stretches every frame to the size of the first. A film with a
      // shape of its own brings each frame to it; the rolling films copy the
      // stills as they are, so theirs are measured.
      const measured = !options.compose && !options.size;
      const sizes = new Set<string>();
      let newest: FrameSize | null = null;
      for (const frame of frames) {
        try {
          const path = join(directory, `${written + 1}.jpeg`);
          await this.writeFrame(frame, options, path);
          written++;
          const size = measured ? await sizeOf(path) : null;
          if (size) {
            newest = size;
            sizes.add(`${size.width}x${size.height}`);
          }
        } catch (e) {
          logger.error(`Skipping frame ${frame.id} of camera ${camera.id}: ${e}`);
        }
      }

      if (written < MINIMUM_FRAMES) return false;

      const watermark = options.watermark ? await this.drawWatermark(directory) : null;
      // The newest shape is the one the camera is set to now, which is what the film is shown at.
      const fit = sizes.size > 1 && newest ? newest : undefined;
      await this.writeFilm(directory, film, { ...options, watermark, fit });
      await store(film);
      return true;
    } catch (e) {
      logger.error(`Could not build a timelapse for camera ${camera.id}: ${e}`);
      return false;
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(e => logger.error(`Could not clean up ${directory}: ${e}`));
    }
  }

  /**
   * One frame on disk. A plain film copies the bytes across and nothing else,
   * which is what keeps the three rolling films cheap; a composed one is drawn
   * - the second camera beside it, the overlays on top - and written out at the
   * size the whole film is rendered at.
   */
  private async writeFrame(frame: MediaPosition, options: EncodeOptions, path: string): Promise<void> {
    const compose = options.compose;
    if (!compose) {
      await this.media.copyToFile(frame.id, path);
      return;
    }

    const beside = compose.beside === null ? undefined : nearestFrame(frame.capturedAt, compose.beside, compose.tolerance);
    const tiles = [
      await this.media.download(frame.id),
      ...(beside === undefined ? [] : [beside === null ? null : await this.media.download(beside.id)]),
    ];

    await composeFrame(tiles, options.size ?? sizeFor(DEFAULT_ASPECT, options.quality), compose.layer, frame.capturedAt, path);
  }

  private async writeFilm(directory: string, film: string, options: FfmpegOptions): Promise<void> {
    const { error, stderr } = await runFfmpeg(
      [
        '-framerate',
        String(options.framesPerSecond ?? DEFAULT_FRAME_RATE),
        '-f',
        'image2',
        '-i',
        `${directory}/%d.jpeg`,
        ...(options.watermark ? ['-i', options.watermark] : []),
        ...filterArguments(options),
        '-f',
        'mp4',
        ...PLAYABLE_EVERYWHERE,
        film,
      ],
      { loglevel: 'error', timeoutMs: 15 * 60_000, maxBuffer: 50 * 1024 * 1024 },
    );
    if (error) {
      logger.error(`Error encoding a timelapse: ${error} ${stderr}`);
      throw error;
    }
  }

  /**
   * Encodes every film written before `PLAYABLE_EVERYWHERE` again - H.265,
   * which Windows does not play without a graphics chip and a Store extension
   * for it - so the films already there play as the new ones do. A film that is
   * H.264 already (the old app's) is only copied (see `repackArguments`).
   *
   * Once per start, at the end of the builder's first pass, so it never runs
   * beside a rebuild of the same film. Which films are left is read off their
   * rows (`filmFormat`), so once every film is done a start costs one query
   * and fetches nothing from the image store. A film ffprobe or ffmpeg cannot
   * read is marked as such and left; one that failed for any other reason - the
   * store, the disk - is tried again on the next start, as is everything a
   * start stopped in the middle left.
   */
  private async repackOldFilms(): Promise<void> {
    const ids = await this.media.filmsToRepack();
    if (ids.length === 0) return;

    logger.info(`Encoding the ${ids.length} films written before they played in every browser again`);
    let repacked = 0;
    let unreadable = 0;
    let failed = 0;

    for (const id of ids) {
      if (this.work.isStopped) return;
      try {
        const outcome = await this.repack(id);
        if (outcome === 'repacked') repacked++;
        if (outcome === 'unreadable') unreadable++;
      } catch (e) {
        failed++;
        logger.error(`Could not repack film ${id}: ${e}`);
      }
    }

    logger.info(
      `Repacked ${repacked} films to play in every browser; ${unreadable} could not be read and are left as they are, ` +
        `${failed} failed and are tried again on the next start`,
    );
  }

  /** One film repacked in place, under its own id. A row deleted meanwhile takes nothing. */
  private async repack(id: string): Promise<'repacked' | 'unreadable' | 'gone'> {
    const directory = await mkdtemp(join(tmpdir(), `repack-${id}-`));
    try {
      const original = join(directory, 'original.mp4');
      const repacked = join(directory, 'repacked.mp4');
      await this.media.copyToFile(id, original);

      const track = await videoTrackOf(original);
      const { error, stderr } = track
        ? await runFfmpeg(['-i', original, ...repackArguments(track), '-f', 'mp4', repacked], {
            loglevel: 'error',
            timeoutMs: 15 * 60_000,
            maxBuffer: 50 * 1024 * 1024,
          })
        : { error: new Error('ffprobe found no picture in it'), stderr: '' };
      if (error) {
        logger.error(`Film ${id} cannot be repacked and is left as it is: ${error.message} ${stderr}`);
        await this.media.setFilmFormat(id, FILM_UNREADABLE);
        return 'unreadable';
      }

      return (await this.media.replaceFile(id, repacked, { filmFormat: FILM_FORMAT })) ? 'repacked' : 'gone';
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(e => logger.error(`Could not clean up ${directory}: ${e}`));
    }
  }

  /**
   * The mark a free render carries, as a picture rather than as drawn text:
   * ffmpeg's text filter needs a font and a build that has freetype in it, and
   * an overlay needs neither. It is set on the overlays' own plate, in their
   * ink and their face, so the mark reads as part of the same film.
   */
  private async drawWatermark(directory: string): Promise<string> {
    const path = join(directory, 'watermark.png');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="56">
      <rect width="100%" height="100%" rx="10" fill="${PANEL}" fill-opacity="0.55"/>
      <text x="180" y="28" text-anchor="middle" dominant-baseline="central"
            font-family="${TEXT_FAMILY}" font-size="26" font-weight="500" fill="${INK}">terpcontrol.com</text>
    </svg>`;

    await writeFile(path, await sharp(Buffer.from(svg)).png().toBuffer());
    return path;
  }

  // -------------------------------------------------------------------------
  // Thinning and retention
  // -------------------------------------------------------------------------

  /**
   * The pictures no sweep takes because a diary holds on to them
   * (`MediaService.heldByDiaries`): read once for all the cameras of a pass,
   * and only when a sweep has something to remove.
   */
  private heldOnce(): Held {
    let held: Promise<Set<string>> | null = null;
    return () => (held ??= this.media.heldByDiaries());
  }

  private async thin(camera: CameraDocument, held: Held = this.heldOnce()): Promise<void> {
    const now = Date.now();

    for (let tier = 0; tier < THINNING_TIERS.length; tier++) {
      const { afterMs, minIntervalMs } = THINNING_TIERS[tier];
      const coarser = THINNING_TIERS[tier + 1];
      await this.thinRange(camera.id, new Date(coarser ? now - coarser.afterMs : 0), new Date(now - afterMs), minIntervalMs, held);
    }
  }

  private thinRange(cameraId: string, from: Date, before: Date, minIntervalMs: number, held: Held): Promise<void> {
    const kept = spacedBy(minIntervalMs);
    return this.removeInBatches(
      this.media.positions({ cameraId, kind: 'still', from, before }),
      still => !kept(still),
      ids => this.removeThinned(ids, held),
    );
  }

  /**
   * The stills a tier has thinned away, minus the ones the migration carried
   * over and the previous release still holds a row for.
   *
   * These tiers are new. The release before them kept every still it ever took,
   * so the first pass after an upgrade meets years of pictures at thirty-second
   * spacing and applies all four tiers to the lot - and the bytes it frees are
   * the only copy, because the first migration moved them out of the document
   * and the rollback deliberately does not move them back. Whether history
   * somebody already has should be thinned at all is a decision for the release
   * that drops `legacy_*`; until then it is left alone.
   */
  private async removeThinned(ids: string[], held: Held): Promise<void> {
    if (ids.length === 0) return;

    const [carried, inDiaries] = await Promise.all([this.media.carriedOverAndStillHeld(ids), held()]);
    await this.media.deleteMany(ids.filter(id => !carried.has(id) && !inDiaries.has(id)));
  }

  /**
   * What is old enough to go. Every install sweeps stills at three years, which
   * is what this server has always done. A free camera's shorter windows are a
   * switch of their own and apply only where an install has turned them on and
   * said how many days - so an install that says nothing keeps every picture
   * exactly as long as it did before there was a tier at all.
   */
  private async sweep(camera: CameraDocument, held: Held = this.heldOnce()): Promise<void> {
    const free = this.entitlement.isEntitled(camera) ? null : this.entitlement.freeTier();
    // A still a diary holds on to is the diary's, however old the camera's own history may get.
    const before = this.stillsKeptSince(camera);
    let marked = false;
    await this.deleteBefore(camera.id, 'still', before, async ids => {
      if (ids.length === 0) return;
      const inDiaries = await held();
      const gone = ids.filter(id => !inDiaries.has(id));
      if (gone.length === 0) return;

      // Once, for all this sweep deletes, and before the first of it goes: a sweep stopped half way leaves no film unmarked.
      if (!marked) await this.media.losePicturesBefore(camera.id, before);
      marked = true;
      await this.media.deleteMany(gone);
    });

    if (free?.timelapseDays) await this.deleteBefore(camera.id, 'timelapse', daysAgo(free.timelapseDays), ids => this.media.deleteMany(ids));
  }

  /** From when on the camera's stills and films both are kept. */
  private keptSince(camera: CameraDocument): Date {
    const free = this.entitlement.isEntitled(camera) ? null : this.entitlement.freeTier();
    const stills = this.stillsKeptSince(camera);
    const films = free?.timelapseDays ? daysAgo(free.timelapseDays) : stills;
    return films > stills ? films : stills;
  }

  /** From when on the camera's stills are kept: a sweep takes the ones before. */
  private stillsKeptSince(camera: CameraDocument): Date {
    const free = this.entitlement.isEntitled(camera) ? null : this.entitlement.freeTier();
    return daysAgo(free?.stillDays ? Math.min(free.stillDays, STILL_RETENTION_DAYS) : STILL_RETENTION_DAYS);
  }

  private deleteBefore(cameraId: string, kind: 'still' | 'timelapse', before: Date, remove: (ids: string[]) => Promise<void>): Promise<void> {
    return this.removeInBatches(this.media.positions({ cameraId, kind, before }), () => true, remove);
  }

  /** The rows `doomed` picks, handed to `remove` a batch at a time. */
  private async removeInBatches(
    rows: AsyncIterable<MediaPosition>,
    doomed: (row: MediaPosition) => boolean,
    remove: (ids: string[]) => Promise<void>,
  ): Promise<void> {
    let batch: string[] = [];

    for await (const row of rows) {
      if (!doomed(row)) continue;

      batch.push(row.id);
      if (batch.length >= DELETE_BATCH) {
        await remove(batch);
        batch = [];
      }
    }

    await remove(batch);
  }
}

const daysAgo = (days: number): Date => new Date(Date.now() - days * MS_IN_A_DAY);

/**
 * How the frames are put together: brought to the shape the film was asked for
 * where one was, scaled where the render is not HD, and with the mark laid over
 * the result rather than over the frames - so one mark keeps its size whatever
 * the film was scaled to.
 *
 * The shape is a fill rather than a fit: a reel of a 16:9 camera is the middle
 * of the picture, not the picture with two black bars, because that is what the
 * person who picked 9:16 was looking at.
 */
const filterArguments = (options: FfmpegOptions): string[] => {
  const fit = options.fit
    ? `scale=${options.fit.width}:${options.fit.height}:force_original_aspect_ratio=decrease,pad=${options.fit.width}:${options.fit.height}:(ow-iw)/2:(oh-ih)/2`
    : null;
  const resize = options.size
    ? `scale=${options.size.width}:${options.size.height}:force_original_aspect_ratio=increase,crop=${options.size.width}:${options.size.height}`
    : options.quality === 'hd'
      ? null
      : `scale=${SD_EDGE}:${SD_EDGE}:force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const scale = [fit, resize].filter(Boolean).join(',') || null;
  const overlay = 'overlay=W-w-24:H-h-24';

  if (!options.watermark) return scale ? ['-vf', scale] : [];

  return ['-filter_complex', scale ? `[0:v]${scale}[base];[base][1:v]${overlay}` : `[0:v][1:v]${overlay}`];
};

/** The size a frame on disk was stored at, read from its header alone; null where it cannot be read, which ffmpeg then finds out for itself. */
const sizeOf = async (path: string): Promise<FrameSize | null> => {
  const { width, height } = await sharp(path)
    .metadata()
    .catch(() => ({ width: undefined, height: undefined }));
  return width && height ? { width, height } : null;
};

/** The time a camera stood where a film shows, inside a span; a film nothing says it of shows wherever it stood. */
const filmedDuring = (camera: CameraDocument, film: Pick<MediaDocument, 'filmedIn'>, span: Span): CameraStay[] =>
  film.filmedIn?.length ? staysIn(camera, film.filmedIn, span) : staysOf(camera, span);

/**
 * Up to when a film covers its span. A film asked for before its span was over
 * and rendered before that fix carried the end of the span as its end, and
 * covers what there was when it was rendered.
 */
const coveredBy = (film: Pick<MediaDocument, 'endsAt' | 'render'>): Date | null => {
  if (film.endsAt === null || film.endsAt <= new Date()) return film.endsAt;
  return film.render?.status === 'ready' ? (film.render.endedAt ?? null) : null;
};

/**
 * Which span was meant. `day`, `week` and `month` are worked out around the
 * instant given, and default to the most recent complete one; a phase, a whole
 * grow and a range somebody drew each read both ends, because where a phase or
 * a grow began is the client's to say.
 */
const spanOf = (body: TimelapseCreate, zone: string | null): Span => {
  if (!isRolling(body.window)) {
    if (!body.startsAt || !body.endsAt) {
      throw badRequest('span_missing', 'A film of a phase, a whole grow or a span of your choosing needs both ends of it.');
    }

    const startsAt = new Date(body.startsAt);
    const endsAt = new Date(body.endsAt);
    if (endsAt <= startsAt) throw unprocessable('span_backwards', 'A film ends after it begins.');

    return { startsAt, endsAt };
  }

  // Cut on the owner's calendar, exactly as the builder cuts the films it keeps,
  // so a film asked for here is the same span as the one already on the list.
  return body.startsAt
    ? periodAround(body.window, new Date(body.startsAt), zone)
    : periodBefore(body.window, periodAround(body.window, new Date(), zone), zone);
};

/** Whether anything was asked for beyond the plain film of that span. */
const isComposed = (render: NonNullable<MediaDocument['render']>, quality: MediaQuality): boolean =>
  render.secondCameraId !== null ||
  render.overlays.dayCounter ||
  render.overlays.climate ||
  render.overlays.entries ||
  render.includeLightsOff ||
  render.aspect !== DEFAULT_ASPECT ||
  render.framesPerSecond !== DEFAULT_FRAME_RATE ||
  quality !== 'sd';

/** How many minutes of new pictures a film of today may lag behind before a tap renders it again. */
const STILL_FRESH_FILM_MS = 10 * 60 * 1000;

/** Whether the film that is already there of a span was made as it is being asked for. */
const sameFilm = (existing: MediaDocument, render: NonNullable<MediaDocument['render']>, quality: MediaQuality): boolean => {
  const was = existing.render;

  return (
    was !== null &&
    (existing.quality ?? 'sd') === quality &&
    was.framesPerSecond === render.framesPerSecond &&
    was.aspect === render.aspect &&
    was.includeLightsOff === render.includeLightsOff &&
    was.secondCameraId === render.secondCameraId &&
    was.overlays.dayCounter === render.overlays.dayCounter &&
    was.overlays.climate === render.overlays.climate &&
    was.overlays.entries === render.overlays.entries
  );
};

/**
 * Why a render produced no film, told from what it had to work with: how many
 * stills the span held and how many of them were still there once the frames
 * taken in the dark had been dropped.
 *
 * It used to be one sentence for all three, and the sentence was the one about
 * a span holding too few pictures. A tent whose light output reads zero all
 * night makes every frame of it dark, so the one-tap films of such a camera are
 * emptied by that filter and were then reported as spans with nothing in them -
 * ten lines under the page's own "27 pictures today", and with no mention of
 * the switch that would have kept them. Naming the filter is the whole point:
 * it is the one cause of the three the person reading can do something about.
 */
export const whyNoFilm = (stills: number, frames: number): string => {
  if (frames >= MINIMUM_FRAMES) return RENDER_FAILURE_TEXT.encodeFailed;
  if (stills >= MINIMUM_FRAMES) return RENDER_FAILURE_TEXT.allDark;

  return RENDER_FAILURE_TEXT.tooFew;
};

/** How far apart the frames of a film of a span lie: a minute of film, however long the span is. */
const frameIntervalOf = (spanMs: number, framesPerSecond: number): number => Math.max(Math.round(spanMs / (framesPerSecond * 60)), 1000);

/** How much slower than the rest of a grow still going the film of a place it has left may run before it is made again. */
const PACE_SLACK = 1.25;

/**
 * Whether a film of a whole grow was cut for another length of it. The one of a place the grow left was made as it left,
 * and would go through its days ever more slowly than the films after it: it is made again as the grow gets a quarter
 * longer, and once it is over. What is filmed of a grow gets shorter as well, day by day as retention takes the oldest
 * pictures, which is no reason to make its later films again each time.
 */
const outOfPace = (film: Pick<MediaDocument, 'framesEvery'>, interval: number, over: boolean): boolean => {
  const made = film.framesEvery ?? interval;
  return interval / made > (over ? 1.01 : PACE_SLACK) || made / interval > PACE_SLACK;
};

type KeptSpan = Pick<MediaDocument, 'window' | 'capturedAt' | 'spanEndsAt'>;

/** A phase or a whole grow in one place as far as a camera stood there: what one kept film is of. */
interface KeptStretch {
  spaceId: string;
  span: FilmSpan & { window: 'phase' | 'grow'; spanEndsAt: Date };
  period: Span;
  stays: readonly CameraStay[];
  /** The grow it is the whole of, null for a phase. */
  grow: GrowStay | null;
  isOver: boolean;
}

/** What tells the films the builder keeps of phases and grows in front of one camera apart. */
const keyOfKept = (film: KeptSpan): string => `${film.window} ${film.capturedAt.getTime()} ${film.spanEndsAt?.getTime()}`;

/** Under what a try at such a film is remembered; one with the nights is another film. */
const triedAs = (cameraId: string, film: KeptSpan, withNights: boolean): string => `${cameraId} ${keyOfKept(film)} ${withNights}`;

/** Whether a still, walked oldest first, is kept when no two kept ones may lie closer than `minIntervalMs`. */
const spacedBy = (minIntervalMs: number): ((still: MediaPosition) => boolean) => {
  let lastKept = -Infinity;

  return still => {
    if (still.capturedAt.getTime() - lastKept < minIntervalMs) return false;

    lastKept = still.capturedAt.getTime();
    return true;
  };
};

/** The nearest picture of the camera shown beside this one, or null where it took none that close. */
const nearestFrame = (at: Date, frames: readonly MediaPosition[], toleranceMs: number): MediaPosition | null => {
  let best: MediaPosition | null = null;
  let distance = Math.max(toleranceMs, 1000);

  for (const frame of frames) {
    const apart = Math.abs(frame.capturedAt.getTime() - at.getTime());
    if (apart <= distance) {
      best = frame;
      distance = apart;
    }
  }

  return best;
};
