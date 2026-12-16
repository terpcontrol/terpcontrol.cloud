import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import type { ApiTokenAuthorization } from '@fg2/shared-types/v1';
import { apiTokenFlowClient } from '@fg2/shared-types/v1-schemas';
import { RateLimited, RateLimitGuard } from '@common/rate-limit.guard';
import { badRequest } from '@common/v1/problem';
import { PUBLIC_OPERATION } from '../../../openapi';
import { ApiTokensService, OAuthError, TokenRequest } from './api-tokens.service';

const optional = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);

/**
 * The sign-in flow by which a client gets an API token without anybody copying
 * one: OAuth 2.0's authorization code grant (RFC 6749, with PKCE from RFC 7636),
 * as the API page and the Garmin widget speak it.
 *
 * Beside `/v1` rather than in it, because its two routes answer in the shapes
 * the RFC gives them - a redirect, and `{ access_token }` or `{ error }` -
 * which is what the clients' own OAuth code reads. What a person sees and
 * answers in between is the app's consent screen and
 * `POST /v1/api-tokens/authorizations`.
 */
@ApiTags('api-tokens')
@Controller('oauth')
@UseGuards(RateLimitGuard)
export class OAuthController {
  constructor(private readonly tokens: ApiTokensService) {}

  /**
   * Checks the request and sends the browser to the app's consent screen with
   * it. A request that cannot be answered is refused here, and never sent on
   * to the address it names: that address is unchecked until this has checked
   * it.
   */
  @Get('authorize')
  @HttpCode(HttpStatus.FOUND)
  @ApiOperation({ summary: "Start a client's sign-in: on to the app's consent screen", ...PUBLIC_OPERATION })
  @ApiResponse({
    status: HttpStatus.FOUND,
    description: "On to the app's consent screen, which sends the browser back to `redirect_uri` with `code` or `error`.",
  })
  public authorize(@Query() query: Record<string, unknown>, @Res() reply: FastifyReply): void {
    if (query.response_type !== 'code') throw badRequest('unsupported_response_type', 'Only response_type=code is offered.');
    const clientId = apiTokenFlowClient.safeParse(query.client_id);
    if (!clientId.success) throw badRequest('unknown_client', 'There is no such client.');

    const method = optional(query.code_challenge_method);
    const request: Omit<ApiTokenAuthorization, 'allow'> = {
      clientId: clientId.data,
      redirectUri: optional(query.redirect_uri) ?? this.tokens.redirectUriOf(clientId.data),
      state: optional(query.state),
      codeChallenge: optional(query.code_challenge),
      // As sent: `check()` refuses a method it does not know rather than this reading it as none, which would store plain.
      codeChallengeMethod: method as ApiTokenAuthorization['codeChallengeMethod'],
    };

    // The API page opens this in a popup and waits for it to come back with a
    // code, through `window.opener`. Chromium applies an opener policy on a
    // redirect too, and helmet's `same-origin` here would cut the popup off
    // from the page before it ever reached the consent screen.
    void reply.header('Cross-Origin-Opener-Policy', 'unsafe-none').redirect(this.tokens.consentUrl(request), HttpStatus.FOUND);
  }

  @Post('token')
  @RateLimited({ limit: 20, message: 'Too many token requests, please try again later.' })
  @ApiOperation({
    summary: 'Trade the code from the sign-in flow for an API token (form-encoded, RFC 6749)',
    ...PUBLIC_OPERATION,
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The API token, to send as `Authorization: Bearer`.',
    schema: {
      type: 'object',
      required: ['access_token', 'token_type'],
      properties: { access_token: { type: 'string' }, token_type: { type: 'string', enum: ['Bearer'] } },
    },
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Refused in the shape of RFC 6749: `invalid_grant` for a code that is unknown, spent, expired or not this client’s.',
    schema: {
      type: 'object',
      required: ['error'],
      properties: { error: { type: 'string' }, error_description: { type: 'string' } },
    },
  })
  @Header('Cache-Control', 'no-store')
  public async token(@Body() body: TokenRequest | undefined, @Res() reply: FastifyReply): Promise<void> {
    try {
      const token = await this.tokens.exchange(body ?? {});
      void reply.status(HttpStatus.OK).header('Cache-Control', 'no-store').send({ access_token: token, token_type: 'Bearer' });
    } catch (error) {
      if (!(error instanceof OAuthError)) throw error;
      void reply
        .status(error.error === 'invalid_client' ? HttpStatus.UNAUTHORIZED : HttpStatus.BAD_REQUEST)
        .header('Cache-Control', 'no-store')
        .send({ error: error.error, error_description: error.description });
    }
  }
}
