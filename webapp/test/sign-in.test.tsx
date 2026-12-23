import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { Route, Routes } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Problem } from '@fg2/shared-types/v1';
import { session } from '@/api/session';
import { SignIn } from '@/screens/SignIn';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { drawAt, json } from './harness';
import { translate } from './translations';

/**
 * What the sign-in card says when it is turned away.
 *
 * The password and the address are the one thing the card must not name
 * wrongly: somebody told to check them will go and change them. So each of the
 * server's refusals is asserted here by the sentence it reaches the grower as,
 * with the session store and its fetch left real and only the answer stubbed,
 * because the sentence is chosen from what came back on the wire.
 */

const problem = (status: number, code: string, detail: string): Problem => ({ status, code, title: 'Refused', detail, errors: [] });

const refusal = { body: problem(401, 'credentials_wrong', 'That is not an address and password of an account here.') };

const demo = { available: false };

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input).endsWith('/sessions/demo') && (init?.method ?? 'GET') === 'GET' ? json(demo) : json(refusal.body, refusal.body.status),
) as unknown as typeof fetch;

const draw = (state: unknown = null) =>
  drawAt(
    <ThemeProvider>
      <Routes>
        <Route path="/sign-in" element={<SignIn />} />
      </Routes>
    </ThemeProvider>,
    { at: { pathname: '/sign-in', state } },
  );

/** Fill the form in with credentials that are right, and ask. */
const signIn = (email = 'E-mail', password = 'Password', button = 'Sign in') => {
  fireEvent.change(screen.getByLabelText(email), { target: { value: 'you@example.com' } });
  fireEvent.change(screen.getByLabelText(password), { target: { value: 'a long enough secret' } });
  fireEvent.click(screen.getByRole('button', { name: button }));
};

beforeAll(() => translate(['en', 'de']));

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  refusal.body = problem(401, 'credentials_wrong', 'That is not an address and password of an account here.');
  demo.available = false;
});

afterEach(async () => {
  await i18next.changeLanguage('en');
  await session.logOut();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the demo', () => {
  it('is offered where the server has one', async () => {
    demo.available = true;
    draw();

    expect(await screen.findByRole('button', { name: 'Try the demo' })).toBeInTheDocument();
  });

  it('is not offered where there is none, which opened to an empty page', async () => {
    const { client } = draw();

    await waitFor(() => expect(client.getQueryData(['demo-offer'])).toEqual({ available: false }));
    expect(screen.queryByRole('button', { name: 'Try the demo' })).not.toBeInTheDocument();
  });
});

describe('a session that lapsed', () => {
  it('says it ended when the guard sent the reader here for that, and nothing on a plain visit', () => {
    const { unmount } = draw({ from: '/devices', ended: true });
    expect(screen.getByRole('status')).toHaveTextContent('Your session has ended');
    unmount();

    draw();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says in one line that the account is gone to whoever just deleted it', async () => {
    await i18next.changeLanguage('de');
    draw({ deleted: true });

    expect(screen.getByRole('status')).toHaveTextContent(/^Dein Konto ist gelöscht\.$/);
  });
});

describe('a sign-in the server refuses', () => {
  it('says the attempts were too many, not the password wrong, when the server answered 429', async () => {
    refusal.body = problem(429, 'too_many_requests', 'Too many sign-in attempts, please try again later.');
    draw();

    signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many sign-in attempts. Please wait a moment and try again.');
    expect(screen.queryByText(/check your e-mail and password/)).not.toBeInTheDocument();
  });

  it('says it in German too, rather than in the server’s English', async () => {
    refusal.body = problem(429, 'too_many_requests', 'Too many sign-in attempts, please try again later.');
    await i18next.changeLanguage('de');
    draw();

    signIn('E-Mail', 'Passwort', 'Anmelden');

    expect(await screen.findByRole('alert')).toHaveTextContent('Zu viele Anmeldeversuche. Bitte einen Moment warten und es erneut versuchen.');
  });

  // A proxy in front of the API counts its own budget and answers HTML, so the
  // status line is all there is to read; it is still a 429 and still not a
  // password that was typed wrongly.
  it('says the same when the 429 came back as something other than a problem document', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>Too Many Requests</html>', { status: 429, statusText: 'Too Many Requests' })),
    );
    draw();

    signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many sign-in attempts. Please wait a moment and try again.');
  });

  it('keeps naming the two fields where they really are what was wrong', async () => {
    draw();

    signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign in. Please check your e-mail and password.');
    expect(screen.queryByText(/not an address and password of an account here/)).not.toBeInTheDocument();
  });

  it('tells an account that is not activated so in the reader´s words, that the code went out again, and where to enter it', async () => {
    refusal.body = problem(403, 'account_not_activated', 'This account still has to be activated: its code has been sent to its address again.');
    draw();

    signIn();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/^This account is not activated yet\. The code has just been sent to you@example\.com again/);
    expect(within(alert).getByRole('link', { name: 'Enter the activation code' })).toHaveAttribute('href', '/activate');
  });

  it('tells an account that is switched off so, and offers no code to enter', async () => {
    refusal.body = problem(403, 'account_deactivated', 'This account is switched off, and only an administrator can switch it on again.');
    draw();

    signIn();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This account is switched off. Only whoever runs this server can switch it on again.');
    expect(screen.queryByRole('link', { name: 'Enter the activation code' })).not.toBeInTheDocument();
  });
});
