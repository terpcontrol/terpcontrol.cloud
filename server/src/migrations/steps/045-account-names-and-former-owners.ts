import { keyAccounts, refuseAccountsSharingAName } from '../account-names';
import { MigrationContext, MigrationStep } from '../migration';

/** A device nobody holds, and who held it last. */
interface Released {
  state?: { released?: { ownerId?: string | null; name?: string | null } | null };
}

/**
 * Gives every account the keys its address and its username are compared by
 * from now on, whatever their case.
 *
 * They were compared exactly as typed until now, so there may be two accounts
 * that differ in nothing else. Those stop the step before it writes anything:
 * the unwanted one is removed by hand and the server started again
 * (`account-names.ts`). The run asks the same before it begins, and so does
 * `migrate:check`.
 *
 * And takes an account that is gone off the devices it had given up before: the
 * deletion of an account does that itself since, and left its id and what it had
 * called the device behind until now.
 */
export const accountNamesAndFormerOwners: MigrationStep = {
  name: '045-account-names-and-former-owners',

  async run(context: MigrationContext): Promise<void> {
    await refuseAccountsSharingAName(context.db);
    context.count('users.keyed', await keyAccounts(context.db, context.dryRun));

    const users = context.db.collection<{ id: string }>('users');
    const devices = context.db.collection<Released>('devices');
    const heldBefore = (await devices.distinct('state.released.ownerId')).filter((id): id is string => typeof id === 'string');
    const known = new Set(await users.distinct('id', { id: { $in: heldBefore } }));
    const gone = { 'state.released.ownerId': { $in: heldBefore.filter(id => !known.has(id)) } };
    context.count('devices.formerOwnersForgotten', await devices.countDocuments(gone));
    if (!context.dryRun) await devices.updateMany(gone, { $set: { 'state.released.ownerId': null, 'state.released.name': null } });
  },
};
