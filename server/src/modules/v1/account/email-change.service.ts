import { Inject, Injectable } from '@nestjs/common';
import { ApiTokensService } from '@modules/v1/api-tokens/api-tokens.service';
import { ConfigType } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { EmailChange } from '@fg2/shared-types/v1';
import { nameKey } from '@fg2/shared-types/v1-schemas';
import { conflict, notFound, unauthenticated, unprocessable } from '@common/v1/problem';
import { authConfig } from '@config/configuration';
import { MODEL_V1 } from '@database/models';
import { StoredEmailChange } from '@database/schemas/v1/email-changes.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { AccountMailService, EMAIL_CHANGE_VALID_HOURS } from './account-mail.service';
import { AccountsService } from './accounts.service';
import { PasswordResetService } from './password-reset.service';

/**
 * Moving an account's login address, which is also where its password is
 * reset: whoever can change it can take the account. So the current password
 * is asked for again, as for a new password, and on an install that confirms
 * addresses (`REQUIRE_ACTIVATION`) the new one is only taken once the code
 * mailed to it comes back - until then the old address stays the login and
 * the reset address.
 *
 * What is mailed is a secret and what is stored is its hash, as with a
 * password reset, so a copy of the database is not a set of working links.
 * There is one pending change per account; asking again replaces it.
 */

const digest = (code: string): string => createHash('sha256').update(code).digest('hex');

const unknown = () => notFound('email_change_unknown', 'That confirmation code has been used already, has been replaced, or has run out.');

@Injectable()
export class EmailChangeService {
  constructor(
    @InjectModel(MODEL_V1.emailChange) private readonly changes: Model<StoredEmailChange>,
    private readonly accounts: AccountsService,
    private readonly resets: PasswordResetService,
    private readonly mails: AccountMailService,
    @Inject(authConfig.KEY) private readonly auth: ConfigType<typeof authConfig>,
    private readonly apiTokens: ApiTokensService,
  ) {}

  /** The account as it stands afterwards: with the new address, or with it pending. */
  public async request(userId: string, sessionId: string | null, body: EmailChange): Promise<StoredUser> {
    const user = await this.accounts.require(userId);
    if (await this.accounts.addressKept(user)) {
      throw conflict('admin_address_kept', "The installation's own administrator account keeps the address it is configured with.");
    }
    if (!(await this.accounts.verify(user.email, body.currentPassword))) {
      throw unauthenticated('current_password_wrong', "That is not this account's current password.");
    }
    if (nameKey(body.email) === nameKey(user.email)) {
      const detail = 'That is already the address of this account.';
      throw unprocessable('email_unchanged', detail, [{ field: 'email', code: 'unchanged', detail }]);
    }
    await this.accounts.claimEmail(body.email, user.id);

    if (!this.auth.requireActivation) return this.apply(user, body.email, sessionId);

    await this.discard(user.id);
    const code = randomUUID();
    await this.changes.create({
      id: randomUUID(),
      userId: user.id,
      email: body.email,
      sessionId,
      tokenHash: digest(code),
      // A day, because the mail may be read on another device and later; the
      // record expires itself at this instant, so nothing has to sweep them.
      expiresAt: new Date(Date.now() + EMAIL_CHANGE_VALID_HOURS * 60 * 60 * 1000),
    });
    await this.mails.emailConfirmation(body.email, code);

    return this.accounts.require(user.id);
  }

  public discard(userId: string): Promise<void> {
    return this.accounts.discardEmailChange(userId);
  }

  /**
   * Open, like an activation: the code is the whole proof that the new address
   * is read by whoever asked for it, and the link is often opened on a device
   * that is not signed in. It is spent either way - a change that can no longer
   * be made, because another account took the address meanwhile, is refused
   * and leaves the old address in place.
   */
  public async redeem(code: string): Promise<void> {
    // Taken and deleted in one step, so two redemptions of one code cannot
    // both apply it.
    const change = await this.changes.findOneAndDelete({ tokenHash: digest(code) }).lean<StoredEmailChange>();
    if (!change || change.expiresAt.getTime() <= Date.now()) throw unknown();

    await this.discard(change.userId);
    const user = await this.accounts.byId(change.userId);
    if (!user || user.deletionStartedAt) throw unknown();

    await this.apply(user, change.email, change.sessionId);
  }

  private async apply(user: StoredUser, email: string, keepSessionId: string | null): Promise<StoredUser> {
    const moved = await this.accounts.moveEmail(user.id, email);
    await this.discard(user.id);
    // A recovery link mailed to the old address must not outlive it, and
    // neither must a browser somebody else is holding: the session the change
    // was asked from stays, every other one ends, as on a new password.
    await this.resets.retire(user.id);
    await this.accounts.endOtherSessions(user.id, keepSessionId);
    // And every API token: moving the login address is taking the account, and a token outlives every session.
    await this.apiTokens.revokeAllOf(user.id);
    // The old address hears of it, so a change its owner did not make does not
    // go unnoticed. A mail that cannot go out is logged and changes nothing.
    await this.mails.emailChanged(user.email, email);

    return moved;
  }
}
