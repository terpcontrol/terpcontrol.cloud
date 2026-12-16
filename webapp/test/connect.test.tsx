import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiTokenAuthorization } from '@fg2/shared-types/v1';
import { Connect } from '@/screens/connect/Connect';
import { leaveFor } from '@/screens/connect/leave';
import { requestOf } from '@/screens/connect/request';
import { drawAt, json, NOT_FOUND } from './harness';
import { translate } from './translations';

/**
 * The consent screen a program's sign-in flow sends the browser to. Checked on
 * the wire - that either answer carries the request back as the server passed
 * it on, with the person's choice, and that the browser is then handed to the
 * address the server names - and on the screen: that a request naming no known
 * client, or no address to go back to, asks nothing, and that the demo is told
 * it has no account to give a token from.
 */

const session = vi.hoisted(() => ({ demo: false }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN, ON_THE_DEMO } = await import('./session');

  return { ...(await importOriginal<object>()), useSession: () => (session.demo ? ON_THE_DEMO : SIGNED_IN) };
});

vi.mock('@/screens/connect/leave', () => ({ leaveFor: vi.fn() }));

const server = {
  answers: [] as ApiTokenAuthorization[],
  refusal: null as { status: number; code: string; detail: string } | null,
};

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const { pathname } = new URL(String(input), 'http://localhost');

  if (pathname === '/v1/api-tokens/authorizations' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as ApiTokenAuthorization;
    server.answers.push(body);
    if (server.refusal) return json({ title: 'Refused', errors: [], ...server.refusal }, server.refusal.status);
    const back = new URL(body.redirectUri);
    back.searchParams.set(body.allow ? 'code' : 'error', body.allow ? 'the-code' : 'access_denied');
    if (body.state) back.searchParams.set('state', body.state);
    return json({ redirectTo: back.toString() });
  }
  return json(NOT_FOUND, 404);
});

const ASKED =
  '/connect?client_id=garmin&redirect_uri=https%3A%2F%2Fwidget.example.test%2Fdone&state=s-1&code_challenge=' +
  'a'.repeat(43) +
  '&code_challenge_method=S256';

const draw = (at = ASKED) => drawAt(<Connect />, { at });

beforeAll(() => translate());

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  vi.mocked(leaveFor).mockClear();
  fetchStub.mockClear();
  session.demo = false;
  server.answers = [];
  server.refusal = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a program asking for a token', () => {
  it('is named, with where the browser goes back to and what it gets', () => {
    draw();

    expect(screen.getByRole('heading', { name: 'Allow access?' })).toBeInTheDocument();
    expect(screen.getByText('The Garmin widget would like to work with your account.')).toBeInTheDocument();
    expect(screen.getByText('widget.example.test')).toBeInTheDocument();
    expect(screen.getByText(/revoke it there at any time/)).toBeInTheDocument();
    expect(screen.getByText(/Only the sessions, the tokens, the password/)).toBeInTheDocument();
  });

  it('names the API page by its own name', () => {
    draw('/connect?client_id=swagger&redirect_uri=http%3A%2F%2Flocalhost%3A5081%2Fapi-docs%2Foauth2-redirect.html');

    expect(screen.getByText('The API page (Swagger) would like to work with your account.')).toBeInTheDocument();
    expect(screen.getByText('localhost:5081')).toBeInTheDocument();
  });

  it("sends the Garmin widget back to the phone's app rather than naming an address nobody knows", () => {
    draw('/connect?client_id=garmin&redirect_uri=connectiq%3A%2F%2Foauth&state=s-2');

    expect(screen.getByText('Afterwards you go back to the app on your phone that asked.')).toBeInTheDocument();
    expect(screen.queryByText('oauth')).not.toBeInTheDocument();
  });

  it('is allowed with the request as it came, and the browser goes where the server says', async () => {
    draw();

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() =>
      expect(server.answers).toEqual([
        {
          clientId: 'garmin',
          redirectUri: 'https://widget.example.test/done',
          state: 's-1',
          codeChallenge: 'a'.repeat(43),
          codeChallengeMethod: 'S256',
          allow: true,
        },
      ]),
    );
    await waitFor(() => expect(leaveFor).toHaveBeenCalledWith('https://widget.example.test/done?code=the-code&state=s-1'));
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('is turned down through the server too, so the program hears the refusal', async () => {
    draw('/connect?client_id=swagger&redirect_uri=https%3A%2F%2Fapi.example.test%2Fcb');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(server.answers).toEqual([{ clientId: 'swagger', redirectUri: 'https://api.example.test/cb', allow: false }]));
    await waitFor(() => expect(leaveFor).toHaveBeenCalledWith('https://api.example.test/cb?error=access_denied'));
  });

  it('says a refusal of the server, and goes nowhere', async () => {
    server.refusal = { status: 400, code: 'redirect_uri_not_allowed', detail: 'That address is not one this client may use.' };
    draw();

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That address is not one this client may use.');
    expect(leaveFor).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });
});

describe('a request that cannot be answered', () => {
  it.each([
    ['names a program this app does not know', '/connect?client_id=other&redirect_uri=https%3A%2F%2Fexample.test%2Fcb'],
    ['names no address to go back to', '/connect?client_id=garmin'],
    ['names an address that is none', '/connect?client_id=garmin&redirect_uri=not%20an%20address'],
  ])('says so where it %s, and offers no answer', (_, at) => {
    draw(at);

    expect(screen.getByRole('heading', { name: 'This request cannot be answered' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'To Home' })).toHaveAttribute('href', '/');
  });

  it('tells the demo it has no account to give a token from, and asks the server nothing', () => {
    session.demo = true;
    draw();

    expect(screen.getByRole('alert')).toHaveTextContent('The demo has no account of its own that a token could belong to.');
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with your own account' })).toBeInTheDocument();
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe('reading the request', () => {
  it('keeps what the server passed on and leaves out what it did not', () => {
    expect(requestOf(new URLSearchParams('client_id=swagger&redirect_uri=https://x.example.test/a'))).toEqual({
      body: { clientId: 'swagger', redirectUri: 'https://x.example.test/a' },
      host: 'x.example.test',
    });
  });
});
