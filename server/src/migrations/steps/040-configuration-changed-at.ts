import { MigrationContext, MigrationStep } from '../migration';

const DEVICES = 'devices';

const UNSTAMPED = { configuration: { $ne: null }, configurationChangedAt: null };

/**
 * Dates every stored configuration with the migration's own time.
 *
 * A device that reconnects with a change made on its own menu, which the cloud
 * never heard of, keeps it only where it is later than the cloud's copy last
 * changed. A copy with no date would lose to any such change, also to one made
 * before the owner changed the copy in the app on a server that did not keep
 * the date yet. Dated now, a change from before the update loses to the cloud,
 * as every change did then, and one from after it is compared as any other. A
 * dated copy no longer matches, so a second run writes nothing.
 */
export const configurationChangedAt: MigrationStep = {
  name: '040-configuration-changed-at',

  async run(context: MigrationContext): Promise<void> {
    const devices = context.db.collection(DEVICES);
    context.count('devices.configurationDated', await devices.countDocuments(UNSTAMPED));
    if (!context.dryRun) await devices.updateMany(UNSTAMPED, { $set: { configurationChangedAt: context.at } });
  },
};
