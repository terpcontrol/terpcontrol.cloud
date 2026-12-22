import { fireEvent, screen, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrowListItem, ShareLink } from '@fg2/shared-types/v1';
import { ShareSheet } from '@/screens/grow/ShareSheet';
import { drawAt } from './harness';
import { translate } from './translations';

/**
 * The owner's half of sharing: the address the diary gets, and the keys handed
 * out to it.
 *
 * What matters here is that every link says what it lets through - which days,
 * whether pictures are part of it, how often it has been opened and what
 * stopped it - and that a link which has stopped keeps its row rather than
 * disappearing, because it is still a fact about what was sent out.
 */

const calls = vi.hoisted(() => ({
  visibility: [] as unknown[],
  revoked: [] as string[],
  removed: [] as string[],
  created: [] as { range: { startsAt: string | null; endsAt: string | null } }[],
}));

/** The zone the account keeps, which is the zone a day the grower types is read in. */
const account = vi.hoisted(() => ({ zone: null as string | null }));

vi.mock('@/api/account', async importOriginal => {
  const me = () => ({ data: account.zone === null ? undefined : { preferences: { timezone: account.zone } } });
  return { ...(await importOriginal<object>()), useMe: me, useAccountMe: me };
});

const mutation = (record?: (value: never) => void) => ({
  mutate: (value: never, options?: { onSuccess?: () => void; onSettled?: () => void }) => {
    record?.(value);
    options?.onSuccess?.();
    options?.onSettled?.();
  },
  isPending: false,
  error: null,
});

/** What the sheet's writes answer with. */
const told = vi.hoisted(() => [] as { label: string; undo: unknown }[]);

vi.mock('@/log/log-context', async importOriginal => ({
  ...(await importOriginal<object>()),
  useLog: () => ({ tell: (toast: { label: string; undo: unknown }) => told.push(toast) }),
}));

const links = vi.hoisted(() => ({ items: [] as unknown[] }));

vi.mock('@/api/sharing', () => ({
  useShareLinks: () => ({ data: { items: links.items, nextCursor: null }, isPending: false }),
  useCreateShareLink: () => mutation(body => calls.created.push(body)),
  useUpdateShareLink: () => mutation(),
  useRevokeShareLink: () => mutation(id => calls.revoked.push(id)),
  useDeleteShareLink: () => mutation(id => calls.removed.push(id)),
}));

vi.mock('@/api/grows', async importOriginal => ({
  ...(await importOriginal<object>()),
  useUpdateGrow: () => mutation(body => calls.visibility.push(body)),
}));

/**
 * The sheet reads the wall clock, because a link's counters age against it, so
 * the ages here are relative to now and the fixed dates sit at midday - where
 * no timezone can move them onto the day before. The clock itself is held on
 * one day, at midday where the suite runs: a fixed date is only on the side of
 * now its case says it is - a link that runs out on 10 October has not run out
 * yet - while the wall clock has not overtaken it. Only Date is faked, so every
 * timer still runs.
 */
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(DateTime.fromISO('2026-09-24T12:00:00').toJSDate());
afterAll(() => vi.useRealTimers());

const NOW = DateTime.now();

const grow = {
  id: 'grow-1',
  name: 'Spring run',
  slug: 'spring-run',
  visibility: 'public',
} as GrowListItem;

const link = (over: Partial<ShareLink>): ShareLink => ({
  id: 'link-1',
  createdAt: NOW.minus({ days: 3 }).toISO()!,
  token: 'abcdef',
  kind: 'view',
  subject: { type: 'grow', id: 'grow-1' },
  range: { startsAt: '2026-09-01T12:00:00.000Z', endsAt: null },
  includeCameras: true,
  createdBy: 'user-1',
  expiresAt: null,
  revokedAt: null,
  state: { openCount: 3, lastOpenedAt: NOW.minus({ hours: 2 }).toISO()! },
  ...over,
});

const draw = () => drawAt(<ShareSheet grow={grow} onClose={() => undefined} />);

beforeAll(() => translate());

beforeEach(() => {
  calls.visibility = [];
  calls.revoked = [];
  calls.removed = [];
  calls.created = [];
  told.length = 0;
  account.zone = null;
  links.items = [link({})];
});

describe('the share sheet', () => {
  it('offers the diary’s own address while the page is on, and takes the page back on the same switch', () => {
    draw();

    expect(screen.getByText(/\/g\/spring-run$/)).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Public page' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(toggle);
    expect(calls.visibility).toEqual([{ visibility: 'private' }]);
  });

  it('says of every link which days it reaches, whether pictures are part of it and how often it has been opened', () => {
    links.items = [link({ expiresAt: '2026-10-10T12:00:00.000Z' })];
    draw();

    expect(screen.getByText(/\/shared\/abcdef$/)).toBeInTheDocument();
    expect(screen.getByText(/from 1 Sep 2026 · with pictures · opened 3 times · last 2 h ago · runs out 10 Oct 2026/)).toBeInTheDocument();
  });

  it('keeps a revoked link listed with the day it stopped, and offers neither its address nor a way to change it', () => {
    links.items = [link({ revokedAt: '2026-09-17T12:00:00.000Z', includeCameras: false })];
    draw();

    const row = screen.getByText(/without pictures/).closest('li')!;
    expect(row).toHaveAttribute('data-dead', 'true');
    expect(row).toHaveTextContent('revoked 17 Sep 2026');
    expect(within(row).queryByRole('button', { name: 'Copy the link' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('lists the links that open before those that stopped', () => {
    links.items = [link({ id: 'gone', revokedAt: '2026-09-17T12:00:00.000Z' }), link({ id: 'open' })];
    draw();

    const rows = screen.getAllByText(/with pictures/).map(line => line.closest('li')?.dataset.dead);
    expect(rows).toEqual(['false', 'true']);
  });

  it('ends a link where it stands once it was asked, and offers no way to forget one that still works', () => {
    draw();

    expect(screen.queryByRole('button', { name: 'Forget' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    // Nothing starts a link again, so revoking is asked first, with the one danger yes.
    expect(calls.revoked).toEqual([]);
    expect(screen.getByText(/^Revoke the link now\?/)).toBeInTheDocument();
    const yes = screen.getByRole('button', { name: 'Revoke' });
    expect(yes.className).toMatch(/dangerFilled/);
    fireEvent.click(yes);
    expect(calls.revoked).toEqual(['link-1']);
    expect(calls.removed).toEqual([]);
    // Every write answers: the revoke with a toast naming the grow, which nothing takes back.
    expect(told).toEqual([{ label: 'Link revoked · Spring run', undo: null }]);
  });

  /** The address in the app's face and broken only after a slash, as the invite link and the list of every link set it. */
  it('sets a link´s address and the page´s in the app´s face, broken only after a slash', () => {
    draw();

    for (const address of [screen.getByText(/\/shared\/abcdef$/), screen.getByText(/\/g\/spring-run$/)]) {
      expect(address.querySelectorAll('wbr').length).toBeGreaterThan(0);
      expect(address.className).toMatch(/address/);
    }
  });

  it('forgets a link only once it has stopped, revoked or run out', () => {
    links.items = [
      link({ revokedAt: '2026-09-17T12:00:00.000Z' }),
      link({ id: 'link-2', token: 'ranout', expiresAt: NOW.minus({ days: 2 }).toISO()! }),
    ];
    draw();

    const forget = screen.getAllByRole('button', { name: 'Forget' });
    expect(forget).toHaveLength(2);
    forget.forEach(button => fireEvent.click(button));
    expect(calls.removed).toEqual(['link-1', 'link-2']);
    expect(told.map(toast => toast.label)).toEqual(['Link forgotten · Spring run', 'Link forgotten · Spring run']);
  });

  /**
   * A window typed as two days is two of the grower's days. Cut at the
   * browser's midnight instead, a link asked for 1 to 23 September went out as
   * 31 August 22:00 to 23 September 21:59 - it carried the tail of a day that
   * was left out, diary lines and all, and dropped the tail of one that was
   * put in, while the row above it named the window in the account's zone and
   * so disagreed with the link it described.
   */
  const typeAWindow = (from: string, to: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'New link' }));
    fireEvent.change(screen.getByLabelText(/^From/, { selector: 'input' }), { target: { value: from } });
    fireEvent.change(screen.getByLabelText(/^To/, { selector: 'input' }), { target: { value: to } });
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  };

  it('cuts a link´s window at the account´s own midnights', () => {
    account.zone = 'UTC';
    draw();

    typeAWindow('2026-09-01', '2026-09-23');

    expect(calls.created).toHaveLength(1);
    expect(calls.created[0].range).toEqual({ startsAt: '2026-09-01T00:00:00.000Z', endsAt: '2026-09-23T23:59:59.999Z' });
  });

  it('follows the account east as well, rather than the browser it is typed on', () => {
    account.zone = 'Europe/Berlin';
    draw();

    typeAWindow('2026-09-01', '2026-09-23');

    // Two hours ahead of UTC in September, so the grower's first midnight is
    // 22:00 the evening before it - which is right, because it is their day.
    expect(calls.created[0].range).toEqual({ startsAt: '2026-08-31T22:00:00.000Z', endsAt: '2026-09-23T21:59:59.999Z' });
  });

  it('makes no link while a day is typed by half', () => {
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'New link' }));
    const to = screen.getByLabelText(/^To/, { selector: 'input' });
    Object.defineProperty(to, 'validity', { configurable: true, value: { badInput: true } });
    fireEvent.blur(to);

    expect(screen.getByRole('button', { name: 'Create link' })).toBeDisabled();
    expect(to).toBeInvalid();
    expect(calls.created).toEqual([]);
  });

  /** An end brings the place's climate curves into a diary's link, and only the link's title said so, afterwards. */
  it('says what an end brings into a grow´s link, once it has one', () => {
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'New link' }));
    const brings = 'With an end, the link also shows the place’s curves from that time.';
    expect(screen.queryByText(brings)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^To/, { selector: 'input' }), { target: { value: '2026-09-23' } });

    expect(screen.getByText(brings)).toBeInTheDocument();
  });

  it('shows a link´s stored window back as the days it was typed as', () => {
    account.zone = 'Europe/Berlin';
    links.items = [link({ range: { startsAt: '2026-08-31T22:00:00.000Z', endsAt: '2026-09-23T21:59:59.999Z' } })];
    draw();

    fireEvent.click(screen.getByRole('button', { name: 'Change' }));

    expect((screen.getByLabelText(/^From/, { selector: 'input' }) as HTMLInputElement).value).toBe('2026-09-01');
    expect((screen.getByLabelText(/^To/, { selector: 'input' }) as HTMLInputElement).value).toBe('2026-09-23');
  });

  it('changes a link by its window and its pictures, and never by what it points at', () => {
    draw();

    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getAllByLabelText(/From|To|Expires/, { selector: 'input' })).toHaveLength(3);
    expect(screen.getByRole('switch', { name: 'Camera pictures' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('Spring run', { selector: 'select' })).not.toBeInTheDocument();
  });

  it('leaves out the links of other grows, because this sheet is about this diary', () => {
    links.items = [link({}), link({ id: 'link-2', token: 'zzz', subject: { type: 'grow', id: 'grow-2' } })];
    draw();

    expect(screen.getByText(/\/shared\/abcdef$/)).toBeInTheDocument();
    expect(screen.queryByText(/\/shared\/zzz$/)).not.toBeInTheDocument();
  });
});
