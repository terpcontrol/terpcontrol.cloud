import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import {
  DeviceClass,
  DeviceClassCreate,
  DeviceClassUpdate,
  ChangeNote,
  DeviceFirmware,
  DeviceFirmwarePage,
  Firmware,
  FirmwareChanges,
  FirmwareChangesQuery,
  FirmwareRef,
  FirmwareCreate,
  FirmwareUpdate,
  Fleet,
  FleetClass,
  FleetFirmwareStats,
} from '@fg2/shared-types/v1';
import { RELEASE_CHANNELS } from '@fg2/shared-types/v1-schemas';
import { BackgroundWork } from '@common/background-work';
import { CursorPage, findPage, mapPage } from '@common/v1/pages';
import { conflict, notFound } from '@common/v1/problem';
import { onlineSince } from '@common/v1/value-age';
import { PageQuery } from '@common/v1/validation';
import { MODEL_V1 } from '@database/models';
import { StoredDeviceClass } from '@database/schemas/v1/device-classes.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { StoredFirmware } from '@database/schemas/v1/firmwares.schema';
import { StoredFirmwareBinary } from '@database/schemas/v1/firmware-binaries.schema';
import { logger } from '@utils/logger';
import { updateFilters } from './firmware-rollout.service';

/**
 * The builds this cloud hands out and the classes they are handed out to.
 *
 * A class is the update unit: a device belongs to one, a channel of the class
 * names the build that channel's devices should be running, and the rollout
 * reads nothing else to decide what to send. The bytes of a build live in
 * `firmwareBinaries` and are streamed by the device protocol; nothing here ever
 * loads one.
 */

/**
 * The hardware types this cloud knows. A device names its type when it
 * registers, and a type with no class is a device that cannot be enrolled at
 * all - so they are seeded rather than created by hand, which is what makes a
 * fresh install one a device can register with.
 *
 * No channel points anywhere until a build is rolled out, so a seeded class
 * hands out nothing. They are never updated afterwards: how fast a class is
 * rolled out is an operator's decision once it has been made.
 */
const SEEDED_CLASSES: readonly { name: string; description: string }[] = [
  { name: 'fridge', description: 'Fridge Controller' },
  { name: 'fan', description: 'Fan Controller' },
  { name: 'light', description: 'Light Controller' },
  { name: 'plug', description: 'Plantalytix Socket' },
  { name: 'controller', description: 'FG Controller 2.0' },
];

/** What a seeded class starts with: as many devices updating at once, and the failures that stop it. */
const SEEDED_CONCURRENT_UPDATES = 5;
const SEEDED_MAX_FAILURES = 10;

@Injectable()
export class FleetService implements OnModuleInit, OnApplicationShutdown {
  private readonly work = new BackgroundWork();

  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.deviceClass) private readonly classes: Model<StoredDeviceClass>,
    @InjectModel(MODEL_V1.firmware) private readonly firmwares: Model<StoredFirmware>,
    @InjectModel(MODEL_V1.firmwareBinary) private readonly binaries: Model<StoredFirmwareBinary>,
  ) {}

  public onModuleInit(): void {
    this.work.run('Creating the device classes', () => this.seedClasses());
  }

  public onApplicationShutdown(): void {
    this.work.stop();
  }

  // ---------------------------------------------------------------- classes

  private async seedClasses(): Promise<void> {
    for (const seeded of SEEDED_CLASSES) {
      if (await this.classes.exists({ name: seeded.name })) continue;

      logger.info(`Creating the device class ${seeded.name}`);
      await this.classes.create({
        id: uuidv4(),
        createdAt: new Date(),
        name: seeded.name,
        description: seeded.description,
        concurrentUpdates: SEEDED_CONCURRENT_UPDATES,
        maxFailures: SEEDED_MAX_FAILURES,
        firmwareIds: { stable: null, beta: null, alpha: null },
        rollout: { paused: false, percent: 100 },
      });
    }
  }

  public async listClasses(query: PageQuery): Promise<CursorPage<DeviceClass>> {
    return mapPage(await findPage(this.classes, [], query), serialiseClass);
  }

  public async readClass(id: string): Promise<DeviceClass> {
    return serialiseClass(await this.requireClass(id));
  }

  private async requireClass(id: string): Promise<StoredDeviceClass> {
    const deviceClass = await this.classes.findOne({ id }).lean<StoredDeviceClass>();
    if (!deviceClass) throw notFound('device_class_not_found', 'There is no device class with that id.');

    return deviceClass;
  }

  /**
   * A class is named after the hardware type a device reports when it registers,
   * so two of a name would make the registration ambiguous.
   */
  public async createClass(body: DeviceClassCreate): Promise<DeviceClass> {
    if (await this.classes.exists({ name: body.name })) {
      throw conflict('device_class_exists', 'A device class of that name already exists.');
    }

    const deviceClass: StoredDeviceClass = { ...body, id: uuidv4(), createdAt: new Date() };
    await this.classes.create(deviceClass);

    return serialiseClass(deviceClass);
  }

  public async updateClass(id: string, body: DeviceClassUpdate): Promise<DeviceClass> {
    await this.requireClass(id);
    if (body.name && (await this.classes.exists({ name: body.name, id: { $ne: id } }))) {
      throw conflict('device_class_exists', 'A device class of that name already exists.');
    }

    const changed = await this.classes.findOneAndUpdate({ id }, { $set: defined(body) }, { returnDocument: 'after' }).lean<StoredDeviceClass>();
    if (!changed) throw notFound('device_class_not_found', 'There is no device class with that id.');

    // A build that has been on a class's stable channel can be rolled back to
    // knowingly, which is the one thing `wasStable` records.
    if (changed.firmwareIds.stable) await this.firmwares.updateOne({ id: changed.firmwareIds.stable }, { $set: { wasStable: true } });

    return serialiseClass(changed);
  }

  // -------------------------------------------------------------- firmwares

  public async listFirmwares(query: PageQuery, classId?: string): Promise<CursorPage<Firmware>> {
    if (classId) await this.requireClass(classId);

    return mapPage(await findPage(this.firmwares, [classId ? { classId } : {}], query), serialiseFirmware);
  }

  /**
   * The builds one device can be put on, with the channels each is the current
   * build of: what the old cloud offered on its manual channel - every build
   * that was ever stable, everything newer than the newest of those, and the
   * builds the device runs and is told to run, so both always have a name. The
   * same for an administrator: a build older than the last stable one that
   * never shipped is a dead end, which only the operator puts a device on, by
   * the API. What the channels point at is said beside the list, because a
   * channel left behind on such a build still installs it.
   */
  public async listDeviceFirmwares(query: PageQuery, device: Pick<StoredDevice, 'classId' | 'firmware' | 'state'>): Promise<DeviceFirmwarePage> {
    if (!device.classId) return { items: [], nextCursor: null, current: [] };
    const deviceClass = await this.requireClass(device.classId);

    const pointedAt = RELEASE_CHANNELS.map(channel => deviceClass.firmwareIds[channel]).filter((id): id is string => Boolean(id));
    const [page, heads] = await Promise.all([
      this.offeredTo(device).then(offered => findPage(this.firmwares, [offered], query)),
      this.firmwares.find({ id: { $in: pointedAt } }).lean<StoredFirmware[]>(),
    ]);
    const answer = (row: StoredFirmware): DeviceFirmware => ({
      ...serialiseFirmware(row),
      channels: RELEASE_CHANNELS.filter(channel => deviceClass.firmwareIds[channel] === row.id),
    });
    return { ...mapPage(page, answer), current: heads.map(answer) };
  }

  /**
   * The change notes that lead to the build `firmwareId` of the device's class,
   * counted from where `since` says: the build the device runs - what moving it
   * there changes -, the class's last stable build made before it - what an
   * update brought, the test builds in between combined -, or the build alone.
   *
   * Between two builds it is the notes of every build of the class after the
   * one and up to the other, by when they were made - builds carry no version
   * that orders them, and a class's builds are made in the order of the commits
   * they come from. Going back lists the notes of the builds left behind, which
   * is what is lost. Where there is nothing to count from - no stable build
   * before it and no `previous` of the class, a running build the cloud does not
   * hold - the build's own notes are said.
   */
  public async changesBetween(
    device: Pick<StoredDevice, 'classId' | 'state'>,
    firmwareId: string,
    { since, previous }: FirmwareChangesQuery = { since: 'running' },
  ): Promise<FirmwareChanges> {
    const target = await this.requireFirmware(firmwareId);
    if (target.classId !== device.classId) throw notFound('firmware_not_found', 'There is no build of this device’s class with that id.');
    const ofClass = (id: string | null | undefined) =>
      id ? this.firmwares.findOne({ id, classId: target.classId }).lean<StoredFirmware | null>() : Promise.resolve(null);
    const between = async (from: StoredFirmware, counted: FirmwareChanges['since']): Promise<FirmwareChanges> => ({
      ...(await this.notesBetween(from, target)),
      since: counted,
      from: refOf(from),
      to: refOf(target),
    });

    if (since === 'stable') {
      const stable = await this.firmwares
        .findOne({ classId: target.classId, wasStable: true, createdAt: { $lt: target.createdAt } })
        .sort({ createdAt: -1 })
        .lean<StoredFirmware | null>();
      if (stable) return between(stable, 'stable');
      const before = await ofClass(previous);
      if (before && before.id !== target.id) return between(before, 'previous');
    }
    if (since === 'running') {
      const running = await ofClass(device.state.firmwareId);
      if (running?.id === target.id) return { direction: 'same', since, from: refOf(running), to: refOf(target), notes: [] };
      if (running) return between(running, 'running');
    }
    return { direction: 'unknown', since: 'own', from: null, to: refOf(target), notes: mergeNotes([target]) };
  }

  /**
   * The notes between two builds of one class, either way round; see
   * `changesBetween`. A note the earlier of the two holds already - on itself
   * or a build before it, as it stands, words, type, importance and action -
   * is left out: releases that overlap, or one that catches up on a failed one,
   * attach it twice, and it is no change between these two. An edited note is.
   */
  public async notesBetween(from: StoredFirmware, to: StoredFirmware): Promise<Pick<FirmwareChanges, 'direction' | 'notes'>> {
    const newer = to.createdAt > from.createdAt;
    const [after, upTo] = newer ? [from.createdAt, to.createdAt] : [to.createdAt, from.createdAt];
    const builds = await this.firmwares
      .find({ classId: to.classId, createdAt: { $gt: after, $lte: upTo } }, { createdAt: 1, changes: 1 })
      .lean<Pick<StoredFirmware, 'createdAt' | 'changes'>[]>();
    const notes = mergeNotes(builds);
    if (notes.length === 0) return { direction: newer ? 'newer' : 'older', notes };

    const before = await this.firmwares
      .find({ classId: to.classId, createdAt: { $lte: after }, 'changes.id': { $in: notes.map(note => note.id) } }, { changes: 1 })
      .lean<Pick<StoredFirmware, 'changes'>[]>();
    const said = (note: Pick<ChangeNote, 'id' | 'type' | 'important' | 'action' | 'text'>) =>
      JSON.stringify([note.id, note.text, note.type, Boolean(note.important), note.action ?? null]);
    const held = new Set(before.flatMap(build => (build.changes ?? []).map(said)));
    return { direction: newer ? 'newer' : 'older', notes: notes.filter(note => !held.has(said(note))) };
  }

  /**
   * Firmware notes written after the fact (`changelog/README.md`): no release
   * carried them, so each goes to the first build of each of its device types -
   * the class of that name - made from a commit its change went live with,
   * with its files uploaded: a build's version starts with the sha it was made
   * from. A note names several commits where a release failed for some types
   * and a later one brought the change to them. Not the first build
   * made since the change went live: firmware jobs queue, and a build of an
   * earlier merge can be made after a later one went live. Where the commit
   * made no build of the class, the note stays unattached - it says nothing
   * wrong that way, and is logged. A class that has the note on any build
   * already is left as it is, so this runs at every boot and a note is
   * attached once. Says how many builds took a note.
   */
  public async attachAfterTheFact(
    notes: readonly (ChangeNote & { devices?: string[]; date?: string | null; commits?: string[] })[],
  ): Promise<number> {
    if (notes.length === 0) return 0;
    const classes = await this.classes.find({}, { id: 1, name: 1 }).lean<Pick<StoredDeviceClass, 'id' | 'name'>[]>();
    let attached = 0;
    let missing = 0;

    for (const note of notes) {
      for (const deviceClass of classes.filter(one => note.devices?.includes(one.name))) {
        if (await this.firmwares.exists({ classId: deviceClass.id, 'changes.id': note.id })) continue;
        const first = await this.madeFrom(deviceClass.id, note.commits ?? []);
        if (!first) {
          logger.debug(`Change note ${note.id} has no build of ${deviceClass.name} made from ${(note.commits ?? []).join(', ') || 'no commit'}`);
          missing += 1;
          continue;
        }
        const { id, type, important, action, text, translations, devices } = note;
        await this.firmwares.updateOne({ id: first.id }, { $push: { changes: { id, type, important, action, text, translations, devices } } });
        attached += 1;
      }
    }
    if (missing > 0) logger.info(`${missing} change notes written after the fact have no build of their type made from their commit`);
    return attached;
  }

  /**
   * The first build of a class made from one of these commits - its version
   * starts with the commit's sha, shortened as git shortens it - whose files
   * were uploaded: a release that failed after creating the build left one
   * that no device ever ran.
   */
  private async madeFrom(classId: string, commits: readonly string[]): Promise<Pick<StoredFirmware, 'id'> | null> {
    const shas = commits.filter(sha => /^[0-9a-f]{7,40}$/.test(sha));
    if (shas.length === 0) return null;
    const builds = await this.firmwares
      .find({ classId, version: { $regex: `^(${shas.map(sha => sha.slice(0, 7)).join('|')})` } }, { id: 1, version: 1 })
      .sort({ createdAt: 1 })
      .lean<Pick<StoredFirmware, 'id' | 'version'>[]>();
    const made = builds.filter(build => shas.some(sha => sha.startsWith(/^[0-9a-f]+/.exec(build.version)![0])));
    const uploaded = new Set(await this.binaries.distinct('firmwareId', { firmwareId: { $in: made.map(build => build.id) } }));
    return made.find(build => uploaded.has(build.id)) ?? null;
  }

  /**
   * Gives a build's notes the device types they are for where it holds them
   * without: a release attached them through a server that did not keep the
   * field, or before notes had it. Says how many builds changed.
   */
  public async giveDevices(notes: readonly Pick<ChangeNote, 'id' | 'devices'>[]): Promise<number> {
    const told = notes.filter(note => note.devices?.length);
    if (told.length === 0) return 0;
    const without = { $exists: false };
    const { modifiedCount } = await this.firmwares.bulkWrite(
      told.map(note => ({
        updateMany: {
          filter: { changes: { $elemMatch: { id: note.id, devices: without } } },
          update: { $set: { 'changes.$[note].devices': note.devices } },
          arrayFilters: [{ 'note.id': note.id, 'note.devices': without }],
        },
      })),
    );
    return modifiedCount;
  }

  /**
   * Gives builds the translations of their notes where these came or were
   * corrected after the release, or did not fit into it. Only a note in the
   * same English words takes them: a build older than a rewording keeps what
   * it said, in English. Says how many builds changed.
   */
  public async giveTranslations(notes: readonly ChangeNote[]): Promise<number> {
    const told = notes.filter(note => Object.keys(note.translations ?? {}).length > 0);
    if (told.length === 0) return 0;
    const { modifiedCount } = await this.firmwares.bulkWrite(
      told.map(({ id, text, action, translations }) => ({
        updateMany: {
          filter: { changes: { $elemMatch: { id, text, action, translations: { $ne: translations } } } },
          update: { $set: { 'changes.$[note].translations': translations } },
          arrayFilters: [{ 'note.id': id, 'note.text': text, 'note.action': action }],
        },
      })),
    );
    return modifiedCount;
  }

  /** Takes notes off every build that carries them; says how many builds lost one. */
  public async withdraw(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const { modifiedCount } = await this.firmwares.updateMany({ 'changes.id': { $in: [...ids] } }, { $pull: { changes: { id: { $in: [...ids] } } } });
    return modifiedCount;
  }

  /** Whether a grower may put this device on the build: whether `listDeviceFirmwares` offers it. */
  public async offers(device: Pick<StoredDevice, 'classId' | 'firmware' | 'state'>, firmwareId: string): Promise<boolean> {
    if (!device.classId) return false;
    return (await this.firmwares.countDocuments({ $and: [{ id: firmwareId }, await this.offeredTo(device)] })) > 0;
  }

  private async offeredTo(device: Pick<StoredDevice, 'classId' | 'firmware' | 'state'>): Promise<Record<string, unknown>> {
    const newestStable = await this.firmwares
      .findOne({ classId: device.classId, wasStable: true }, { createdAt: 1 })
      .sort({ createdAt: -1 })
      .lean<Pick<StoredFirmware, 'createdAt'> | null>();
    // A class that never had a stable build has nothing older than one either.
    if (!newestStable) return { classId: device.classId };

    const own = [device.state.firmwareId, device.firmware.targetId].filter((id): id is string => typeof id === 'string');
    return { classId: device.classId, $or: [{ wasStable: true }, { createdAt: { $gt: newestStable.createdAt } }, { id: { $in: own } }] };
  }

  private async requireFirmware(id: string): Promise<StoredFirmware> {
    const firmware = await this.firmwares.findOne({ id }).lean<StoredFirmware>();
    if (!firmware) throw notFound('firmware_not_found', 'There is no firmware build with that id.');

    return firmware;
  }

  public async createFirmware(body: FirmwareCreate): Promise<Firmware> {
    await this.requireClass(body.classId);

    const firmware: StoredFirmware = { ...body, id: uuidv4(), createdAt: new Date(), wasStable: false, changes: [] };
    await this.firmwares.create(firmware);

    return serialiseFirmware(firmware);
  }

  public async updateFirmware(id: string, body: FirmwareUpdate): Promise<Firmware> {
    if (body.classId) await this.requireClass(body.classId);

    const changed = await this.firmwares.findOneAndUpdate({ id }, { $set: defined(body) }, { returnDocument: 'after' }).lean<StoredFirmware>();
    if (!changed) throw notFound('firmware_not_found', 'There is no firmware build with that id.');

    return serialiseFirmware(changed);
  }

  /**
   * A build a channel still points at is not deleted: the devices on that
   * channel would go on being told to install something whose bytes are gone,
   * and OTA would fail for as long as it took somebody to notice.
   */
  public async removeFirmware(id: string): Promise<void> {
    await this.requireFirmware(id);

    const pointedAt = await this.classes.exists({ $or: RELEASE_CHANNELS.map(channel => ({ [`firmwareIds.${channel}`]: id })) });
    if (pointedAt) throw conflict('firmware_in_use', 'A channel of a device class still points at this build. Point it elsewhere first.');

    await this.binaries.deleteMany({ firmwareId: id });
    await this.firmwares.deleteOne({ id });
  }

  /** One file of a build, by the name the device asks for it under. Uploading it again replaces it. */
  public async storeBinary(firmwareId: string, name: string, data: Buffer): Promise<void> {
    await this.requireFirmware(firmwareId);

    await this.binaries.updateOne({ firmwareId, name }, { $set: { data }, $setOnInsert: { id: uuidv4(), createdAt: new Date() } }, { upsert: true });
  }

  // ------------------------------------------------------------------ fleet

  /**
   * What the fleet is running, class by class. Not a page: there are as many
   * rows as there are device classes, and a rollout is staged with all of them
   * in front of you.
   */
  public async fleet(now: Date = new Date()): Promise<Fleet> {
    const classes = await this.classes.find().sort({ name: 1 }).lean<StoredDeviceClass[]>();
    const known = classes.map(row => row.id);

    return {
      classes: await Promise.all(classes.map(row => this.fleetClass(row, now))),
      unclassifiedDevices: await this.devices.countDocuments({ $or: [{ classId: null }, { classId: { $nin: known } }] }),
    };
  }

  private async fleetClass(deviceClass: StoredDeviceClass, now: Date): Promise<FleetClass> {
    const builds = await this.firmwares.find({ classId: deviceClass.id }).sort({ createdAt: -1 }).lean<StoredFirmware[]>();
    const known = builds.map(build => build.id);

    const stats = await Promise.all(builds.map(build => this.firmwareStats(deviceClass.id, build, now)));
    // Devices running something this server has no record of, which is what a
    // build flashed over USB reports. One row, with no build to name.
    stats.push({
      firmwareId: null,
      version: 'unknown',
      name: null,
      total: await this.devices.countDocuments({ classId: deviceClass.id, 'state.firmwareId': { $nin: known } }),
      online: await this.devices.countDocuments({
        classId: deviceClass.id,
        'state.firmwareId': { $nin: known },
        'state.lastSeenAt': { $gte: onlineSince(now) },
      }),
      updating: 0,
      failed: 0,
      averageUpdateMs: null,
      maxUpdateMs: null,
    });

    return {
      classId: deviceClass.id,
      name: deviceClass.name,
      total: await this.devices.countDocuments({ classId: deviceClass.id }),
      online: await this.devices.countDocuments({ classId: deviceClass.id, 'state.lastSeenAt': { $gte: onlineSince(now) } }),
      rollout: deviceClass.rollout,
      firmwares: stats,
    };
  }

  private async firmwareStats(classId: string, build: StoredFirmware, now: Date): Promise<FleetFirmwareStats> {
    const running = { classId, 'state.firmwareId': build.id };
    const partway = updateFilters(build.id, now);

    const [durations] = await this.devices.aggregate<{ average: number; longest: number }>([
      { $match: { 'state.firmwareId': build.id, 'state.updateStartedAt': { $ne: null }, 'state.updateEndedAt': { $ne: null } } },
      {
        $group: {
          _id: null,
          average: { $avg: { $subtract: ['$state.updateEndedAt', '$state.updateStartedAt'] } },
          longest: { $max: { $subtract: ['$state.updateEndedAt', '$state.updateStartedAt'] } },
        },
      },
    ]);

    return {
      firmwareId: build.id,
      version: build.version,
      name: build.name,
      total: await this.devices.countDocuments(running),
      online: await this.devices.countDocuments({ ...running, 'state.lastSeenAt': { $gte: onlineSince(now) } }),
      updating: await this.devices.countDocuments({ classId, ...partway.updating }),
      failed: await this.devices.countDocuments({ classId, ...partway.failed }),
      averageUpdateMs: durations ? Math.round(durations.average) : null,
      maxUpdateMs: durations ? Math.round(durations.longest) : null,
    };
  }
}

/** A patch carries only what it changes, and `undefined` is "not mentioned" rather than a value. */
const defined = <T extends object>(body: T): Partial<T> => Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Field by field, because `_id` rides along on a lean document and never leaves the server. */
const serialiseClass = (row: StoredDeviceClass): DeviceClass => ({
  id: row.id,
  createdAt: row.createdAt.toISOString(),
  name: row.name,
  description: row.description,
  concurrentUpdates: row.concurrentUpdates,
  maxFailures: row.maxFailures,
  firmwareIds: { stable: row.firmwareIds.stable, beta: row.firmwareIds.beta, alpha: row.firmwareIds.alpha },
  rollout: { paused: row.rollout.paused, percent: row.rollout.percent },
});

const serialiseFirmware = (row: StoredFirmware): Firmware => ({
  id: row.id,
  createdAt: row.createdAt.toISOString(),
  classId: row.classId,
  name: row.name,
  version: row.version,
  wasStable: row.wasStable,
  changes: (row.changes ?? []).map(serialiseNote),
});

const refOf = (row: StoredFirmware): FirmwareRef => ({ id: row.id, version: row.version, createdAt: row.createdAt.toISOString() });

const serialiseNote = (note: ChangeNote): ChangeNote => ({
  id: note.id,
  type: note.type,
  important: note.important,
  action: note.action ?? null,
  text: note.text,
  ...(note.translations ? { translations: note.translations } : {}),
  // Notes attached before they said whom they are for leave it out.
  ...(note.devices?.length ? { devices: note.devices } : {}),
});

/**
 * One line per note across several builds: a feature continued by a later pull
 * request edits its note, which then comes with each build, and the newest text
 * is the one that is true. Important ones first, then newest first.
 */
export const mergeNotes = (builds: readonly Pick<StoredFirmware, 'createdAt' | 'changes'>[]): ChangeNote[] => {
  const newestFirst = [...builds].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const seen = new Map<string, ChangeNote>();
  for (const build of newestFirst) for (const note of build.changes ?? []) if (!seen.has(note.id)) seen.set(note.id, serialiseNote(note));
  const notes = [...seen.values()];
  return [...notes.filter(note => note.important), ...notes.filter(note => !note.important)];
};
