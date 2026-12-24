import { useMutation, type QueryClient } from '@tanstack/react-query';
import type {
  ApiToken,
  ApiTokenAuthorization,
  ApiTokenAuthorizationResult,
  ApiTokenClientInfo,
  ApiTokenCreated,
  ApiTokenPage,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { API_URL } from './config';
import { useRead, useReadPages } from './read';
import { invalidate, useWrite } from './write';

/**
 * The keys this account has handed to programs - a script, the API page, the
 * Garmin widget, an AI assistant. Every route here needs a session: a token can neither list,
 * make nor revoke tokens, so one that leaked cannot keep itself alive.
 */
const apiTokensKey = ['api-tokens'];

/** Where the API describes itself: the page a token is tried out on. */
export const API_DOCS_URL = `${API_URL}/api-docs`;

/** The address a person gives their AI assistant (MCP). It finds the sign-in from there by itself. */
export const ASSISTANT_URL = `${API_URL}/mcp`;

/** `only` the AI assistants' tokens, or `none` of them: each kind has a page of its own. */
export const useApiTokens = (assistants: 'only' | 'none') =>
  useReadPages({
    queryKey: [...apiTokensKey, assistants],
    queryFn: ({ pageParam, signal }) => api.get<ApiTokenPage>('/api-tokens', { assistants, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

const tokensChanged = (client: QueryClient) => invalidate(client, apiTokensKey);

/** A new token; the answer carries its secret this once, and the list read again carries only its hint. */
export const useCreateApiToken = () => useWrite((name: string) => api.post<ApiTokenCreated>('/api-tokens', { name }), tokensChanged);

export const useRenameApiToken = () =>
  useWrite(({ id, name }: { id: string; name: string }) => api.patch<ApiToken>(`/api-tokens/${id}`, { name }), tokensChanged);

/** Revoking is deleting: the program holding the token is refused from its next request on, and nothing brings it back. */
export const useRevokeApiToken = () => useWrite((id: string) => api.delete(`/api-tokens/${id}`), tokensChanged);

/** What an AI assistant that asks to sign in calls itself. It registered under an id of its own, which says nothing to a person. */
export const useAskingClient = (clientId: string | null) =>
  useRead({
    queryKey: ['api-token-client', clientId],
    queryFn: ({ signal }) => api.get<ApiTokenClientInfo>('/api-tokens/clients', { clientId }, signal),
    enabled: clientId !== null,
  });

/**
 * The answer on the consent screen to a client's sign-in request. Allowed, the
 * server makes the client's token; either way it names where the browser goes
 * next, which is the client's own address.
 */
export const useAuthorizeClient = () =>
  useMutation({ mutationFn: (body: ApiTokenAuthorization) => api.post<ApiTokenAuthorizationResult>('/api-tokens/authorizations', body) });
