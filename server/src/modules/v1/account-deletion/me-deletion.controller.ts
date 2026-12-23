import { Controller, Delete, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccountDeletion } from '@fg2/shared-types/v1';
import { accountDeletion } from '@fg2/shared-types/v1-schemas';
import { SessionOnly } from '@common/auth/session-only.decorator';
import { AuthGuard } from '@common/auth/auth.guard';
import { CurrentUser } from '@common/auth/current-user.decorator';
import { AuthContext } from '@common/auth/token.service';
import { RateLimited, RateLimitGuard } from '@common/rate-limit.guard';
import { unauthenticated } from '@common/v1/problem';
import { V1Body } from '@common/zod-validation.pipe';
import { AccountsService } from '../account/accounts.service';
import { accountOf } from '../caller';
import { AccountDeletionService } from './account-deletion.service';

/**
 * Leaving: the account and everything it is.
 *
 * It sits here rather than beside the other account routes so that the account
 * module does not have to import the cascade - the cascade needs the sessions,
 * and the sessions are built on the account.
 */
@ApiTags('account')
@Controller('v1')
@UseGuards(RateLimitGuard, AuthGuard)
@SessionOnly()
export class MeDeletionController {
  constructor(
    private readonly deletion: AccountDeletionService,
    private readonly accounts: AccountsService,
  ) {}

  /**
   * The answer comes when the deletion is done rather than when it is started,
   * so what a client reads next is a server that has already forgotten the
   * account. An account with years of pictures makes this a long request.
   *
   * The current password is asked for, as it is for a new one: a browser left
   * open must not be enough to take everything away for good.
   */
  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimited({ limit: 10, message: 'Too many attempts to delete the account, please try again later.' })
  @ApiOperation({ summary: 'Delete this account and everything it owns' })
  @ApiNoContentResponse({ description: 'The account is gone, and the devices it had claimed are claimable again.' })
  public async remove(@CurrentUser() caller: AuthContext, @V1Body(accountDeletion) body: AccountDeletion): Promise<void> {
    const user = await this.accounts.require(accountOf(caller));
    if (!(await this.accounts.verify(user.email, body.currentPassword))) {
      throw unauthenticated('current_password_wrong', "That is not this account's current password.");
    }

    await this.deletion.deleteAccount(user.id);
  }
}
