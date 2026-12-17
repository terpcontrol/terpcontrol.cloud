import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeNote, Entry, Me, News as NewsAnswer } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import { NewsNotice } from '@/app/shell/NewsNotice';
import { News } from '@/screens/me/news/News';
import { notesInOrder, shortBuild, unreadOf } from '@/screens/me/news/news-rules';
import { EntryWords } from '@/ui/EntryWords';
import { drawAt } from './harness';
import { meWith } from './session';
import { translate } from './translations';

/**
 * What's new: the app's releases and the firmware updates a grower's devices
 * installed, with the notes growers read. What is unread is what went live after
 * the page was last opened - or, never opened, after the account was made - and
 * opening the page or putting the notice away marks it read. Notes that matter
 * come first, whatever order they were written in.
 */

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN } = await import('./session');
  return { ...(await importOriginal<object>()), mediaUrl: (id: string) => `/media/${id}`, useSession: () => SIGNED_IN };
});

const note = (id: string, over: Partial<ChangeNote> = {}): ChangeNote => ({ id, type: 'changed', important: false, action: null, text: id, ...over });

const NEWS: NewsAnswer = {
  items: [
    {
      id: 'entry-update',
      kind: 'firmware',
      at: '2026-12-10T08:00:00.000Z',
      deviceId: 'device-1',
      fromVersion: '00da26d-knob-read',
      toVersion: '9c1e2f4-rh-fix',
      notes: [note('The knob menu wraps around.'), note('Humidity no longer reads 0 %.', { important: true, action: 'Check the humidity target.' })],
    },
    {
      id: 'app-2026-12-01T00:00:00.000Z',
      kind: 'app',
      at: '2026-12-01T00:00:00.000Z',
      deviceId: null,
      fromVersion: null,
      toVersion: null,
      notes: [note('Charts open on the last 24 hours.')],
    },
  ],
};

const answer = (me: Me, news: NewsAnswer = NEWS) =>
  vi.mocked(api.get).mockImplementation((path: string) => {
    if (path === '/me') return Promise.resolve(me) as never;
    if (path === '/news') return Promise.resolve(news) as never;
    if (path === '/devices')
      return Promise.resolve({ items: [{ id: 'device-1', name: 'Tent controller', type: 'controller' }], nextCursor: null }) as never;
    return Promise.resolve({ items: [], nextCursor: null }) as never;
  });

beforeAll(() => translate());
beforeEach(() => vi.mocked(api.patch).mockImplementation((_path: string, body: unknown) => Promise.resolve(body) as never));
afterEach(() => vi.clearAllMocks());

describe('what is unread', () => {
  const items = NEWS.items;

  it('counts a change once, however many devices took the build that brought it', () => {
    const twice = [...items, { ...items[0], id: 'other-device', notes: items[0].notes }];
    expect(unreadOf(twice, null, '2026-01-01T00:00:00.000Z')).toBe(unreadOf(items, null, '2026-01-01T00:00:00.000Z'));
  });

  it('counts the changes that went live after the page was last opened, not the releases', () => {
    expect(unreadOf(items, '2026-12-05T00:00:00.000Z', '2026-01-01T00:00:00.000Z')).toBe(2);
    expect(unreadOf(items, '2026-12-10T08:00:00.000Z', '2026-01-01T00:00:00.000Z')).toBe(0);
  });

  it('is, never opened, what went live since the first of December or after the account was made, not every release before it', () => {
    expect(unreadOf(items, null, '2026-01-01T00:00:00.000Z')).toBe(3);
    expect(unreadOf(items, undefined, '2026-12-05T00:00:00.000Z')).toBe(2);
    expect(unreadOf([...items, { at: '2026-11-30T12:00:00.000Z', notes: [note('november')] }], null, '2026-01-01T00:00:00.000Z')).toBe(3);
  });
});

describe('the notes', () => {
  it('put what matters first and keep the rest in the order it came', () => {
    const notes = [note('a'), note('b', { important: true }), note('c'), note('d', { important: true })];
    expect(notesInOrder(notes).map(one => one.id)).toEqual(['b', 'd', 'a', 'c']);
  });

  it('name a build by the commit it was made from', () => {
    expect(shortBuild('00da26d-knob-read-by-interrupt')).toBe('00da26d');
    expect(shortBuild('a1b2c3d')).toBe('a1b2c3d');
    expect(shortBuild('Summer build')).toBe('Summer build');
    expect(shortBuild('a-rather-long-hand-named-build')).toBe('a-rather-long…');
  });
});

describe("the What's new page", () => {
  it('shows each release and update with its notes, what matters first, and marks them read', async () => {
    answer(meWith({ preferences: { ...meWith().preferences, newsSeenAt: null } }));
    drawAt(<News />, { at: '/me/news' });

    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByRole('heading', { name: 'Tent controller' })).toBeInTheDocument();
    expect(within(cards[0]).getByText('Firmware 00da26d → 9c1e2f4')).toBeInTheDocument();
    expect(
      within(cards[0])
        .getAllByRole('listitem')
        .map(item => item.textContent),
    ).toEqual(['Important: Humidity no longer reads 0 %.Check the humidity target.', 'The knob menu wraps around.']);
    expect(within(cards[1]).getByRole('heading', { name: 'App' })).toBeInTheDocument();
    // An update's line in the diary leads to its card.
    expect(cards[0]).toHaveAttribute('id', 'entry-update');

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/me', { preferences: { newsSeenAt: expect.any(String) } }));
  });

  it('tells a release once: its notes for all devices on one card, a type´s own on a card of its own', async () => {
    const ALL = ['fridge', 'controller', 'plug', 'fan', 'light'];
    const menu = note('device-menu-presses', { devices: ALL });
    const fridgeHome = note('fridge-home-cards', { devices: ['fridge'] });
    const update = (id: string, deviceId: string, at: string, toVersion: string, notes: ChangeNote[]) => ({
      id,
      kind: 'firmware' as const,
      at,
      deviceId,
      fromVersion: '00da26d-a',
      toVersion,
      notes,
    });
    answer(meWith(), {
      items: [
        // One release, built for each type from one commit: the fridge's build carries its own note too.
        update('fridge-update', 'device-3', '2026-12-16T09:00:00.000Z', 'eda0862-fridge', [menu, fridgeHome]),
        update('controller-update', 'device-1', '2026-12-16T08:00:00.000Z', 'eda0862-controller', [menu]),
        // Notes from before they named their types stay with the device that took them.
        update('older-update', 'device-1', '2026-12-10T08:00:00.000Z', '9c1e2f4-x', [note('Untyped.')]),
      ],
    });
    drawAt(<News />, { at: '/me/news' });

    const cards = await screen.findAllByRole('article');
    expect(cards.map(card => within(card).getByRole('heading').textContent)).toEqual(['All devices', 'Fridge module', 'Tent controller']);
    expect(within(cards[0]).getAllByRole('listitem')).toHaveLength(1);
    expect(within(cards[0]).getByText('Firmware eda0862')).toBeInTheDocument();
    // Each device's update line still finds a card that tells it.
    expect(cards[0].querySelector('#controller-update')).not.toBeNull();
    expect(cards[0]).toHaveAttribute('id', 'fridge-update');
  });

  it('says so where an update´s line leads to an update it does not list', async () => {
    answer(meWith());
    drawAt(<News />, { at: '/me/news#entry-gone' });

    expect(await screen.findByText(/^There are no notes here for this update/)).toBeInTheDocument();
    expect(await screen.findAllByRole('article')).toHaveLength(2);
  });

  it('says when there is nothing new', async () => {
    answer(meWith(), { items: [] });
    drawAt(<News />, { at: '/me/news' });

    expect(await screen.findByText('Nothing new in the last 90 days.')).toBeInTheDocument();
  });
});

describe('the notice above Start', () => {
  it('counts what is unread, leads to the page, and goes away once put away', async () => {
    answer(meWith({ createdAt: '2026-01-01T00:00:00.000Z', preferences: { ...meWith().preferences, newsSeenAt: '2026-12-05T00:00:00.000Z' } }));
    drawAt(<NewsNotice />);

    const notice = await screen.findByRole('status', { name: "What's new" });
    expect(within(notice).getByText(/^2 changes since your last visit/)).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: "See what's new" })).toHaveAttribute('href', '/me/news');

    fireEvent.click(within(notice).getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/me', { preferences: { newsSeenAt: expect.any(String) } }));
    await waitFor(() => expect(screen.queryByRole('status', { name: "What's new" })).not.toBeInTheDocument());
  });

  it('says nothing when everything was read', async () => {
    answer(meWith({ preferences: { ...meWith().preferences, newsSeenAt: '2026-12-11T00:00:00.000Z' } }));
    drawAt(<NewsNotice />);

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/news', undefined, expect.anything()));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('a device line', () => {
  const line = (over: Partial<Entry>): Entry => ({
    id: 'entry-update',
    createdAt: '2026-12-10T08:00:00.000Z',
    kind: 'note',
    occurredAt: '2026-12-10T08:00:00.000Z',
    source: 'device',
    authorId: null,
    growId: null,
    spaceId: 'space-1',
    deviceId: 'device-1',
    plantIds: [],
    cameraId: null,
    taskId: null,
    alertId: null,
    severity: null,
    text: null,
    message: { key: 'message-firmware-update-complete-with-ids', params: ['00da26d-knob-read', '9c1e2f4-rh-fix'] },
    values: { kind: 'note' },
    mediaIds: [],
    undoUntil: null,
    firmware: null,
    ...over,
  });
  const draw = (entry: Entry, newsLink = true) =>
    render(
      <MemoryRouter>
        <EntryWords entry={entry} people={[]} now={DateTime.fromISO('2026-12-10T09:00:00.000Z')} zone={null} newsLink={newsLink} />
      </MemoryRouter>,
    );

  it('names the build it was written under, quietly', () => {
    draw(line({ firmware: { id: 'fw-2', version: '9c1e2f4-rh-fix', previousId: null } }));

    expect(screen.getByTitle('9c1e2f4-rh-fix')).toHaveTextContent('Firmware 9c1e2f4');
    expect(screen.queryByRole('link', { name: 'What changed' })).not.toBeInTheDocument();
  });

  it('leads a finished update to what it changed', () => {
    draw(line({ firmware: { id: 'fw-2', version: '9c1e2f4-rh-fix', previousId: 'fw-1' } }));

    expect(screen.getByRole('link', { name: 'What changed' })).toHaveAttribute('href', '/me/news#entry-update');
  });

  it('has no link where the line is a link or a button of its own', () => {
    draw(line({ firmware: { id: 'fw-2', version: '9c1e2f4-rh-fix', previousId: 'fw-1' } }), false);

    expect(screen.queryByRole('link', { name: 'What changed' })).not.toBeInTheDocument();
  });

  it('says no build for a line a person wrote', () => {
    draw(line({ source: 'human', authorId: 'user-1', firmware: null, message: null, text: 'Watered' }));

    expect(screen.queryByText(/^Firmware /)).not.toBeInTheDocument();
  });
});
