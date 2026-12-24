import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { FastifyRequest } from 'fastify';
// A default import, not a named one: the package is CommonJS and exports its
// functions in a way a static ES module reader cannot see through, so a named
// import breaks wherever this file is loaded as an ES module.
import jwt from 'jsonwebtoken';
import { Model } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthToken } from '@fg2/shared-types/v1';
import { DataStoredInToken } from '@common/auth/auth.interface';
import { forbidden } from '@common/v1/problem';
import { sameSecret } from '@common/same-secret';
import { routePath } from '@common/route-path';
import { MODEL_V1 } from '@database/models';
import { StoredApiToken } from '@database/schemas/v1/api-tokens.schema';
import { StoredSession } from '@database/schemas/v1/sessions.schema';
import { SHOWN_AS_DEMO, StoredUser } from '@database/schemas/v1/users.schema';
import { authConfig } from '../../config/configuration';

type TokenType = DataStoredInToken['token_type'];

export interface AuthContext {
  userId: string;
  isAdmin: boolean;
  isDemo: boolean;
  /** Whose things a demo session is shown: the demo account's id, or null where the install has none - and for every other session. */
  demoOwnerId: string | null;
  /**
   * Which session this request came in on, so that the two things an account
   * does to its own sessions - ending all the others, and changing the password
   * - can spare the browser doing them. The install's automation token names
   * none, because it is a script rather than somebody signed in.
   */
  sessionId: string | null;
  /** The API token this request came in with, instead of a session; absent or null for everything else. */
  apiTokenId?: string | null;
}

/** An API token's caller, and what kind of token it is. */
export interface ApiTokenContext extends AuthContext {
  /** An AI assistant's: it opens the MCP endpoint, and the routes only through that. */
  forMcp: boolean;
  readOnly: boolean;
}

/**
 * The header by which the MCP endpoint's own calls to the routes are told from
 * anybody else's, and what it says: a secret of this process that never leaves
 * it. Without it an assistant's token opens no route.
 */
export const INTERNAL_CALL_HEADER = 'x-terpcontrol-internal-call';
export const INTERNAL_CALL_SECRET = randomUUID();

const isInternalCall = (request: FastifyRequest): boolean => {
  const said = request.headers[INTERNAL_CALL_HEADER];
  return typeof said === 'string' && sameSecret(said, INTERNAL_CALL_SECRET);
};

/**
 * How an API token starts: a secret a person pastes somewhere is easier to
 * recognise, and a scanner can find one that was committed by mistake. A
 * signed session token never starts like this, so the prefix also tells the
 * two apart without trying to verify a signature.
 */
export const API_TOKEN_PREFIX = 'tc_';

/** What `api_tokens` and `api_token_codes` keep instead of a secret. */
export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');

/** `lastUsedAt` is written at most this often, so that a busy script does not write on every read. */
const LAST_USED_EVERY_MS = 60 * 1000;

/**
 * Requests carrying an authenticated caller.
 *
 * `authTokenType` is which credential proved it, which is thrown away almost
 * everywhere and matters in one place: a route that accepts the URL-embeddable
 * image token may still have something behind it that no <img> should ever be
 * handed. Whoever reads it is saying "not with that key", not "not you".
 */
export interface AuthenticatedRequest extends FastifyRequest {
  auth?: AuthContext;
  authTokenType?: TokenType | 'api';
}

// A picture is fetched by <img>, which cannot set headers, so those URLs may
// carry the token in the query string. Nothing else accepts one there, and these
// are also the only reads the image token opens at all, wherever it is carried.
// A download token opens the bytes of one of them.
export const isMediaRead = (request: FastifyRequest): boolean => request.method === 'GET' && routePath(request.url).startsWith('/v1/media/');

const cookieToken = (request: FastifyRequest): string | undefined =>
  (request as FastifyRequest & { cookies?: Record<string, string> }).cookies?.['Authorization'];

const bearerToken = (request: FastifyRequest): string | undefined => request.headers.authorization?.split('Bearer ')[1];

/** The session token in the cookie or the Authorization header, which is all the admin routes accept. */
export const sessionCredential = (request: FastifyRequest): string | undefined => cookieToken(request) || bearerToken(request);

// A full user session is at least as privileged as the URL-embeddable image token.
const matchesTokenType = (actual: TokenType, expected: TokenType): boolean => actual === expected || (expected === 'image' && actual === 'user');

/** Long enough to start a download with; one that has begun outlives it. */
const DOWNLOAD_TOKEN_SECONDS = 5 * 60;

/** Whether a download token is at the one address it opens: the bytes of the file it names. */
const opensThisFile = (token: DataStoredInToken, request: FastifyRequest): boolean =>
  token.token_type === 'download' && !!token.media_id && routePath(request.url) === `/v1/media/${token.media_id}/content`;

/** What the one lookup answers about the row behind a token. */
interface CallerRow {
  isAdmin?: boolean;
  isActive?: boolean;
  deletionStartedAt?: Date | null;
}

@Injectable()
export class TokenService {
  constructor(
    @InjectModel(MODEL_V1.session) private readonly sessions: Model<StoredSession>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.apiToken) private readonly apiTokens: Model<StoredApiToken>,
    @Inject(authConfig.KEY) private readonly auth: ConfigType<typeof authConfig>,
  ) {}

  /**
   * Every token a request may carry. The browser attaches the Authorization
   * cookie even to <img> requests whose URL carries an image token, so all
   * candidates are considered rather than just the first.
   */
  public candidates(request: FastifyRequest): string[] {
    const found = [cookieToken(request), bearerToken(request)].filter((token): token is string => !!token);

    const queryToken = isMediaRead(request) ? (request.query as Record<string, unknown> | undefined)?.token : undefined;
    if (typeof queryToken === 'string') found.push(queryToken);

    return found;
  }

  /** The first candidate that verifies and is of the expected type. */
  public async verifyFirst(request: FastifyRequest, tokenType: TokenType = 'user'): Promise<DataStoredInToken | null> {
    for (const candidate of this.candidates(request)) {
      try {
        const verified = (await jwt.verify(candidate, this.auth.secretKey)) as unknown as DataStoredInToken;
        if (verified.user_id && (matchesTokenType(verified.token_type, tokenType) || (tokenType === 'image' && opensThisFile(verified, request)))) {
          return verified;
        }
      } catch {
        // Invalid or expired: try the next one.
      }
    }

    return null;
  }

  /**
   * A token that opens one file for a few minutes, for a browser to download it
   * by itself: a navigation sets no header, and a file of gigabytes cannot be
   * fetched by the page first. It ends with the session that asked for it.
   */
  public downloadToken(caller: AuthContext, mediaId: string): AuthToken {
    const claims: DataStoredInToken = {
      user_id: caller.userId,
      is_admin: false,
      is_demo: caller.isDemo,
      token_type: 'download',
      media_id: mediaId,
      secret: randomUUID(),
      session_id: caller.sessionId ?? '',
      ...(caller.apiTokenId ? { api_token_id: caller.apiTokenId } : {}),
    };

    return {
      token: jwt.sign(claims, this.auth.secretKey, { expiresIn: DOWNLOAD_TOKEN_SECONDS }),
      validUntil: new Date(Date.now() + DOWNLOAD_TOKEN_SECONDS * 1000).toISOString(),
    };
  }

  /** Only the cookie and the Authorization header, as the admin routes accept. */
  public async verifySessionToken(request: FastifyRequest): Promise<DataStoredInToken | null> {
    const token = sessionCredential(request);
    if (!token) return null;

    try {
      return (await jwt.verify(token, this.auth.secretKey)) as unknown as DataStoredInToken;
    } catch {
      return null;
    }
  }

  /** Puts the caller behind the first token of that type on the request, and answers whether there was one. */
  public async authenticate(request: AuthenticatedRequest, type: TokenType): Promise<boolean> {
    // An API token opens what a user token opens, the picture reads included,
    // so it counts for either - and only for those: the admin routes read the
    // session credential alone and never get here.
    if (type === 'user' || type === 'image') {
      for (const candidate of this.candidates(request)) {
        if (!candidate.startsWith(API_TOKEN_PREFIX)) continue;
        const caller = await this.resolveApiToken(candidate);
        if (!caller) continue;
        // An assistant was let in to use the tools, and a token it was tricked out of should be worth no more than them.
        if (caller.forMcp && !isInternalCall(request)) continue;
        if (caller.readOnly && request.method !== 'GET' && request.method !== 'HEAD') {
          throw forbidden('read_only_token', 'This assistant may look, but not change anything.');
        }
        request.auth = caller;
        request.authTokenType = 'api';
        return true;
      }
    }

    const token = await this.verifyFirst(request, type);
    const caller = token && (await this.resolve(token));
    if (!token || !caller) return false;

    request.auth = caller;
    request.authTokenType = token.token_type;
    return true;
  }

  /**
   * Who is calling, decided against the rows rather than against the token
   * alone - and `null` for a token that no longer answers to anybody.
   *
   * A signed token states what was true when it was handed out, and a user
   * token states it for five more minutes afterwards. That window is long
   * enough for a deleted account to rebuild what the cascade has just taken
   * apart, for a revoked session to go on being a session, and for an
   * administrator who was demoted or deactivated to stay one. So every
   * authenticated request resolves its caller here, in the one place all three
   * guards go through, and reads the two rows that decide it:
   *
   * - the **session**, which the cascade deletes first and which
   *   `DELETE /v1/sessions/{id}` deletes on its own, so revoking means revoked;
   * - the **account**, whose `isAdmin` is what privilege the request really
   *   has, and which answers for nobody once it is inactive or marked for
   *   deletion.
   *
   * One round trip reads both: the session is matched on its unique id and the
   * account joined to it on its own. A caller that is not there is refused in
   * the same words as a token that was never signed here, so nothing in the
   * answer says whether an account once existed.
   */
  public async resolve(token: DataStoredInToken): Promise<AuthContext | null> {
    // The install's own automation token belongs to a script rather than to a
    // person: it names neither a session nor an account, so there is no row
    // that could have stopped answering for it.
    if (!token.session_id && !token.user_id) {
      return { userId: '', isAdmin: !!token.is_admin, isDemo: false, demoOwnerId: null, sessionId: null };
    }
    // A download token a program asked for with its API token lives as long as that token.
    if (token.api_token_id) return this.resolveApiTokenRow({ id: token.api_token_id, userId: token.user_id }, false);
    if (!token.session_id || !token.user_id) return null;

    const [caller] = await this.sessions.aggregate<CallerRow>([
      { $match: { id: token.session_id, userId: token.user_id } },
      { $limit: 1 },
      { $lookup: { from: this.users.collection.name, localField: 'userId', foreignField: 'id', as: 'account' } },
      {
        $project: {
          _id: 0,
          isAdmin: { $arrayElemAt: ['$account.isAdmin', 0] },
          isActive: { $arrayElemAt: ['$account.isActive', 0] },
          deletionStartedAt: { $arrayElemAt: ['$account.deletionStartedAt', 0] },
        },
      },
    ]);
    if (!caller) return null;

    // A visitor of the demo is not an account: it has a session so that it can
    // be listed and ended, and no row of its own, and it is never privileged.
    // Whose things it is shown is asked anew each time, so that another account
    // made the demo, or none, is what the sessions already open are shown too.
    if (token.is_demo) {
      const demo = await this.users.findOne(SHOWN_AS_DEMO, { id: 1 }).lean();
      return { userId: token.user_id, isAdmin: false, isDemo: true, demoOwnerId: demo?.id ?? null, sessionId: token.session_id };
    }

    if (caller.isActive !== true || caller.deletionStartedAt != null) return null;

    return { userId: token.user_id, isAdmin: caller.isAdmin === true, isDemo: false, demoOwnerId: null, sessionId: token.session_id };
  }

  /** The caller behind an API token's secret, or `null` for one that is unknown, revoked or of an account that is gone. */
  public resolveApiToken(secret: string): Promise<ApiTokenContext | null> {
    return this.resolveApiTokenRow({ secretHash: hashSecret(secret) }, true);
  }

  /**
   * The same two rows a session is decided by - the token's and the account's -
   * read in one round trip, so that revoking a token, deactivating or deleting
   * the account acts on the next request. A token is never an administrator,
   * whoever made it: the admin routes take a session and nothing else.
   */
  private async resolveApiTokenRow(match: Record<string, string>, used: boolean): Promise<ApiTokenContext | null> {
    const [row] = await this.apiTokens.aggregate<CallerRow & Pick<StoredApiToken, 'id' | 'userId' | 'client' | 'access' | 'lastUsedAt'>>([
      { $match: match },
      { $limit: 1 },
      { $lookup: { from: this.users.collection.name, localField: 'userId', foreignField: 'id', as: 'account' } },
      {
        $project: {
          _id: 0,
          id: 1,
          userId: 1,
          client: 1,
          access: 1,
          lastUsedAt: 1,
          isActive: { $arrayElemAt: ['$account.isActive', 0] },
          deletionStartedAt: { $arrayElemAt: ['$account.deletionStartedAt', 0] },
        },
      },
    ]);
    if (!row || row.isActive !== true || row.deletionStartedAt != null) return null;

    const now = Date.now();
    if (used && (!row.lastUsedAt || now - row.lastUsedAt.getTime() >= LAST_USED_EVERY_MS)) {
      // Not awaited: a request does not wait for, or fail on, the note of when it came. The age is in the filter, so
      // a burst of requests around the minute writes once.
      const cutoff = new Date(now - LAST_USED_EVERY_MS);
      void this.apiTokens
        .updateOne({ id: row.id, $or: [{ lastUsedAt: null }, { lastUsedAt: { $lte: cutoff } }] }, { $set: { lastUsedAt: new Date(now) } })
        .catch(() => undefined);
    }

    return {
      userId: row.userId,
      isAdmin: false,
      isDemo: false,
      demoOwnerId: null,
      sessionId: null,
      apiTokenId: row.id,
      forMcp: row.client === 'mcp',
      readOnly: row.access === 'read',
    };
  }
}
