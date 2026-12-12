import { MigrationContext, MigrationStep } from '../migration';

/** The collections whose rows were put into the demo one by one. */
const FLAGGED = ['devices', 'spaces', 'cameras', 'grows'];

const BY_FLAG = 'isDemo_1';

/**
 * Takes the demo flag off every device, space, camera and grow, and drops the
 * indexes it was read by: the demo shows the account an administrator picks.
 *
 * No account is picked here. The owner of a device that was in the demo agreed
 * to show that device, and not everything else the account holds - so the demo
 * is empty until an administrator names an account.
 */
export const demoAccount: MigrationStep = {
  name: '039-demo-account',

  async run(context: MigrationContext): Promise<void> {
    for (const name of FLAGGED) {
      const rows = context.db.collection(name);
      const flagged = { isDemo: { $exists: true } };

      context.count(`${name}.demoFlagRemoved`, await rows.countDocuments(flagged));
      if (context.dryRun) continue;

      await rows.updateMany(flagged, { $unset: { isDemo: '' } });
      // Asked of the collection's list of indexes, which a collection that is not there refuses to give.
      const there = (await context.db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
      if (there && (await rows.indexExists(BY_FLAG))) await rows.dropIndex(BY_FLAG);
    }
  },
};
