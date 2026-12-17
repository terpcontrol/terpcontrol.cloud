import type { ApiTokenAuthorization } from '@fg2/shared-types/v1';

/** The clients the sign-in flow knows, as `GET /oauth/authorize` names them in `client_id`. */
const CLIENTS: readonly string[] = ['swagger', 'garmin'] satisfies ApiTokenAuthorization['clientId'][];

export interface ClientRequest {
  /** What the answer sends back, the person's choice apart. */
  body: Omit<ApiTokenAuthorization, 'allow'>;
  /**
   * Where the browser goes afterwards, as a person recognises it: the host of
   * a web address, or null for an app's own address (`connectiq://oauth`, the
   * Garmin widget's), which names no place a person would know.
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
  if (clientId === null || !CLIENTS.includes(clientId) || !redirectUri) return null;

  let host: string | null;
  try {
    const url = new URL(redirectUri);
    host = url.protocol === 'https:' || url.protocol === 'http:' ? url.host : null;
  } catch {
    return null;
  }

  const optional = (name: string) => params.get(name) ?? undefined;

  return {
    body: {
      clientId: clientId as ApiTokenAuthorization['clientId'],
      redirectUri,
      state: optional('state'),
      codeChallenge: optional('code_challenge'),
      codeChallengeMethod: optional('code_challenge_method') as ApiTokenAuthorization['codeChallengeMethod'],
    },
    host,
  };
};
