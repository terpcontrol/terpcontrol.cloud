import { MigrationContext, MigrationStep } from '../migration';

const CAMERAS = 'cameras';
const MEDIA = 'media';

type Row = { id: string; createdAt: Date; state?: { lastStillAt?: Date | null } };

/**
 * Dates every camera's first picture (`state.firstStillAt`), which the server
 * sets from now on with the first still it stores.
 *
 * A camera that already delivered is dated by its oldest still still stored.
 * Where thinning or retention left none, its row is the best date there is:
 * the camera cannot have delivered before it existed. A camera that never
 * delivered keeps none and gets its date from its first still. A camera that
 * already has one is left alone, so a second run writes nothing.
 */
export const firstStill: MigrationStep = {
  name: '037-first-still',

  async run(context: MigrationContext): Promise<void> {
    const cameras = context.db.collection<Row>(CAMERAS);
    const media = context.db.collection(MEDIA);

    const undated = cameras.find({ 'state.firstStillAt': null }, { projection: { id: 1, createdAt: 1, 'state.lastStillAt': 1 } });
    for await (const camera of undated) {
      const oldest = await media.findOne<{ capturedAt: Date }>(
        { cameraId: camera.id, kind: 'still' },
        { sort: { capturedAt: 1 }, projection: { capturedAt: 1 } },
      );
      const at = oldest?.capturedAt ?? (camera.state?.lastStillAt ? camera.createdAt : null);
      context.count(oldest ? 'cameras.datedByStill' : at ? 'cameras.datedByRow' : 'cameras.neverDelivered');
      if (!context.dryRun) await cameras.updateOne({ id: camera.id }, { $set: { 'state.firstStillAt': at } });
    }
  },
};
