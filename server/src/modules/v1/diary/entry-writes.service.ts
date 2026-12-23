import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Entry, EntryCreate, EntryDose, EntryReading, EntryUpdate, EntryValues, HarvestEntryValues } from '@fg2/shared-types/v1';
import { MAINTENANCE_VISIT_SECONDS } from '@fg2/shared-types/v1-schemas';
import { AccessService, needToEditEntry, refuseTheHost, subjectRef, writtenByAnother } from '@common/v1/access.service';
import { AccessContext, Need } from '@common/v1/access.types';
import { CLOCK_SKEW_MS, heldToNow } from '@common/v1/client-clock';
import { serialiseEntry } from '@common/v1/entries';
import { zoneOfOwner } from '@common/v1/owner-zone';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { badRequest, forbidden, notFound, unauthenticated } from '@common/v1/problem';
import { refuseEndedId } from '@common/v1/rooms';
import { isDuplicateKey } from '@database/duplicate-key';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { DEMO_WRITE_MESSAGE } from '@utils/demo';
import { spacesNow } from '../grow/grow-places';
import { NOTHING_HIDDEN, summaryOf } from '../grow/grow-serialiser';
import { GrowsService } from '../grow/grows.service';
import { shareOut } from '../grow/harvest-shares';
import { completionsOf, dueTasksOf, remindersAbout } from './due-tasks';
import { parseTaskId } from './task-ids';
import { requireLogOn } from './entry-targets';
import { requireMatchingKind, resolveEntryValues } from './entry-values';
import { MAINTENANCE_STARTER, MaintenancePort } from './maintenance.port';

/**
 * The diary, written.
 *
 * Reading it is one route and writing it is one route, for the same reason: a
 * watering, a photo, a measurement and a quarter of an hour in the tent are the
 * same row under a different `kind`, and eight tiles on a sheet should not be
 * eight endpoints. What each kind *means* is `values`, which the contract types
 * per kind; what each kind *does* beyond being written down is here, and only
 * two of them do anything at all.
 *
 * Every line goes out through `EntryWriterService`, so a line a person wrote and
 * a line a device wrote are the same document and the timeline reads as one
 * thing.
 */

/**
 * How far ahead a watering or a feed written by hand still counts as the task
 * of that kind: today's, or one due before this time tomorrow.
 */
const CLOSES_AHEAD_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class EntryWritesService {
  constructor(
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.plant) private readonly plants: Model<PlantDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.reminder) private readonly reminders: Model<ReminderDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    private readonly access: AccessService,
    private readonly writer: EntryWriterService,
    @Inject(MAINTENANCE_STARTER) private readonly maintenance: MaintenancePort,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    private readonly growing: GrowsService,
  ) {}

  /**
   * What is stored of what was typed. A feed's week is counted on the calendar of the grow's owner, by the phases of
   * the plants it names; one for the whole of a split grow goes by the plants the grow is headed by, as its pages do
   * (`summary.headPlantIds`).
   */
  private async resolved(
    values: Parameters<typeof resolveEntryValues>[0],
    grow: GrowDocument | null,
    occurredAt: Date,
    plantIds: string[],
  ): Promise<EntryValues> {
    if (values.kind !== 'feed' || !grow?.scheme) return resolveEntryValues(values, grow, occurredAt, null, plantIds);

    const zone = await zoneOfOwner(this.users, grow.ownerId);
    const split = plantIds.length === 0 && grow.phases.some(phase => phase.plantIds !== null);
    const fed = split
      ? summaryOf(grow, await this.plants.find({ growId: grow.id }).lean<PlantDocument[]>(), NOTHING_HIDDEN, zone).headPlantIds
      : plantIds;

    return resolveEntryValues(values, grow, occurredAt, zone, fed);
  }

  /**
   * What a line somebody writes is refused for, and what it is written with where it is not: for a caller that changes
   * something else before the line and must not have changed it for a line nobody gets.
   */
  public async requireWritable(ctx: AccessContext, body: EntryCreate): Promise<{ authorId: string; occurredAt: Date; grow: GrowDocument | null }> {
    const { authorId, occurredAt } = await this.requireAllowed(ctx, body);

    return { authorId, occurredAt, grow: await this.requireStanding(body) };
  }

  private async requireAllowed(ctx: AccessContext, body: EntryCreate): Promise<{ authorId: string; occurredAt: Date }> {
    requireMatchingKind(body.kind, body.values);

    const authorId = authorOf(ctx);
    const occurredAt = momentOf(body.occurredAt);
    await requireLogOn(this.access, ctx, body);

    return { authorId, occurredAt };
  }

  private async requireStanding(body: EntryCreate): Promise<GrowDocument | null> {
    // A line somebody writes about a place that has ended would be read on no
    // screen. What a machine writes - an alarm, a device's message, a plan -
    // goes through the writer itself and is not asked: it records what
    // happened, and a refusal there would be thrown at nobody.
    if (body.spaceId) await refuseEndedId(this.spaces, body.spaceId);

    return this.growOf(body.growId ?? null, body.plantIds ?? []);
  }

  public async create(ctx: AccessContext, body: EntryCreate): Promise<Entry> {
    const { authorId, occurredAt } = await this.requireAllowed(ctx, body);
    const sent = await this.sentAlready(authorId, body.sendId);
    if (sent) return serialiseEntry(sent);

    const grow = await this.requireStanding(body);
    const line = {
      source: 'human' as const,
      authorId,
      occurredAt,
      growId: grow?.id ?? body.growId ?? null,
      spaceId: body.spaceId ?? null,
      deviceId: body.deviceId ?? null,
      cameraId: body.cameraId ?? null,
      plantIds: body.plantIds ?? [],
      text: body.text ?? null,
      mediaIds: body.mediaIds ?? [],
      values: await this.resolved(body.values, grow, occurredAt, body.plantIds ?? []),
      sendId: body.sendId,
    };
    const closes =
      body.taskId === undefined
        ? await this.dueTaskOf(body.kind, grow, occurredAt, await this.openPlaces(ctx, grow))
        : await this.taskClosedBy(ctx, body.taskId, line.spaceId, grow);

    const write = (taskId: string | null): Promise<EntryDocument> =>
      this.writer.write({ ...line, taskId }).catch(async error => {
        if (!isDuplicateKey(error)) throw error;
        const same = await this.sentAlready(authorId, body.sendId);
        if (same) return same;
        // Ticked off by somebody else in the same moment - the task the sheet was opened from too: the watering is
        // still written.
        if (taskId === null) throw error;
        return write(null);
      });
    const entry = await write(closes);

    if (entry.kind === 'visit') await this.quietenTheTent(entry, await this.openPlaces(ctx, grow));

    return serialiseEntry(entry);
  }

  /**
   * The line as it stands where it was written before. An app whose connection broke before the answer sends the line
   * again under the same id, and cannot know that it had arrived. Told by the id alone: two cans of the same size in
   * the same minute are two lines.
   */
  private async sentAlready(authorId: string, sendId: string | undefined): Promise<EntryDocument | null> {
    return sendId ? this.entries.findOne({ authorId, sendId }).lean<EntryDocument | null>() : null;
  }

  /**
   * A line written at a device's display (docs/device-protocol.md 6.4): the same write as a person's, with nobody as
   * its author. Nobody is asked: the device stands in a place of its owner's, writes only about that place and the
   * grows and reminders standing there (`DeviceGrowService` decides which), and a refusal would reach nobody - the
   * grower pressed a knob and walked away. The diary reads such a line by the device it came from ("Am
   * Kühlschrankmodul gegossen").
   *
   * `resolveWith` is the grow a feed's doses and a watering's due task are taken from when the line names no grow of
   * its own: the one shown on the display. Null when it was ticked twice in the same moment - a task done already.
   */
  public async createForDevice(
    device: Pick<StoredDevice, 'id'>,
    body: Pick<EntryCreate, 'kind' | 'values' | 'growId' | 'spaceId' | 'text' | 'taskId'> & { occurredAt: Date },
    resolveWith: GrowDocument | null = null,
  ): Promise<EntryDocument | null> {
    requireMatchingKind(body.kind, body.values);

    const named = await this.growOf(body.growId ?? null, []);
    const grow = named ?? resolveWith;
    const line = {
      source: 'device' as const,
      authorId: null,
      occurredAt: body.occurredAt,
      growId: named?.id ?? null,
      spaceId: body.spaceId ?? null,
      deviceId: device.id,
      cameraId: null,
      plantIds: [],
      text: body.text ?? null,
      mediaIds: [],
      values: await this.resolved(body.values, grow, body.occurredAt, []),
    };
    const closes = body.taskId !== undefined ? body.taskId : await this.dueTaskOf(body.kind, grow, body.occurredAt, grow ? spacesNow(grow) : []);

    try {
      return await this.writer.write({ ...line, taskId: closes });
    } catch (error) {
      if (!(closes !== null && isDuplicateKey(error))) throw error;
      // The task named was done meanwhile; a line that only closes it is not written twice.
      if (body.taskId !== undefined) return null;
      return this.writer.write({ ...line, taskId: null });
    }
  }

  /** One's own, and only what it says: the kind an entry is is what it is, and nothing here writes a second one. */
  public async update(ctx: AccessContext, id: string, body: EntryUpdate): Promise<Entry> {
    const entry = await this.require(id);
    const grant = await this.access.require(ctx, subjectRef('entry', id), needToEditEntry(ctx, entry.authorId));

    if (body.values) requireMatchingKind(entry.kind, body.values);

    // A picture its reader is not shown is not one they took off: a list of pictures leaves it where it is.
    const [shown] = await this.access.seenLines([entry], grant);
    const kept = entry.mediaIds.filter(mediaId => !shown.mediaIds.includes(mediaId));
    const mediaIds = body.mediaIds === undefined ? undefined : [...new Set([...(body.mediaIds ?? []), ...kept])];

    // What it is about after the edit, which is what has to be writable - moving
    // a line onto somebody else's grow is writing to that grow.
    const targets = {
      growId: body.growId ?? entry.growId,
      spaceId: body.spaceId ?? entry.spaceId,
      deviceId: body.deviceId ?? entry.deviceId,
      cameraId: body.cameraId ?? entry.cameraId,
      plantIds: body.plantIds ?? entry.plantIds,
      mediaIds: mediaIds ?? entry.mediaIds,
    };
    // A plant deleted since the line was written is still what the line recorded: the line is corrected with it, and
    // only a plant it is newly about has to be there to be written to. Refused, such a line could never be put right.
    const gone = await this.goneOf(entry.plantIds);
    // Nor is a line that stays in its grow asked for the place and the pictures it names already: a guest whose access
    // ended corrects the diary they kept.
    const stays = entry.growId !== null && (body.growId === undefined || body.growId === entry.growId);
    const asked = <T>(now: T, was: T): T | null => (stays && now === was ? null : now);
    await requireLogOn(this.access, ctx, {
      ...targets,
      spaceId: asked(targets.spaceId, entry.spaceId),
      deviceId: asked(targets.deviceId, entry.deviceId),
      cameraId: asked(targets.cameraId, entry.cameraId),
      plantIds: targets.plantIds.filter(plantId => !gone.has(plantId)),
      mediaIds: targets.mediaIds.filter(mediaId => !stays || !entry.mediaIds.includes(mediaId)),
    });
    // Moved onto an ended place it would be a new line there; a line that already stands on one stays correctable.
    if (body.spaceId && body.spaceId !== entry.spaceId) await refuseEndedId(this.spaces, body.spaceId);

    const occurredAt = body.occurredAt === undefined ? entry.occurredAt : momentOf(body.occurredAt);
    const grow = await this.growOf(targets.growId, targets.plantIds ?? []);

    // Asked only of a task the line did not close already: one whose reminder is gone since stays correctable.
    const closes = body.taskId && body.taskId !== entry.taskId ? await this.taskClosedBy(ctx, body.taskId, targets.spaceId, grow) : body.taskId;

    const changed: Partial<EntryDocument> = {
      editedBy: ctx.userId === entry.authorId ? null : ctx.userId,
      ...(body.growId !== undefined ? { growId: body.growId } : {}),
      ...(body.spaceId !== undefined ? { spaceId: body.spaceId } : {}),
      ...(body.deviceId !== undefined ? { deviceId: body.deviceId } : {}),
      ...(body.cameraId !== undefined ? { cameraId: body.cameraId } : {}),
      ...(body.plantIds !== undefined ? { plantIds: body.plantIds ?? [] } : {}),
      ...(closes !== undefined ? { taskId: closes } : {}),
      ...(body.text !== undefined ? { text: body.text } : {}),
      ...(mediaIds !== undefined ? { mediaIds } : {}),
      ...(body.occurredAt !== undefined ? { occurredAt } : {}),
      ...(body.values ? { values: await this.resolved(body.values, grow, occurredAt, targets.plantIds ?? []) } : {}),
    };

    // Asked before the grow is touched. A harvest that ended its grow moves that end with it, so it never lies past it.
    if (writtenByAnother(ctx, entry) && takesOut(entry, changed, entry.kind === 'harvest' ? null : grow, gone)) refuseTheHost(grant);

    if (entry.kind === 'harvest' && occurredAt.getTime() !== entry.occurredAt.getTime()) {
      // The day of a harvest is the grow's: its plants come down on it and the grow may end with it.
      if (entry.growId !== null) await this.access.require(ctx, subjectRef('grow', entry.growId), 'manage');
      await this.growing.redateHarvest(entry, occurredAt);
    }
    await this.entries.updateOne({ id }, { $set: changed }).catch(error => {
      if (!isDuplicateKey(error)) throw error;
      // Another line closed that task: this one is corrected without it, as a new line is written without it.
      changed.taskId = null;
      return this.entries.updateOne({ id }, { $set: changed });
    });
    if (entry.values.kind === 'harvest' && changed.values?.kind === 'harvest') await this.reshare(entry, entry.values, changed.values);
    return serialiseEntry((await this.access.seenLines([{ ...entry, ...changed }], grant))[0]);
  }

  /**
   * A harvest's weights corrected on its line - the dry weight typed in days later, a typo put right - are shared out
   * again over the plants the line names, as the harvest shared them: the line is the yield every page states, and
   * a plant's share is what the export lists.
   */
  private async reshare(line: EntryDocument, before: HarvestEntryValues, after: HarvestEntryValues): Promise<void> {
    const plants = await this.plants.find({ id: { $in: line.plantIds }, harvest: { $ne: null } }, { id: 1 }).lean<Pick<PlantDocument, 'id'>[]>();
    const shares = (field: 'wetWeightG' | 'dryWeightG') => (before[field] === after[field] ? null : shareOut(after[field], plants.length));
    const [wet, dry] = [shares('wetWeightG'), shares('dryWeightG')];
    if (plants.length === 0 || (!wet && !dry)) return;

    await this.plants.bulkWrite(
      plants.map((plant, index) => ({
        updateOne: {
          filter: { id: plant.id },
          update: { $set: { ...(wet ? { 'harvest.wetWeightG': wet[index] } : {}), ...(dry ? { 'harvest.dryWeightG': dry[index] } : {}) } },
        },
      })),
    );
  }

  /**
   * The Undo the sheet draws, and what is left of it afterwards: inside the
   * window an author takes their own line back, and after it a line is removed
   * by whoever manages the place it was written in. In a guest's grow the owner of the place removes no line of anybody
   * else's: they run it, and its diary stays the guest's.
   */
  public async remove(ctx: AccessContext, id: string, now: Date = new Date()): Promise<void> {
    const entry = await this.require(id);
    const grant = await this.access.require(ctx, subjectRef('entry', id), this.needToRemove(ctx, entry, now));
    if (writtenByAnother(ctx, entry)) refuseTheHost(grant);

    if (await this.withdrawn(ctx, entry)) return;

    // The pictures are left where they are: the daily sweep removes what nothing
    // points at any more, which is also what makes a picture uploaded and then
    // never attached disappear.
    await this.entries.deleteOne({ id });
  }

  /**
   * A phase, a move or a harvest and the line that announces it are one fact, whichever of the two is taken back: the
   * line of one that still stands in its grow takes it along, and asks for what withdrawing it asks for. Left behind,
   * the grow would be in a stage its diary does not know of.
   */
  private async withdrawn(ctx: AccessContext, entry: EntryDocument): Promise<boolean> {
    const { values, growId } = entry;
    if (growId !== null && values.kind === 'harvest') {
      await this.access.require(ctx, subjectRef('grow', growId), 'manage');
      await this.growing.takeHarvestBack(ctx, entry);
      return false;
    }
    if (growId === null || (values.kind !== 'phase' && values.kind !== 'move')) return false;

    const grow = await this.grows.findOne({ id: growId }, { 'phases.id': 1, 'placements.id': 1 }).lean<Pick<GrowDocument, 'phases' | 'placements'>>();
    const stands =
      values.kind === 'phase'
        ? grow?.phases.some(phase => phase.id === values.phaseId)
        : grow?.placements.some(placement => placement.id === values.placementId);
    if (!stands) return false;

    await this.access.require(ctx, subjectRef('grow', growId), 'manage');
    if (values.kind === 'phase') await this.growing.removePhase(growId, values.phaseId);
    else await this.growing.removePlacement(growId, values.placementId);
    return true;
  }

  private needToRemove(ctx: AccessContext, entry: EntryDocument, now: Date): Need {
    const stillTheirs = entry.undoUntil !== null && entry.undoUntil.getTime() > now.getTime();

    return stillTheirs ? needToEditEntry(ctx, entry.authorId) : 'manage';
  }

  /**
   * Somebody has their hands in the tent, so the tent stops complaining about
   * what they are doing to it. The window goes on every device standing there,
   * not only on what steers the climate: a plug's thermometer goes off over an
   * open door exactly like the controller's.
   *
   * The entry is already written by the time this runs, and the window is best
   * effort: a device that never hears is what maintenance mode is built to
   * survive, and it is not a reason to refuse the line.
   */
  private async quietenTheTent(entry: EntryDocument, places: string[]): Promise<void> {
    const spaceIds = [...new Set([...(entry.spaceId ? [entry.spaceId] : []), ...places])];
    if (spaceIds.length === 0) return;

    const here = await this.devices.find({ spaceId: { $in: spaceIds } }, { id: 1 }).lean<Pick<StoredDevice, 'id'>[]>();
    await Promise.all(here.map(device => this.maintenance.startMaintenance(device.id, MAINTENANCE_VISIT_SECONDS)));
  }

  /**
   * The task a watering or a feed written by hand closes: the one of that kind
   * due on the grow - or on the place it stands in - first, if it is overdue or
   * due within a day. Somebody who waters through the Log button has watered;
   * a task left open beside the line would remind them again, and ticking it
   * would write the watering twice. Its rhythm then counts from this watering,
   * which is when the plants were watered.
   */
  private async dueTaskOf(kind: EntryCreate['kind'], grow: GrowDocument | null, at: Date, places: string[]): Promise<string | null> {
    if (!grow || (kind !== 'water' && kind !== 'feed')) return null;

    const reminders = await this.reminders.find({ kind, ...remindersAbout(places, [grow.id]) }).lean<ReminderDocument[]>();
    if (reminders.length === 0) return null;

    const completions = await completionsOf(this.entries, reminders);
    const [first] = dueTasksOf(reminders, completions, at, CLOSES_AHEAD_MS).sort((one, other) => one.dueAt.localeCompare(other.dueAt));

    return first?.id ?? null;
  }

  /**
   * The task a line that names one closes. Naming it ticks it off, wherever the line itself is written, so it needs what
   * ticking it off does (`TaskCompletionsService`): `log` on what a reminder is about, `manage` on a plan step's device.
   * A line that is not about the reminder's grow or place closes nothing, nor does one whose reminder is gone; it is
   * written all the same.
   */
  private async taskClosedBy(ctx: AccessContext, taskId: string | null, spaceId: string | null, grow: GrowDocument | null): Promise<string | null> {
    if (taskId === null) return null;

    const ref = parseTaskId(taskId);
    if (ref.source === 'plan_step') {
      await this.access.require(ctx, subjectRef('device', ref.deviceId), 'manage');
      return taskId;
    }

    const reminder = await this.reminders.findOne({ id: ref.reminderId }, { subject: 1 }).lean<Pick<ReminderDocument, 'subject'>>();
    if (!reminder) return null;

    const { type, id } = reminder.subject;
    await this.access.require(ctx, subjectRef(type, id), 'log');
    if (type === 'grow') return grow?.id === id ? taskId : null;

    const places = [...(spaceId ? [spaceId] : []), ...(grow ? spacesNow(grow) : [])];
    // A reminder can be about the room, and is then closed in any place of it.
    return places.includes(id) || (await this.spaces.exists({ id: { $in: places }, roomId: id })) ? taskId : null;
  }

  /** The places a grow stands in now that this person may log in: a grow may stand where its keeper is a guest no longer. */
  private async openPlaces(ctx: AccessContext, grow: GrowDocument | null): Promise<string[]> {
    const places = await Promise.all(
      (grow ? spacesNow(grow) : []).map(async id => ((await this.access.access(ctx, subjectRef('space', id), 'log')) ? [id] : [])),
    );
    return places.flat();
  }

  /** Which of these plants no longer exist. */
  private async goneOf(plantIds: string[]): Promise<Set<string>> {
    if (plantIds.length === 0) return new Set();
    const there = await this.plants.find({ id: { $in: plantIds } }, { id: 1 }).lean<Pick<PlantDocument, 'id'>[]>();
    return new Set(plantIds.filter(plantId => !there.some(plant => plant.id === plantId)));
  }

  /** The grow a feed is resolved against: the one named, else the one the plants belong to. */
  private async growOf(growId: string | null, plantIds: string[]): Promise<GrowDocument | null> {
    if (growId) return this.grows.findOne({ id: growId }).lean<GrowDocument>();
    if (plantIds.length === 0) return null;

    const plant = await this.plants.findOne({ id: plantIds[0] }, { growId: 1 }).lean<Pick<PlantDocument, 'growId'>>();
    return plant ? this.grows.findOne({ id: plant.growId }).lean<GrowDocument>() : null;
  }

  private async require(id: string): Promise<EntryDocument> {
    const entry = await this.entries.findOne({ id }).lean<EntryDocument>();
    if (!entry) throw notFound('entry_not_found', 'There is no entry with that id.');

    return entry;
  }
}

/**
 * Whether a correction leaves less of a line than there was, which is deleting by another name: out of its grow or past
 * its end, without its words, a picture, a plant that is still there, a reading, a dose or a figure.
 */
const takesOut = (was: EntryDocument, now: Partial<EntryDocument>, grow: Pick<GrowDocument, 'endedAt'> | null, gone: Set<string>): boolean => {
  const values = now.values as unknown as Record<string, unknown> | undefined;
  const end = grow?.endedAt ?? null;

  return (
    (now.growId !== undefined && now.growId !== was.growId) ||
    (end !== null && now.occurredAt !== undefined && now.occurredAt > end && was.occurredAt <= end) ||
    (now.text !== undefined && lost(was.text?.trim(), now.text?.trim())) ||
    (now.mediaIds !== undefined && was.mediaIds.some(mediaId => !now.mediaIds!.includes(mediaId))) ||
    (now.plantIds !== undefined && was.plantIds.some(plantId => !gone.has(plantId) && !now.plantIds!.includes(plantId))) ||
    (values !== undefined && Object.entries(was.values).some(([field, value]) => lost(value, values[field])))
  );
};

const lost = (was: unknown, now: unknown): boolean => {
  if (!Array.isArray(was)) return Boolean(was) && !now;

  const left = Array.isArray(now) ? now.map(nameOf) : [];
  return was.length > left.length || was.some(one => !left.includes(nameOf(one)));
};

/** What a reading or a dose is of, whatever its figure says. */
const nameOf = (one: Partial<EntryReading & EntryDose>): string => [one.key ?? one.productKey, one.plantId ?? ''].join(' ');

/**
 * Every line a person writes carries its author, which is what the undo window
 * and "Mia fed" are read off - so a caller who is nobody in particular cannot
 * write one at all. A share link is exactly such a caller, and it is told what
 * is missing rather than that the grow is not there.
 */
const authorOf = (ctx: AccessContext): string => {
  if (ctx.isDemo) throw forbidden('demo_is_read_only', DEMO_WRITE_MESSAGE);
  if (!ctx.userId) throw unauthenticated('session_required', 'Writing to the diary needs an account: every line carries its author.');

  return ctx.userId;
};

/**
 * When a line happened. A backdated entry is ordinary - the person is writing
 * down this morning's watering - but a future one would sit at the top of every
 * timeline until the day it named, and the only way it gets written is a
 * mistyped year or a phone whose clock is wrong.
 */
const momentOf = (occurredAt: string | undefined): Date => {
  const at = heldToNow(occurredAt ? new Date(occurredAt) : new Date());

  if (at.getTime() > Date.now() + CLOCK_SKEW_MS) {
    throw badRequest('occurred_in_the_future', 'An entry records something that has happened; it can be backdated but not postdated.', [
      { field: 'occurredAt', code: 'in_the_future', detail: at.toISOString() },
    ]);
  }

  return at;
};
