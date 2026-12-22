import { nameKey } from '@fg2/shared-types/v1-schemas';
import { logger } from '@utils/logger';
import { MigrationContext, MigrationStep } from '../migration';

interface Account {
  id: string;
  email?: unknown;
  handle?: unknown;
  emailKey?: string | null;
  handleKey?: string | null;
  isActive?: boolean;
  createdAt?: Date;
  deletionStartedAt?: Date | null;
}

/** A device nobody holds, and who held it last. */
interface Released {
  state?: { released?: { ownerId?: string | null; name?: string | null } | null };
}

/**
 * Gives every account the keys its address and its username are compared by
 * from now on, whatever their case.
 *
 * The addresses were compared exactly as typed until now, so there may be two
 * accounts for one mailbox, "Max@..." and "max@...", each with devices and grows
 * of its own. Neither is renamed, merged or closed here, and both go on signing
 * in with the spelling they were made with: a lookup takes the account spelled
 * exactly as typed first (`namedLike`, `AccountsService`). One of them gets the
 * key, and with it the spellings nobody made an account with; the others are left
 * without one. It goes to the one most likely in use: active, with devices, the
 * oldest. The same for usernames, where nobody's name changes either.
 *
 * An account sharing its address is named in the log by its id, for the
 * administrator to sort out with its owner; the address stays out of the log.
 *
 * A key that is given stays where it is, so a second run writes nothing.
 *
 * And takes an account that is gone off the devices it had given up before: the
 * deletion of an account does that itself since, and left its id and what it had
 * called the device behind until now.
 */
export const accountNamesAndFormerOwners: MigrationStep = {
  name: '045-account-names-and-former-owners',

  async run(context: MigrationContext): Promise<void> {
    const users = context.db.collection<Account>('users');
    const accounts = await users
      .find(
        // A dry run can still see the old shape under this name, which has neither field.
        { email: { $type: 'string' }, handle: { $type: 'string' } },
        { projection: { id: 1, email: 1, handle: 1, emailKey: 1, handleKey: 1, isActive: 1, createdAt: 1, deletionStartedAt: 1 } },
      )
      .toArray();
    const owners = new Set(await context.db.collection<{ ownerId: string | null }>('devices').distinct('ownerId'));

    const byUse = [...accounts].sort(
      (one, other) =>
        Number(!!one.deletionStartedAt) - Number(!!other.deletionStartedAt) ||
        Number(!!other.isActive) - Number(!!one.isActive) ||
        Number(owners.has(other.id)) - Number(owners.has(one.id)) ||
        (one.createdAt?.getTime() ?? 0) - (other.createdAt?.getTime() ?? 0) ||
        one.id.localeCompare(other.id),
    );

    for (const [field, key, counted] of [
      ['email', 'emailKey', 'users.addresses'],
      ['handle', 'handleKey', 'users.usernames'],
    ] as const) {
      const groups = new Map<string, Account[]>();
      for (const account of byUse) {
        const shared = nameKey(account[field] as string);
        groups.set(shared, [...(groups.get(shared) ?? []), account]);
      }

      for (const [shared, peers] of groups) {
        const holder = peers.find(peer => peer[key] === shared) ?? peers[0];
        const others = peers.filter(peer => peer !== holder);
        if (others.length > 0) {
          context.count(`${counted}Shared`, others.length);
          logger.warn(
            `Migration 045-account-names-and-former-owners: ${field} of account ${others.map(peer => peer.id).join(', ')} differs from that of account ` +
              `${holder.id} only in case. Each is found by its own spelling, any other spelling means ${holder.id}.`,
          );
        }

        const written = [
          ...(holder[key] === shared ? [] : [{ id: holder.id, value: shared as string | null }]),
          // Null rather than absent, as everything an account does not have.
          ...others.filter(peer => peer[key] !== null).map(peer => ({ id: peer.id, value: null })),
        ];
        context.count(`${counted}Keyed`, written.length);
        if (context.dryRun) continue;
        for (const { id, value } of written) await users.updateOne({ id }, { $set: { [key]: value } });
      }
    }

    const devices = context.db.collection<Released>('devices');
    const heldBefore = (await devices.distinct('state.released.ownerId')).filter((id): id is string => typeof id === 'string');
    const known = new Set(await users.distinct('id', { id: { $in: heldBefore } }));
    const gone = { 'state.released.ownerId': { $in: heldBefore.filter(id => !known.has(id)) } };
    context.count('devices.formerOwnersForgotten', await devices.countDocuments(gone));
    if (!context.dryRun) await devices.updateMany(gone, { $set: { 'state.released.ownerId': null, 'state.released.name': null } });
  },
};
