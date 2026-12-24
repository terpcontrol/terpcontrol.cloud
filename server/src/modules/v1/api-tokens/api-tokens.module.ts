import { Module } from '@nestjs/common';
import { ModelsModule } from '@database/models.module';
import { ApiTokensController } from './api-tokens.controller';
import { ApiTokensService } from './api-tokens.service';
import { OAuthController } from './oauth.controller';
import { WellKnownController } from './well-known.controller';

/** API tokens, and the sign-in flow that hands one to a client. Which requests a token opens is `TokenService`'s. */
@Module({
  imports: [ModelsModule],
  controllers: [ApiTokensController, OAuthController, WellKnownController],
  providers: [ApiTokensService],
  exports: [ApiTokensService],
})
export class ApiTokensModule {}
