import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { DateTime } from 'luxon';
import { Route, Routes } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry, GrowListItem, Phase, Plant } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import { EntryDetails } from '@/log/EntryDetails';
import { LogProvider } from '@/log/LogProvider';
import { GrowHead } from '@/screens/grow/GrowPage';
import { GrowMenu } from '@/screens/grow/GrowMenu';
import { PhaseSheet } from '@/screens/grow/PhaseSheet';
import { PlantPage } from '@/screens/grow/plant/PlantPage';
import { Report } from '@/screens/grow/Report';
import { RemoveSheet } from '@/screens/space/members/RemoveSheet';
import { EntryWords } from '@/ui/EntryWords';
import { mayWithOf } from '@/ui/session-access';
import { drawAt } from './harness';
import { SIGNED_IN, spaceWhere, YOU } from './session';
import { translate } from './translations';

/**
 * A guest's grow in a place of one's own: the host runs it, reads whose it is, and is offered nothing that only the
 * guest may do - with the reason where the action is missing (Chris, 2026-12-22).
 */

vi.mock('@/api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('@/api/session', async importOriginal => {
  const session = await import('./session');
  return { ...(await importOriginal<object>()), mediaUrl: (id: string) => `/media/${id}`, useSession: () => session.SIGNED_IN };
});

const GUEST = { id: 'user-guest', handle: 'lea' };
const NOW = DateTime.now();
const ago = (days: number) => NOW.minus({ days }).toISO()!;

const phase = {
  id: 'phase-1',
  stage: 'flowering',
  preset: null,
  startedAt: ago(20),
  source: 'human',
  plantIds: null,
  deviceId: null,
  targets: null,
  setBy: null,
};
const grow = {
  id: 'grow-1',
  ownerId: GUEST.id,
  owner: GUEST,
  name: 'Spring run',
  type: 'photoperiod',
  visibility: 'private',
  slug: 'spring-run',
  scheme: null,
  phases: [phase],
  placements: [{ id: 'stay-1', spaceId: 'space-1', startedAt: ago(20), endedAt: null, plantIds: null }],
  measurements: [],
  startedAt: ago(20),
  endedAt: null,
  summary: {
    zone: null,
    dayNumber: 21,
    stage: 'flowering',
    preset: null,
    stageWeek: 3,
    isAuto: false,
    groups: [],
    locations: [{ spaceId: 'space-1', plantIds: null }],
  },
} as unknown as GrowListItem;
const plants = ['Amnesia 1', 'Amnesia 2'].map(
  (label, at) => ({ id: `plant-${at}`, growId: 'grow-1', strain: 'Amnesia', label, status: 'active', harvest: null, createdAt: ago(20) }) as Plant,
);
const line = (over: Partial<Entry>): Entry =>
  ({
    id: 'entry-1',
    createdAt: ago(1),
    kind: 'note',
    occurredAt: ago(1),
    source: 'human',
    authorId: GUEST.id,
    editedBy: null,
    growId: 'grow-1',
    spaceId: 'space-1',
    deviceId: null,
    plantIds: [],
    text: 'Leaves thinned',
    message: null,
    values: { kind: 'note' },
    mediaIds: [],
    undoUntil: null,
    ...over,
  }) as Entry;
const tent = spaceWhere('own', { name: 'Tent' });

const answers = (path: string) => {
  const page = (items: unknown[]) => ({ items, nextCursor: null });
  if (path === '/spaces') return page([tent]);
  if (path === '/grows') return page([grow]);
  if (path === '/grows/grow-1') return grow;
  if (path === '/grows/grow-1/plants') return page(plants);
  if (path === '/grows/grow-1/report')
    return { dayCount: 21, totals: { entryCount: 1, waterCount: 0, feedCount: 0, photoCount: 0 }, harvest: null, phases: [], people: [] };
  return page([]);
};

beforeAll(() => translate());
beforeEach(() => {
  vi.mocked(api.get).mockImplementation((path: string) => Promise.resolve(answers(path)) as never);
});

it('is run by the owner of the place it stands in, and owned by whose it is', () => {
  const may = mayWithOf(SIGNED_IN.user, [tent]);

  expect(may({ ownerId: GUEST.id, spaceId: tent.id })).toBe('manage');
  expect(may({ ownerId: YOU, spaceId: tent.id })).toBe('own');
});

describe('its page', () => {
  it('says whose it is, and at the foot of its menu who can delete and share it', () => {
    drawAt(
      <LogProvider>
        <GrowHead grow={grow} plants={plants} spaces={[tent]}>
          <GrowMenu grow={grow} plants={plants} spaces={[tent]} mayManage mayOwn={false} />
        </GrowHead>
      </LogProvider>,
    );
    expect(screen.getByRole('button', { name: /by @lea/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'More about Spring run' }));
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete grow' })).not.toBeInTheDocument();
    expect(screen.getByText('Only @lea can delete or share this grow.')).toBeInTheDocument();
  });

  /** At 390 px it wraps under "Woche 1", whose taps it took. jsdom lays nothing out, so the rule is read from the sheet. */
  it('keeps the tap area of whose it is off the line above', () => {
    drawAt(
      <LogProvider>
        <GrowHead grow={grow} plants={plants} spaces={[tent]}>
          {null}
        </GrowHead>
      </LogProvider>,
    );
    expect(screen.getByRole('button', { name: /by @lea/ }).parentElement).toHaveClass(/whose/);

    const sheet = readFileSync(resolve(__dirname, '../src/screens/grow/GrowPage.module.css'), 'utf8');
    expect(sheet).toMatch(/\.whose button \{[^}]*margin-top: 0;[^}]*padding-top: 0;/);
    expect(sheet).toMatch(/\.whose button::after \{[^}]*top: 0;/);
  });

  it('offers to take back a phase the host set, and not one somebody else did', async () => {
    const by = (setBy: string, id: string) => ({ ...phase, id, setBy }) as Phase;
    drawAt(
      <LogProvider>
        <PhaseSheet grow={{ ...grow, phases: [by(GUEST.id, 'phase-1'), by(YOU, 'phase-2')] }} onClose={() => undefined} />
      </LogProvider>,
    );

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Withdraw' })).toHaveLength(1));
    expect(screen.getAllByRole('button', { name: 'Correct' })).toHaveLength(2);
  });

  it('says in the report who can export it', async () => {
    drawAt(
      <LogProvider>
        <Report grow={grow} spaces={[tent]} mayOwn={false} now={NOW} chapters={[]} films={[]} picturesTo="/grow/pictures" diaryTo="/grow" />
      </LogProvider>,
    );

    expect(await screen.findByText('Only @lea can export this grow.')).toBeInTheDocument();
  });

  it('offers a plant´s moves, and not to take the plant out', async () => {
    drawAt(
      <LogProvider>
        <Routes>
          <Route path="/grows/:growId/plants/:plantId" element={<PlantPage />} />
        </Routes>
      </LogProvider>,
      { at: '/grows/grow-1/plants/plant-0' },
    );
    fireEvent.click(await screen.findByRole('button', { name: /^More for / }));

    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete plant' })).not.toBeInTheDocument());
  });
});

describe('a line of its diary', () => {
  const target = {
    key: 'entry:entry-1',
    label: 'Spring run',
    growId: 'grow-1',
    spaceId: 'space-1',
    plantIds: [],
    dayNumber: 20,
    standsIn: 'space-1',
  };
  const opened = async (entry: Entry) => {
    drawAt(
      <LogProvider>
        <EntryDetails kind="note" target={target} entry={entry} at={null} onClose={() => undefined} />
      </LogProvider>,
    );
    await screen.findByDisplayValue('Leaves thinned');
  };

  it('is deleted by the host only where it is their own', async () => {
    await opened(line({}));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete this entry' })).not.toBeInTheDocument());

    cleanup();
    await opened(line({ authorId: YOU }));
    expect(screen.getByRole('button', { name: 'Delete this entry' })).toBeInTheDocument();
  });

  it('names who changed it, where that was not its author', () => {
    const said = (editedBy: string | null, authorId = GUEST.id) => {
      cleanup();
      drawAt(
        <p data-testid="line">
          <EntryWords entry={line({ editedBy, authorId })} people={[GUEST]} zone={null} />
        </p>,
      );
      return screen.getByTestId('line').textContent;
    };

    expect(said(null)).not.toContain('changed by');
    expect(said(YOU)).toContain('changed by you');
    expect(said(GUEST.id, YOU)).toContain('changed by lea');
  });
});

it('is named where its owner is taken out of the place, as staying', async () => {
  const leaving = {
    spaceId: 'space-1',
    userId: GUEST.id,
    name: GUEST.handle,
    place: 'Tent',
    room: null,
    ofRoom: false,
    inviteId: null,
    isYou: false,
  };
  drawAt(
    <LogProvider>
      <RemoveSheet leaving={leaving} now={NOW} onClose={() => undefined} />
    </LogProvider>,
  );

  expect(await screen.findByText(/The grow Spring run stays here/)).toBeInTheDocument();
});
