import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { API_TOKEN_PREFIX, TokenService } from '@common/auth/token.service';
import { ApiTokensService, MCP_SCOPES } from '../api-tokens/api-tokens.service';
import { McpService } from './mcp.service';

const BEARER = /^Bearer\s+(\S+)$/i;

/**
 * `/mcp`: the one address a person gives their AI assistant (Model Context
 * Protocol, over HTTP). Beside `/v1` because it speaks another protocol, and
 * off the API page because no program calls it by hand.
 *
 * Only the Authorization header lets anybody in, never the session cookie. That
 * is also why any `Origin` may call: what the protocol's check of it guards
 * against is a page using a credential the browser adds by itself, and here
 * there is none.
 */
@ApiExcludeController()
@Controller('mcp')
export class McpController {
  constructor(
    private readonly mcp: McpService,
    private readonly tokens: TokenService,
    private readonly apiTokens: ApiTokensService,
  ) {}

  @All()
  public async handle(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    void reply.header('Cache-Control', 'no-store');
    const token = BEARER.exec(request.headers.authorization ?? '')?.[1];
    const context = token?.startsWith(API_TOKEN_PREFIX) ? await this.tokens.resolveApiToken(token) : null;
    if (!token || !context) return this.challenge(reply, token !== undefined);

    const answer = await this.mcp.serve(webRequestOf(request, this.apiTokens.issuer()), request.body, { token, context });
    void reply.status(answer.status);
    answer.headers.forEach((value, name) => void reply.header(name, value));
    void reply.send(answer.body ? Buffer.from(await answer.arrayBuffer()) : undefined);
  }

  /** The 401 an assistant starts signing in from: where the description of that is (RFC 9728). */
  private challenge(reply: FastifyReply, refused: boolean): void {
    const parts = [
      ...(refused ? ['error="invalid_token"'] : []),
      `resource_metadata="${this.apiTokens.issuer()}/.well-known/oauth-protected-resource/mcp"`,
      `scope="${MCP_SCOPES.join(' ')}"`,
    ];
    void reply
      .status(401)
      .header('WWW-Authenticate', `Bearer ${parts.join(', ')}`)
      .send({ error: 'invalid_token', error_description: refused ? 'The token is unknown or was revoked.' : 'Sign in first.' });
  }
}

/** The request as the SDK reads it. The body goes beside it, parsed already. */
const webRequestOf = (request: FastifyRequest, base: string): Request => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  return new Request(`${base}/mcp`, { method: request.method, headers });
};
