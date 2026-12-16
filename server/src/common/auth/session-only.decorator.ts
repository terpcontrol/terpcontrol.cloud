import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import { forbidden } from '@common/v1/problem';
import type { AuthContext } from './token.service';

export const SESSION_ONLY = 'sessionOnly';

/** The mark `openapi.ts` turns into a session-only security requirement on the API page. */
export const SESSION_ONLY_EXTENSION = 'x-session-only';

/**
 * On a route or a controller behind `AuthGuard`: an API token is refused here
 * with 403 `session_required`. For what keeps the account itself - its
 * sessions, its tokens, its password, its login address, deleting it - so that
 * a token that leaks out of a script cannot lock its owner out or mint itself
 * company. A refusal rather than 401, because the token is valid and a client
 * that renews on 401 would only be sent round in a circle.
 */
export const SessionOnly = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(SESSION_ONLY, true), ApiExtension(SESSION_ONLY_EXTENSION, true));

/**
 * The same refusal for one part of a request a token may otherwise make: a
 * grow made public, an alarm rule with its own address. What hands somebody
 * outside the account a way in or a copy of its alerts outlives the token
 * that set it up (ADR 0008).
 */
type Asker = Partial<Pick<AuthContext, 'apiTokenId'>> & { viaApiToken?: boolean };

/** Whether the caller is a program with an API token, read from either the auth or the access context. */
export const isApiToken = (caller: Asker): boolean => Boolean(caller.apiTokenId || caller.viaApiToken);

export const refuseApiToken = (caller: Asker, asks: boolean, what: string): void => {
  if (asks && isApiToken(caller)) throw forbidden('session_required', `${what} needs a signed-in session; an API token cannot do it.`);
};
