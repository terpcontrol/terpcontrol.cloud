import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { EntryCreate, EntryValuesDraft, GrowthStage, ReminderKind } from '@fg2/shared-types/v1';
import { MAX_LITRES } from '@fg2/shared-types/v1-schemas';
import { localOf } from '@common/v1/local-time';
import { zoneOfOwner } from '@common/v1/owner-zone';
import { Language, languageOf } from '@common/v1/words';
import { logger } from '@utils/logger';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { DeviceAct, DeviceGrowPort, GrowPush, GrowPushTask } from '../../device-protocol/device-grow.port';
import { standingIn } from '../grow/grow-places';
import { NOTHING_HIDDEN, plantsIn, summaryOf } from '../grow/grow-serialiser';
import { DueTask, completionsOf, dueTasksOf, remindersAbout } from './due-tasks';
import { reminderIdOf } from './task-ids';
import { valuesFor } from './task-completions.service';
import { EntryWritesService } from './entry-writes.service';

/**
 * The grow a device's display shows and what is done there (docs/device-protocol.md 8.7, 6.4; the decisions in
 * docs/knowledge/firmware.md, "Phase 2").
 *
 * - The display shows one grow: of those standing in the device's place, the one with the most plants there.
 * - Its tasks are the place's and the grows' standing there - the reminders the task list derives, due by the end of
 *   the owner's day. A plan step is not among them: confirming one moves a plan on, which the app asks `manage` for.
 * - What the grower enters is the place's, as an entry about the room is in the app; a feed takes its doses from the
 *   grow shown. A tick closes its task as the task list's Done does. Nobody is the author of either.
 */

/** The stages in the order the device indexes them (`grow.cpp`). */
const STAGES: readonly GrowthStage[] = ['germination', 'seedling', 'vegetative', 'flowering', 'drying', 'curing'];

/** At most this many tasks are listed; the device says how many more there are. */
const TASKS_SENT = 5;

/** The longest name and label the display takes. */
const NAME_CHARS = 20;
const LABEL_CHARS = 18;

/** How far back the device's clock is believed: a line queued while offline is written for when it was pressed. */
const BELIEVED_BACK_MS = 7 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The words of the canned entries, by their number on the device (1-based), in the owner's language. */
const CANNED: Record<'training' | 'note', Record<Language, readonly string[]>> = {
  training: {
    de: ['Entlaubt', 'Getoppt', 'Heruntergebunden', 'Sonstiges'],
    en: ['Defoliated', 'Topped', 'Tied down', 'Other'],
    es: ['Defoliación', 'Poda apical', 'Atado', 'Otro'],
  },
  note: {
    de: ['Alles gut', 'Schädlinge gesehen', 'Mangel gesehen', 'Später ergänzen'],
    en: ['All good', 'Pests seen', 'Deficiency seen', 'Add text later'],
    es: ['Todo bien', 'Plagas vistas', 'Carencia vista', 'Completar luego'],
  },
};

/** What a reminder of each kind implies was done; a chore has no reading, so it is a note (as `TaskCompletionsService`). */
const ENTRY_KIND: Readonly<Record<ReminderKind, 'water' | 'feed' | 'note'>> = { water: 'water', feed: 'feed', chore: 'note', custom: 'note' };

const KIND_LETTER: Readonly<Record<ReminderKind, GrowPushTask[1]>> = { water: 'w', feed: 'f', chore: 'c', custom: 'c' };

/** The display knows ASCII, the German and Spanish letters, the degree sign and the middle dot; the rest is '?', as is Spanish on an older firmware. */
const forDisplay = (text: string, chars: number): string =>
  [...text]
    .map(char => (/^[\x20-\x7e]$/.test(char) || 'äöüÄÖÜßáéíóúñÁÉÍÓÚÑ¿¡°·'.includes(char) ? char : '?'))
    .slice(0, chars)
    .join('')
    // The command is comma-free on the way back only; on the way out JSON carries it, but a trailing space reads as
    // a cut word on the display.
    .trimEnd();

/** Three characters that name a task for as long as it is open, worked out again from its id rather than stored. */
export const handleOf = (taskId: string): string => {
  const value = createHash('sha1').update(taskId).digest().readUInt32BE(0);
  return value.toString(36).padStart(3, '0').slice(-3);
};

const litresOf = (defaults: unknown): number => {
  const litres = (defaults as { litres?: unknown } | null)?.litres;
  return typeof litres === 'number' && litres > 0 && litres <= MAX_LITRES ? Math.round(litres * 10) / 10 : 0;
};

/** A positive amount in litres within the contract's bound, or null. */
const amountOf = (arg: string | undefined): number | null => {
  const litres = Number(arg);
  return Number.isFinite(litres) && litres > 0 ? Math.min(Math.round(litres * 10) / 10, MAX_LITRES) : null;
};

@Injectable()
export class DeviceGrowService implements DeviceGrowPort {
  constructor(
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.plant) private readonly plants: Model<PlantDocument>,
    @InjectModel(MODEL_V1.reminder) private readonly reminders: Model<ReminderDocument>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    private readonly writes: EntryWritesService,
  ) {}

  public async pushFor(device: StoredDevice, now: Date = new Date()): Promise<GrowPush | null> {
    const spaceId = device.spaceId;
    if (!spaceId || !device.ownerId) return null;

    const zone = await zoneOfOwner(this.users, device.ownerId);
    const standing = await this.grows.find(standingIn(spaceId)).lean<GrowDocument[]>();
    const lead = await this.leadOf(standing, spaceId, now);
    const due = await this.dueIn(spaceId, standing, zone, now);

    return {
      off: localOf(now, zone).offset,
      g: lead
        ? {
            n: forDisplay(lead.grow.name, NAME_CHARS),
            d: Math.max(0, lead.day),
            // A grow with no stage yet says none: the display shows the day alone rather than a stage it is not in.
            s: lead.stage === null ? -1 : STAGES.indexOf(lead.stage),
            w: Math.max(0, lead.week),
          }
        : null,
      t: this.listed(due.tasks, due.reminders, zone, now),
      tn: due.tasks.length,
    };
  }

  public async act(device: StoredDevice, act: DeviceAct, now: Date = new Date()): Promise<void> {
    const spaceId = device.spaceId;
    if (!spaceId || !device.ownerId) return;

    // Pressed while offline is written for when it was pressed; a clock that is off by more than a week, or ahead,
    // is not believed.
    const at = act.at && act.at.getTime() <= now.getTime() && act.at.getTime() >= now.getTime() - BELIEVED_BACK_MS ? act.at : now;
    // A line that waited while the device was moved, or sold on, was pressed in another place, or for somebody else:
    // it is not written into where the device stands now.
    const here = (device.placements ?? []).find(placement => placement.spaceId === spaceId && placement.endedAt === null);
    const since = Math.max(here?.startedAt.getTime() ?? 0, device.state.claimedAt?.getTime() ?? 0);
    if ((act.at ?? at).getTime() < since || at.getTime() < since) {
      logger.warn(`Device ${device.id}: act ${act.key} (${act.what}) pressed before the device stood where it stands, dropped`);
      return;
    }
    try {
      // The grows standing there when it was pressed: one begun since is not given a line from before it.
      const standing = (await this.grows.find(standingIn(spaceId)).lean<GrowDocument[]>()).filter(grow =>
        grow.placements.some(placement => placement.spaceId === spaceId && placement.endedAt === null && placement.startedAt <= at),
      );
      const lead = (await this.leadOf(standing, spaceId, now))?.grow ?? null;
      // A quick entry is about the place (Chris, 2026-12-16): with one grow standing there that is the grow's line, in
      // its diary; with several it is the place's, as a line about a room written in the app is.
      const growId = standing.length === 1 ? standing[0]!.id : undefined;
      switch (act.what) {
        case 'water':
        case 'feed': {
          const litres = amountOf(act.args[0]);
          const values = { kind: act.what, ...(litres !== null ? { litres } : {}) } as EntryValuesDraft;
          await this.writes.createForDevice(device, { kind: act.what, growId, spaceId, values, occurredAt: at }, lead);
          return;
        }
        case 'training':
        case 'note': {
          const text = await this.cannedText(device.ownerId, act.what, act.args[0]);
          if (text === null) return;
          await this.writes.createForDevice(device, {
            kind: act.what,
            growId,
            spaceId,
            values: { kind: act.what } as EntryValuesDraft,
            text,
            occurredAt: at,
          });
          return;
        }
        case 'done':
          await this.tick(device, spaceId, standing, lead, act.args[0] ?? '', amountOf(act.args[1]), at, now);
          return;
      }
    } catch (error) {
      // A line the diary refuses - an ended place, a value out of bounds - is not retried by the device, and the
      // next push shows it how things stand.
      logger.warn(`Device ${device.id}: act ${act.key} (${act.what}) not written: ${String(error)}`);
    }
  }

  /**
   * The grow of these with the most plants in the place; of equals, the one standing there longest. Its stage and week
   * are those of the plants in the place, as the app's card of the place states them.
   */
  private async leadOf(
    standing: GrowDocument[],
    spaceId: string,
    now: Date,
  ): Promise<{ grow: GrowDocument; day: number; stage: GrowthStage | null; week: number } | null> {
    let best: { grow: GrowDocument; day: number; stage: GrowthStage | null; week: number; count: number; since: number } | null = null;
    for (const grow of standing) {
      const plants = plantsIn(grow, await this.plants.find({ growId: grow.id }).lean<PlantDocument[]>(), spaceId);
      const summary = summaryOf(grow, plants, NOTHING_HIDDEN, await zoneOfOwner(this.users, grow.ownerId), now);
      const count = plants.length;
      const since = Math.min(
        ...grow.placements
          .filter(placement => placement.spaceId === spaceId && placement.endedAt === null)
          .map(placement => placement.startedAt.getTime()),
      );
      if (!best || count > best.count || (count === best.count && since < best.since)) {
        best = { grow, day: summary.dayNumber ?? 0, stage: summary.stage, week: summary.stageWeek ?? 0, count, since };
      }
    }
    return best;
  }

  /** The reminder tasks of the place and its grows that are due by the end of the owner's day, soonest first. */
  private async dueIn(
    spaceId: string,
    standing: GrowDocument[],
    zone: string | null,
    now: Date,
  ): Promise<{ tasks: DueTask[]; reminders: ReminderDocument[] }> {
    const reminders = await this.reminders
      .find(
        remindersAbout(
          [spaceId],
          standing.map(grow => grow.id),
        ),
      )
      .lean<ReminderDocument[]>();
    if (reminders.length === 0) return { tasks: [], reminders };

    const completions = await completionsOf(this.entries, reminders);
    const endOfDay = localOf(now, zone).endOf('day').toJSDate();
    const tasks = dueTasksOf(reminders, completions, now, endOfDay.getTime() - now.getTime()).sort((one, other) =>
      one.dueAt.localeCompare(other.dueAt),
    );
    return { tasks, reminders };
  }

  private listed(due: DueTask[], reminders: ReminderDocument[], zone: string | null, now: Date): GrowPushTask[] {
    const today = localOf(now, zone).startOf('day');
    const seen = new Set<string>();
    return due
      .flatMap(task => {
        const handle = handleOf(task.id);
        // Two open tasks whose ids hash alike: the second waits for the first to be done.
        if (seen.has(handle)) return [];
        seen.add(handle);
        const overdue = Math.max(0, Math.round((today.toMillis() - localOf(new Date(task.dueAt), zone).startOf('day').toMillis()) / DAY_MS));
        const defaults = reminders.find(reminder => reminder.id === reminderIdOf(task.id))?.defaults;
        return [[handle, KIND_LETTER[task.kind], forDisplay(task.label, LABEL_CHARS), litresOf(defaults), overdue] as GrowPushTask];
      })
      .slice(0, TASKS_SENT);
  }

  /** A task ticked at the display: found again by its handle among those open now, and closed as Done does. */
  private async tick(
    device: StoredDevice,
    spaceId: string,
    standing: GrowDocument[],
    lead: GrowDocument | null,
    handle: string,
    litres: number | null,
    at: Date,
    now: Date,
  ): Promise<void> {
    const zone = await zoneOfOwner(this.users, device.ownerId!);
    const due = await this.dueIn(spaceId, standing, zone, now);
    const task = due.tasks.find(candidate => handleOf(candidate.id) === handle);
    // Done in the app meanwhile, or no longer due: the next push takes it off the display.
    if (!task) return;

    const reminder = due.reminders.find(candidate => candidate.id === reminderIdOf(task.id));
    if (!reminder) return;

    const kind = ENTRY_KIND[reminder.kind];
    // What the app's Done writes - the reminder's own values, doses and all - with the amount turned at the knob.
    const defaults = valuesFor(kind, reminder.defaults);
    const values = (kind === 'note' || litres === null ? defaults : { ...defaults, litres }) as EntryValuesDraft;
    const body: Parameters<EntryWritesService['createForDevice']>[1] = {
      kind,
      taskId: task.id,
      growId: reminder.subject.type === 'grow' ? reminder.subject.id : undefined,
      spaceId: reminder.subject.type === 'space' ? reminder.subject.id : undefined,
      // A chore's whole content is what it was called.
      text: kind === 'note' ? reminder.label : null,
      values,
      occurredAt: at,
    };
    // A feed about the place takes its doses from the grow the display shows.
    await this.writes.createForDevice(device, body as EntryCreate & { occurredAt: Date }, reminder.subject.type === 'space' ? lead : null);
  }

  private async cannedText(ownerId: string, kind: 'training' | 'note', arg: string | undefined): Promise<string | null> {
    const index = Number(arg) - 1;
    const owner = await this.users.findOne({ id: ownerId }, { 'preferences.locale': 1 }).lean<Pick<StoredUser, 'preferences'>>();
    return CANNED[kind][languageOf(owner?.preferences?.locale)][index] ?? null;
  }
}
