import { withoutCredentials } from '@common/log-path';

/**
 * The address an RTSP stream is opened at, and the login written into it.
 *
 * The login lives inside the URL, because that is what ffmpeg opens, and it is
 * never answered back - not even to the owner. So a person correcting the
 * address of a camera whose router handed it a new IP cannot send the whole URL
 * again: they never see the password in it. A URL that carries no login of its
 * own is therefore read as the same camera somewhere else and keeps the login
 * stored, and the login is changed on its own through `username` and
 * `password`. Writing those into the URL here, rather than having the client
 * splice them in, is also what keeps a password with an `@` or a `:` in it
 * from breaking the address: the URL encodes both, and ffmpeg decodes them.
 */
interface StreamChange {
  url?: string;
  /** Replaces the login name; empty takes it away. */
  username?: string;
  /** Replaces the password; empty takes it away. */
  password?: string;
}

/** Whether a change touches the stored URL at all. */
export const changesTheStream = (change: StreamChange): boolean =>
  change.url !== undefined || change.username !== undefined || change.password !== undefined;

/**
 * Whether an address is one a stream is opened at: `rtsp://` or `rtsps://`,
 * naming a host. "quatsch" made a camera that could never show a picture, so
 * anything else is refused before a camera is added or its address changed;
 * whether the host answers is the first capture's to find out.
 */
export const isStreamAddress = (url: string): boolean => {
  const address = parsed(url.trim());
  return address !== null && (address.protocol === 'rtsp:' || address.protocol === 'rtsps:') && address.hostname !== '';
};

/**
 * The URL a stream is opened at once `change` is applied to `stored`. An
 * address that is not a URL - one stored before addresses were checked - is
 * kept exactly as it was: there is nothing to write a login into.
 */
export const streamUrl = (stored: string | null, change: StreamChange): string | null => {
  const named = change.url ?? stored;
  if (named === null) return null;

  const next = parsed(named);
  if (!next) return named;

  const before = stored === null ? null : parsed(stored);
  if (change.url !== undefined && !hasLogin(next) && before) {
    // Copied as it is stored, which is already encoded: the setters leave `%` alone.
    next.username = before.username;
    next.password = before.password;
  }
  if (change.username !== undefined) next.username = change.username;
  if (change.password !== undefined) next.password = change.password;

  return next.toString();
};

/** Whether a stored address holds a password: its login part, or a query some cameras take one in. */
export const keepsAPassword = (stored: string | null): boolean => {
  if (stored === null) return false;
  const read = parsed(stored);
  if (!read) return stored.includes('@');
  return read.password !== '' || [...read.searchParams.keys()].some(key => /^(pass(word)?|pwd)$/i.test(key));
};

/** Whether the address `change` leads to still holds the stored password - in its login part or in its query. */
export const keepsTheStoredPassword = (stored: string | null, change: StreamChange): boolean => {
  if (!keepsAPassword(stored)) return false;
  const before = parsed(stored!);
  const opened = streamUrl(stored, change);
  const next = opened === null ? null : parsed(opened);
  if (!before || !next) return opened === stored;
  const inQuery = (url: URL): string[] =>
    [...url.searchParams.entries()].filter(([key]) => /^(pass(word)?|pwd)$/i.test(key)).map(([, value]) => value);
  const kept = inQuery(before).filter(value => value !== '' && inQuery(next).includes(value));
  return (before.password !== '' && next.password === before.password) || kept.length > 0;
};

/**
 * Whether `change` would carry the stored password to another host or port. A session may - it is how an address
 * is corrected after the router handed the camera a new IP - but an API token may not, or a leaked one could send the camera's password to a host of its choosing (ADR 0008).
 */
export const carriesLoginElsewhere = (stored: string | null, change: StreamChange): boolean => {
  if (stored === null || change.url === undefined) return false;
  const before = parsed(stored);
  const opened = streamUrl(stored, change);
  const next = opened === null ? null : parsed(opened);
  // Judged on the address it would be opened at, not on the request: a login name sent alone still carries the
  // stored password along.
  return before !== null && next !== null && next.host !== before.host && before.password !== '' && next.password === before.password;
};

/**
 * The stream URL as it is answered: the credentials it is opened with are the
 * server's to keep, and the owner is no more entitled to read them back than
 * anybody else. A value that is not a URL at all is redacted by pattern, so a
 * malformed one cannot carry a password out.
 */
export const withoutUserInfo = (url: string | null): string | null => {
  if (url === null) return null;

  const read = parsed(url);
  if (!read) return withoutCredentials(url);

  read.username = '';
  read.password = '';
  return read.toString();
};

/**
 * What ffmpeg said about a stream, in the address the person gave it. A stream
 * read through a device's tunnel is opened at a port of this server's own
 * (`127.0.0.1:<port>`), and a failure quoting that pointed somebody debugging
 * their camera at an address that is not theirs; the memory addresses ffmpeg
 * tags its lines with (`[in#0 @ 0xffffb3788350]`) say nothing to anybody. The
 * login is the caller's to redact (`withoutCredentials`).
 */
export const saidOfStream = (said: string, opened: string, typed: string): string => {
  const local = parsed(opened);
  const given = parsed(typed);
  const named = local && given && local.host !== given.host ? said.split(local.host).join(given.host) : said;

  return named.replace(/ @ 0x[0-9a-f]+(?=\])/gi, '');
};

const hasLogin = (url: URL): boolean => url.username !== '' || url.password !== '';

const parsed = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
