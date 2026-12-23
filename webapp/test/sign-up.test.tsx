import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { DateTime } from 'luxon';
import { Route, Routes, useParams } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvitePreview, Problem, SessionResult, UserCreate } from '@fg2/shared-types/v1';
import { session } from '@/api/session';
import { JoinRoute } from '@/screens/join/JoinRoute';
import { SignIn } from '@/screens/SignIn';
import { PrivacyStatement } from '@/screens/PrivacyStatement';
import { keptKinds } from '@/screens/privacy-kept';
import { SignUp } from '@/screens/SignUp';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { drawAt, json, NOT_FOUND } from './harness';
import { translate } from './translations';

/**
 * The stranger's way through an invitation: from the link to an account of
 * their own and back into the tent, without ever meeting a sign-in form they
 * cannot get past.
 *
 * The session is the real one here rather than a mocked answer, because the
 * whole path is the session appearing halfway through it: the sign-up makes
 * the account, signs in with it, and the invitation page has to notice and
 * take the invitation up on its own. The fetch is stubbed by route, so what is
 * asserted is the order of writes that went on the wire.
 */

const NOW = DateTime.now();

const PREVIEW: InvitePreview = {
  isValid: true,
  spaceName: 'Blue Dream tent',
  spaceKind: 'tent',
  role: 'can_log',
  invitedByHandle: 'chris',
  expiresAt: NOW.plus({ days: 5 }).toISO()!,
  hasCamera: true,
};

const token = (hours: number) => ({ token: `token-${hours}`, validUntil: NOW.plus({ hours }).toISO()! });

const signedIn = (handle: string): SessionResult => ({
  userToken: token(1),
  refreshToken: token(24 * 30),
  mediaToken: token(24 * 30),
  sessionId: 'session-9',
  user: { id: 'user-9', handle, isAdmin: false, isDemo: false },
});

const refusal = (code: string, detail: string, status = 409): Problem => ({ status, code, title: 'Refused', detail, errors: [] });

const server = { active: true, refuseSignUp: null as Problem | null, wrote: [] as { method: string; path: string; body: unknown }[] };

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const path = String(input).replace(/^.*\/v1/, '');
  const method = init?.method ?? 'GET';
  const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;

  if (method !== 'GET') server.wrote.push({ method, path, body });

  if (method === 'GET' && path.startsWith('/invites/')) return json(PREVIEW);
  if (method === 'POST' && path === '/users') {
    if (server.refuseSignUp) return json(server.refuseSignUp, server.refuseSignUp.status);
    const asked = body as UserCreate;
    return json({ id: 'user-9', createdAt: NOW.toISO()!, email: asked.email, handle: asked.handle, isActive: server.active }, 201);
  }
  if (method === 'POST' && path === '/users/activations') return new Response(null, { status: 204 });
  if (method === 'POST' && path === '/sessions') return json(signedIn((body as { email: string }).email.split('@')[0]));
  if (method === 'POST' && path.endsWith('/acceptances')) return json({ membership: {}, space: { id: 'space-9' } }, 201);
  if (method === 'DELETE' && path.startsWith('/sessions/')) return new Response(null, { status: 204 });

  return json(NOT_FOUND, 404);
}) as unknown as typeof fetch;

/** Where somebody lands once they are in: the tent's page, known here only by its id. */
function Landed() {
  const { spaceId } = useParams();
  return <p>Landed in {spaceId}</p>;
}

const draw = (at: string) =>
  drawAt(
    <ThemeProvider>
      <Routes>
        <Route path="/join" element={<JoinRoute />} />
        <Route path="/join/:code" element={<JoinRoute />} />
        <Route path="/sign-up" element={<SignUp />} />
        <Route path="/privacy" element={<PrivacyStatement />} />
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/spaces/:spaceId" element={<Landed />} />
      </Routes>
    </ThemeProvider>,
    { at },
  );

const fillIn = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeAll(() => translate(['en', 'de']));

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  server.active = true;
  server.refuseSignUp = null;
  server.wrote = [];
});

afterEach(async () => {
  await session.logOut();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the privacy statement on an install that publishes none of its own', () => {
  it('links the app´s own page of what it keeps, and asks for no agreement to it', async () => {
    server.active = false;
    draw('/sign-up');

    expect(screen.getByRole('link', { name: 'privacy policy' })).toHaveAttribute('href', '/privacy');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fillIn('E-mail', 'mara@example.com');
    fillIn('Username', 'mara');
    fillIn('Password', 'a long enough secret');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(await screen.findByText('One more step: activation')).toBeInTheDocument();
    expect(server.wrote.map(write => write.path)).toEqual(['/users']);
    expect(server.wrote[0].body).not.toHaveProperty('acceptTerms');
  });

  it('says on that page what the app keeps and who answers for it', () => {
    draw('/privacy');

    expect(screen.getByRole('heading', { name: 'Privacy' })).toBeInTheDocument();
    expect(screen.getByText(/your e-mail address, your username and your password/)).toBeInTheDocument();
    expect(screen.getByText('Whoever runs this installation is responsible for this data.')).toBeInTheDocument();
  });

  it('names usage statistics only where the build counts with an Umami', () => {
    draw('/privacy');

    expect(screen.queryByText('Statistics:')).not.toBeInTheDocument();
    expect(keptKinds(true)).toEqual(['account', 'devices', 'diary', 'notifications', 'statistics', 'sharing', 'deleting']);
    expect(keptKinds(false)).not.toContain('statistics');
  });
});

describe('the stranger an invitation was sent to', () => {
  it('is offered an account before a sign-in, and told in the invitation’s words what one takes', async () => {
    draw('/join/K7QZ4M2P');

    expect(await screen.findByText('Blue Dream tent: you are invited')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create an account to join' })).toHaveAttribute('href', '/sign-up');
    expect(screen.getByRole('link', { name: 'Sign in to join' })).toHaveAttribute('href', '/sign-in');
    expect(screen.getByText(/You need an account of your own/)).toBeInTheDocument();
  });

  it('makes the account, signs in with it, comes back to the invitation and takes it up', async () => {
    draw('/join/K7QZ4M2P');
    fireEvent.click(await screen.findByRole('link', { name: 'Create an account to join' }));

    expect(await screen.findByText(/An invitation is waiting: Blue Dream tent/)).toBeInTheDocument();
    fillIn('E-mail', 'mara@example.com');
    fillIn('Username', '@mara');
    fillIn('Password', 'a long enough secret');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(await screen.findByText('Landed in space-9')).toBeInTheDocument();
    expect(server.wrote.map(write => `${write.method} ${write.path}`)).toEqual([
      'POST /users',
      'POST /sessions',
      'POST /invites/K7QZ4M2P/acceptances',
    ]);
    expect(server.wrote[0].body).toEqual({ email: 'mara@example.com', handle: 'mara', password: 'a long enough secret' });
    expect(server.wrote[1].body).toMatchObject({ email: 'mara@example.com', password: 'a long enough secret', stayLoggedIn: true });
  });

  it('says what happens next where the install activates an account first, and goes on once it is', async () => {
    server.active = false;
    draw('/join/K7QZ4M2P');
    fireEvent.click(await screen.findByRole('link', { name: 'Create an account to join' }));

    fillIn('E-mail', 'mara@example.com');
    fillIn('Username', 'mara');
    fillIn('Password', 'a long enough secret');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(await screen.findByText('One more step: activation')).toBeInTheDocument();
    expect(
      screen.getByText(/The account for mara@example.com exists, but this install activates an account before it may sign in/),
    ).toBeInTheDocument();
    expect(server.wrote.map(write => write.path)).toEqual(['/users']);

    fillIn('Activation code', ' 4f2c-code ');
    fireEvent.click(screen.getByRole('button', { name: 'Activate and continue' }));

    expect(await screen.findByText('Landed in space-9')).toBeInTheDocument();
    expect(server.wrote.map(write => `${write.method} ${write.path}`)).toEqual([
      'POST /users',
      'POST /users/activations',
      'POST /sessions',
      'POST /invites/K7QZ4M2P/acceptances',
    ]);
    expect(server.wrote[1].body).toEqual({ activationCode: '4f2c-code' });
  });

  it('shows the server’s own sentence when the address already has an account', async () => {
    server.refuseSignUp = refusal('email_taken', 'There is already an account with that address.');
    draw('/join/K7QZ4M2P');
    fireEvent.click(await screen.findByRole('link', { name: 'Create an account to join' }));

    fillIn('E-mail', 'mara@example.com');
    fillIn('Username', 'mara');
    fillIn('Password', 'a long enough secret');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));

    // The alert is a live region that stands empty until the refusal arrives, so it is waited for by its words.
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('There is already an account with that address.'));
    expect(screen.getByRole('button', { name: 'Create the account' })).toBeInTheDocument();
  });

  /** In German the generic conflict - "reload the page" - stood there, and nobody learnt an account existed. */
  it('says in its own words that the address or the username is taken, and leads an address that has an account to the sign-in', async () => {
    await act(() => i18next.changeLanguage('de'));
    try {
      server.refuseSignUp = refusal('email_taken', 'There is already an account with that address.');
      draw('/sign-up');
      fillIn('E-Mail', 'mara@example.com');
      fillIn('Benutzername', 'mara');
      fillIn('Passwort', 'a long enough secret');
      fireEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }));

      // The alert is a live region that stands empty until the refusal arrives.
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Für diese Adresse gibt es schon ein Konto. Anmelden ›'));
      expect(within(screen.getByRole('alert')).getByRole('link', { name: 'Anmelden ›' })).toHaveAttribute('href', '/sign-in');

      server.refuseSignUp = refusal('handle_taken', 'That username is taken.');
      fireEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Diesen Benutzernamen hat schon ein anderes Konto.'));
      expect(screen.queryByRole('link', { name: 'Anmelden ›' })).not.toBeInTheDocument();
    } finally {
      await act(() => i18next.changeLanguage('en'));
    }
  });

  it('says at each empty field what belongs in it, tied to the field, and sends nothing', async () => {
    draw('/sign-up');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));

    await waitFor(() => expect(screen.getByLabelText('E-mail')).toHaveAccessibleDescription('Enter your e-mail address.'));
    expect(screen.getByLabelText('E-mail')).toBeInvalid();
    expect(screen.getByLabelText('Username')).toHaveAccessibleDescription('Choose a username.');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Choose a password.');
    expect(server.wrote).toEqual([]);
  });

  it('refuses at their fields an address no mail can reach and a username that cannot stand in an address', async () => {
    await i18next.changeLanguage('de');
    try {
      draw('/sign-up');
      fillIn('E-Mail', 'mara');
      fillIn('Benutzername', 'mara/grow?');
      fillIn('Passwort', 'a long enough secret');
      fireEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }));

      await waitFor(() => expect(screen.getByLabelText('E-Mail')).toHaveAccessibleDescription('Das ist keine E-Mail-Adresse.'));
      expect(screen.getByLabelText('Benutzername')).toHaveAccessibleDescription(/^Ein Benutzername besteht aus den Buchstaben a–\u2060z/);
      expect(server.wrote).toEqual([]);

      // What only the server sees through is said in the same words at the same field.
      const detail = 'Invalid email address';
      server.refuseSignUp = { ...refusal('validation_failed', detail, 400), errors: [{ field: 'email', code: 'invalid_format', detail }] };
      fillIn('E-Mail', 'mara@-example.com');
      fillIn('Benutzername', '@mara.grow_1');
      fireEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }));
      await waitFor(() => expect(server.wrote).toHaveLength(1));
      expect(server.wrote[0].body).toMatchObject({ handle: 'mara.grow_1' });
      await waitFor(() => expect(screen.getByLabelText('E-Mail')).toHaveAccessibleDescription('Das ist keine E-Mail-Adresse.'));
    } finally {
      await act(() => i18next.changeLanguage('en'));
    }
  });

  it('leads a taken address to the sign-in with the address filled in', async () => {
    server.refuseSignUp = refusal('email_taken', 'There is already an account with that address.');
    draw('/sign-up');
    fillIn('E-mail', 'mara@example.com');
    fillIn('Username', 'mara');
    fillIn('Password', 'a long enough secret');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));

    fireEvent.click(await within(await screen.findByRole('alert')).findByRole('link', { name: /^Sign in/ }));
    expect(await screen.findByRole('textbox', { name: 'E-mail' })).toHaveValue('mara@example.com');
  });

  it('can type a code that was read to them and reach the same invitation', async () => {
    draw('/join');

    fireEvent.change(await screen.findByLabelText('Invitation code'), { target: { value: ' k7qz-4m2p ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open the invitation' }));

    expect(await screen.findByText('Blue Dream tent: you are invited')).toBeInTheDocument();
    expect(String(vi.mocked(fetchStub).mock.calls.at(-1)?.[0])).toMatch(/\/invites\/K7QZ4M2P$/);
  });
});

describe('the sign-in page', () => {
  it('offers the way to an account beside the way in', async () => {
    draw('/sign-in');

    expect(await screen.findByRole('link', { name: 'Create account' })).toHaveAttribute('href', '/sign-up');
  });
});

/**
 * Outside the shell nothing names the window after the page. A tab that came from the demo went on carrying the
 * demo place's name over the sign-up form, so each of these pages names itself.
 */
describe('the window´s title outside the shell', () => {
  it('names the sign-up page, whatever page stood in the tab before', async () => {
    document.title = 'Blue Dream tent – Terp Control';
    draw('/sign-up');

    await screen.findByLabelText('E-mail');
    expect(document.title).toBe('Create account · Terp Control');
  });

  it('names the sign-in page', async () => {
    draw('/sign-in');

    await screen.findByRole('link', { name: 'Create account' });
    expect(document.title).toBe('Sign in · Terp Control');
  });
});
