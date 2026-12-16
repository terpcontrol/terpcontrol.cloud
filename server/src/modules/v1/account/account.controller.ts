import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiTokensService } from '@modules/v1/api-tokens/api-tokens.service';
import { ApiAcceptedResponse, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  EmailAlarmsCreate,
  EmailChange,
  Me,
  MeUpdate,
  PasswordChange,
  PasswordResetCreate,
  PasswordResetRedemption,
  SignupUser,
  TermsAcceptanceCreate,
  UserActivation,
  UserCreate,
} from '@fg2/shared-types/v1';
import {
  emailAlarmsCreate,
  emailChange,
  me as meShape,
  meUpdate,
  passwordChange,
  passwordResetCreate,
  passwordResetRedemption,
  signupUser,
  termsAcceptanceCreate,
  userActivation,
  userCreate,
} from '@fg2/shared-types/v1-schemas';
import { SessionOnly, isApiToken } from '@common/auth/session-only.decorator';
import { AuthGuard } from '@common/auth/auth.guard';
import { CurrentUser } from '@common/auth/current-user.decorator';
import { AuthContext } from '@common/auth/token.service';
import { RateLimited, RateLimitGuard } from '@common/rate-limit.guard';
import { unauthenticated } from '@common/v1/problem';
import { V1Body } from '@common/zod-validation.pipe';
import { PUBLIC_OPERATION } from '../../../openapi';
import { V1Answer } from '../answer-shape';
import { accountOf } from '../caller';
import { AccountMailService } from './account-mail.service';
import { AccountsService, requireNewPassword } from './accounts.service';
import { EmailChangeService } from './email-change.service';
import { PasswordResetService } from './password-reset.service';

/**
 * The account's webhook target and headers are secrets that outlive any token - an authorisation header, an internal
 * host - so a program with an API token is told only that one is set and how it is called (ADR 0008).
 */
const withoutSecretsFor = (caller: AuthContext, me: Me): Me => {
  const webhook = me.notifications.channels.webhook;
  if (!isApiToken(caller) || !webhook) return me;
  return { ...me, notifications: { ...me.notifications, channels: { ...me.notifications.channels, webhook: { ...webhook, url: '', headers: {} } } } };
};

/**
 * The account, from signing up to the settings screens.
 *
 * Four of these routes are open, and each of them is a way to learn who is
 * registered here if it answers carelessly: a sign-up says an address is taken,
 * which it has to, and is rate-limited for it; an activation, a password
 * reset and a confirmed address say nothing at all about whether an address
 * has an account.
 */
@ApiTags('account')
@Controller('v1')
@UseGuards(RateLimitGuard)
export class AccountController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly resets: PasswordResetService,
    private readonly emailChanges: EmailChangeService,
    private readonly mails: AccountMailService,
    private readonly apiTokens: ApiTokensService,
  ) {}

  @Post('users')
  @HttpCode(HttpStatus.CREATED)
  @RateLimited({ limit: 5, message: 'Too many sign-up attempts, please try again later.' })
  @ApiOperation({ summary: 'Sign up', ...PUBLIC_OPERATION })
  @V1Answer(signupUser, { status: HttpStatus.CREATED })
  public async signUp(@V1Body(userCreate) body: UserCreate): Promise<SignupUser> {
    const user = await this.accounts.signUp(body.email, body.handle, body.password, body.acceptTerms === true);
    // The code goes to the address and nowhere else: whoever can read that
    // mailbox is who the account is for.
    if (user.activationCode) await this.mails.activation(user.email, user.activationCode);

    // Never the activation code: this route is open, so anyone could otherwise
    // activate an address they do not own.
    const { id, createdAt, email, handle, isActive } = this.accounts.serialise(user);
    return { id, createdAt, email, handle, isActive };
  }

  @Post('users/activations')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimited({ limit: 10, message: 'Too many activation attempts, please try again later.' })
  @ApiOperation({ summary: 'Activate an account with the code from its activation mail', ...PUBLIC_OPERATION })
  @ApiNoContentResponse({ description: 'The account is active; sign in with it like any other.' })
  public activate(@V1Body(userActivation) body: UserActivation): Promise<void> {
    return this.accounts.activate(body.activationCode);
  }

  @Post('password-resets')
  @HttpCode(HttpStatus.ACCEPTED)
  @RateLimited({ limit: 5, message: 'Too many password-reset requests, please try again later.' })
  @ApiOperation({ summary: 'Ask for a password recovery mail', ...PUBLIC_OPERATION })
  @ApiAcceptedResponse({ description: 'If that address has an account here, a mail is on its way to it.' })
  public request(@V1Body(passwordResetCreate) body: PasswordResetCreate): Promise<void> {
    return this.resets.request(body.email);
  }

  @Get('password-resets/:token')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimited({ limit: 10, message: 'Too many recovery attempts, please try again later.' })
  @ApiOperation({ summary: 'Whether the token from a recovery mail can still set a password', ...PUBLIC_OPERATION })
  @ApiNoContentResponse({ description: 'It can: ask for the new password. A code nobody mailed, or one used or run out, is `reset_unknown`.' })
  public check(@Param('token') token: string): Promise<void> {
    return this.resets.check(token);
  }

  @Post('password-resets/:token/redemptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimited({ limit: 10, message: 'Too many recovery attempts, please try again later.' })
  @ApiOperation({ summary: 'Set a new password with the token from a recovery mail', ...PUBLIC_OPERATION })
  @ApiNoContentResponse({ description: 'The password is changed; sign in with it.' })
  public async redeem(@Param('token') token: string, @V1Body(passwordResetRedemption) body: PasswordResetRedemption): Promise<void> {
    const userId = await this.resets.redeem(token, body.password);
    // A reset is how somebody takes back an account they lost. Whoever had it
    // is signed out everywhere - a session left alive could mint a new token at
    // once - and every token they may have minted goes with it.
    await this.accounts.endAllSessions(userId);
    await this.apiTokens.revokeAllOf(userId);
  }

  @Post('email-changes/:code/redemptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimited({ limit: 10, message: 'Too many confirmation attempts, please try again later.' })
  @ApiOperation({ summary: 'Confirm a new login address with the code mailed to it', ...PUBLIC_OPERATION })
  @ApiNoContentResponse({
    description: 'The account signs in with the new address. A code used, replaced or run out is `email_change_unknown`.',
  })
  public confirmEmail(@Param('code') code: string): Promise<void> {
    return this.emailChanges.redeem(code);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The account this session belongs to' })
  @V1Answer(meShape)
  public async me(@CurrentUser() caller: AuthContext): Promise<Me> {
    return withoutSecretsFor(caller, await this.accounts.serialiseMe(await this.accounts.require(accountOf(caller))));
  }

  @Patch('me')
  @UseGuards(AuthGuard)
  // Carries the notification channels and the public profile: where alerts go and who sees the account (ADR 0008).
  @SessionOnly()
  @ApiOperation({ summary: 'Change what this account owns' })
  @V1Answer(meShape)
  public async update(@CurrentUser() caller: AuthContext, @V1Body(meUpdate) body: MeUpdate): Promise<Me> {
    return this.accounts.serialiseMe(await this.accounts.updateOwn(accountOf(caller), body));
  }

  /**
   * The install's terms of use, accepted by an account that signed up before
   * they were published or changed. The app asks for this before anything else.
   */
  @Post('me/terms-acceptances')
  @UseGuards(AuthGuard)
  @SessionOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept the terms of use in force, by the address `Me.termsToAccept` named' })
  @V1Answer(meShape)
  public async acceptTerms(@CurrentUser() caller: AuthContext, @V1Body(termsAcceptanceCreate) body: TermsAcceptanceCreate): Promise<Me> {
    return this.accounts.serialiseMe(await this.accounts.acceptTerms(accountOf(caller), body.url));
  }

  /**
   * The one tap that turns somebody who believes they are watched over into
   * somebody who is: critical alarms - a device gone offline, a tent too warm -
   * by mail to the address they sign in with, and whatever else can call on
   * this account, such as a reminder that is due. The body names rows of the
   * grid and never an address, so the address cannot be anybody else's;
   * asking again changes nothing.
   */
  @Post('me/email-alarms')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mail critical alarms, or the rows named, to the login address, unless another address is already set' })
  @V1Answer(meShape)
  public async mailAlarms(
    @CurrentUser() caller: AuthContext,
    @V1Body(emailAlarmsCreate.optional()) body: EmailAlarmsCreate | undefined,
  ): Promise<Me> {
    return withoutSecretsFor(caller, await this.accounts.serialiseMe(await this.accounts.mailAlarms(accountOf(caller), body?.categories)));
  }

  /**
   * The current password is asked for again, and checked, because a stolen
   * session must not be able to keep itself by locking the owner out.
   */
  @Put('me/password')
  @UseGuards(AuthGuard)
  @SessionOnly()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimited({ limit: 10, message: 'Too many password changes, please try again later.' })
  @ApiOperation({ summary: "Change this account's password" })
  @ApiNoContentResponse({ description: 'The password is changed.' })
  public async changePassword(@CurrentUser() caller: AuthContext, @V1Body(passwordChange) body: PasswordChange): Promise<void> {
    const user = await this.accounts.require(accountOf(caller));
    requireNewPassword(body.newPassword, 'newPassword');

    if (!(await this.accounts.verify(user.email, body.currentPassword))) {
      throw unauthenticated('current_password_wrong', "That is not this account's current password.");
    }

    await this.accounts.setPassword(user.id, body.newPassword);
    // A recovery link somebody asked for and then remembered their password
    // instead must not outlive the password it would have replaced.
    await this.resets.retire(user.id);
    // Neither must a browser somebody else is holding. Changing a password is
    // what people do when they think it has been seen, and a change that left
    // every other session signed in would be the one thing they were sure it
    // was not. This browser keeps its own session, because being signed out by
    // the act of securing the account is how people learn not to bother.
    await this.accounts.endOtherSessions(user.id, caller.sessionId);
    // And every API token, for the same reason: a session that was seen could
    // have made one, and a token outlives every session. A program signs in
    // again, which is one tap in the Garmin widget.
    await this.apiTokens.revokeAllOf(user.id);
  }

  /**
   * The login address is also where the password is reset, so moving it is
   * taking the account: the current password is asked for again, as above, and
   * where this install confirms addresses the new one only counts once the code
   * mailed to it comes back. The answer says which happened - `email` already
   * the new address, or `pendingEmail` naming it.
   */
  @Put('me/email')
  @UseGuards(AuthGuard)
  @SessionOnly()
  @HttpCode(HttpStatus.OK)
  @RateLimited({ limit: 10, message: 'Too many address changes, please try again later.' })
  @ApiOperation({ summary: "Change this account's login address" })
  @V1Answer(meShape)
  public async changeEmail(@CurrentUser() caller: AuthContext, @V1Body(emailChange) body: EmailChange): Promise<Me> {
    return this.accounts.serialiseMe(await this.emailChanges.request(accountOf(caller), caller.sessionId, body));
  }

  @Delete('me/email-change')
  @UseGuards(AuthGuard)
  @SessionOnly()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Drop an address change that waits for its confirmation' })
  @ApiNoContentResponse({ description: 'The login address stays as it is; the code mailed for the change confirms nothing any more.' })
  public discardEmailChange(@CurrentUser() caller: AuthContext): Promise<void> {
    return this.emailChanges.discard(accountOf(caller));
  }
}
