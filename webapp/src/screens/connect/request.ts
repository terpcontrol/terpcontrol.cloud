import type { ApiTokenAuthorization } from '@fg2/shared-types/v1';

/** The clients the sign-in flow knows by name, as `GET /oauth/authorize` names them in `client_id`. */
const CLIENTS = ['swagger', 'garmin'] as const;

export type KnownClient = (typeof CLIENTS)[number];

/** An AI assistant registers itself, and what it registered is in its id behind this. */
const ASSISTANT_PREFIX = 'mcp_';

/** The hosts of the machine the browser runs on, where a program on it waits for the answer. */
const OWN_MACHINE = ['localhost', '127.0.0.1', '[::1]'];

export interface ClientRequest {
  /** What the answer sends back, the person's choice apart. */
  body: Omit<ApiTokenAuthorization, 'allow' | 'access'>;
  /** The client this app has words of its own for, or null for an AI assistant, whose name the server tells. */
  known: KnownClient | null;
  /** Whether the client asked to change things as well; one that does not say wants what a token has always been. */
  asksToChange: boolean;
  /**
   * Where the browser goes afterwards, as a person recognises it: the host of
   * a web address, or null for an app's own address (`connectiq://oauth`, the
   * Garmin widget's) and for a program on this very machine, neither of which
   * names a place a person would know.
   */
  host: string | null;
}

/**
 * The client's request as the server passed it on to this page. It is null
 * where it names no client this app knows or no address to go back to: there
 * is nobody to ask about, and no answer could reach the client. Whether the
 * address is one the client may use is the server's to judge when the answer
 * is sent.
 */
export const requestOf = (params: URLSearchParams): ClientRequest | null => {
  const clientId = params.get('client_id');
  const redirectUri = params.get('redirect_uri');
  const known = CLIENTS.find(client => client === clientId) ?? null;
  if (clientId === null || !redirectUri || (known === null && !clientId.startsWith(ASSISTANT_PREFIX))) return null;

  let host: string | null;
  try {
    const url = new URL(redirectUri);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    host = web && !(known === null && OWN_MACHINE.includes(url.hostname)) ? url.host : null;
  } catch {
    return null;
  }

  const scopes = (params.get('scope') ?? '').split(' ').filter(scope => scope !== '');
  const optional = (name: string) => params.get(name) ?? undefined;

  return {
    body: {
      clientId,
      redirectUri,
      state: optional('state'),
      codeChallenge: optional('code_challenge'),
      codeChallengeMethod: optional('code_challenge_method') as ApiTokenAuthorization['codeChallengeMethod'],
    },
    known,
    asksToChange: scopes.length === 0 || scopes.includes('write'),
    host,
  };
};
