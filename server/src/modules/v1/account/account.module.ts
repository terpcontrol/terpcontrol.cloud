import { Module } from '@nestjs/common';
import { ModelsModule } from '@database/models.module';
import { MailModule } from '@modules/mail/mail.module';
import { ApiTokensModule } from '@modules/v1/api-tokens/api-tokens.module';
import { AccountController } from './account.controller';
import { AccountMailService } from './account-mail.service';
import { AccountsService } from './accounts.service';
import { EmailChangeService } from './email-change.service';
import { PasswordResetService } from './password-reset.service';

/**
 * The account: `users`, the recovery links that lead back into it and the
 * codes that confirm a new login address.
 *
 * Both services are exported, because signing in reads the same rows and an
 * administrator writes them - so the sessions and admin modules build on this
 * one rather than each reaching into the collection themselves.
 */
@Module({
  imports: [ModelsModule, MailModule, ApiTokensModule],
  controllers: [AccountController],
  providers: [AccountsService, PasswordResetService, EmailChangeService, AccountMailService],
  exports: [AccountsService, PasswordResetService, AccountMailService],
})
export class AccountModule {}
