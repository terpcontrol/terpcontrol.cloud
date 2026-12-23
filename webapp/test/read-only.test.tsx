import { waitFor } from '@testing-library/react';
import { DateTime } from 'luxon';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HomeSpaceCard } from '@fg2/shared-types/v1';
import { TabBar } from '@/app/shell/TabBar';
import { LogProvider } from '@/log/LogProvider';
import { deviceWith } from './fixtures';
import { drawAt, json } from './harness';
import { spacePage, spaceWhere, THE_HOST } from './session';
import { translate } from './translations';

vi.mock('@/api/session', async importOriginal => {
  const { ON_THE_DEMO } = await import('./session');

  return { ...(await importOriginal<object>()), mediaUrl: (id: string) => `/media/${id}`, useSession: () => ON_THE_DEMO };
});

/**
 * The demo, which may look at everything and save nothing.
 *
 * It is a whole account to walk around in, and it is shown every form of the
 * places it reads - what a grower can set is what a visitor came to see (Chris,
 * 2026-11-30). Only the save is refused, before it is sent (`api/client.ts`).
 * What Start shows it is in the Start suite.
 */

const NOW = DateTime.fromISO('2026-06-10T12:00:00.000Z');

const card: HomeSpaceCard = {
  spaceId: 'space-1',
  name: 'Tent 1',
  climates: [],
  kind: 'tent',
  roomId: null,
  deviceIds: ['device-1'],
  values: [{ metric: 'temperature', value: 25.1, measuredAt: NOW.toISO()!, state: 'live' }],
  setpoints: [],
  trend: null,
  grow: {
    growId: 'grow-1',
    name: 'Spring run',
    type: 'photoperiod',
    dayNumber: 34,
    phaseDay: 10,
    stageWeek: 2,
    stage: 'flowering',
    stagesReached: ['vegetative', 'flowering'],
    preset: null,
    isAuto: false,
    plantCount: 3,
    standingCount: 3,
    allCut: false,
    strains: ['Amnesia'],
    coverMediaId: null,
    stageGroups: [],
  },
  entries: [],
  events: [],
  latestStill: null,
  openAlerts: [],
};

const draw = (node: React.ReactNode) => drawAt(<LogProvider>{node}</LogProvider>);

beforeAll(() => translate());

describe('a session that may only look', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is offered the Log button and Steuerung beside Start, Grow and Verlauf', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/v1/, '');
        if (path === '/home') return json({ spaces: [card], followedGrows: [], people: [], layers: { diary: true } });
        if (path === '/devices') return json({ items: [deviceWith({ id: 'device-1', spaceId: 'space-1', ownerId: THE_HOST })], nextCursor: null });
        if (path === '/spaces') return json(spacePage(spaceWhere('view')));
        return json({ items: [], nextCursor: null });
      }),
    );
    const { container } = draw(<TabBar />);

    // The demo is shown the diary, the climate and the forms of both; what it saves is refused.
    await waitFor(() =>
      expect([...container.querySelectorAll('nav > *')].map(tab => tab.textContent)).toEqual(['Home', 'Grow', 'Log', 'Timeline', 'Control']),
    );
  });
});
