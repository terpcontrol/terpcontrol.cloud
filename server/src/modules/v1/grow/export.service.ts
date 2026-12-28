import { isAvatarOf } from '@common/v1/avatar';
import { everStoodIn, staysBeside } from '@common/v1/camera-placements';
import { linesHeldOf, staysWith, stoodIn } from '@common/v1/device-placements';
import { Span } from '@common/v1/range';
import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, addAbortSignal } from 'node:stream';
import { finished } from 'node:stream/promises';
import { Model } from 'mongoose';
import type { DeviceSeries, ExportScope, ExportState, Media, Metric, OutputMetric } from '@fg2/shared-types/v1';
import { metric as metricShape, outputMetric } from '@fg2/shared-types/v1-schemas';
import { BackgroundWork } from '@common/background-work';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { zoneOfOwner } from '@common/v1/owner-zone';
import { AccessContext, SubjectType } from '@common/v1/access.types';
import { localOf } from '@common/v1/local-time';
import { MODEL_V1 } from '@database/models';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { DataService } from '@modules/data/data.service';
import { MediaDeliveryService } from '@modules/v1/camera/media-delivery.service';
import { MediaService } from '@modules/v1/camera/media.service';
import { logger } from '@utils/logger';
import { isCalendarFilm } from '../camera/film-periods';
import { READING_KINDS, linesOfGrow } from '../diary/diary-entries';
import { everyFilmOf } from '../diary/diary-pictures';
import { spacesDuring } from './grow-places';
import {
  DIARY_COLUMNS,
  Names,
  accountCsv,
  accountSettingsJson,
  alarmsCsv,
  alertsCsv,
  camerasCsv,
  climateColumns,
  climateRows,
  csvHeader,
  csvOf,
  csvRows,
  devicesCsv,
  diaryRows,
  growCsv,
  measurementsCsv,
  plansCsv,
  plantsCsv,
  spacesCsv,
  stillsCsv,
  tasksCsv,
} from './export-csv';
import { ZipWriter } from './export-zip';

/**
 * Exports: a zip of a grow, or of everything an account has.
 *
 * The ADR settles the shape and this is it. A zip of a season with its pictures
 * in it does not finish inside a request, so the route answers a job and the
 * job is polled; and the job is not a collection of its own but the media row
 * that the finished file will be. That one decision is what makes the rest
 * free: the bytes go in the bucket the pictures use, `GET /media/{id}/content`
 * serves them without knowing what they are. Only its end is its own: a day
 * after it was built it is deleted.
 *
 * **Who may have one.** Exporting needs `own`, which is the strictest need
 * there is: this is everything about a grow in one file, weights and plant
 * counts included, and a demo session, a share link and a public address are
 * none of them the owner. The row itself is private the same way - `access()`
 * resolves an export to the account that asked for it and to nobody else - so
 * one person's job id tells another person nothing at all, not even that it
 * exists.
 */

/**
 * The builder's own beat. A queued export wakes it; this is what catches one
 * left behind while the server was down - which is rarely one still saying
 * `queued` and usually one saying `rendering`, because a build that was
 * interrupted had already started.
 */
const DRAIN_INTERVAL_MS = 5 * 60 * 1000;
const QUEUE_WAKE_MS = 2000;
const FIRST_PASS_MS = 60 * 1000;

/**
 * How long a row may say `rendering` before it is taken for a build that will
 * never finish. Two passes: long enough that a season of photos is not given up
 * on half way through, short enough that a restart costs one pass.
 */
const STALE_BUILD_MS = 2 * DRAIN_INTERVAL_MS;

/** How long a finished export is there to be downloaded: a grow's is gigabytes, and every backup carries it. */
const KEPT_MS = 24 * 60 * 60 * 1000;

/** One at a time: a zip is minutes of reading and writing, and two of them would only make each other slower. */
const EXPORTS_PER_PASS = 1;

/** Abandoned builds put back in the queue in one pass. More than the one it then builds, so a restart is not undone a pass at a time. */
const REQUEUE_PER_PASS = 20;

/**
 * How fine the climate file is, and the one place in the export where what is
 * written is not what was stored.
 *
 * A device sends a sample every five seconds - `docs/device-protocol.md` has
 * the constant, and a day of one controller is some sixteen thousand rows of
 * every field it reports - and the store keeps every one of them for as long as
 * the account's retention says. The reader answers the mean of a window, so a
 * minute here is a dozen readings to the row rather than the two an earlier
 * comment claimed, and the file is a twelfth of what the store holds.
 *
 * It stays a minute. A minute is fine enough to watch a heater cycle against a
 * night, and it is a file a spreadsheet opens: one device's eleven months come
 * to fifty megabytes at this step and would come to six hundred at five
 * seconds, so an account with a few devices would export several gigabytes of
 * CSV on top of its pictures - a download that fails is worse than a mean. The
 * cost of that choice is not hidden: `readmeOf` below says the rows are minute
 * means, says which minute a stamp names, and says that an output that is only
 * ever on or off arrives as the share of the minute it was on.
 */
const CLIMATE_STEP_SECONDS = 60;

/** How much of a grow one read of the store covers, at that step. The reader widens a step that asks for more points than it will answer. */
const CLIMATE_CHUNK_MS = 12 * 60 * 60 * 1000;

/** Everything a device can measure or drive, because an export is not a chart and nobody ticked anything. */
const EXPORTED_METRICS: readonly Metric[] = metricShape.options.filter(name => name !== 'offline');
const EXPORTED_OUTPUTS: readonly OutputMetric[] = outputMetric.options;

@Injectable()
export class ExportService implements OnModuleInit, OnApplicationShutdown {
  private readonly work = new BackgroundWork();

  /** The exports this process has in hand, so that a long build is not mistaken for an abandoned one and started a second time, and can be given up. */
  private readonly building = new Map<string, AbortController>();

  constructor(
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.plant) private readonly plants: Model<PlantDocument>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.alarmRule) private readonly alarmRules: Model<StoredAlarmRule>,
    @InjectModel(MODEL_V1.alert) private readonly alerts: Model<StoredAlert>,
    @InjectModel(MODEL_V1.reminder) private readonly reminders: Model<ReminderDocument>,
    @InjectModel(MODEL_V1.plan) private readonly plans: Model<StoredPlan>,
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
    @InjectModel(MODEL_V1.media) private readonly pictures: Model<MediaDocument>,
    private readonly media: MediaService,
    private readonly delivery: MediaDeliveryService,
    private readonly data: DataService,
    private readonly access: AccessService,
  ) {}

  public onModuleInit(): void {
    this.work.schedule('The first pass of the export builder', () => this.drain(), FIRST_PASS_MS);
    this.work.repeat('The export builder', () => this.drain(), DRAIN_INTERVAL_MS);
    // Beside the builder rather than in it: a pass of that can be a build of an hour.
    this.work.repeat('The sweep of old exports', () => this.sweep(), DRAIN_INTERVAL_MS);
  }

  public onApplicationShutdown(): void {
    logger.info('Stopping the export builder');
    this.work.stop();
  }

  /** The export last asked for, however far it is. */
  public async state(userId: string, scope: ExportScope, growId: string | null): Promise<ExportState> {
    const [newest] = await this.media.exportsOf(userId, scope, growId);

    return { media: newest ? this.media.serialise(newest) : null };
  }

  /**
   * The job, whether it was just made or was already there: asking again while
   * one is built is still one export, and only `queued` tells the two apart. A
   * new one deletes whatever there was, a finished file included: a grow's zip
   * runs to gigabytes, and one of them is enough.
   */
  public async ask(userId: string, scope: ExportScope, growId: string | null, now: Date = new Date()): Promise<{ media: Media; queued: boolean }> {
    const before = await this.media.exportsOf(userId, scope, growId);
    const inFlight = before.find(row => !isReady(row) && (this.building.has(row.id) || isInFlight(row, now)));
    if (inFlight) return { media: this.media.serialise(inFlight), queued: false };

    await this.media.deleteExports(before.map(row => row.id));

    const row = await this.media.queue({
      kind: 'export',
      mime: 'application/zip',
      uploadedBy: userId,
      // An export belongs to the account and to nothing that is shared, so it
      // names no grow here; what it is of is in the job.
      capturedAt: now,
      exportJob: { status: 'queued', scope, growId, startedAt: null, endedAt: null, error: null },
    });

    this.work.schedule('A freshly asked-for export', () => this.drain(), QUEUE_WAKE_MS);

    return { media: this.media.serialise(row), queued: true };
  }

  /** Gives up what is being built, or waits to be. One that was finished meanwhile stays. */
  public async cancel(userId: string, scope: ExportScope, growId: string | null): Promise<void> {
    const unfinished = (await this.media.exportsOf(userId, scope, growId)).filter(row => !isReady(row)).map(row => row.id);

    // The rows first: a build that ends finds its row gone, and keeps nothing.
    await this.media.deleteUnfinishedExports(unfinished);
    for (const id of unfinished) this.building.get(id)?.abort();
  }

  /** The exports that were there long enough, and the failures nobody came back for. */
  public async sweep(now: Date = new Date()): Promise<void> {
    await this.media.deleteExportsEndedBefore(new Date(now.getTime() - KEPT_MS));
  }

  /** One pass over the queue. Public so it can be run once, in a test or by hand. */
  public async drain(): Promise<void> {
    await this.requeueAbandoned();

    for (const row of await this.media.queuedExports(EXPORTS_PER_PASS)) {
      if (this.work.isStopped) return;
      if (this.building.has(row.id)) continue;
      await this.build(row);
    }
  }

  /**
   * The builds nobody is building any more. A server stopped mid-zip leaves its
   * row saying `rendering` and no timer looks at those, so they are put back in
   * the queue here rather than waiting for somebody to ask for the same export
   * again - and a row this process is still writing is not one of them,
   * however long it has been taking.
   */
  private async requeueAbandoned(): Promise<void> {
    for (const row of await this.media.stalledExports(REQUEUE_PER_PASS, new Date(Date.now() - STALE_BUILD_MS))) {
      if (!row.exportJob || this.building.has(row.id)) continue;

      logger.warn(`Export ${row.id} was left half-built and is queued again`);
      await this.media.setExportJob(row.id, { ...row.exportJob, status: 'queued', startedAt: null });
    }
  }

  private async build(row: MediaDocument): Promise<void> {
    const job = row.exportJob;
    if (!job) return;

    const given = new AbortController();
    this.building.set(row.id, given);
    const startedAt = new Date();
    const directory = await mkdtemp(join(tmpdir(), 'export-'));
    const path = join(directory, 'export.zip');

    try {
      if (!(await this.media.setExportJob(row.id, { ...job, status: 'rendering', startedAt }))) return;

      await this.writeArchive(path, directory, row, given.signal);
      await this.media.fill(row.id, path, { exportJob: { ...job, status: 'ready', startedAt, endedAt: new Date(), error: null } });
    } catch (error) {
      if (given.signal.aborted) {
        logger.info(`Export ${row.id} was cancelled`);
        return;
      }

      const detail = error instanceof Error ? error.message : String(error);
      logger.error(`Building export ${row.id} failed: ${detail}`);
      await this.media.setExportJob(row.id, { ...job, status: 'failed', startedAt, endedAt: new Date(), error: detail });
    } finally {
      this.building.delete(row.id);
      await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * The archive itself, into a file the caller then hands to the bucket.
   *
   * A write that fails arrives twice: once at the callback the writer is
   * waiting on, and once as an `error` event on the stream. The event is the
   * dangerous half - nothing listens for it, so node raises it as an uncaught
   * exception, and the process answers those by ending and takes every other
   * request down with it. Listening for it and racing it against the writing is
   * what turns a full disk into a job that says so.
   *
   * The listener stays on for the stream's whole life and both sides of the
   * race are caught, because a failure is rarely the only one: the writing goes
   * on for a moment after the stream is gone, and a second event with nobody
   * left to hear it, or a rejection nobody observed, ends the process just as
   * surely as the first would have.
   *
   * A build that is given up ends the same way: its stream is destroyed under
   * the writing.
   */
  private async writeArchive(path: string, directory: string, row: MediaDocument, given: AbortSignal): Promise<void> {
    const out = addAbortSignal(given, createWriteStream(path));
    const zip = new ZipWriter(out);

    const failed = new Promise<never>((_, reject) => out.on('error', reject));
    const written = (async () => {
      if (row.exportJob?.scope === 'grow' && row.exportJob.growId) await this.writeGrowAlone(zip, row.exportJob.growId, directory);
      else await this.writeAccount(zip, row.uploadedBy, directory);

      await zip.close();
      out.end();
      await finished(out);
    })();

    failed.catch(() => undefined);
    written.catch(() => undefined);

    try {
      await Promise.race([written, failed]);
    } finally {
      out.destroy();
    }
  }

  /**
   * A grow's own zip: its folder, and what the cameras saw of it. The account's
   * zip leaves the camera pictures out: one camera's season is gigabytes, and
   * every grow's at once is more than anybody could download.
   */
  private async writeGrowAlone(zip: ZipWriter, growId: string, directory: string): Promise<void> {
    await this.writeGrow(zip, growId, '', directory);

    const grow = await this.grows.findOne({ id: growId }).lean<GrowDocument>();
    if (!grow) return;
    const [seen] = await this.access.seen([grow], null);
    await this.writeCameras(zip, seen, directory);
  }

  /**
   * One grow, as a folder: what it was, its plants, its diary, its readings,
   * its climate and its pictures. An account export hands in the names it has
   * already read, rather than every grow reading them again.
   */
  private async writeGrow(
    zip: ZipWriter,
    growId: string,
    prefix: string,
    directory: string,
    names?: { people: Names; spaces: Names },
  ): Promise<void> {
    const grow = await this.grows.findOne({ id: growId }).lean<GrowDocument>();
    if (!grow) return;
    const [seen] = await this.access.seen([grow], null);

    const [plants, spaces, people] = await Promise.all([
      this.plants.find({ growId }).sort({ createdAt: 1 }).lean<PlantDocument[]>(),
      names?.spaces ?? this.placeNames(),
      names?.people ?? this.handles(),
    ]);
    const labels: Names = new Map(plants.map(plant => [plant.id, plant.label]));
    const zone = await zoneOfOwner(this.users, grow.ownerId);

    await zip.add(`${prefix}grow.csv`, grow.startedAt, growCsv(grow, spaces, zone), true);
    await zip.add(`${prefix}plants.csv`, grow.startedAt, plantsCsv(plants), true);
    await zip.add(`${prefix}diary.csv`, grow.startedAt, Readable.from(this.diaryOf(linesOfGrow(seen), grow, people, labels, zone)), true);
    await zip.add(`${prefix}measurements.csv`, grow.startedAt, await this.measurementsOf(grow, labels, zone), true);
    await zip.add(`${prefix}climate.csv`, grow.startedAt, Readable.from(this.climateOf(seen)), true);
    await this.writePictures(zip, prefix, grow, directory);
  }

  /**
   * The whole account, which is what the privacy screen calls "export
   * everything": its settings, the places and the hardware in it, the cameras,
   * the alarms and what they raised, the rhythms the task list comes from, the
   * plans its controllers run, every line it wrote that belongs to no grow,
   * the pictures of those lines, the climate of every device it owns, and a
   * folder per grow.
   *
   * Ownership is the boundary and `access()` draws it. The queries narrow by
   * `ownerId` because something has to - `access()` answers about one subject
   * and there is no asking it about a collection - but every row they find is
   * then put to the same decision every request goes through, with the asking
   * account's own context and nothing else. A grow this account was invited to
   * is therefore not here: a member may read it, log in it and manage it, and
   * `own` is the one need a membership never widens. That is also why an
   * administrator exporting their own account gets their own account: the
   * context is built without `isAdmin`, so the decision is made as the person
   * rather than as the office.
   *
   * What a member wrote inside a grow this account owns *is* here, because the
   * grow is. The diary carries its author, so a line of somebody else's is
   * theirs on the page as well as in the model.
   */
  private async writeAccount(zip: ZipWriter, userId: string | null, directory: string): Promise<void> {
    const user = userId ? await this.users.findOne({ id: userId }).lean<StoredUser>() : null;
    if (!user) return;

    const ctx: AccessContext = { userId: user.id, isAdmin: false, isDemo: false, demoOwnerId: null, shareToken: null };
    const [spaces, devices, grows, cameras] = await Promise.all([
      this.owned(ctx, 'space', await this.spaces.find({ ownerId: user.id }).sort({ createdAt: 1 }).lean<SpaceDocument[]>()),
      this.owned(ctx, 'device', await this.devices.find({ ownerId: user.id }).sort({ createdAt: 1 }).lean<StoredDevice[]>()),
      this.owned(ctx, 'grow', await this.grows.find({ ownerId: user.id }).sort({ startedAt: 1 }).lean<GrowDocument[]>()),
      this.owned(ctx, 'camera', await this.cameras.find({ ownerId: user.id }).sort({ createdAt: 1 }).lean<CameraDocument[]>()),
    ]);

    const spaceIds = spaces.map(space => space.id);
    const deviceIds = devices.map(device => device.id);
    const spaceNames: Names = new Map(spaces.map(space => [space.id, space.name]));
    // A device that has never been named is known by its id, which is what the
    // fleet screen falls back to as well.
    const deviceNames: Names = new Map(devices.map(device => [device.id, device.name ?? device.id]));
    const cameraNames: Names = new Map(cameras.map(camera => [camera.id, camera.name]));
    const subjects: Names = new Map([...spaceNames, ...grows.map((grow): [string, string] => [grow.id, grow.name])]);
    const people = await this.handles();

    const [members, rules, alerts, reminders, plans] = await Promise.all([
      this.membersOf(spaceIds, people),
      this.alarmRules
        .find({ deviceId: { $in: deviceIds } })
        .sort({ createdAt: 1 })
        .lean<StoredAlarmRule[]>(),
      this.alerts
        .find({ $or: [{ deviceId: { $in: deviceIds } }, { cameraId: { $in: cameras.map(camera => camera.id) } }] })
        .sort({ startedAt: 1 })
        .lean<StoredAlert[]>(),
      this.reminders
        .find({ 'subject.id': { $in: [...spaceIds, ...grows.map(grow => grow.id)] } })
        .sort({ createdAt: 1 })
        .lean<ReminderDocument[]>(),
      this.plans
        .find({ deviceId: { $in: deviceIds } })
        .sort({ createdAt: 1 })
        .lean<StoredPlan[]>(),
    ]);

    await zip.add('account.json', user.createdAt, accountSettingsJson(user), true);
    await zip.add('account.csv', user.createdAt, accountCsv(user), true);
    await zip.add('spaces.csv', user.createdAt, spacesCsv(spaces, spaceNames, members), true);
    await zip.add('devices.csv', user.createdAt, devicesCsv(devices, spaceNames), true);
    await zip.add('cameras.csv', user.createdAt, camerasCsv(cameras, spaceNames), true);
    await zip.add('alarms.csv', user.createdAt, alarmsCsv(rules, deviceNames), true);
    await zip.add('alerts.csv', user.createdAt, alertsCsv(alerts, deviceNames, cameraNames), true);
    await zip.add('tasks.csv', user.createdAt, tasksCsv(reminders, subjects, people), true);
    await zip.add('plans.csv', user.createdAt, plansCsv(plans, deviceNames), true);

    // The lines that belong to no grow: what happened in a tent, and what the
    // hardware said. Each grow's own diary is in its folder.
    const elsewhere = {
      growId: null,
      $or: [{ spaceId: { $in: spaceIds } }, ...linesHeldOf(devices)],
    };
    await zip.add('diary.csv', user.createdAt, Readable.from(this.diaryOf(elsewhere, null, people, new Map(), null)), true);

    await this.writeOwnPictures(zip, user, elsewhere, directory);
    await this.writeFilms(zip, cameras, directory, user.createdAt);
    await this.writeStillsInventory(zip, cameras, user.createdAt);
    await zip.add('README.txt', user.createdAt, readmeOf(), true);
    for (const device of devices) await this.writeDeviceClimate(zip, device);
    const places = await this.placeNames();
    for (const grow of grows) {
      await this.writeGrow(zip, grow.id, `grows/${grow.slug}/`, directory, { people, spaces: places });
      await this.writeFiles(zip, `grows/${grow.slug}/`, [grow.filmMediaId], directory, grow.startedAt, 'films');
    }
  }

  /**
   * Every finished film of every camera the account owns, in one folder.
   *
   * A film belongs to its camera and to nothing else - no grow, no space - so
   * neither the grow folders nor the diary can reach one, and before this they
   * were the part of "export everything" that was in no export at all. There
   * are a handful per camera: the rolling ones and those of its grows' phases, which replace themselves,
   * and whatever somebody composed and kept. A film that is still rendering or
   * that failed is left out, because there are no bytes behind it.
   */
  private async writeFilms(zip: ZipWriter, cameras: readonly CameraDocument[], directory: string, listedAt: Date): Promise<void> {
    const films = await this.media.ofCameras(
      cameras.map(camera => camera.id),
      'timelapse',
    );

    const ready = films.filter(film => film.render === null || film.render.status === 'ready');
    await this.writeFiles(
      zip,
      '',
      ready.map(film => film.id),
      directory,
      listedAt,
      'films',
    );
  }

  /**
   * What the zip does not hold, named and counted rather than quietly absent -
   * the rule the missing list beside it already follows.
   *
   * Single stills stay in the app. One camera keeps a picture every thirty
   * seconds and thins them as they age, which still comes to tens of thousands
   * of files and gigabytes over the three years they are kept, so a zip of them
   * is neither buildable nor downloadable. What a grower is owed instead is the
   * difference: how many each camera holds, how much they weigh and which
   * stretch of time they cover, so that nobody has to guess what stayed behind.
   */
  private async writeStillsInventory(zip: ZipWriter, cameras: readonly CameraDocument[], listedAt: Date): Promise<void> {
    const tally = await this.media.tallyOfCameras(
      cameras.map(camera => camera.id),
      'still',
    );

    await zip.add('stills.csv', listedAt, stillsCsv(cameras, tally), true);
  }

  /**
   * The rows of a batch this account really owns. The query that found them
   * said so already; this is the same claim put to the one function that
   * decides it, so that an export cannot be the one place in the server where
   * ownership means something slightly different.
   */
  private async owned<T extends { id: string }>(ctx: AccessContext, type: SubjectType, rows: T[]): Promise<T[]> {
    const allowed: T[] = [];
    for (const row of rows) {
      if (await this.access.access(ctx, subjectRef(type, row.id), 'own')) allowed.push(row);
    }

    return allowed;
  }

  /** Who each place is shared with, by handle: the grower reading this knows their tent by its name and their friend by theirs. */
  private async membersOf(spaceIds: string[], people: Names): Promise<Map<string, string[]>> {
    const rows = await this.memberships.find({ spaceId: { $in: spaceIds } }).lean<MembershipDocument[]>();

    const bySpace = new Map<string, string[]>();
    for (const row of rows) bySpace.set(row.spaceId, [...(bySpace.get(row.spaceId) ?? []), people.get(row.userId) ?? row.userId]);

    return bySpace;
  }

  /**
   * A device's whole climate, whatever it was ever pointed at. The grow folders
   * hold the same readings cut to the seasons they belong to, and this is what
   * is left over: a fridge that has never been part of a grow, and the weeks
   * between two of them, which would otherwise be the one thing an export of
   * everything did not have.
   *
   * It starts where the device does rather than at an arbitrary depth, so an
   * install with years behind it hands over the years.
   */
  private async writeDeviceClimate(zip: ZipWriter, device: StoredDevice): Promise<void> {
    const from = device.state?.claimedAt ?? device.createdAt;
    const whole = { startsAt: from, endsAt: new Date() };
    await zip.add(`climate/${device.id}.csv`, from, Readable.from(this.climateBetween([{ deviceId: device.id, stay: whole }], whole)), true);
  }

  /**
   * The pictures of the lines that belong to no grow, and the face the account
   * wears. Each grow's own are written with the grow.
   */
  private async writeOwnPictures(zip: ZipWriter, user: StoredUser, elsewhere: Record<string, unknown>, directory: string): Promise<void> {
    const named: string[] = await this.entries.distinct('mediaIds', elsewhere);
    const avatar = user.avatarMediaId ? await this.media.byId(user.avatarMediaId) : null;
    await this.writeFiles(zip, '', [...named, isAvatarOf(avatar, user.id) ? user.avatarMediaId : null], directory, user.createdAt);
  }

  /**
   * The diary as it comes out of the database, in blocks. A season of a busy
   * tent is hundreds of thousands of lines - a device writes one whenever it has
   * something to say - so it is never held whole in memory on either side.
   */
  private async *diaryOf(
    filter: Record<string, unknown>,
    grow: GrowDocument | null,
    people: Names,
    plants: Names,
    zone: string | null,
  ): AsyncGenerator<Buffer> {
    yield csvHeader(DIARY_COLUMNS);

    let block: EntryDocument[] = [];
    const cursor = this.entries.find(filter).sort({ occurredAt: 1, id: 1 }).lean<EntryDocument>().cursor();
    for (let entry = await cursor.next(); entry != null; entry = await cursor.next()) {
      block.push(entry);
      if (block.length >= 500) {
        yield csvRows(diaryRows(block, grow, people, plants, zone));
        block = [];
      }
    }

    if (block.length > 0) yield csvRows(diaryRows(block, grow, people, plants, zone));
  }

  private async measurementsOf(grow: GrowDocument, plants: Names, zone: string | null): Promise<Buffer> {
    const entries = await this.entries
      .find({ growId: grow.id, kind: { $in: READING_KINDS } })
      .sort({ occurredAt: 1, id: 1 })
      .lean<EntryDocument[]>();

    return measurementsCsv(entries, grow.measurements, grow, plants, zone);
  }

  /**
   * The climate of everything that stood where the grow stood, while it stood
   * there and its owner saw the place (`seenGrows`), half a day at a time. The store answers a bounded number of points per read, so a season is
   * a few hundred reads rather than one that would be widened until a row was
   * an hour of a heater.
   */
  private async *climateOf(grow: GrowDocument): AsyncGenerator<Buffer> {
    const endsAt = grow.endedAt ?? new Date();
    const whole = { startsAt: grow.startedAt, endsAt };
    const spaceIds = spacesDuring(grow, grow.startedAt, endsAt).filter((id): id is string => id !== null);
    // Every device that stood there while the grow did, each for the days the two were there together.
    const stood = await stoodIn(this.devices, spaceIds, whole, {});
    const together = stood.flatMap(one =>
      joined(staysWith(one.device.placements, grow.placements, whole)).map(stay => ({ deviceId: one.device.id, stay })),
    );

    yield* this.climateBetween(together, whole);
  }

  /**
   * The same file for whatever devices and whatever stretch of time the caller
   * means - a grow's places or a device's whole life - each device over the
   * part of the stretch named for it.
   */
  private async *climateBetween(devices: readonly { deviceId: string; stay: Span }[], { startsAt, endsAt }: Span): AsyncGenerator<Buffer> {
    yield csvHeader(climateColumns(EXPORTED_METRICS, EXPORTED_OUTPUTS));
    if (devices.length === 0) return;

    for (let from = startsAt.getTime(); from < endsAt.getTime(); from += CLIMATE_CHUNK_MS) {
      const window = { startsAt: new Date(from), endsAt: new Date(Math.min(from + CLIMATE_CHUNK_MS, endsAt.getTime())) };
      const series: DeviceSeries[] = await Promise.all(
        devices.flatMap(({ deviceId, stay }) => {
          const part = {
            startsAt: new Date(Math.max(window.startsAt.getTime(), stay.startsAt.getTime())),
            endsAt: new Date(Math.min(window.endsAt.getTime(), stay.endsAt.getTime())),
          };
          return part.endsAt > part.startsAt
            ? [this.data.series(deviceId, { ...part, stepSeconds: CLIMATE_STEP_SECONDS, metrics: EXPORTED_METRICS, outputs: EXPORTED_OUTPUTS })]
            : [];
        }),
      );

      const rows = climateRows(series, EXPORTED_METRICS, EXPORTED_OUTPUTS).filter(row => row.slice(2).some(value => value !== null));
      if (rows.length > 0) yield csvRows(rows);
    }
  }

  /**
   * The pictures of a grow: what its lines point at, and what it is shown by.
   *
   * What the cameras made is not among them: a grow's own zip has that from
   * `writeCameras`, and the account's has every film once, under `films/`, where
   * a grow folder would copy it into every season the camera looked at.
   */
  private async writePictures(zip: ZipWriter, prefix: string, grow: GrowDocument, directory: string): Promise<void> {
    const named: string[] = await this.entries.distinct('mediaIds', { growId: grow.id });
    const own = await this.media.ofGrow(grow.id);

    await this.writeFiles(zip, prefix, [...own.map(row => row.id), ...named, grow.coverMediaId], directory, grow.startedAt);
  }

  /**
   * What the cameras saw of a grow: per camera where the grow stood a folder
   * with every picture from its time there, and one with every film. A removed
   * camera is included, as it is in the diary. The film the grow is told under
   * is in it whatever it was made of.
   */
  private async writeCameras(zip: ZipWriter, grow: GrowDocument, directory: string): Promise<void> {
    const span = { startsAt: grow.startedAt, endsAt: grow.endedAt ?? new Date() };
    const spaceIds = spacesDuring(grow, span.startsAt, span.endsAt).filter((id): id is string => id !== null);
    const cameras = await this.cameras.find(everStoodIn(spaceIds)).sort({ createdAt: 1 }).lean<CameraDocument[]>();
    const zone = await zoneOfOwner(this.users, grow.ownerId);
    const films = await everyFilmOf(this.pictures, grow, cameras, spaceIds, span);

    const folders = new Set<string>();
    for (const camera of cameras) {
      const stills: string[] = [];
      const stays = staysBeside(camera, grow.placements, span);
      for await (const still of this.media.positions({ cameraId: camera.id, kind: 'still', stays })) stills.push(still.id);
      const filmed = films.filter(film => film.cameraId === camera.id).map(film => film.id);
      if (stills.length === 0 && filmed.length === 0) continue;

      const folder = folderNameOf(camera.name, folders);
      const names = new Set<string>();
      await this.writeFiles(zip, '', filmed, directory, grow.startedAt, `films/${folder}`, row => filmNameOf(row, zone, names));
      await this.writeFiles(zip, '', stills, directory, grow.startedAt, `cameras/${folder}`, row => stillNameOf(row, zone));
    }

    if (!films.some(film => film.id === grow.filmMediaId)) await this.writeFiles(zip, '', [grow.filmMediaId], directory, grow.startedAt, 'films');
  }

  /**
   * The copying itself, which a grow's folder and the account's own root both
   * do.
   *
   * Each picture is taken out of the bucket onto the disk before it goes into
   * the archive, one at a time. An entry's header is written before its bytes,
   * so a stream that died half way through would leave a truncated entry and an
   * archive that will not open; copying first is what makes a picture whose
   * bytes are gone one picture missing rather than the whole export lost.
   */
  private async writeFiles(
    zip: ZipWriter,
    prefix: string,
    mediaIds: readonly (string | null)[],
    directory: string,
    listedAt: Date,
    folder = 'photos',
    nameOf: (row: MediaDocument) => string = fileNameOf,
  ): Promise<void> {
    const ids = new Set(mediaIds.filter((id): id is string => typeof id === 'string'));

    const unreadable: string[] = [];
    for (const id of ids) {
      // Nothing can be read into a build's directory once the build is over, which is not the picture's doing.
      if (zip.isOver) throw new Error('The archive was given up');

      const row = await this.media.byId(id);
      // An export of an export would be this week's zip inside next week's.
      if (!row || row.kind === 'export') continue;

      const scratch = join(directory, `picture-${row.id}`);
      try {
        await this.delivery.copyToFile(row, scratch);
      } catch (error) {
        logger.error(`Leaving picture ${row.id} out of an export: ${error}`);
        unreadable.push(row.id);
        continue;
      }

      try {
        await zip.add(`${prefix}${folder}/${nameOf(row)}`, row.capturedAt, createReadStream(scratch));
      } finally {
        await rm(scratch, { force: true });
      }
    }

    // What could not be read is named rather than quietly absent: somebody
    // counting their photos back is owed the difference.
    if (unreadable.length > 0) {
      await zip.add(
        `${prefix}${folder}/missing.csv`,
        listedAt,
        csvOf(
          ['mediaId'],
          unreadable.map(id => [id]),
        ),
        true,
      );
    }
  }

  /** Every handle, which is how a line names its author. */
  private async handles(): Promise<Names> {
    const users = await this.users.find({}, { id: 1, handle: 1 }).lean<Pick<StoredUser, 'id' | 'handle'>[]>();
    return new Map(users.map(user => [user.id, user.handle]));
  }

  /** Every place's name, which is how a grow's placements are told. */
  private async placeNames(): Promise<Names> {
    const spaces = await this.spaces.find({}, { id: 1, name: 1 }).lean<Pick<SpaceDocument, 'id' | 'name'>[]>();
    return new Map(spaces.map(space => [space.id, space.name]));
  }
}

/** Stretches in order with those that overlap or touch made one: two stays of a split grow in one place are read once. */
const joined = (spans: readonly Span[]): Span[] =>
  spans.reduce<Span[]>((all, span) => {
    const last = all[all.length - 1];
    if (!last || span.startsAt > last.endsAt) return [...all, span];

    return [...all.slice(0, -1), { startsAt: last.startsAt, endsAt: span.endsAt > last.endsAt ? span.endsAt : last.endsAt }];
  }, []);

const isReady = (row: MediaDocument): boolean => row.exportJob?.status === 'ready';

/**
 * Whether somebody is still going to build this. A row left saying `rendering`
 * by a server that went down would otherwise answer every later request with a
 * file nothing is writing.
 */
const isInFlight = ({ exportJob: job }: MediaDocument, now: Date): boolean =>
  job?.status === 'queued' || (job?.status === 'rendering' && job.startedAt !== null && now.getTime() - job.startedAt.getTime() < STALE_BUILD_MS);

/**
 * What the zip says about itself.
 *
 * A grower who has just exported everything and is about to delete their
 * account reads this rather than a settings screen, possibly years later and
 * certainly without the app in front of them. So it names what is here, names
 * what is not, and says why - and the two things it does not hand over whole
 * are the single stills and the raw climate, both for the same reason, which is
 * a number rather than a policy.
 *
 * The climate paragraph is here rather than in the file it is about because a
 * CSV has nowhere to say anything: a comment line breaks the first thing that
 * opens it, and a column renamed to confess the averaging breaks the reader
 * somebody wrote last year. This is the file the zip explains itself in, and it
 * already carries the other exclusion.
 */
const readmeOf = (): Buffer =>
  Buffer.from(
    [
      'Your Terp Control export',
      '',
      'account.json / account.csv  your settings, as the app holds them',
      'spaces.csv, devices.csv, cameras.csv, alarms.csv, alerts.csv, tasks.csv, plans.csv',
      '                            the places, the hardware and what it was told to do',
      'diary.csv                   every line that belongs to no grow, with its author',
      'photos/                     the pictures those lines point at, and your avatar',
      'films/                      every finished timelapse of every camera you own',
      'climate/<device>.csv        the climate of each device, a row a minute',
      'grows/<grow>/               a folder each: the diary, the plants, the readings',
      '                            and the photos of that season, and the film you made of it',
      'stills.csv                  how many single stills each camera holds',
      '',
      'The single stills themselves are not in here. A camera keeps a picture every',
      'thirty seconds and thins them as they age; one camera still comes to tens of',
      'thousands of files over the years they are kept, which is not a file anybody',
      'could download. stills.csv says exactly how many each camera has and which',
      'stretch of time they cover, and the films above are made from them. The export',
      'of a single grow, at the end of its report, has the pictures its cameras took',
      'of it, beside their films.',
      '',
      'The climate files are a row a minute, not a row a reading. A device sends a',
      'reading every five seconds, so each row is the mean of the ten or twelve',
      'readings of one minute - the minute ending at the instant in measuredAt. A',
      'minute is fine enough to see a heater cycling through a night, and it keeps',
      'these files to something a spreadsheet will open: every reading would be a',
      'dozen times as many rows, which for a few devices over a season is gigabytes',
      'of CSV.',
      '',
      'Two things follow from the averaging, and neither is an error in the file. A',
      'peak that lasted seconds is flattened into the minute around it, so the',
      'extremes here are gentler than the ones the app drew at the time. And an',
      'output that is only ever on or off is averaged like everything else: an',
      'out_dehumidifier of 0.67 is a relay that was on for forty seconds of that',
      'minute, and not a level the device was ever given.',
      '',
    ].join('\n'),
    'utf8',
  );

/** What a picture is called in the archive: the day it was taken, so a folder sorts into the order the grow happened in. */
const fileNameOf = (row: MediaDocument): string => `${row.capturedAt.toISOString().slice(0, 10)}-${row.id}.${extensionOf(row)}`;

/**
 * What a camera's picture is called: when it was taken, on the grower's own
 * clock. The offset keeps apart the two hours a clock put back goes through.
 */
const stillNameOf = (row: MediaDocument, zone: string | null): string =>
  `${localOf(row.capturedAt, zone).toFormat('yyyy-MM-dd_HH-mm-ssZZZ')}.${extensionOf(row)}`;

/**
 * What a film is called: what it is a film of and the days it shows, on the grower's own calendar - of a day, a week or a
 * month the day it begins on, looked for at noon because an older film was cut at the midnight of another zone. Two films
 * can be of the same days: a phase's own and the one somebody asked for.
 */
const filmNameOf = (row: MediaDocument, zone: string | null, taken: Set<string>): string => {
  const dayOf = (at: number): string => localOf(new Date(at), zone).toFormat('yyyy-MM-dd');
  const from = row.capturedAt.getTime();
  // The end is the first instant after the film.
  const until = Math.max(from, (row.endsAt?.getTime() ?? from) - 1);
  const days = isCalendarFilm(row) ? [dayOf(from + 12 * 60 * 60 * 1000)] : [...new Set([dayOf(from), dayOf(until)])];

  return `${freeName([row.window ?? 'film', ...days].join('_'), taken)}.${extensionOf(row)}`;
};

const extensionOf = (row: MediaDocument): string => row.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin';

/** A camera's name as a folder any system can unpack, and one no other camera in `taken` has. */
const folderNameOf = (name: string, taken: Set<string>): string => {
  const plain =
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 60)
      .trim() || 'camera';

  return freeName(plain, taken);
};

/** A name nothing in `taken` has yet, which it then has. */
const freeName = (name: string, taken: Set<string>): string => {
  let free = name;
  // Compared without case, as Windows and macOS do.
  for (let nth = 2; taken.has(free.toLowerCase()); nth += 1) free = `${name} (${nth})`;
  taken.add(free.toLowerCase());

  return free;
};
