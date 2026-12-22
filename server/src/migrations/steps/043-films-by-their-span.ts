import { mongo } from 'mongoose';
import { logger } from '@utils/logger';
import { MigrationContext, MigrationStep } from '../migration';

const MEDIA = 'media';
const GROWS = 'grows';
const BY_START = 'cameraId_1_kind_1_window_1_capturedAt_1';

interface Film {
  id: string;
  cameraId: string | null;
  capturedAt: Date;
  endsAt: Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** What MongoDB up to 4.4 answers a drop with while another index of the collection is being built. */
const STILL_BUILDING = 'BackgroundOperationInProgressForNamespace';
const DROP_RETRY_MS = 500;

/**
 * Films of somebody's own choosing are known by both ends of their span, so a
 * film of a Monday and one of the week that begins with it can both be kept.
 *
 * Each `custom` film already there is given the end it was asked for, which is
 * the end it carries - only one of a span that was still going ended earlier, at
 * its last frame, and is then taken for a film of that shorter span. The unique
 * index that allowed one film per start goes, because it stands beside the new
 * one the schema builds and would go on refusing the second.
 *
 * A grow whose film of the whole run was deleted for a new version that then
 * failed still names it, and its public page plays nothing: it names none now.
 *
 * A film of a phase, a grow or a chosen range is made again to go on up to today,
 * and must not lose its beginning by it. From now on retention marks the films
 * whose pictures it deletes (`picturesGone`); for those already there it is read
 * off the stills. Retention deletes every still of a camera from before an
 * instant but those a diary holds, so a camera that still has another one from
 * before the end of the film's first day - counted from when the camera was
 * added, where that is later - was not swept there. A film without one is
 * marked, and so kept as it is. That may be wrong for a camera that was off on
 * the first day it ever had, which the stills cannot tell.
 *
 * Idempotent: a film with its end, an index that is gone and a grow whose film
 * is there are left alone.
 */
export const filmsByTheirSpan: MigrationStep = {
  name: '043-films-by-their-span',

  async run(context: MigrationContext): Promise<void> {
    const there = await context.db.listCollections({ name: MEDIA }, { nameOnly: true }).toArray();
    if (there.length === 0) return;

    const media = context.db.collection<Film>(MEDIA);
    const films = await media
      .find({ kind: 'timelapse', window: 'custom', spanEndsAt: null, endsAt: { $ne: null } }, { projection: { id: 1, endsAt: 1 } })
      .toArray();
    context.count('media.filmsGivenTheirSpan', films.length);

    const grows = context.db.collection<{ id: string; filmMediaId: string | null }>(GROWS);
    const named = await grows.find({ filmMediaId: { $ne: null } }, { projection: { id: 1, filmMediaId: 1 } }).toArray();
    const kept = new Set(
      (await media.find({ id: { $in: named.map(grow => grow.filmMediaId!) } }, { projection: { id: 1 } }).toArray()).map(film => film.id),
    );
    const dead = named.filter(grow => !kept.has(grow.filmMediaId!));
    context.count('grows.filmGone', dead.length);

    const beginningGone = await filmsWithoutTheirBeginning(context.db);
    context.count('media.filmsWithPicturesGone', beginningGone.length);

    if (context.dryRun) return;

    if (beginningGone.length > 0) await media.updateMany({ id: { $in: beginningGone } }, { $set: { picturesGone: true } });
    if (films.length > 0) {
      await media.bulkWrite(films.map(({ id, endsAt }) => ({ updateOne: { filter: { id }, update: { $set: { spanEndsAt: endsAt } } } })));
    }
    if (dead.length > 0) await grows.updateMany({ id: { $in: dead.map(grow => grow.id) } }, { $set: { filmMediaId: null } });

    if ((await media.indexes()).some(index => index.name === BY_START)) {
      await dropOnceNothingIsBuilt(media);
      context.count('media.startIndexDropped');
    }
  },
};

const filmsWithoutTheirBeginning = async (db: mongo.Db): Promise<string[]> => {
  const media = db.collection<Film>(MEDIA);
  const cameras = await db
    .collection<{ id: string; createdAt: Date }>('cameras')
    .find({}, { projection: { id: 1, createdAt: 1 } })
    .toArray();
  const addedAt = new Map(cameras.map(camera => [camera.id, camera.createdAt]));
  const films = await media
    .find(
      {
        kind: 'timelapse',
        window: { $in: ['phase', 'grow', 'custom'] },
        cameraId: { $ne: null },
        'render.status': { $nin: ['queued', 'rendering', 'failed'] },
        picturesGone: { $exists: false },
      },
      { projection: { id: 1, cameraId: 1, capturedAt: 1, endsAt: 1 } },
    )
    .toArray();

  if (films.length === 0) return [];

  const held = await heldByDiaries(db);
  const gone: string[] = [];
  for (const film of films) {
    const from = Math.max(film.capturedAt.getTime(), addedAt.get(film.cameraId!)?.getTime() ?? 0);
    const to = Math.min(from + DAY_MS, film.endsAt?.getTime() ?? Infinity);
    const stills = media
      .find({ cameraId: film.cameraId, kind: 'still', capturedAt: { $lt: new Date(to) } }, { projection: { id: 1 } })
      .sort({ capturedAt: -1 });
    let swept = true;
    for await (const still of stills) {
      swept = held.has(still.id);
      if (!swept) break;
    }
    if (swept) gone.push(film.id);
  }
  return gone;
};

/** The stills retention spares: those a diary line names and the covers of grows. */
const heldByDiaries = async (db: mongo.Db): Promise<Set<string>> => {
  const lines = db.collection<{ mediaIds: string[] }>('entries').find({ 'mediaIds.0': { $exists: true } }, { projection: { mediaIds: 1 } });
  const covers = db.collection<{ coverMediaId: string }>(GROWS).find({ coverMediaId: { $ne: null as never } }, { projection: { coverMediaId: 1 } });
  const held = new Set<string>();
  for await (const line of lines) for (const id of line.mediaIds) held.add(id);
  for await (const grow of covers) held.add(grow.coverMediaId);
  return held;
};

/**
 * Mongoose began to build the new index when the models were compiled, before
 * this step, and MongoDB up to 4.4 drops no index of a collection meanwhile.
 */
const dropOnceNothingIsBuilt = async (media: mongo.Collection<Film>): Promise<void> => {
  for (let waited = false; ; waited = true) {
    try {
      await media.dropIndex(BY_START);
      return;
    } catch (error) {
      if ((error as { codeName?: string }).codeName !== STILL_BUILDING) throw error;
      if (!waited) logger.info('Migrations: the old index of the films goes once the new one is built');
      await new Promise(resolve => setTimeout(resolve, DROP_RETRY_MS));
    }
  }
};
