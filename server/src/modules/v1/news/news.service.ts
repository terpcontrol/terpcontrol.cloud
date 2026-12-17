import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Model } from 'mongoose';
import type { ChangeNote, News, NewsItem } from '@fg2/shared-types/v1';
import { AccessContext } from '@common/v1/access.types';
import { FIRMWARE_UPDATE_LINE } from '@common/v1/device-messages';
import { MODEL_V1 } from '@database/models';
import { StoredChangeNote } from '@database/schemas/v1/change-notes.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { DevicesService } from '@modules/v1/device/devices.service';
import { FleetService } from '@modules/v1/fleet/fleet.service';
import { logger } from '@utils/logger';

/**
 * What's new: the app's releases and the firmware updates a reader's devices
 * installed, each with the change notes growers read (`changelog/`).
 *
 * The app's notes come with the server image: its build bundles them into
 * `changelog.json` (server/Dockerfile), and a boot takes in what it has not run
 * before. A server started outside the image has no bundle and no app notes.
 * Firmware notes travel with each build instead, because a build reaches this
 * server before or after the image that knows its notes.
 */
const BUNDLE = join(process.cwd(), 'changelog.json');
const KEPT_DAYS = 90;
const MOST = 100;
/** How many update lines are read for each item What's new can show. */
const READ_PER_ITEM = 4;

/**
 * A note as `scripts/changelog.mjs bundle` writes it: the app's, and the
 * firmware's written after the fact, with the moment their change went live.
 */
export interface BundledNote extends ChangeNote {
  area?: ('app' | 'firmware')[];
  devices?: string[];
  date?: string | null;
  /** The merge commits a firmware note written after the fact went live with: a release that failed on one is made up by a later one. */
  commits?: string[];
}

@Injectable()
export class NewsService implements OnModuleInit {
  constructor(
    @InjectModel(MODEL_V1.changeNote) private readonly notes: Model<StoredChangeNote>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    private readonly devices: DevicesService,
    private readonly fleet: FleetService,
  ) {}

  public async onModuleInit(): Promise<void> {
    let bundled: BundledNote[];
    try {
      bundled = JSON.parse(await readFile(BUNDLE, 'utf8')) as BundledNote[];
    } catch {
      logger.info('No change notes bundled with this server; What’s new lists firmware updates only');
      return;
    }
    // What's new is no reason not to start: a failed step is said and tried again at the next boot.
    try {
      await this.takeIn(bundled, new Date());
    } catch (error) {
      logger.error(`The change notes could not be taken in: ${(error as Error).message}`);
    }
  }

  /**
   * What a server image brings: its app notes published, its firmware notes
   * written after the fact attached, and a note turned internal - no longer
   * worth telling - taken back from What's new and from the builds.
   */
  public async takeIn(bundled: readonly BundledNote[], now: Date): Promise<void> {
    const withdrawn = bundled.filter(note => (note.type as string) === 'internal').map(note => note.id);
    const told = bundled.filter(note => (note.type as string) !== 'internal');
    if (withdrawn.length) {
      const taken = (await this.notes.deleteMany({ id: { $in: withdrawn } })).deletedCount + (await this.fleet.withdraw(withdrawn));
      if (taken) logger.info(`Took back ${taken} change notes no longer told`);
    }
    const published = await this.publish(
      told.filter(note => !note.area || note.area.includes('app')),
      now,
    );
    if (published) logger.info(`Published ${published} change notes of the app`);
    const attached = await this.fleet.attachAfterTheFact(told.filter(note => note.area?.includes('firmware') && note.date));
    if (attached) logger.info(`Attached ${attached} firmware change notes written after the fact to their builds`);
    const given = await this.fleet.giveDevices(told.filter(note => note.area?.includes('firmware') && note.devices?.length));
    if (given) logger.info(`Gave ${given} builds the device types of their change notes`);
  }

  /**
   * A note not seen before, or whose words changed, goes live now; one that is
   * as stored stays in the release it went live with. A note no longer bundled
   * stays where it was: it was true when it went live. A note written after the
   * fact (`date`) goes live, the first time, at the moment its change did.
   */
  public async publish(bundled: readonly BundledNote[], now: Date): Promise<number> {
    const stored = new Map((await this.notes.find({}).lean<StoredChangeNote[]>()).map(note => [note.id, note]));
    const changed = bundled.filter(note => {
      const was = stored.get(note.id);
      return !was || was.text !== note.text || was.type !== note.type || was.important !== note.important || (was.action ?? null) !== note.action;
    });
    if (changed.length === 0) return 0;

    await this.notes.bulkWrite(
      changed.map(note => ({
        updateOne: {
          filter: { id: note.id },
          update: {
            $set: {
              type: note.type,
              important: note.important,
              action: note.action,
              text: note.text,
              publishedAt: !stored.has(note.id) && note.date ? new Date(note.date) : now,
            },
          },
          upsert: true,
        },
      })),
    );
    return changed.length;
  }

  public async news(ctx: AccessContext, now: Date): Promise<News> {
    const since = new Date(now.getTime() - KEPT_DAYS * 24 * 3600 * 1000);
    const [app, firmware] = await Promise.all([this.appReleases(since), this.firmwareUpdates(ctx, since)]);
    const items = [...app, ...firmware].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MOST);
    return { items };
  }

  /** Notes that went live in the same boot are one release. */
  private async appReleases(since: Date): Promise<NewsItem[]> {
    const rows = await this.notes
      .find({ publishedAt: { $gte: since } })
      .sort({ publishedAt: -1 })
      .limit(500)
      .lean<StoredChangeNote[]>();
    const releases = new Map<number, StoredChangeNote[]>();
    for (const row of rows) releases.set(row.publishedAt.getTime(), [...(releases.get(row.publishedAt.getTime()) ?? []), row]);

    return [...releases.entries()].map(([at, notes]) => ({
      id: `app-${new Date(at).toISOString()}`,
      kind: 'app' as const,
      at: new Date(at).toISOString(),
      deviceId: null,
      fromVersion: null,
      toVersion: null,
      notes: [...notes.filter(note => note.important), ...notes.filter(note => !note.important)].map(note => ({
        id: note.id,
        type: note.type,
        important: note.important,
        action: note.action ?? null,
        text: note.text,
      })),
    }));
  }

  /**
   * The updates the reader's devices finished, each with what changed between
   * the two builds. One without notes is left out, and so is a step back to an
   * older build: what it took away is no news, and the version picker said it
   * when the build was chosen.
   */
  private async firmwareUpdates(ctx: AccessContext, since: Date): Promise<NewsItem[]> {
    // A device bought second-hand brings no update its last owner saw.
    const held = await this.devices.heldLines(ctx);
    if (!held) return [];

    const lines = await this.entries
      .find({ $and: [held, { 'message.key': FIRMWARE_UPDATE_LINE, 'firmware.previousId': { $ne: null }, occurredAt: { $gte: since } }] })
      .sort({ occurredAt: -1 })
      // Read past the items shown: a step back or an update without notes is dropped after the read.
      .limit(MOST * READ_PER_ITEM)
      .lean<EntryDocument[]>();

    const builds = await this.fleet.firmwaresById(lines.flatMap(line => [line.firmware!.id, line.firmware!.previousId!]));
    // Devices that took the same build share what changed with it: one read per pair of builds.
    const between = new Map<string, ReturnType<FleetService['notesBetween']>>();
    const items = await Promise.all(
      lines.map(async (line): Promise<NewsItem | null> => {
        const [from, to] = [builds.get(line.firmware!.previousId!), builds.get(line.firmware!.id)];
        if (!from || !to || from.classId !== to.classId) return null;
        const pair = `${from.id} ${to.id}`;
        if (!between.has(pair)) between.set(pair, this.fleet.notesBetween(from, to));
        const { direction, notes } = await between.get(pair)!;
        if (direction !== 'newer' || notes.length === 0) return null;
        return {
          id: line.id,
          kind: 'firmware',
          at: line.occurredAt.toISOString(),
          deviceId: line.deviceId,
          fromVersion: from.version,
          toVersion: to.version,
          notes,
        };
      }),
    );
    return items.filter((item): item is NewsItem => item !== null).slice(0, MOST);
  }
}
