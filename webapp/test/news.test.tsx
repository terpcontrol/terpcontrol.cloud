import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import i18next from 'i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeNote, Entry, FirmwareChanges, Me, News as NewsAnswer } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import { NewsNotice } from '@/app/shell/NewsNotice';
import { News } from '@/screens/me/news/News';
import { daysOf, firstDays, unreadOf } from '@/screens/me/news/news-rules';
import { notesInOrder, shortBuild } from '@/ui/builds';
import { ChangeNotes } from '@/ui/ChangeNotes';
import { EntryWords } from '@/ui/EntryWords';
import { FirmwareChanges as Changes } from '@/ui/FirmwareChanges';
import { drawAt } from './harness';
import { meWith } from './session';
import { translate } from './translations';

/**
 * What's new: the app's releases with the notes growers read, a short list per
 * day. What is unread is what went live after the page was last opened - or,
 * never opened, after the account was made - and opening the page or putting
 * the notice away marks it read. Notes that matter come first, whatever order
 * they were written in. What a firmware update brought is read from its line.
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
      id: 'app-2026-12-10T08:00:00.000Z',
      at: '2026-12-10T08:00:00.000Z',
      notes: [
        note('The diary shows pictures in a row.', { type: 'new' }),
        note('Sign-in links expire after an hour.', { type: 'security', important: true, action: 'Sign in again on shared computers.' }),
      ],
    },
    { id: 'app-2026-12-01T00:00:00.000Z', at: '2026-12-01T00:00:00.000Z', notes: [note('Charts open on the last 24 hours.')] },
  ],
};

/** What the update of the line below changed against the build the device ran before. */
const SINCE_PREVIOUS: FirmwareChanges = {
  direction: 'newer',
  since: 'previous',
  from: { id: 'fw-1', version: '00da26d-knob-read', createdAt: '2026-12-01T08:00:00.000Z' },
  to: { id: 'fw-2', version: '9c1e2f4-rh-fix', createdAt: '2026-12-09T08:00:00.000Z' },
  notes: [note('Humidity no longer reads 0 %.', { type: 'fixed', important: true }), note('The knob menu wraps around.')],
};
const OWN: FirmwareChanges = {
  direction: 'unknown',
  since: 'own',
  from: null,
  to: SINCE_PREVIOUS.from!,
  notes: [note('The knob is read by interrupt.', { type: 'new' })],
};

const answer = (me: Me, news: NewsAnswer = NEWS) =>
  vi.mocked(api.get).mockImplementation((path: string, query?: unknown) => {
    if (path === '/me') return Promise.resolve(me) as never;
    if (path === '/news') return Promise.resolve(news) as never;
    if (path === '/devices/device-1/firmwares/fw-2/changes' && (query as { since?: string })?.since === 'previous')
      return Promise.resolve(SINCE_PREVIOUS) as never;
    if (path.endsWith('/changes')) return Promise.resolve({ ...OWN, to: path.includes('fw-1') ? OWN.to : SINCE_PREVIOUS.to }) as never;
    return Promise.resolve({ items: [], nextCursor: null }) as never;
  });

beforeAll(() => translate());
beforeEach(() => vi.mocked(api.patch).mockImplementation((_path: string, body: unknown) => Promise.resolve(body) as never));
afterEach(() => vi.clearAllMocks());

describe('what is unread', () => {
  const items = NEWS.items;

  it('counts a change once, also when a later release published it again in new words', () => {
    const again = [{ at: '2026-12-12T08:00:00.000Z', notes: [items[1].notes[0]] }, ...items];
    expect(unreadOf(again, null, '2026-01-01T00:00:00.000Z')).toBe(unreadOf(items, null, '2026-01-01T00:00:00.000Z'));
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

  it('read in the app´s language, and in English where they have no translation', async () => {
    const notes = [
      note('Pair again.', { action: 'Unpair once.', translations: { de: { text: 'Kopple neu.', action: 'Einmal trennen.' } } }),
      note('Only English.', { action: 'Do it.', translations: { es: { text: 'Solo inglés.', action: null } } }),
    ];
    await translate(['en', 'de'], 'de');
    const drawn = drawAt(<ChangeNotes notes={notes} />);
    try {
      expect(screen.getByText('Kopple neu.')).toHaveAttribute('lang', 'de');
      expect(screen.getByText('Einmal trennen.')).toHaveAttribute('lang', 'de');
      expect(screen.getByText('Only English.')).toHaveAttribute('lang', 'en');
      expect(screen.getByText('Do it.')).toHaveAttribute('lang', 'en');
      expect(screen.queryByText('Pair again.')).not.toBeInTheDocument();
    } finally {
      drawn.unmount();
      await i18next.changeLanguage('en');
    }
  });

  it('name a build by the commit it was made from', () => {
    expect(shortBuild('00da26d-knob-read-by-interrupt')).toBe('00da26d');
    expect(shortBuild('a1b2c3d')).toBe('a1b2c3d');
    expect(shortBuild('Summer build')).toBe('Summer build');
    expect(shortBuild('a-rather-long-hand-named-build')).toBe('a-rather-long…');
  });
});

describe("the What's new page", () => {
  it('lists the app´s changes by day, what matters first, and marks them read', async () => {
    answer(meWith({ preferences: { ...meWith().preferences, newsSeenAt: null } }));
    drawAt(<News />, { at: '/me/news' });

    const days = await screen.findAllByRole('region');
    expect(days.map(day => within(day).getByRole('heading').textContent)).toEqual(['10 Dec 2026', '1 Dec 2026']);
    expect(
      within(days[0])
        .getAllByRole('listitem')
        .map(item => item.textContent),
    ).toEqual([
      'ImportantSign-in links expire after an hour.To do once: Sign in again on shared computers.',
      'NewThe diary shows pictures in a row.',
    ]);
    expect(within(days[1]).getByRole('listitem')).toHaveTextContent('ChangedCharts open on the last 24 hours.');
    expect(screen.queryByText(/Firmware/)).not.toBeInTheDocument();

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/me', { preferences: { newsSeenAt: expect.any(String) } }));
  });

  it('tells the releases of one day as one list, a change once with its newest words', () => {
    const days = daysOf(
      [
        { id: 'a', at: '2026-12-10T18:00:00.000Z', notes: [note('charts', { text: 'Charts, said better.' })] },
        { id: 'b', at: '2026-12-10T08:00:00.000Z', notes: [note('diary'), note('sign-in', { important: true })] },
        { id: 'c', at: '2026-12-02T08:00:00.000Z', notes: [note('charts', { text: 'Charts.' })] },
      ],
      'Europe/Berlin',
    );

    expect(days).toEqual([
      {
        day: '2026-12-10',
        notes: [
          expect.objectContaining({ id: 'sign-in' }),
          expect.objectContaining({ text: 'Charts, said better.' }),
          expect.objectContaining({ id: 'diary' }),
        ],
      },
    ]);
  });

  it('shows the newest days first and the earlier ones when asked', async () => {
    const day = (date: string, count: number) => ({
      id: `app-${date}`,
      at: `${date}T08:00:00.000Z`,
      notes: Array.from({ length: count }, (_, index) => note(`${date}-${index}`)),
    });
    const news = { items: [day('2026-12-16', 3), day('2026-12-12', 4), day('2026-12-05', 2)] };
    expect(firstDays(daysOf(news.items, null))).toBe(2);
    // The newest day is whole, however long it is.
    expect(firstDays(daysOf([day('2026-12-16', 12), day('2026-12-12', 1)], null))).toBe(1);

    answer(meWith(), news);
    drawAt(<News />, { at: '/me/news' });

    expect(await screen.findAllByRole('region')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier changes' }));
    expect(screen.getAllByRole('region')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Show earlier changes' })).not.toBeInTheDocument();
  });

  it('says when there is nothing new', async () => {
    answer(meWith(), { items: [] });
    drawAt(<News />, { at: '/me/news' });

    expect(await screen.findByText('Nothing new in the app in the last 90 days.')).toBeInTheDocument();
  });
});

describe('the notice above Start', () => {
  it('counts what is unread, leads to the page, and goes away once put away', async () => {
    answer(meWith({ createdAt: '2026-01-01T00:00:00.000Z', preferences: { ...meWith().preferences, newsSeenAt: '2026-12-05T00:00:00.000Z' } }));
    drawAt(<NewsNotice />);

    const notice = await screen.findByRole('status', { name: "What's new" });
    expect(within(notice).getByText('2 changes in the app since your last visit.')).toBeInTheDocument();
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
    editedBy: null,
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
  const draw = (entry: Entry, buildLinks = true) => {
    answer(meWith());
    return drawAt(<EntryWords entry={entry} people={[]} now={DateTime.fromISO('2026-12-10T09:00:00.000Z')} zone={null} buildLinks={buildLinks} />);
  };

  it('names the build it was written under, quietly, as the way to that build´s own notes', async () => {
    draw(line({ firmware: { id: 'fw-2', version: '9c1e2f4-rh-fix', previousId: null } }));

    expect(screen.queryByRole('button', { name: 'What changed' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Firmware 9c1e2f4' }));

    const sheet = await screen.findByRole('dialog', { name: 'Firmware changes' });
    expect(await within(sheet).findByRole('heading', { name: 'Firmware 9c1e2f4' })).toBeInTheDocument();
    expect(within(sheet).getByText("This version's own changes")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/devices/device-1/firmwares/fw-2/changes', { since: 'own' }, expect.anything());
    // The one build shown is no way to itself.
    expect(within(sheet).queryByRole('button', { name: /9c1e2f4/ })).not.toBeInTheDocument();
  });

  it('opens, from a finished update, what it changed against the build before, each build the way to its own notes', async () => {
    draw(line({ firmware: { id: 'fw-2', version: '9c1e2f4-rh-fix', previousId: 'fw-1' } }));

    fireEvent.click(screen.getByRole('button', { name: 'What changed' }));
    const sheet = await screen.findByRole('dialog', { name: 'Firmware changes' });
    expect(await within(sheet).findByText('Since the version the device ran before')).toBeInTheDocument();
    expect(within(sheet).getByRole('heading', { level: 3 })).toHaveTextContent(
      "Firmware 00da26d, this version's own changes → 9c1e2f4, this version's own changes",
    );
    expect(
      within(sheet)
        .getAllByRole('listitem')
        .map(item => item.textContent),
    ).toEqual(['ImportantHumidity no longer reads 0 %.', 'ChangedThe knob menu wraps around.']);
    expect(api.get).toHaveBeenCalledWith('/devices/device-1/firmwares/fw-2/changes', { since: 'previous', previous: 'fw-1' }, expect.anything());

    // A build named in the title opens its own notes in the sheet's place, with the way back.
    fireEvent.click(within(sheet).getByRole('button', { name: /^00da26d/ }));
    expect(await within(sheet).findByText('The knob is read by interrupt.')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/devices/device-1/firmwares/fw-1/changes', { since: 'own' }, expect.anything());
    fireEvent.click(within(sheet).getByRole('button', { name: 'Back to the choices' }));
    expect(await within(sheet).findByText('Since the version the device ran before')).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says of an update that went back to an older version what went away with it', async () => {
    draw(line({ firmware: { id: 'fw-1', version: '00da26d-knob-read', previousId: 'fw-2' } }));
    const back: FirmwareChanges = { ...SINCE_PREVIOUS, direction: 'older', from: SINCE_PREVIOUS.to, to: SINCE_PREVIOUS.from! };
    vi.mocked(api.get).mockImplementation((path: string) => Promise.resolve(path.endsWith('/changes') ? back : meWith()) as never);

    fireEvent.click(screen.getByRole('button', { name: 'What changed' }));
    const sheet = await screen.findByRole('dialog', { name: 'Firmware changes' });
    expect(await within(sheet).findByText('Went back to an older version: what went away')).toBeInTheDocument();
    expect(within(sheet).getByText('The knob menu wraps around.')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/devices/device-1/firmwares/fw-1/changes', { since: 'previous', previous: 'fw-2' }, expect.anything());
  });

  it('opens nothing where the line is a link or a button of its own', () => {
    draw(line({ firmware: { id: 'fw-2', version: '9c1e2f4-rh-fix', previousId: 'fw-1' } }), false);

    expect(screen.getByTitle('9c1e2f4-rh-fix')).toHaveTextContent('Firmware 9c1e2f4');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says no build for a line a person wrote', () => {
    draw(line({ source: 'human', authorId: 'user-1', firmware: null, message: null, text: 'Watered' }));

    expect(screen.queryByText(/^Firmware /)).not.toBeInTheDocument();
  });
});

describe('what choosing a version changes', () => {
  it('is counted against the build the device runs now, not one it ran before', async () => {
    const build = (id: string, day: string) => ({ id, version: `${id}-x`, createdAt: `2026-12-${day}T08:00:00.000Z` });
    // The device ran the picked build; it went back to an older one, and the picked build is asked about again.
    const answers: Record<string, FirmwareChanges> = {
      'fw-3': { direction: 'same', since: 'running', from: build('fw-3', '12'), to: build('fw-3', '12'), notes: [] },
      'fw-1': {
        direction: 'newer',
        since: 'running',
        from: build('fw-1', '05'),
        to: build('fw-3', '12'),
        notes: [note('Came after the build it runs.')],
      },
    };
    let running = 'fw-3';
    vi.mocked(api.get).mockImplementation(
      (path: string) => (path.endsWith('/changes') ? Promise.resolve(answers[running]) : Promise.resolve(meWith())) as never,
    );
    const asked = () => vi.mocked(api.get).mock.calls.filter(([path]) => String(path).endsWith('/changes')).length;

    const drawn = drawAt(<Changes deviceId="device-1" firmwareId="fw-3" runningId={running} />);
    await waitFor(() => expect(asked()).toBe(1));
    running = 'fw-1';
    drawn.rerender(<Changes deviceId="device-1" firmwareId="fw-3" runningId={running} />);

    const changes = await screen.findByRole('region', { name: 'What you get' });
    expect(within(changes).getByRole('heading')).toHaveTextContent(/^Firmware fw-1.* → fw-3/);
    expect(within(changes).getByText('Came after the build it runs.')).toBeInTheDocument();
    expect(asked()).toBe(2);
  });
});
