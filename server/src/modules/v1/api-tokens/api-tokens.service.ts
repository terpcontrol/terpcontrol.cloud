import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ApiToken, ApiTokenAuthorization, ApiTokenCreated } from '@fg2/shared-types/v1';
import { API_TOKEN_PREFIX, hashSecret } from '@common/auth/token.service';
import { CursorPage, findPage, mapPage } from '@common/v1/pages';
import { badRequest, notFound, serviceUnavailable } from '@common/v1/problem';
import { PageQuery } from '@common/v1/validation';
import { MODEL_V1 } from '@database/models';
import { StoredApiToken, StoredApiTokenCode } from '@database/schemas/v1/api-tokens.schema';
import { appConfig } from '@config/configuration';

type Client = ApiToken['client'];
type FlowClient = ApiTokenAuthorization['clientId'];

/**
 * The clients the sign-in flow hands a token to, and the one address each may
 * have the code sent to. The address is fixed and checked exactly: a flow that
 * sent its code wherever a link asked would hand a token to whoever wrote the
 * link, behind a consent screen that names a client the person trusts.
 *
 * - `swagger` is the API page of this server, at its page under this API's
 *   public address. It trades the code itself and proves with PKCE that it is
 *   the page that asked.
 * - `garmin` is the watch widget. `Authentication.makeOAuthRequest` opens the
 *   flow in the Connect IQ app on the phone, and that app catches the
 *   redirect to `connectiq://oauth` and hands the query to the widget - the one
 *   address Garmin documents for it. The widget's exchange is not held to the
 *   address: Connect IQ has been seen rewriting `redirect_uri` in the next web
 *   request a widget makes (to `gcm://oauth`), and a code bound to the client
 *   whose address is fixed gains nothing from naming it twice.
 */
const FLOW_CLIENTS: Record<FlowClient, { name: string; uri: (apiBase: () => string) => string; pkce: boolean; exactExchange: boolean }> = {
  swagger: { name: 'Swagger', uri: apiBase => `${apiBase()}/api-docs/oauth2-redirect.html`, pkce: true, exactExchange: true },
  garmin: { name: 'Garmin', uri: () => 'connectiq://oauth', pkce: false, exactExchange: false },
};

/** Long enough to get from the consent screen to the client's exchange, and short enough that a lost code is dead. */
const CODE_SECONDS = 5 * 60;

/** 240 random bits after the prefix, which base64url writes as 40 characters. */
const newSecret = (): string => `${API_TOKEN_PREFIX}${randomBytes(30).toString('base64url')}`;

/** Enough of the secret to tell two tokens apart, and nowhere near enough to guess the rest. */
const hintOf = (secret: string): string => secret.slice(0, API_TOKEN_PREFIX.length + 4);

const serialise = (row: StoredApiToken): ApiToken => ({
  id: row.id,
  name: row.name,
  hint: row.hint,
  client: row.client,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
});

/** A refusal of `POST /oauth/token`, in the shape RFC 6749 gives it rather than a problem document. */
export class OAuthError extends Error {
  constructor(
    public readonly error: 'invalid_request' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_client',
    public readonly description: string,
  ) {
    super(description);
  }
}

/** What `POST /oauth/token` is sent, form-encoded or as JSON. */
export interface TokenRequest {
  grant_type?: unknown;
  code?: unknown;
  redirect_uri?: unknown;
  client_id?: unknown;
  code_verifier?: unknown;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

const sameText = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * API tokens: made on the account screen or by the sign-in flow, listed,
 * renamed and revoked there. Which requests a token opens is `TokenService`'s
 * to decide; this is the rows.
 */
@Injectable()
export class ApiTokensService {
  constructor(
    @InjectModel(MODEL_V1.apiToken) private readonly tokens: Model<StoredApiToken>,
    @InjectModel(MODEL_V1.apiTokenCode) private readonly codes: Model<StoredApiTokenCode>,
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
  ) {}

  public async list(userId: string, query: PageQuery): Promise<CursorPage<ApiToken>> {
    return mapPage(await findPage(this.tokens, [{ userId }], query), serialise);
  }

  public async create(userId: string, name: string, client: Client = 'manual'): Promise<ApiTokenCreated> {
    const secret = newSecret();
    const row = await this.tokens.create({
      id: randomUUID(),
      userId,
      name,
      hint: hintOf(secret),
      client,
      secretHash: hashSecret(secret),
      createdAt: new Date(),
      lastUsedAt: null,
    });
    return { ...serialise(row.toObject()), token: secret };
  }

  public async rename(userId: string, id: string, name: string): Promise<ApiToken> {
    const row = await this.tokens.findOneAndUpdate({ id, userId }, { $set: { name } }, { returnDocument: 'after' }).lean<StoredApiToken>();
    if (!row) throw notFound('api_token_not_found', 'You have no API token with that id.');
    return serialise(row);
  }

  public async revoke(userId: string, id: string): Promise<void> {
    const gone = await this.tokens.deleteOne({ id, userId });
    if (gone.deletedCount === 0) throw notFound('api_token_not_found', 'You have no API token with that id.');
  }

  /** Every token and unspent code of a deleted account. */
  public async revokeAllOf(userId: string): Promise<void> {
    await this.tokens.deleteMany({ userId });
    await this.codes.deleteMany({ userId });
  }

  // ---------------------------------------------------------------------------
  // The sign-in flow
  // ---------------------------------------------------------------------------

  /**
   * The one address a client's code may be sent to. The API page's is under
   * this API's public address: without `API_URL_EXTERNAL` there is no such
   * address to check against, and its flow is closed rather than open to any.
   */
  public redirectUriOf(clientId: FlowClient): string {
    return FLOW_CLIENTS[clientId].uri(() => {
      const base = (this.app.apiUrlExternal ?? '').trim().replace(/\/+$/, '');
      if (!base) throw serviceUnavailable('sign_in_flow_unavailable', 'This install has no API_URL_EXTERNAL, which the sign-in flow needs.');
      return base;
    });
  }

  /**
   * Where `GET /oauth/authorize` sends the browser: the app's consent screen,
   * with the request as it came. Checked first, so that the screen is never
   * shown for a request that could not be answered.
   */
  public consentUrl(request: Omit<ApiTokenAuthorization, 'allow'>): string {
    this.check(request);
    if (!this.app.appUrlExternal) {
      throw serviceUnavailable('sign_in_flow_unavailable', 'This install has no APP_URL_EXTERNAL, which the sign-in flow needs.');
    }

    const query = new URLSearchParams({ client_id: request.clientId, redirect_uri: request.redirectUri });
    if (request.state !== undefined) query.set('state', request.state);
    if (request.codeChallenge !== undefined) query.set('code_challenge', request.codeChallenge);
    if (request.codeChallengeMethod !== undefined) query.set('code_challenge_method', request.codeChallengeMethod);
    return `${this.app.appUrlExternal}/connect?${query.toString()}`;
  }

  /**
   * The person's answer on the consent screen, and where the browser goes with
   * it: the client's address with a code to trade, or with `access_denied`.
   */
  public async authorize(userId: string, request: ApiTokenAuthorization): Promise<string> {
    this.check(request);

    const answer = new URLSearchParams();
    if (request.allow) {
      const code = randomBytes(32).toString('base64url');
      await this.codes.create({
        codeHash: hashSecret(code),
        userId,
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge ?? null,
        codeChallengeMethod: request.codeChallenge ? (request.codeChallengeMethod ?? 'plain') : null,
        expiresAt: new Date(Date.now() + CODE_SECONDS * 1000),
      });
      answer.set('code', code);
    } else {
      answer.set('error', 'access_denied');
    }
    if (request.state !== undefined) answer.set('state', request.state);

    return `${request.redirectUri}?${answer.toString()}`;
  }

  /**
   * `POST /oauth/token`: a code from the flow, spent, for a token named after
   * the client. Spent before anything else is checked, so that a code somebody
   * tried with the wrong verifier is dead for its owner too rather than left
   * for a second guess.
   */
  public async exchange(body: TokenRequest): Promise<string> {
    if (body.grant_type !== 'authorization_code') {
      throw new OAuthError('unsupported_grant_type', 'Only authorization_code is offered.');
    }
    const code = text(body.code);
    const clientId = text(body.client_id);
    const redirectUri = text(body.redirect_uri);
    const exact = clientId !== null && Object.hasOwn(FLOW_CLIENTS, clientId) ? FLOW_CLIENTS[clientId as FlowClient].exactExchange : true;
    if (!code || !clientId || (exact && !redirectUri)) {
      throw new OAuthError('invalid_request', 'code, client_id and redirect_uri are required.');
    }

    const row = await this.codes.findOneAndDelete({ codeHash: hashSecret(code), expiresAt: { $gt: new Date() } }).lean<StoredApiTokenCode>();
    if (!row || row.clientId !== clientId || (exact && row.redirectUri !== redirectUri)) {
      throw new OAuthError('invalid_grant', 'The code is unknown, spent, expired or was issued to another client.');
    }

    if (row.codeChallenge) {
      const verifier = text(body.code_verifier);
      const proof = verifier && (row.codeChallengeMethod === 'S256' ? createHash('sha256').update(verifier).digest('base64url') : verifier);
      if (!proof || !sameText(proof, row.codeChallenge)) {
        throw new OAuthError('invalid_grant', 'The code_verifier does not match the code_challenge.');
      }
    }

    const client = row.clientId as FlowClient;
    const created = await this.create(row.userId, FLOW_CLIENTS[client].name, client);
    return created.token;
  }

  private check(request: Omit<ApiTokenAuthorization, 'allow'>): void {
    // Own keys only: `constructor` is in every object.
    if (!Object.hasOwn(FLOW_CLIENTS, request.clientId)) throw badRequest('unknown_client', 'There is no such client.');
    if (request.redirectUri !== this.redirectUriOf(request.clientId)) {
      throw badRequest('redirect_uri_mismatch', 'That client is answered at another address.');
    }
    if (FLOW_CLIENTS[request.clientId].pkce && (!request.codeChallenge || request.codeChallengeMethod !== 'S256')) {
      throw badRequest('pkce_required', 'This client has to send a code_challenge with code_challenge_method S256.');
    }
    // What the consent answer accepts (`apiTokenAuthorization`), said before anybody is asked rather than after Allow.
    if (request.codeChallenge !== undefined && (request.codeChallenge.length < 43 || request.codeChallenge.length > 128)) {
      throw badRequest('pkce_required', 'A code_challenge is 43 to 128 characters long.');
    }
    if (request.codeChallengeMethod !== undefined && request.codeChallengeMethod !== 'S256' && request.codeChallengeMethod !== 'plain') {
      throw badRequest('pkce_required', 'code_challenge_method is S256 or plain.');
    }
    if (request.state !== undefined && request.state.length > 500) {
      throw badRequest('invalid_request', 'state is at most 500 characters long.');
    }
  }
}
