import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The AI assistants that may ask for a token, and how one becomes a client.
 *
 * An assistant registers itself (RFC 7591) and is told its `client_id`: there
 * is no list of them this install could ship, and a person cannot be asked to
 * look one up. Nothing is stored for that. The id is the registration itself -
 * the name and the addresses, signed with the install's secret (RFC 7591,
 * appendix A.5.2) - so an open registration route fills no collection, needs
 * no sweep, and a client that comes back after a year is still known.
 */
export interface RegisteredClient {
  /** What the assistant calls itself. Nobody has checked it. */
  name: string;
  redirectUris: string[];
}

const CLIENT_ID_PREFIX = 'mcp_';
const NAME_MAX = 60;
const URIS_MAX = 12;
const URI_MAX = 500;
/** What the consent answer takes for a client id (`apiTokenAuthorization`). */
const CLIENT_ID_MAX = 3000;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The editors that catch an address of their own. A list rather than any
 * scheme: the consent screen sends the browser to this address, and a
 * `javascript:` one would run in the app.
 */
const APP_SCHEMES = new Set(['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:', 'zed:', 'claude:', 'com.raycast:', 'raycast:']);

const urlOf = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const isLoopback = (url: URL): boolean => url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);

/** Whether an address may be registered: a web page over TLS, the person's own machine, or an editor the list names. */
export const isAcceptableRedirect = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > URI_MAX) return false;
  const url = urlOf(value);
  // `https://claude.ai@somewhere.example` reads as claude.ai to a person.
  if (!url || url.hash || value.includes('#') || url.username || url.password) return false;
  return url.protocol === 'https:' || isLoopback(url) || APP_SCHEMES.has(url.protocol);
};

/**
 * Whether a request's address is one the client registered. Exactly, but for
 * the port of a loopback address: a program on the person's machine listens on
 * whichever is free (RFC 8252, 7.3).
 */
export const isRegisteredRedirect = (client: RegisteredClient, asked: string): boolean => {
  if (client.redirectUris.includes(asked)) return true;
  const url = urlOf(asked);
  if (!url || !isLoopback(url) || !isAcceptableRedirect(asked)) return false;
  return client.redirectUris.some(registered => {
    const known = urlOf(registered);
    return known !== null && isLoopback(known) && known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search;
  });
};

const signatureOf = (payload: string, secret: string): string => createHmac('sha256', secret).update(`oauth-client:${payload}`).digest('base64url');

/** A name as it is shown on the consent screen: one line, nothing invisible that could turn it around. */
export const clientNameOf = (value: unknown, redirectUris: string[]): string => {
  const said = typeof value === 'string' ? value.replace(/[\p{C}\p{Z}]+/gu, ' ').trim() : '';
  const name = said || urlOf(redirectUris[0] ?? '')?.hostname || 'MCP';
  return [...name].slice(0, NAME_MAX).join('').trim();
};

/** The id a registration is answered with, or null where the addresses are more than an id can carry. */
export const clientIdOf = (client: RegisteredClient, secret: string): string | null => {
  const payload = Buffer.from(JSON.stringify([client.name, ...client.redirectUris])).toString('base64url');
  const id = `${CLIENT_ID_PREFIX}${payload}.${signatureOf(payload, secret)}`;
  return id.length <= CLIENT_ID_MAX ? id : null;
};

/** The registration behind an id this install signed, or null for any other. */
export const registeredClientOf = (clientId: string, secret: string): RegisteredClient | null => {
  if (!clientId.startsWith(CLIENT_ID_PREFIX) || clientId.length > CLIENT_ID_MAX) return null;
  const [payload, signature, ...rest] = clientId.slice(CLIENT_ID_PREFIX.length).split('.');
  if (!payload || !signature || rest.length > 0) return null;

  const expected = Buffer.from(signatureOf(payload, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  const [name, ...redirectUris] = JSON.parse(Buffer.from(payload, 'base64url').toString()) as string[];
  return { name, redirectUris };
};

/** The addresses of a registration, or null where one of them - or their number - is not acceptable. */
export const redirectUrisOf = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length > 0 && value.length <= URIS_MAX && value.every(isAcceptableRedirect) ? [...new Set(value)] : null;
