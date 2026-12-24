import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiToken, ApiTokenCreate, ApiTokenUpdate } from '@fg2/shared-types/v1';
import type { Told } from '@/log/log-context';
import { ApiTokens } from '@/screens/me/api-tokens/ApiTokens';
import { Assistants } from '@/screens/me/assistants/Assistants';
import { drawAt, json, NOT_FOUND } from './harness';
import { meWith } from './session';
import { Toast } from './toast';
import { translate } from './translations';

/**
 * Me › API tokens: the keys handed to programs. Checked on the wire - that a
 * token is made with its name trimmed, renamed with the way back, and revoked
 * only once the question in its row is answered - and on the screen: that the
 * secret stands once, under the row that made it, and is gone once put away,
 * while the list only ever carries a token's hint.
 */

const session = vi.hoisted(() => ({ demo: false }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN, ON_THE_DEMO } = await import('./session');

  return { ...(await importOriginal<object>()), useSession: () => (session.demo ? ON_THE_DEMO : SIGNED_IN) };
});

const SECRET = 'tc_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

const token = (id: string, over: Partial<ApiToken> = {}): ApiToken => ({
  id,
  name: id,
  hint: 'tc_AbCd',
  client: 'manual',
  access: 'write',
  createdAt: '2026-09-19T10:00:00.000Z',
  lastUsedAt: null,
  ...over,
});

const server = {
  tokens: [] as ApiToken[],
  created: [] as ApiTokenCreate[],
  patched: [] as { id: string; body: ApiTokenUpdate }[],
  deleted: [] as string[],
  nextCursor: null as string | null,
  /** The refusal the next token to be made meets. */
  refuse: null as string | null,
};

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const { pathname, searchParams } = new URL(String(input), 'http://localhost');
  const method = init?.method ?? 'GET';

  if (pathname === '/v1/me' && method === 'GET') return json(meWith());
  if (pathname === '/v1/api-tokens' && method === 'GET') {
    const assistants = searchParams.get('assistants') === 'only';
    return json({ items: server.tokens.filter(one => (one.client === 'mcp') === assistants), nextCursor: server.nextCursor });
  }
  if (pathname === '/v1/api-tokens' && method === 'POST') {
    const body = JSON.parse(String(init?.body)) as ApiTokenCreate;
    server.created.push(body);
    if (server.refuse) return json({ status: 400, code: 'validation_failed', title: 'Bad Request', detail: server.refuse, errors: [] }, 400);
    const made = token('token-new', { name: body.name, createdAt: DateTime.now().toISO()! });
    server.tokens = [...server.tokens, made];
    return json({ ...made, token: SECRET }, 201);
  }
  if (pathname.startsWith('/v1/api-tokens/') && method === 'PATCH') {
    const id = pathname.slice('/v1/api-tokens/'.length);
    const body = JSON.parse(String(init?.body)) as ApiTokenUpdate;
    server.patched.push({ id, body });
    server.tokens = server.tokens.map(one => (one.id === id ? { ...one, name: body.name } : one));
    return json(server.tokens.find(one => one.id === id));
  }
  if (pathname.startsWith('/v1/api-tokens/') && method === 'DELETE') {
    const id = pathname.slice('/v1/api-tokens/'.length);
    server.deleted.push(id);
    server.tokens = server.tokens.filter(one => one.id !== id);
    return new Response(null, { status: 204 });
  }
  return json(NOT_FOUND, 404);
});

const told: Told[] = [];

const draw = (page = <ApiTokens />) => drawAt(<Toast told={told}>{page}</Toast>, { at: '/me/api-tokens' });

beforeAll(() => translate());

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  session.demo = false;
  told.length = 0;
  server.tokens = [
    token('token-1', { name: 'Home Assistant', lastUsedAt: DateTime.now().minus({ hours: 2 }).toISO()! }),
    token('token-2', { name: 'Garmin widget', hint: 'tc_XyZw', client: 'garmin' }),
  ];
  server.created = [];
  server.patched = [];
  server.deleted = [];
  server.nextCursor = null;
  server.refuse = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the tokens', () => {
  it('lists each by name, hint, client, day made and last use', async () => {
    draw();

    const rows = await screen.findAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringMatching(/^Home Assistant.*tc_AbCd….*made here.*since 19\sSep\s2026.*last used 2\shours ago/),
      expect.stringMatching(/^Garmin widget.*tc_XyZw….*for the Garmin widget.*never used/),
    ]);
    // The page says what a token is for, and where the API describes itself.
    expect(screen.getByText(/A token does not run out/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open the API page' })[0]).toHaveAttribute('href', expect.stringMatching(/\/api-docs$/));
  });

  it('says there are none where there are none, and still offers a new one', async () => {
    server.tokens = [];
    draw();

    expect(await screen.findByText('No API tokens yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
  });

  it('offers the next page where the server has one', async () => {
    server.nextCursor = 'next';
    draw();

    expect(await screen.findByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('shows the demo why there is nothing here, and asks the server for nothing', () => {
    session.demo = true;
    draw();

    expect(screen.getByText(/The demo has no account of its own/)).toBeInTheDocument();
    expect(fetchStub.mock.calls.some(([input]) => String(input).includes('/api-tokens'))).toBe(false);
  });
});

describe('a new token', () => {
  it('is made with its name trimmed, and its secret is shown once, with what to do with it', async () => {
    draw();
    await screen.findAllByRole('listitem');

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const field = screen.getByLabelText('Name');
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(field, { target: { value: '  Backup script ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(server.created).toEqual([{ name: 'Backup script' }]));
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText('Copy the token “Backup script” now – it is not shown again.')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Copy the token' })).toBeInTheDocument();
    expect(screen.getByText('Authorization: Bearer <token>')).toBeInTheDocument();

    // The list read again carries the new token by its hint, never by its secret.
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(3));
    expect(within(screen.getByRole('list')).queryByText(SECRET)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
  });

  it('says a refusal under the form and keeps what was typed', async () => {
    server.refuse = 'The name is too long.';
    draw();
    await screen.findAllByRole('listitem');

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Script' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The name is too long.');
    expect(screen.getByLabelText('Name')).toHaveValue('Script');
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  });
});

describe('a token', () => {
  it('is renamed in place, and the toast takes the old name back', async () => {
    draw();
    const rows = await screen.findAllByRole('listitem');

    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Rename “Home Assistant”' }));
    fireEvent.change(within(rows[0]).getByLabelText('Name'), { target: { value: ' HA ' } });
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.patched).toEqual([{ id: 'token-1', body: { name: 'HA' } }]));
    await waitFor(() => expect(told.map(one => one.label)).toEqual(['Name: HA']));
    expect(await screen.findByText('HA')).toBeInTheDocument();

    const back = told[0];
    expect(back.undo).not.toBeNull();
    if (back.undo) await back.undo();
    expect(server.patched.at(-1)).toEqual({ id: 'token-1', body: { name: 'Home Assistant' } });
  });

  it('is revoked only once the question in its row is answered', async () => {
    draw();
    const rows = await screen.findAllByRole('listitem');

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Revoke “Garmin widget”' }));
    expect(within(rows[1]).getByText(/Revoke “Garmin widget” now\?/)).toBeInTheDocument();
    expect(server.deleted).toEqual([]);

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(server.deleted).toEqual(['token-2']));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(told).toEqual([{ label: '“Garmin widget” revoked', undo: null }]);
  });

  it('stays when the question is answered with Cancel', async () => {
    draw();
    const rows = await screen.findAllByRole('listitem');

    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Revoke “Home Assistant”' }));
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Cancel' }));

    expect(within(rows[0]).queryByText(/now\?/)).not.toBeInTheDocument();
    expect(server.deleted).toEqual([]);
  });
});

describe('the AI assistants', () => {
  beforeEach(() => {
    server.tokens.push(token('token-3', { name: 'Claude', client: 'mcp' }), token('token-4', { name: 'ChatGPT', client: 'mcp', access: 'read' }));
  });

  it('stand on a page of their own, with what each may do, under the address to give one', async () => {
    draw(<Assistants />);

    const rows = await screen.findAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringMatching(/^Claude.*may read and change/),
      expect.stringMatching(/^ChatGPT.*may only read/),
    ]);
    expect(screen.getByText(/\/mcp$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the address' })).toBeInTheDocument();
    expect(screen.getByText(/goes to the company that runs it/)).toBeInTheDocument();
  });

  it('are not among the API tokens', async () => {
    draw();

    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
  });

  it('are let go of by a question that says they can be connected again', async () => {
    draw(<Assistants />);
    const [row] = await screen.findAllByRole('listitem');

    fireEvent.click(within(row).getByRole('button', { name: 'Revoke “Claude”' }));
    expect(within(row).getByText(/You can connect it again at any time/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(server.deleted).toEqual(['token-3']));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  });

  it('are none in the demo, which asks for none', () => {
    session.demo = true;
    draw(<Assistants />);

    expect(screen.getByText(/no AI assistant can be connected here/)).toBeInTheDocument();
    expect(fetchStub.mock.calls.some(([input]) => String(input).includes('/api-tokens'))).toBe(false);
  });
});
