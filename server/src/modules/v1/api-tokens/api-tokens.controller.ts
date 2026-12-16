import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  ApiToken,
  ApiTokenAuthorization,
  ApiTokenAuthorizationResult,
  ApiTokenCreate,
  ApiTokenCreated,
  ApiTokenPage,
  ApiTokenUpdate,
} from '@fg2/shared-types/v1';
import {
  apiToken,
  apiTokenAuthorization,
  apiTokenAuthorizationResult,
  apiTokenCreate,
  apiTokenCreated,
  apiTokenPage,
  apiTokenUpdate,
} from '@fg2/shared-types/v1-schemas';
import { AuthGuard } from '@common/auth/auth.guard';
import { RateLimitGuard, RateLimited } from '@common/rate-limit.guard';
import { CurrentUser } from '@common/auth/current-user.decorator';
import { SessionOnly } from '@common/auth/session-only.decorator';
import { AuthContext } from '@common/auth/token.service';
import { PageQuery, V1Query, pageQuery } from '@common/v1/validation';
import { V1Body } from '@common/zod-validation.pipe';
import { V1Answer } from '../answer-shape';
import { accountOf } from '../caller';
import { ApiTokensService } from './api-tokens.service';

/**
 * The account's API tokens. Every route needs a session: a token that could
 * list, make or revoke tokens would let a leaked one keep itself alive.
 */
@ApiTags('api-tokens')
@Controller('v1/api-tokens')
@UseGuards(AuthGuard, RateLimitGuard)
@SessionOnly()
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Get()
  @ApiOperation({ summary: "This account's API tokens, newest first" })
  @V1Answer(apiTokenPage)
  public list(@CurrentUser() caller: AuthContext, @V1Query(pageQuery) query: PageQuery): Promise<ApiTokenPage> {
    return this.tokens.list(accountOf(caller), query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RateLimited({ limit: 20, message: 'Too many API tokens made at once, please try again later.' })
  @ApiOperation({ summary: 'Make an API token; the answer carries its secret, which is not shown again' })
  @V1Answer(apiTokenCreated, { status: HttpStatus.CREATED })
  public create(@CurrentUser() caller: AuthContext, @V1Body(apiTokenCreate) body: ApiTokenCreate): Promise<ApiTokenCreated> {
    return this.tokens.create(accountOf(caller), body.name);
  }

  /**
   * The consent screen's answer to a client's sign-in request. Before the routes
   * by id, so that the router does not read `authorizations` as one.
   */
  @Post('authorizations')
  @HttpCode(HttpStatus.OK)
  @RateLimited({ limit: 20, message: 'Too many sign-in answers at once, please try again later.' })
  @ApiOperation({ summary: "Answer a client's sign-in request: where the browser goes next, with a code or the refusal" })
  @V1Answer(apiTokenAuthorizationResult)
  public async authorize(
    @CurrentUser() caller: AuthContext,
    @V1Body(apiTokenAuthorization) body: ApiTokenAuthorization,
  ): Promise<ApiTokenAuthorizationResult> {
    return { redirectTo: await this.tokens.authorize(accountOf(caller), body) };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename an API token' })
  @V1Answer(apiToken)
  public rename(@CurrentUser() caller: AuthContext, @Param('id') id: string, @V1Body(apiTokenUpdate) body: ApiTokenUpdate): Promise<ApiToken> {
    return this.tokens.rename(accountOf(caller), id, body.name);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an API token; it stops working with the next request' })
  @ApiNoContentResponse({ description: 'The token is gone.' })
  public revoke(@CurrentUser() caller: AuthContext, @Param('id') id: string): Promise<void> {
    return this.tokens.revoke(accountOf(caller), id);
  }
}
