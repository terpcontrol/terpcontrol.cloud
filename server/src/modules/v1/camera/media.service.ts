import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Readable } from 'node:stream';
import { QueryFilter, Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { ExportScope, Media, MediaKind, MediaQuality, MediaWindow } from '@fg2/shared-types/v1';
import { RENDER_FAILURE_TEXT } from '@fg2/shared-types/v1-schemas';
import { AccessRange } from '@common/v1/access.types';
import { filmedOnlyIn, takenDuring } from '@common/v1/camera-placements';
import { Span, picturesWithinRange } from '@common/v1/range';
import { CursorPage, findPage, mapPage } from '@common/v1/pages';
import { PageQuery } from '@common/v1/validation';
import { MODEL_V1 } from '@database/models';
import { ImageStore } from '@database/image-store';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { picturesTheWayBackHolds } from '@/migrations/way-back';
import { FILM_FORMAT, FILM_UNREADABLE } from './film-container';
import { isKeptOfAGrow, isKeptOfAPhase } from './film-periods';

/**
 * The `media` collection: one row per picture and per film, and the bytes of it.
 *
 * The bytes live in the image store - GridFS, or an S3 bucket where one is
 * configured - under the id of the row that indexes them - so a still, a film, a diary photo and an avatar are
 * one kind of thing to everything downstream, and the migration moved no file.
 *
 * Deleting a row deletes its bytes: the `media` schema hangs the store off its
 * own delete hooks, which is what keeps half a dozen callers - retention,
 * thinning, a film replacing its predecessor, a removed camera, somebody
 * deleting a photo - from each having to remember.
 */

/** What a picture is of, beside the bytes. The writer owns the id, the size and when the row was made. */
interface MediaDraft {
  kind: MediaKind;
  mime: string;
  cameraId?: string | null;
  growId?: string | null;
  spaceId?: string | null;
  uploadedBy?: string | null;
  capturedAt: Date;
  endsAt?: Date | null;
  window?: MediaWindow | null;
  quality?: MediaQuality | null;
  lengthSeconds?: number | null;
  render?: MediaDocument['render'];
  filmFormat?: number | null;
  spanEndsAt?: Date | null;
  withNights?: boolean;
  framesFrom?: Date;
  framesEvery?: number;
  filmedIn?: MediaDocument['filmedIn'];
  replaces?: string | null;
  exportJob?: MediaDocument['exportJob'];
  lit?: boolean | null;
  monochrome?: boolean | null;
  orientation?: MediaDocument['orientation'];
}

/** How many times a film is begun before it is given up: a render that ends the process would otherwise end it after every start. */
const MAX_RENDER_STARTS = 3;

/** What makes a film the film of a span (see the unique index of `media`). */
export type FilmSpan = Pick<MediaDocument, 'cameraId' | 'window' | 'capturedAt'> & { spanEndsAt: Date | null };

/** What a camera holds of one kind, which is what an account's export says about the stills it cannot carry. */
export interface MediaTally {
  count: number;
  bytes: number;
  from: Date;
  until: Date;
}

/** Where a picture sits in its camera's history, which is all a sweep or a film needs of it. */
export interface MediaPosition {
  id: string;
  capturedAt: Date;
}

/** A still and what is known of the light it was taken in (`MediaDocument.lit`). */
export type LitPosition = MediaPosition & Pick<MediaDocument, 'lit'>;

interface MediaFilter {
  cameraId?: string;
  ids?: readonly string[];
  kind?: MediaKind;
  window?: MediaWindow | null;
  /** The window every read clamps to, as `access()` decided it. Both ends count as inside. */
  range?: AccessRange;
  /**
   * The window the reader was granted, which a film has to lie inside whole
   * rather than merely begin in. Kept apart from `range`, which also finds the
   * film that starts at one instant.
   */
  granted?: AccessRange;
  /** Only what was taken inside one of these stretches: the time a camera stood where the reader, or the film, is of. */
  stays?: readonly Span[];
  /** Only the films that show none but these places. */
  filmedIn?: readonly string[];
  /** The films of exactly these places. */
  showing?: readonly (string | null)[];
  /** A half-open span `[from, before)`, which is how the periods a film covers are cut so none shares a frame. */
  from?: Date;
  before?: Date;
}

@Injectable()
export class MediaService {
  constructor(
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    private readonly store: ImageStore,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
  ) {}

  public byId(id: string): Promise<MediaDocument | null> {
    return this.media.findOne({ id }).lean<MediaDocument>();
  }

  /**
   * Whether a grow is told under this picture: it is somebody's chosen cover, or
   * the film of the whole run.
   *
   * Those two are reached because a grow names them and not because of when the
   * shutter closed, so they are the one thing a reader's window does not narrow.
   * A cover picked from week twelve is what a diary looks like on every page of
   * it, including the page a link that was sent week three opens on - which is
   * the same exemption the public page's own picture route makes, for the same
   * reason.
   */
  public async isAGrowsOwnPicture(mediaId: string): Promise<boolean> {
    return (await this.grows.countDocuments({ $or: [{ coverMediaId: mediaId }, { filmMediaId: mediaId }] })) > 0;
  }

  /** Every picture a grow carries, which is what an export of that grow takes with it. */
  public ofGrow(growId: string): Promise<MediaDocument[]> {
    return this.media.find({ growId }).sort({ capturedAt: 1 }).lean<MediaDocument[]>();
  }

  /**
   * The rows of a kind belonging to a set of cameras, oldest first. A still and
   * a film carry their camera and nothing else - no grow, no space - so this is
   * the only way to ask for an account's pictures, and it is what the export
   * takes its films from.
   */
  public ofCameras(cameraIds: readonly string[], kind: MediaKind): Promise<MediaDocument[]> {
    if (cameraIds.length === 0) return Promise.resolve([]);

    return this.media
      .find({ cameraId: { $in: [...cameraIds] }, kind })
      .sort({ capturedAt: 1 })
      .lean<MediaDocument[]>();
  }

  /**
   * How many pictures of a kind each of these cameras holds, and how many bytes
   * they come to. Counted rather than listed because the answer to "how many
   * stills have I got" is a number, and the rows it is a number of run into six
   * figures for one camera over a season.
   */
  public async tallyOfCameras(cameraIds: readonly string[], kind: MediaKind): Promise<Map<string, MediaTally>> {
    if (cameraIds.length === 0) return new Map();

    const rows = await this.media.aggregate<{ _id: string; count: number; bytes: number; from: Date; until: Date }>([
      { $match: { cameraId: { $in: [...cameraIds] }, kind } },
      { $group: { _id: '$cameraId', count: { $sum: 1 }, bytes: { $sum: '$bytes' }, from: { $min: '$capturedAt' }, until: { $max: '$capturedAt' } } },
    ]);

    return new Map(rows.map(row => [row._id, { count: row.count, bytes: row.bytes, from: row.from, until: row.until }]));
  }

  /** The newest row of a kind, which is what a card shows and what a film is built up to. */
  public newest(filter: MediaFilter): Promise<MediaDocument | null> {
    return this.media.findOne(where(filter)).sort({ capturedAt: -1 }).lean<MediaDocument>();
  }

  /** The first of the films that begin in a period and are of the whole of it, not of a grow's part (`spanEndsAt`). */
  public oldestOfAPeriod(filter: Pick<MediaFilter, 'cameraId' | 'window' | 'from' | 'before' | 'showing'>): Promise<MediaDocument | null> {
    return this.media
      .findOne({ ...where({ ...filter, kind: 'timelapse' }), spanEndsAt: null })
      .sort({ capturedAt: 1 })
      .lean<MediaDocument>();
  }

  /** Whether a film of a whole period in one place begins before one of these instants and goes on past it. */
  public async hasFilmAcross(cameraId: string, window: MediaWindow, spaceId: string, instants: readonly Date[]): Promise<boolean> {
    return !!(await this.media.exists({
      cameraId,
      kind: 'timelapse',
      window,
      spanEndsAt: null,
      filmedIn: [spaceId],
      $or: instants.map(at => ({ capturedAt: { $lt: at }, endsAt: { $gt: at } })),
    }));
  }

  /**
   * The films of one span, the last asked for first: one, or beside it the
   * version that is to replace it and is still being made or has failed.
   */
  public filmsOfSpan({ cameraId, window, capturedAt, spanEndsAt }: FilmSpan): Promise<MediaDocument[]> {
    return this.media.find({ cameraId, kind: 'timelapse', window, capturedAt, spanEndsAt }).sort({ createdAt: -1 }).lean<MediaDocument[]>();
  }

  /** The films the builder keeps of phases and grows in front of a camera (`isKept`). */
  public keptFilmsOf(cameraId: string): Promise<MediaDocument[]> {
    return this.media.find({ cameraId, kind: 'timelapse', window: { $in: ['phase', 'grow'] }, spanEndsAt: { $ne: null } }).lean<MediaDocument[]>();
  }

  /** Has a film the builder keeps be the one of a span that ends elsewhere. */
  public async moveSpanEnd(id: string, spanEndsAt: Date): Promise<void> {
    await this.media.updateOne({ id }, { $set: { spanEndsAt } });
  }

  public async page(filter: MediaFilter, query: PageQuery): Promise<CursorPage<Media>> {
    // Nothing is held back here: this lists a camera's own stills and films, and
    // neither carries a space or an uploader.
    return mapPage(await findPage(this.media, [where(filter)], query, { field: 'capturedAt' }), serialise);
  }

  /**
   * One picture: the bytes into the bucket, the row into the collection. Two
   * writes rather than one, and in that order, so a row never points at bytes
   * that are not there - and the bytes are dropped again when the row is refused.
   */
  public storeBytes(draft: MediaDraft, data: Buffer): Promise<MediaDocument> {
    return this.write(draft, id => this.store.upload(id, data).then(() => data.length));
  }

  /** The same for a file that is already on disk, which is how a freshly encoded film gets in. */
  public storeFile(draft: MediaDraft, path: string): Promise<MediaDocument> {
    return this.write(draft, id => this.store.uploadFile(id, path));
  }

  private async write(draft: MediaDraft, upload: (id: string) => Promise<number>): Promise<MediaDocument> {
    const id = uuidv4();
    const bytes = await upload(id);

    try {
      return await this.row(id, draft, bytes);
    } catch (e) {
      await this.store.delete([id]).catch(() => undefined);
      throw e;
    }
  }

  /** A row for a film nobody has rendered yet; the composer fills in the bytes later. */
  public queue(draft: MediaDraft): Promise<MediaDocument> {
    return this.row(uuidv4(), draft, 0);
  }

  private async row(id: string, draft: MediaDraft, bytes: number): Promise<MediaDocument> {
    const row: MediaDocument = {
      id,
      createdAt: new Date(),
      kind: draft.kind,
      mime: draft.mime,
      bytes,
      cameraId: draft.cameraId ?? null,
      growId: draft.growId ?? null,
      spaceId: draft.spaceId ?? null,
      uploadedBy: draft.uploadedBy ?? null,
      capturedAt: draft.capturedAt,
      endsAt: draft.endsAt ?? null,
      window: draft.window ?? null,
      quality: draft.quality ?? null,
      lengthSeconds: draft.lengthSeconds ?? null,
      render: draft.render ?? null,
      exportJob: draft.exportJob ?? null,
      lit: draft.lit ?? null,
      monochrome: draft.monochrome ?? null,
      orientation: draft.orientation ?? null,
      filmFormat: draft.filmFormat ?? null,
      spanEndsAt: draft.spanEndsAt ?? null,
      withNights: draft.withNights,
      framesFrom: draft.framesFrom,
      framesEvery: draft.framesEvery,
      filmedIn: draft.filmedIn ?? null,
      replaces: draft.replaces ?? null,
    };

    await this.media.create(row);
    return row;
  }

  /**
   * The rendered film, onto the row that was queued for it. A row deleted while
   * it rendered - its stills were deleted, and the film was queued anew - takes
   * nothing, and the bytes are dropped again: they may show those stills.
   * Answers whether the row was still there.
   */
  public async fill(id: string, path: string, filled: Partial<MediaDocument>): Promise<boolean> {
    const bytes = await this.store.uploadFile(id, path);
    const { matchedCount } = await this.media.updateOne({ id }, { $set: { ...filled, bytes } });
    if (matchedCount === 0) await this.store.delete([id]);

    return matchedCount > 0;
  }

  /**
   * New bytes for a film that is already there, under the same id: the diaries,
   * a grow's film of the whole run and every open page name it by that id. The
   * old bytes go first - GridFS keeps one file per id - so the film is missing
   * for the moment the upload takes. A row deleted meanwhile takes nothing.
   */
  public async replaceFile(id: string, path: string, filled: Partial<MediaDocument>): Promise<boolean> {
    await this.store.delete([id]);
    return this.fill(id, path, filled);
  }

  /** Writes what is known of a film's format without touching its bytes. */
  public async setFilmFormat(id: string, filmFormat: number): Promise<void> {
    await this.media.updateOne({ id }, { $set: { filmFormat } });
  }

  /**
   * The ids of every film that holds bytes - none queued, none failed - in a
   * format other than `FILM_FORMAT`, leaving out those that could not be read
   * the last time. Read off the rows alone, so it costs a start one indexed
   * query and nothing from the image store.
   */
  public filmsToRepack(): Promise<string[]> {
    return this.media.distinct('id', {
      kind: 'timelapse',
      filmFormat: { $nin: [FILM_FORMAT, FILM_UNREADABLE] },
      bytes: { $gt: 0 },
      'render.status': { $nin: ['queued', 'failed'] },
    });
  }

  public queued(limit: number): Promise<MediaDocument[]> {
    return this.media.find({ 'render.status': 'queued' }).sort({ createdAt: 1 }).limit(limit).lean<MediaDocument[]>();
  }

  /**
   * The films a stopped server left half made, back into the queue - but one
   * that was begun `MAX_RENDER_STARTS` times has failed. Only for a process
   * that renders none itself yet.
   */
  public async requeueRendering(): Promise<number> {
    await this.media.updateMany(
      { 'render.status': 'rendering', renderStarts: { $gte: MAX_RENDER_STARTS } },
      { $set: { 'render.status': 'failed', 'render.endedAt': new Date(), 'render.error': RENDER_FAILURE_TEXT.gaveUp } },
    );
    const { modifiedCount } = await this.media.updateMany(
      { 'render.status': 'rendering' },
      { $set: { 'render.status': 'queued', 'render.startedAt': null } },
    );
    return modifiedCount;
  }

  /** A render begins, and reads its frames only now: what was deleted before is no loss to this film. */
  public async beginRender(id: string, render: MediaDocument['render']): Promise<void> {
    await this.media.updateOne({ id }, { $set: { render, picturesGone: false }, $inc: { renderStarts: 1 } });
  }

  public async setRender(id: string, render: MediaDocument['render']): Promise<void> {
    await this.media.updateOne({ id }, { $set: { render } });
  }

  /**
   * The exports of a scope that one account asked for, newest first. An export
   * belongs to the person who asked and to nothing else, so `uploadedBy` is
   * what it is found by - a second person asking about the same grow finds none
   * of it.
   */
  public exportsOf(uploadedBy: string, scope: ExportScope, growId: string | null): Promise<MediaDocument[]> {
    return this.media
      .find({ kind: 'export', uploadedBy, 'exportJob.scope': scope, 'exportJob.growId': growId })
      .sort({ createdAt: -1 })
      .lean<MediaDocument[]>();
  }

  public async deleteExports(ids: readonly string[]): Promise<void> {
    await this.media.deleteMany({ id: { $in: [...ids] }, kind: 'export' });
  }

  /** The same for a build given up, which spares one finished since it was read. */
  public async deleteUnfinishedExports(ids: readonly string[]): Promise<void> {
    await this.media.deleteMany({ id: { $in: [...ids] }, kind: 'export', 'exportJob.status': { $ne: 'ready' } });
  }

  /** The exports that were finished, or failed, before this. */
  public async deleteExportsEndedBefore(before: Date): Promise<void> {
    await this.media.deleteMany({ 'exportJob.status': { $in: ['ready', 'failed'] }, 'exportJob.endedAt': { $lt: before } });
  }

  /** The exports waiting to be built, oldest first, which is what the worker drains. */
  public queuedExports(limit: number): Promise<MediaDocument[]> {
    return this.media.find({ 'exportJob.status': 'queued' }).sort({ createdAt: 1 }).limit(limit).lean<MediaDocument[]>();
  }

  /**
   * The exports that say they are being built and have said so for too long,
   * which is what a server stopped mid-zip leaves behind. A row that never
   * recorded when it started counts as one of them: nothing is going to finish
   * it either.
   */
  public stalledExports(limit: number, before: Date): Promise<MediaDocument[]> {
    return this.media
      .find({ 'exportJob.status': 'rendering', $or: [{ 'exportJob.startedAt': null }, { 'exportJob.startedAt': { $lt: before } }] })
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean<MediaDocument[]>();
  }

  /** Answers whether the export was still there, which a cancelled one is not. */
  public async setExportJob(id: string, exportJob: MediaDocument['exportJob']): Promise<boolean> {
    return (await this.media.updateOne({ id }, { $set: { exportJob } })).matchedCount > 0;
  }

  /** The whole picture in memory. A film is served and encoded from a stream instead. */
  public download(id: string): Promise<Buffer> {
    return this.store.download(id);
  }

  public read(id: string, range?: { start: number; end: number }): Readable {
    return this.store.read(id, range);
  }

  public copyToFile(id: string, path: string): Promise<void> {
    return this.store.copyToFile(id, path);
  }

  public delete(id: string): Promise<void> {
    return this.deleteMany([id]);
  }

  /** Films given up for another one, sparing one finished since it was read. */
  public async deleteUnfinishedFilms(ids: readonly string[]): Promise<void> {
    if (ids.length > 0) await this.media.deleteMany({ id: { $in: [...ids] }, 'render.status': { $ne: 'ready' } });
  }

  /**
   * A film just made takes the place of the one it was to replace, and of any
   * other version of its span but one asked for since, which is to replace this
   * film. One a grow still names stays beside it: this film did not become that
   * grow's, and the grow keeps the one it has.
   */
  public async takePlace(film: MediaDocument): Promise<void> {
    if (!film.replaces) return;

    const versions = await this.filmsOfSpan({ ...film, spanEndsAt: film.spanEndsAt ?? null });
    const others = versions.filter(version => version.id !== film.id && version.replaces !== film.id).map(version => version.id);
    const named = new Set(await this.grows.distinct('filmMediaId', { filmMediaId: { $in: others } }));
    await this.deleteMany(others.filter(id => !named.has(id)));
    if (named.size === 0) await this.media.updateOne({ id: film.id }, { $set: { replaces: null } });
  }

  /** The films that are made and have not taken their place yet: the server stopped in between, or a grow kept the older one. */
  public filmsWithoutTheirPlace(): Promise<MediaDocument[]> {
    return this.media.find({ kind: 'timelapse', 'render.status': 'ready', replaces: { $ne: null } }).lean<MediaDocument[]>();
  }

  /**
   * Retention is about to delete this camera's stills from before an instant:
   * the films that begin before it can never be made whole again. Written on
   * the film rather than worked out when it is asked for, because the switch
   * may be off again by then. A film still waiting has read no picture yet, and
   * the rolling ones are the builder's. One whose first picture came later than
   * its span begins has lost nothing before that.
   */
  public async losePicturesBefore(cameraId: string, before: Date): Promise<void> {
    await this.media.updateMany(
      {
        kind: 'timelapse',
        window: { $in: ['phase', 'grow', 'custom'] },
        $and: [
          { $or: [{ cameraId }, { 'render.secondCameraId': cameraId }] },
          { $or: [{ framesFrom: { $lt: before } }, { framesFrom: null, capturedAt: { $lt: before } }] },
        ],
        'render.status': { $ne: 'queued' },
        picturesGone: { $ne: true },
      },
      { $set: { picturesGone: true } },
    );
  }

  public count(filter: MediaFilter): Promise<number> {
    return this.media.countDocuments(where(filter));
  }

  /**
   * The films a camera's stills from `from` to `until` may be in: its own, and
   * the ones another camera of its place shows it beside. Queued and failed ones
   * hold no picture; what a film holds exactly is the caller's to narrow.
   */
  public filmsAround(cameraId: string, from: Date, until: Date): Promise<MediaDocument[]> {
    return this.media
      .find({
        kind: 'timelapse',
        capturedAt: { $lte: until },
        'render.status': { $nin: ['queued', 'failed'] },
        $and: [{ $or: [{ cameraId }, { 'render.secondCameraId': cameraId }] }, { $or: [{ endsAt: null }, { endsAt: { $gte: from } }] }],
      })
      .lean<MediaDocument[]>();
  }

  /**
   * In batches, for the sweeps: one round trip per batch rather than per
   * picture. A grow whose film of the whole run goes names none any more: its
   * public page would play one that is not there.
   */
  public async deleteMany(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    await this.media.deleteMany({ id: { $in: ids } });
    await this.grows.updateMany({ filmMediaId: { $in: ids } }, { $set: { filmMediaId: null } });
  }

  /**
   * The pictures a diary holds on to: every one a line names, and every grow's
   * cover. A still is the camera's and goes as it ages; one somebody wrote a
   * line about, or chose to stand for a grow, has become part of the record,
   * and the record outlives the camera's own history. One walk over the lines
   * that carry pictures, which are few among all a place writes.
   */
  public async heldByDiaries(): Promise<Set<string>> {
    const held = new Set<string>();
    const lines = this.entries
      .find({ 'mediaIds.0': { $exists: true } }, { mediaIds: 1, _id: 0 })
      .lean<Pick<EntryDocument, 'mediaIds'>>()
      .cursor();
    for await (const line of lines) for (const id of line.mediaIds) held.add(id);
    for (const cover of await this.grows.distinct('coverMediaId', { coverMediaId: { $ne: null } })) held.add(cover as string);

    return held;
  }

  /** Of these pictures, the ones the previous release still holds a row for, which no sweep of ours may remove yet. */
  public carriedOverAndStillHeld(ids: string[]): Promise<Set<string>> {
    return picturesTheWayBackHolds(this.media.db.db, ids);
  }

  /**
   * Ids and instants, oldest first, as a cursor: a sweep walks a camera's whole
   * history and needs neither the rest of the row nor all of it at once.
   */
  public positions(filter: MediaFilter): AsyncIterable<LitPosition> {
    return this.media.find(where(filter)).select({ id: 1, capturedAt: 1, lit: 1, _id: 0 }).sort({ capturedAt: 1 }).lean<LitPosition>().cursor();
  }

  /** Where the first of some stills was taken in time. */
  public firstPosition(filter: MediaFilter): Promise<MediaPosition | null> {
    return this.media.findOne(where(filter)).select({ id: 1, capturedAt: 1, _id: 0 }).sort({ capturedAt: 1 }).lean<MediaPosition>();
  }

  /** The newest rows of a kind, as positions - what a film is built from. */
  public latestPositions(filter: MediaFilter, limit: number): Promise<MediaPosition[]> {
    return this.media.find(where(filter)).select({ id: 1, capturedAt: 1, _id: 0 }).sort({ capturedAt: -1 }).limit(limit).lean<MediaPosition[]>();
  }

  /**
   * The row on the wire, as much of it as this reader may have.
   *
   * `redacted` is the grant's own flag, and it is what `serialiseDiaryEntry`
   * reads as `hide.authors`: for a stranger, a link holder or a public reader it
   * is true, and for the owner and the people they share the tent with it is
   * false. A photo is the one kind that carries the two ids it turns off, and
   * the diary line that names that very photo has been answering them as null
   * since the redaction was written - so the route that answers the picture had
   * been handing back the tent and the account the diary beside it withheld.
   */
  public serialise(row: MediaDocument, redacted = false): Media {
    return serialise(row, redacted);
  }
}

const where = (filter: MediaFilter): QueryFilter<MediaDocument> => {
  const capturedAt = {
    ...(filter.range?.startsAt ? { $gte: filter.range.startsAt } : {}),
    ...(filter.range?.endsAt ? { $lte: filter.range.endsAt } : {}),
    ...(filter.from ? { $gte: filter.from } : {}),
    ...(filter.before ? { $lt: filter.before } : {}),
  };

  const narrowed = [
    ...(filter.granted ? picturesWithinRange(filter.granted) : []),
    ...(filter.stays ? [takenDuring(filter.stays)] : []),
    ...(filter.filmedIn ? [filmedOnlyIn(filter.filmedIn)] : []),
    ...(filter.showing ? [{ filmedIn: [...filter.showing] }] : []),
  ];

  return {
    ...(filter.cameraId ? { cameraId: filter.cameraId } : {}),
    ...(filter.ids ? { id: { $in: [...filter.ids] } } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.window !== undefined ? { window: filter.window } : {}),
    ...(Object.keys(capturedAt).length > 0 ? { capturedAt } : {}),
    ...(narrowed.length > 0 ? { $and: narrowed } : {}),
  };
};

const serialise = (row: MediaDocument, redacted = false): Media => ({
  id: row.id,
  createdAt: row.createdAt.toISOString(),
  kind: row.kind,
  mime: row.mime,
  bytes: row.bytes,
  cameraId: row.cameraId,
  growId: row.growId,
  // Which corner of somebody's flat the picture was taken in, and the account
  // that took it. A reader outside the tent is shown what the picture is of and
  // told neither, exactly as the diary line carrying it already has it; a still
  // and a film carry neither to begin with.
  spaceId: redacted ? null : row.spaceId,
  uploadedBy: redacted ? null : row.uploadedBy,
  capturedAt: row.capturedAt.toISOString(),
  endsAt: row.endsAt?.toISOString() ?? null,
  window: row.window,
  quality: row.quality,
  lengthSeconds: row.lengthSeconds,
  orientation: row.orientation ?? null,
  ...(row.picturesGone ? { picturesGone: true } : {}),
  ...(row.window === 'week' && row.spanEndsAt ? { partOfWeek: true } : {}),
  ...(isKeptOfAPhase(row) ? { keptOfPhase: true } : {}),
  ...(isKeptOfAGrow(row) ? { keptOfGrow: true } : {}),
  exportJob: row.exportJob
    ? { ...row.exportJob, startedAt: row.exportJob.startedAt?.toISOString() ?? null, endedAt: row.exportJob.endedAt?.toISOString() ?? null }
    : null,
  render: row.render
    ? {
        ...row.render,
        startedAt: row.render.startedAt?.toISOString() ?? null,
        endedAt: row.render.endedAt?.toISOString() ?? null,
      }
    : null,
});
