import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { API_TOKEN_PREFIX, TokenService } from '@common/auth/token.service';
import { ApiTokensService, MCP_SCOPES } from '../api-tokens/api-tokens.service';
import { McpService } from './mcp.service';

/** What a call may take at most. The slowest tool is a picture or years of readings, and those take seconds. */
const LONGEST_MS = 60 * 1000;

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

    // Several calls in one body are of a protocol long gone. The SDK would still take a hundred at once, and wait for
    // ever for the answer to one that the same body cancels.
    if (Array.isArray(request.body)) {
      void reply.status(400).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one message per request.' } });
      return;
    }

    // No answer outlives its caller: the SDK lets go of a request's server when its signal says so. What a tool has begun
    // it finishes all the same - cut off between pausing a plan and changing a target, it would leave half of both.
    const hungUp = new AbortController();
    reply.raw.once('close', () => hungUp.abort());
    const signal = AbortSignal.any([hungUp.signal, AbortSignal.timeout(LONGEST_MS)]);

    const work = this.mcp.serve(webRequestOf(request, this.apiTokens.issuer(), signal), request.body, { token, context }).then(async answer => ({
      status: answer.status,
      headers: [...answer.headers],
      body: answer.body ? Buffer.from(await answer.arrayBuffer()) : undefined,
    }));
    const answer = await Promise.race([work, over(signal)]);
    if (!answer) {
      work.catch(() => undefined);
      void reply.status(504).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: 'This took too long. A change may have been made all the same: look before you try again.' },
      });
      return;
    }

    void reply.status(answer.status);
    for (const [name, value] of answer.headers) void reply.header(name, value);
    void reply.send(answer.body);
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
const webRequestOf = (request: FastifyRequest, base: string, signal: AbortSignal): Request => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  return new Request(`${base}/mcp`, { method: request.method, headers, signal });
};

const over = (signal: AbortSignal): Promise<null> =>
  new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
