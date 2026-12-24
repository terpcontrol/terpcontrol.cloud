import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Model } from 'mongoose';
import type { ChangeNote, News } from '@fg2/shared-types/v1';
import { MODEL_V1 } from '@database/models';
import { StoredChangeNote } from '@database/schemas/v1/change-notes.schema';
import { FleetService } from '@modules/v1/fleet/fleet.service';
import { logger } from '@utils/logger';

/**
 * What's new: the app's releases, each with the change notes growers read
 * (`changelog/`).
 *
 * The app's notes come with the server image: its build bundles them into
 * `changelog.json` (server/Dockerfile), and a boot takes in what it has not run
 * before. A server started outside the image has no bundle and no app notes.
 * Firmware notes travel with each build instead, because a build reaches this
 * server before or after the image that knows its notes; they are read where a
 * build is (`FleetService.changesBetween`), not here.
 */
const BUNDLE = join(process.cwd(), 'changelog.json');
const KEPT_DAYS = 90;
const MOST = 100;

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
    private readonly fleet: FleetService,
  ) {}

  public async onModuleInit(): Promise<void> {
    let bundled: BundledNote[];
    try {
      bundled = JSON.parse(await readFile(BUNDLE, 'utf8')) as BundledNote[];
    } catch {
      logger.info('No change notes bundled with this server; What’s new stays empty');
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
    const translated = (await this.translate(told)) + (await this.fleet.giveTranslations(told.filter(note => note.area?.includes('firmware'))));
    if (translated) logger.info(`Translated the change notes of ${translated} releases and builds`);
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
              translations: note.translations ?? null,
              publishedAt: !stored.has(note.id) && note.date ? new Date(note.date) : now,
            },
          },
          upsert: true,
        },
      })),
    );
    return changed.length;
  }

  /**
   * Takes a translation that came or was corrected after its note went live. The
   * note says what it said, so it stays in its release and is not told again.
   */
  private async translate(bundled: readonly BundledNote[]): Promise<number> {
    const told = bundled.filter(note => Object.keys(note.translations ?? {}).length > 0);
    if (told.length === 0) return 0;
    const { modifiedCount } = await this.notes.bulkWrite(
      told.map(({ id, text, action, translations }) => ({ updateOne: { filter: { id, text, action }, update: { $set: { translations } } } })),
    );
    return modifiedCount;
  }

  /** Notes that went live in the same boot are one release. */
  public async news(now: Date): Promise<News> {
    const since = new Date(now.getTime() - KEPT_DAYS * 24 * 3600 * 1000);
    const rows = await this.notes
      .find({ publishedAt: { $gte: since } })
      .sort({ publishedAt: -1 })
      .limit(500)
      .lean<StoredChangeNote[]>();
    const releases = new Map<number, StoredChangeNote[]>();
    for (const row of rows) releases.set(row.publishedAt.getTime(), [...(releases.get(row.publishedAt.getTime()) ?? []), row]);

    const items = [...releases.entries()].slice(0, MOST).map(([at, notes]) => ({
      id: `app-${new Date(at).toISOString()}`,
      at: new Date(at).toISOString(),
      notes: [...notes.filter(note => note.important), ...notes.filter(note => !note.important)].map(note => ({
        id: note.id,
        type: note.type,
        important: note.important,
        action: note.action ?? null,
        text: note.text,
        translations: note.translations ?? null,
      })),
    }));
    return { items };
  }
}
