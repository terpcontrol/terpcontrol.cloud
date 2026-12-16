import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const SESSION_ONLY = 'sessionOnly';

/** The mark `openapi.ts` turns into a session-only security requirement on the API page. */
export const SESSION_ONLY_EXTENSION = 'x-session-only';

/**
 * On a route or a controller behind `AuthGuard`: an API token is refused here
 * with 403 `session_required`. For what keeps the account itself - its
 * sessions, its tokens, its password, its login address, deleting it - so that
 * a token that leaks out of a script cannot lock its owner out or mint itself
 * company. Nothing else: a stolen session does all the rest just the same, so
 * refusing it to a token alone would protect nothing (ADR 0008). A refusal rather than 401, because the token is valid and a client
 * that renews on 401 would only be sent round in a circle.
 */
export const SessionOnly = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(SESSION_ONLY, true), ApiExtension(SESSION_ONLY_EXTENSION, true));
