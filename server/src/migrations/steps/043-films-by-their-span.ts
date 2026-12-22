import { MigrationContext, MigrationStep } from '../migration';

const MEDIA = 'media';
const GROWS = 'grows';
const BY_START = 'cameraId_1_kind_1_window_1_capturedAt_1';

interface Film {
  id: string;
  endsAt: Date | null;
}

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

    if (context.dryRun) return;

    if (films.length > 0) {
      await media.bulkWrite(films.map(({ id, endsAt }) => ({ updateOne: { filter: { id }, update: { $set: { spanEndsAt: endsAt } } } })));
    }
    if (dead.length > 0) await grows.updateMany({ id: { $in: dead.map(grow => grow.id) } }, { $set: { filmMediaId: null } });

    if ((await media.indexes()).some(index => index.name === BY_START)) {
      await media.dropIndex(BY_START);
      context.count('media.startIndexDropped');
    }
  },
};
