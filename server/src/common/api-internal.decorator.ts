import { ApiExtension } from '@nestjs/swagger';

/** The mark `openapi.ts` leaves a route off the API page by. */
export const API_INTERNAL_EXTENSION = 'x-internal';

/**
 * On a route or a controller an API token can call but that is not there for
 * somebody's own program - admin, for one. The API page lists what a token is
 * for; routes a token cannot call at all (signing in, the device protocol,
 * `@SessionOnly()`, public pages) drop out by their security and need no mark.
 */
export const ApiInternal = (): MethodDecorator & ClassDecorator => ApiExtension(API_INTERNAL_EXTENSION, true);
