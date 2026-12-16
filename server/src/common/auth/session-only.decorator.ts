import { SetMetadata } from '@nestjs/common';

export const SESSION_ONLY = 'sessionOnly';

/**
 * On a route or a controller behind `AuthGuard`: an API token is refused here
 * with 403 `session_required`. For what keeps the account itself - its
 * sessions, its tokens, its password, its login address, deleting it - so that
 * a token that leaks out of a script cannot lock its owner out or mint itself
 * company. A refusal rather than 401, because the token is valid and a client
 * that renews on 401 would only be sent round in a circle.
 */
export const SessionOnly = (): MethodDecorator & ClassDecorator => SetMetadata(SESSION_ONLY, true);
