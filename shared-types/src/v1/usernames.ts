/**
 * What a new or changed username may be: letters, digits, `.`, `_` and `-`, with
 * at least one letter or digit, so that it can stand in an address (`/@name`) as
 * it is. The server refuses anything else and the forms say so before they send
 * it; both ask here. A name from before the rule stays as it is.
 *
 * It carries no schema, so a client imports it without pulling zod in.
 */

export const USERNAME_MAX_LENGTH = 30;

export const usernameFits = (name: string): boolean => name.length <= USERNAME_MAX_LENGTH && /^[a-z0-9._-]*[a-z0-9][a-z0-9._-]*$/i.test(name);
