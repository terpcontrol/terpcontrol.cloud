import { Schema } from 'mongoose';
import type { ApiToken } from '@fg2/shared-types/v1';

/**
 * A token a person handed to a program. The secret is not stored, only its
 * SHA-256: it is 240 random bits, so a fast hash loses nothing a slow one would
 * protect, and a request can be matched by an index lookup.
 */
export interface StoredApiToken extends Omit<ApiToken, 'access' | 'createdAt' | 'lastUsedAt'> {
  /** Absent on a token from before assistants had a choice, which means `write`. */
  access?: ApiToken['access'];
  userId: string;
  secretHash: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export const apiTokensSchema = new Schema<StoredApiToken>(
  {
    id: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    name: { type: String, required: true },
    hint: { type: String, required: true },
    client: { type: String, required: true },
    access: { type: String },
    // Matched on, never read back (data.md: a comparable secret's hash is `select: false`).
    secretHash: { type: String, required: true, unique: true, select: false },
    createdAt: { type: Date, required: true, default: () => new Date() },
    lastUsedAt: { type: Date, default: null },
  },
  { collection: 'api_tokens', versionKey: false },
);

// The account screen lists them newest first and pages by `createdAt`, as it does sessions.
apiTokensSchema.index({ userId: 1, createdAt: -1 });

/**
 * A code the sign-in flow handed a client, waiting to be traded for a token at
 * `POST /oauth/token`. Spent once, and gone after five minutes either way.
 */
export interface StoredApiTokenCode {
  codeHash: string;
  userId: string;
  clientId: string;
  /** What the person allowed, for the token the code becomes. */
  access?: ApiToken['access'];
  redirectUri: string;
  codeChallenge: string | null;
  codeChallengeMethod: 'S256' | 'plain' | null;
  expiresAt: Date;
}

export const apiTokenCodesSchema = new Schema<StoredApiTokenCode>(
  {
    codeHash: { type: String, required: true, unique: true, select: false },
    userId: { type: String, required: true },
    clientId: { type: String, required: true },
    access: { type: String },
    redirectUri: { type: String, required: true },
    codeChallenge: { type: String, default: null },
    codeChallengeMethod: { type: String, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'api_token_codes', versionKey: false },
);

apiTokenCodesSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
apiTokenCodesSchema.index({ userId: 1 });
