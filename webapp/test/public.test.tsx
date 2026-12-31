import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import { Route, Routes } from 'react-router';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Entry, GrowChapter, GrowDiaryDay, GrowDiaryWeek, PublicGrowPage, SpaceOverview } from '@fg2/shared-types/v1';
import { publicAddress, publicPicture } from '@/api/public';
import { session } from '@/api/session';
import { Diary } from '@/screens/public/Diary';
import { FollowButton } from '@/screens/public/FollowButton';
import { PublicGrowRoute } from '@/screens/public/PublicGrowRoute';
import { PublicProfileRoute } from '@/screens/public/PublicProfileRoute';
import { SharedRoute } from '@/screens/public/SharedRoute';
import { SharedSpace } from '@/screens/public/SharedSpace';
import { windowIsCurrent } from '@/screens/public/window';
import { ThemeProvider } from '@/theme/ThemeProvider';
import pageState from '@/ui/PageState.module.css';
import { in2026 } from './fixtures';
import { drawAt, json } from './harness';
import { growOf } from './place-wire';
import { translate } from './translations';

/**
 * A diary read by somebody who is not in it.
 *
 * What is checked here is what a stranger is owed: the page stands on its own
 * with no session anywhere near it, every picture on it is addressed by the
 * diary's own public route rather than with a token nobody has, no line carries
 * the name of whoever wrote it, and a page built for a window that has closed
 * says how old it is instead of reading as today.
 */

const state = vi.hoisted(() => ({ session: null as unknown }));

// A chart is a canvas, which jsdom has not got.
vi.mock('@/charts/Chart', () => ({ Chart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} /> }));

vi.mock('@/api/session', async importOriginal => ({
  ...(await importOriginal<object>()),
  useSession: () => state.session,
}));

const NOW = DateTime.fromISO('2026-09-19T12:00:00.000Z');
const at = (daysAgo: number, hour = 10) => NOW.minus({ days: daysAgo }).set({ hour }).toISO()!;

const entry = (over: Partial<Entry>): Entry => ({
  id: 'e1',
  createdAt: at(1),
  kind: 'water',
  occurredAt: at(1),
  source: 'human',
  authorId: 'user-anna',
  editedBy: null,
  growId: 'grow-1',
  spaceId: 'space-1',
  deviceId: null,
  plantIds: [],
  cameraId: null,
  taskId: null,
  alertId: null,
  severity: null,
  text: null,
  message: null,
  values: { kind: 'water', litres: 2, readings: [] },
  mediaIds: [],
  undoUntil: null,
  firmware: null,
  ...over,
});

/** A day as a reader from outside is answered it: how it was and what was done, nothing the devices did, no share. */
const day = (back: number, over: Partial<GrowDiaryDay> = {}): GrowDiaryDay => ({
  date: NOW.minus({ days: back }).toISODate()!,
  dayNumber: 35 - back,
  startsAt: at(back, 0),
  endsAt: back === 0 ? at(0, 12) : at(back - 1, 0),
  still: null,
  climate: { temperature: 23.6, humidity: 60.2, inBandFraction: null },
  events: [],
  entries: [],
  ...over,
});

const week: GrowDiaryWeek = {
  weekNumber: 5,
  dayFrom: 29,
  dayTo: 35,
  stage: 'flowering',
  preset: 'late_flowering',
  stageWeek: 1,
  film: null,
  days: [
    day(0, { still: { mediaId: 'media-1', cameraId: 'cam-1', capturedAt: at(0) } }),
    day(1, { entries: [entry({ authorId: null })] }),
    day(2, { entries: [entry({ id: 'e2', kind: 'training', authorId: null, text: 'Defoliated', occurredAt: at(2), values: { kind: 'training' } })] }),
  ],
};

const page: PublicGrowPage = {
  slug: 'spring-run',
  growId: 'grow-1',
  name: 'Spring run',
  description: 'Three plants under 400 W.',
  type: 'photoperiod',
  author: { handle: 'mia', bio: 'Two tents in a Berlin flat.', avatarMediaId: 'avatar-1' },
  startedAt: at(34),
  endedAt: null,
  dayNumber: 35,
  stage: 'flowering',
  preset: 'late_flowering',
  // Day 35 is the grow's week 5; the stage it names began two weeks ago.
  stageWeek: 2,
  allCut: false,
  stageGroups: [],
  plantCount: 3,
  strains: ['Amnesia', 'Gelato'],
  coverMediaId: 'cover-1',
  filmMediaId: null,
  // The window of a public diary still running reaches now.
  range: { startsAt: at(34), endsAt: NOW.toISO()! },
  includeCameras: true,
  readingNames: [{ key: 'runoff_ec', name: 'Runoff EC', unit: 'mS/cm' }],
  plants: [],
  plantList: null,
  scheme: null,
  schemeWeek: null,
  chapters: [],
  films: [],
  weeks: [week],
  weeksCursor: null,
  harvest: null,
  totals: { entryCount: 37, waterCount: 9, feedCount: 9, photoCount: 2 },
};

const chapter = (over: Partial<GrowChapter>): GrowChapter => ({
  phaseId: 'phase-1',
  stage: 'vegetative',
  preset: null,
  dayFrom: 1,
  dayTo: 20,
  split: null,
  coverMediaId: 'veg-cover',
  films: [],
  ...over,
});

/** The same diary with two phases behind it, its plants and its scheme shown. */
const phased: PublicGrowPage = {
  ...page,
  slug: 'phased',
  plantList: [{ id: 'plant-1', label: 'B1', strain: 'Amnesia', status: 'active', stage: 'flowering' }],
  scheme: {
    origin: { type: 'own', schemeId: 'scheme-1' },
    plantType: '',
    strength: 0.8,
    waterEc: null,
    flipWeek: 4,
    edited: false,
    grid: [{ week: 5, targetEc: null, amounts: [{ productKey: 'bloom', name: 'Bloom', amount: 2, unit: 'ml/l' }] }],
  } as unknown as PublicGrowPage['scheme'],
  schemeWeek: 5,
  chapters: [
    chapter({ films: [{ mediaId: 'veg-film', dayFrom: 1, dayTo: 7, lengthSeconds: 20 }] }),
    chapter({ phaseId: 'phase-2', stage: 'flowering', preset: 'late_flowering', dayFrom: 21, dayTo: null, coverMediaId: null }),
  ],
};

/** What the tabs of a diary read from outside ask for, each under the diary's own address - or the link's. */
const asked: string[] = [];
const inside = {
  weeks: {
    items: [
      {
        ...week,
        weekNumber: 1,
        dayFrom: 1,
        dayTo: 7,
        days: [{ ...day(34), entries: [entry({ id: 'first', authorId: null, text: 'First leaves' })] }],
      },
    ],
    nextCursor: null,
  },
  pictures: {
    items: [
      {
        ...week,
        weekNumber: 1,
        dayFrom: 1,
        dayTo: 7,
        days: [{ ...day(34), still: { mediaId: 'first-still', cameraId: 'cam-1', capturedAt: at(34) } }],
      },
    ],
    nextCursor: null,
  },
  report: {
    startedAt: at(34),
    endedAt: null,
    dayCount: 35,
    totals: { entryCount: 37, waterCount: 9, feedCount: 8, photoCount: 2 },
    harvest: null,
    people: [],
    phases: [
      {
        phaseId: 'phase-1',
        stage: 'vegetative',
        preset: null,
        startedAt: at(34),
        endedAt: at(14),
        dayFrom: 1,
        dayTo: 20,
        dayCount: 20,
        spaceIds: null,
        coverMediaId: 'veg-cover',
        films: [{ mediaId: 'veg-film', dayFrom: 1, dayTo: 7, lengthSeconds: 20 }],
        climate: [],
        lightHours: null,
        inBandPercent: null,
        waterCount: 3,
        feedCount: 2,
        training: [],
      },
    ],
  },
};
const readInside = (url: URL): Response | null => {
  const path = url.pathname.replace(/^\/v1/, '');
  const tab = /^\/(?:public\/grows\/phased|shared\/phased-token)(?:\/(weeks|pictures|report))?$/.exec(path);
  if (!tab) return null;
  asked.push(`${path}${url.search}`);
  if (tab[1]) return json(inside[tab[1] as keyof typeof inside]);
  return path.startsWith('/shared')
    ? json({ kind: 'view', range: page.range, includeCameras: true, expiresAt: null, subject: { type: 'grow', grow: phased, curves: [] } })
    : json(phased);
};

/**
 * The two public addresses as a browser meets them: the diary at its own, where
 * a reader may follow it, and a link onto the same diary, which carries no id
 * and therefore nothing to follow.
 */
/** What a place's Timeline answers a link: the tent, and not the hardware or the grows that stood in it. */
const sharedTimeline = {
  spaceId: 'space-1',
  name: 'Tent 1',
  kind: 'tent',
  range: '24h',
  growId: null,
  dayFrom: null,
  dayTo: null,
  startsAt: NOW.minus({ hours: 24 }).toISO()!,
  endsAt: NOW.toISO()!,
  stepSeconds: 180,
  deviceIds: null,
  panels: [
    {
      metric: 'temperature',
      points: [24, 12, 0].map(hours => ({ measuredAt: NOW.minus({ hours }).toISO()!, value: 24.5 })),
      targets: [],
    },
  ],
  lastReadingAt: null,
  nights: [],
  silences: [],
  alarms: [],
  outputs: [],
  events: [],
  stretches: [],
  deviceChanges: [],
  devices: [],
  machineEvents: { shown: 0, total: 0 },
  grows: [],
  readingNames: [],
  cameras: [],
  people: [],
};

/** The window the last read of a Timeline asked for. */
const askedWindow = () => {
  const asked = vi
    .mocked(fetchStub)
    .mock.calls.map(call => new URL(String(call[0]), 'http://localhost'))
    .filter(url => url.pathname.endsWith('/timeline'))
    .at(-1);
  return [asked?.searchParams.get('from'), asked?.searchParams.get('to')];
};

/**
 * A link made for a stretch shows that stretch and nothing else (`SharedTimeline`'s bounds): its label names it, its
 * axis ends at its end, "now" is never said, and no chip or arrow offers a stretch the link does not hold - only the
 * zoom stays, and it goes no wider than the window.
 */
const expectWindowOnly = async (section: HTMLElement, label: string) => {
  await waitFor(() => expect(within(section).getByRole('group', { name: 'Move and zoom the window' })).toHaveTextContent(label));
  expect(within(section).queryByRole('group', { name: 'Range' })).not.toBeInTheDocument();
  for (const name of [/earlier/, /later/, /before/i, /after/i, /^Now$/, '1 h', '6 h', 'Choose range'])
    expect(within(section).queryByRole('button', { name })).not.toBeInTheDocument();
  expect(section).not.toHaveTextContent(/\bnow\b/i);
  expect(within(section).getByRole('button', { name: 'Zoom out' })).toBeDisabled();
};

/** Every read made through a link, with the token it carried. */
const reads: { path: string; share: string | null }[] = [];

const fetchStub = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
  const url = new URL(String(input), 'http://localhost');
  const path = url.pathname.replace(/^\/v1/, '');
  reads.push({ path, share: url.searchParams.get('share') });

  if (path === '/spaces/space-1/timeline') {
    const [from, to] = [url.searchParams.get('from'), url.searchParams.get('to')];
    return json({ ...sharedTimeline, range: url.searchParams.get('range'), ...(from && to ? { startsAt: from, endsAt: to } : {}) });
  }

  const inside = readInside(url);
  if (inside) return inside;
  if (path === `/public/grows/${page.slug}`) return json(page);
  if (path === '/shared/a-token') {
    return json({
      kind: 'view',
      range: page.range,
      includeCameras: true,
      expiresAt: null,
      subject: { type: 'grow', grow: page, curves: [] },
    });
  }
  // A link onto the whole of a grow that has ended.
  if (path === '/shared/ended-token') {
    const range = { startsAt: null, endsAt: null };
    return json({
      kind: 'view',
      range,
      includeCameras: true,
      expiresAt: null,
      subject: { type: 'grow', grow: { ...page, range, endedAt: at(1) }, curves: [] },
    });
  }
  // A link made from Verlauf for a stretch of two days: the grow stood in one place through it.
  if (path === '/shared/stretch-token') {
    const range = { startsAt: at(3, 0), endsAt: at(1, 0) };
    return json({
      kind: 'view',
      range,
      includeCameras: true,
      expiresAt: null,
      subject: { type: 'grow', grow: { ...page, range }, curves: [{ spaceId: 'space-1', name: 'Tent 1', range }] },
    });
  }
  if (path === '/follows') return json({ items: [], nextCursor: null });
  if (path === '/public/users/mia') {
    return json({
      author: page.author,
      grows: [
        {
          growId: 'grow-2',
          slug: 'seriotica',
          name: 'Seriotica',
          handle: 'mia',
          dayNumber: 218,
          stage: 'curing',
          endedAt: '2026-08-24T15:31:56.000Z',
          coverMediaId: null,
          updatedAt: at(83),
          updatedBy: 'entry',
        },
        {
          growId: 'grow-3',
          slug: 'critic-kush',
          name: 'Critic Kush',
          handle: 'mia',
          dayNumber: 22,
          stage: 'vegetative',
          endedAt: null,
          coverMediaId: null,
          updatedAt: DateTime.now().minus({ minutes: 5 }).toISO()!,
          updatedBy: 'picture',
        },
      ],
    });
  }

  return json({ code: 'not_found' }, 404);
});

const drawRoute = (at: string, path: string, element: React.ReactNode) => {
  vi.stubGlobal('fetch', fetchStub);

  return drawAt(
    <ThemeProvider>
      <Routes>
        <Route path={path} element={element} />
      </Routes>
    </ThemeProvider>,
    { at },
  );
};

beforeAll(async () => {
  const { SIGNED_OUT } = await import('./session');
  state.session = SIGNED_OUT;

  await translate();
});

describe('a public diary', () => {
  it('stands on its own for a reader with no session: what it is, who it is by, and what has been done to it', () => {
    drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);

    expect(screen.getByRole('heading', { name: 'Spring run' })).toBeInTheDocument();
    expect(screen.getByText('@mia')).toBeInTheDocument();
    expect(screen.getByText('Two tents in a Berlin flat.')).toBeInTheDocument();
    expect(screen.getByText('Three plants under 400 W.')).toBeInTheDocument();
    expect(screen.getByText(/Late flower · week 2 · Amnesia, Gelato · 3 plants · photoperiod · since/)).toBeInTheDocument();

    // And the diary by the day, as the grower's own page draws it: how each day was.
    expect(screen.getByRole('article', { name: 'Today · Day 35' })).toHaveTextContent('Ø 23.6 °C · 60 %');
    // The page opens on its cover, which is the newest picture: today's card keeps its picture small rather than showing it wide a second time.
    expect(screen.getByRole('article', { name: 'Today · Day 35' })).not.toHaveAttribute('data-lead');
  });

  /** A diary whose last plant hung in the dryer read "Late flower · week 2" to everybody but its owner. */
  it('says of a running grow that it is split or all cut, as its owner reads it, and nothing of the sort once it ended', () => {
    const facts = (over: Partial<PublicGrowPage>) => {
      const drawn = drawAt(<Diary page={{ ...page, ...over }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
      const said = screen.getByText(/Amnesia, Gelato · /).textContent;
      drawn.unmount();
      return said;
    };
    const split = [
      { stage: 'flowering' as const, plantCount: 2 },
      { stage: 'vegetative' as const, plantCount: 1 },
    ];

    expect(facts({ stageGroups: split })).toMatch(/^Late flower · 2 of 3 plants · Amnesia, Gelato/);
    // The counts kept hidden, the stage most of it is in is all there is to say.
    expect(facts({ plantCount: null, stageGroups: split.map(group => ({ ...group, plantCount: null })) })).toMatch(/^Late flower · week 2 · Amnesia/);
    expect(facts({ plantCount: null, allCut: true })).toMatch(/^Every plant harvested · Amnesia, Gelato/);
    expect(facts({ allCut: true, endedAt: at(1) })).toMatch(/^Late flower · week 2 · Amnesia/);
  });

  it('opens on the newest picture where the grow has no cover, and on no picture box where it has no picture', () => {
    const { unmount } = drawAt(<Diary page={{ ...page, coverMediaId: null }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.getByRole('img', { name: 'Spring run, cover picture' })).toHaveAttribute(
      'src',
      expect.stringContaining('/v1/public/grows/spring-run/media/media-1'),
    );
    unmount();

    const bare = { ...week, days: week.days.map(one => ({ ...one, still: null })) };
    const { container } = drawAt(
      <Diary page={{ ...page, coverMediaId: null, weeks: [bare] }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />,
    );
    expect(screen.queryByRole('img', { name: 'Spring run, cover picture' })).not.toBeInTheDocument();
    // Not an empty frame with a leaf either: the avatar is the only frame the page draws.
    expect(container.querySelectorAll('[data-empty="true"]')).toHaveLength(0);
  });

  it('addresses every picture by the diary’s own public route, which carries no token of any kind', () => {
    drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);

    const sources = screen.getAllByRole('img').map(image => image.getAttribute('src') ?? '');
    expect(sources.some(source => source.includes('/v1/public/grows/spring-run/media/cover-1'))).toBe(true);
    expect(sources.some(source => source.includes('/v1/public/grows/spring-run/media/media-1'))).toBe(true);
    expect(sources.every(source => !source.includes('token='))).toBe(true);
  });

  it('names nobody on its lines: the diary has one author, and the people an answer names are not a stranger’s', () => {
    drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);

    expect(screen.getByText('Defoliated')).toBeInTheDocument();
    expect(screen.queryByText('someone')).not.toBeInTheDocument();
    expect(screen.queryByText('you')).not.toBeInTheDocument();
  });

  it('leaves out a harvest weight its owner keeps rather than dashing it out', () => {
    drawAt(
      <Diary
        page={{ ...page, harvest: { harvestedAt: at(1), wetWeightG: null, dryWeightG: 412, plantIds: [] } }}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
      />,
    );

    expect(screen.getByText(/dry 412 g/)).toBeInTheDocument();
    expect(screen.queryByText(/wet/)).not.toBeInTheDocument();
  });

  /** One plant of three cut is that plant's harvest, not the grow's: the grow is harvested when its last plant is. */
  it('names the plants a harvest is of while others still grow, and says only that it is a part where it may not name them', () => {
    const cut = { harvestedAt: at(1), wetWeightG: 60, dryWeightG: null, plantIds: ['plant-2'] };
    const plants = [1, 2, 3].map(n => ({ id: `plant-${n}`, growId: 'grow-1', label: `B${n}` }));
    const { unmount } = drawAt(<Diary page={{ ...page, plants, harvest: cut }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.getByText(/^B2 harvested · /)).toBeInTheDocument();
    unmount();

    drawAt(<Diary page={{ ...page, plants: [], harvest: cut }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.getByText(/^Partly harvested · /)).toBeInTheDocument();
    expect(screen.queryByText(/^Harvested/)).not.toBeInTheDocument();
  });

  it('says its day as it is read, the word before the figure', () => {
    drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);

    expect(screen.getAllByText('35')[0].previousElementSibling).toHaveTextContent(/^day$/);
  });

  it('offers the weeks from before the ones it was given, and nothing where the diary fits on its page', () => {
    const asked = vi.fn();
    const older: GrowDiaryWeek = {
      ...week,
      weekNumber: 4,
      dayFrom: 22,
      dayTo: 28,
      days: [day(8, { entries: [entry({ id: 'e8', authorId: null })] })],
    };

    const { rerender } = drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.queryByRole('button', { name: 'Earlier weeks' })).not.toBeInTheDocument();

    rerender(
      <Diary
        page={page}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
        earlier={{ weeks: [older], more: asked, pending: false }}
      />,
    );

    // The weeks the page carried and the ones asked for afterwards read as one
    // diary, newest first, and the control is still there because there is more.
    expect(screen.getAllByRole('article', { name: /Day/ }).map(card => card.getAttribute('aria-label'))).toEqual([
      'Today · Day 35',
      'Yesterday · Day 34',
      'Thursday · Day 33',
    ]);
    expect(screen.getByRole('button', { name: /^Day 27/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Earlier weeks' }));
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('calls the last day of a grow that is over its final day, as the owner´s own page does', () => {
    // The figure is frozen at the day the grow ended, and the facts line right
    // under it already says the diary ran to August: "day" there reads as a
    // count still going up.
    const { unmount } = drawAt(<Diary page={{ ...page, endedAt: at(0) }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.getByText('final day')).toBeInTheDocument();
    unmount();

    // A link whose window closed before the grow did is inside a diary that has
    // not ended, which is the same end the week cards on the page are drawn to.
    drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.getByText('day')).toBeInTheDocument();
    expect(screen.queryByText('final day')).not.toBeInTheDocument();
  });

  it('counts the week of the stage it has just named, not the week of the whole grow', () => {
    // The line reads "<stage> · week N", and the card two hundred pixels below
    // it repeats the stage week in its own pill: a reader given the grow week
    // there is told a grow has been curing for as long as it has been alive.
    drawAt(
      <Diary
        page={{ ...page, stage: 'curing', preset: null, dayNumber: 218, stageWeek: 12 }}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
      />,
    );

    expect(screen.getByText(/Curing · week 12 ·/)).toBeInTheDocument();
    expect(screen.queryByText(/Curing · week 32/)).not.toBeInTheDocument();
  });

  it('says the stage alone where the grow has entered no phase, rather than a week of nothing', () => {
    drawAt(
      <Diary
        page={{ ...page, stage: null, preset: null, dayNumber: null, stageWeek: null }}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
      />,
    );

    expect(screen.getByText(/^No phase yet · Amnesia, Gelato/)).toBeInTheDocument();
  });

  it('says how long a grow ran that ended without a phase, rather than that none has come yet', () => {
    drawAt(
      <Diary
        page={{ ...page, stage: null, preset: null, dayNumber: 19, stageWeek: null, endedAt: NOW.toISO() }}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
      />,
    );

    expect(screen.getByText(/^19 days · Amnesia, Gelato/)).toBeInTheDocument();
    expect(screen.queryByText(/No phase yet/)).not.toBeInTheDocument();
  });

  it('names a reading by what the grow calls it, not by its key', () => {
    const measured = entry({ authorId: null, values: { kind: 'water', litres: 2, readings: [{ key: 'runoff_ec', value: 1.8, plantId: null }] } });
    drawAt(
      <Diary
        page={{ ...page, weeks: [{ ...week, days: [day(0, { entries: [measured] })] }] }}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
      />,
    );

    expect(screen.getByRole('article', { name: 'Today · Day 35' })).toHaveTextContent(/Runoff EC 1\.8 mS\/cm/);
    expect(screen.queryByText(/runoff_ec/)).not.toBeInTheDocument();
  });

  it('leaves its lines inert, because a stranger corrects nothing and has no sheet to be offered one in', () => {
    drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);

    expect(screen.getByText('Defoliated')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Defoliated/ })).not.toBeInTheDocument();
    // Nor does a picture lead into the account: it opens where it stands.
    expect(screen.queryByRole('link', { name: /Camera picture/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Camera picture of day 35/ })[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('has no today in a diary that is over, or that a link stopped short of: its days are dates', () => {
    const { unmount } = drawAt(<Diary page={{ ...page, endedAt: at(0) }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.queryByRole('article', { name: /^Today/ })).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Sat 19 Sep · Day 35' })).toBeInTheDocument();
    unmount();

    drawAt(
      <Diary page={{ ...page, range: { startsAt: at(34), endsAt: at(1, 12) } }} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />,
    );
    expect(screen.queryByRole('article', { name: /^Today/ })).not.toBeInTheDocument();
  });

  it('links to the author only where they published a profile, because a handle with none leads nowhere', () => {
    const { rerender } = drawAt(<Diary page={page} address={publicAddress(page.slug)} base="/g/spring-run" now={NOW} />);
    expect(screen.getByRole('link', { name: /@mia/ })).toHaveAttribute('href', '/@mia');

    rerender(
      <Diary
        page={{ ...page, author: { handle: 'mia', bio: null, avatarMediaId: null } }}
        address={publicAddress(page.slug)}
        base="/g/spring-run"
        now={NOW}
      />,
    );
    expect(screen.queryByRole('link', { name: /@mia/ })).not.toBeInTheDocument();
  });
});

/** The page a stranger opens is the grower's own page, less what changes something: every tab, entered by the phases. */
describe('the tabs of a diary read from outside', () => {
  const open = (at: string) => {
    asked.length = 0;
    return at.startsWith('/g/') ? drawRoute(at, '/g/:slug/:tab?', <PublicGrowRoute />) : drawRoute(at, '/shared/:token/:tab?', <SharedRoute />);
  };

  it('are the grower´s own, under the diary´s address and under a link', async () => {
    const { unmount } = open('/g/phased');
    const names = async () => within(await screen.findByRole('navigation', { name: 'Grow page' })).getAllByRole('link');
    expect((await names()).map(tab => tab.getAttribute('href'))).toEqual([
      '/g/phased',
      '/g/phased/pictures',
      '/g/phased/plants',
      '/g/phased/feeding',
      '/g/phased/report',
    ]);
    unmount();

    open('/shared/phased-token');
    expect((await names()).map(tab => tab.getAttribute('href'))[1]).toBe('/shared/phased-token/pictures');
  });

  it('leave out what the owner hides, and lead an address to it back to the diary', async () => {
    drawRoute('/g/spring-run/plants', '/g/:slug/:tab?', <PublicGrowRoute />);

    expect(await screen.findByRole('article', { name: /Day 35/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Plants' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Feeding' })).not.toBeInTheDocument();
  });

  it('reach the first weeks in one tap, and take the phase along to its pictures', async () => {
    open('/g/phased');
    fireEvent.click(await screen.findByRole('button', { name: 'Veg Day 1 to 20' }));

    expect(await screen.findByText('First leaves')).toBeInTheDocument();
    expect(asked).toContain('/public/grows/phased/weeks?dayFrom=1&dayTo=20&limit=8');
    expect(screen.getByRole('button', { name: 'Veg Day 1 to 20' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('link', { name: 'Pictures' }));
    await waitFor(() => expect(asked).toContain('/public/grows/phased/pictures?dayFrom=1&dayTo=20&limit=8'));
    // Nobody's photos are the stranger's own.
    expect(await screen.findByRole('button', { name: 'Photos' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Your photos' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /day 1$/i }));
    expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute('src', publicPicture('phased')('first-still', 1200));
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /cover|entry/i })).not.toBeInTheDocument();
  });

  it('say of a phase without photos that it has none of those, not that it has no pictures', async () => {
    open('/g/phased/pictures?show=photos&chapter=phase-1');

    expect(await screen.findByText('No photos in this phase')).toBeInTheDocument();
  });

  it('name the weeks of a phase by their days, as the phase is over the page', async () => {
    open('/g/phased/pictures?chapter=phase-1');
    expect(await screen.findByRole('heading', { name: 'Day 1 to 7' })).toBeInTheDocument();
  });

  it('tell a link that ended earlier of no week that is this one, and of no whole grow', async () => {
    const opened = (range: PublicGrowPage['range']) =>
      drawAt(<Diary page={{ ...phased, range }} address={publicAddress('phased')} base="/g/phased" tab="feeding" now={NOW} />, { at: '/' });
    const { unmount } = opened(page.range);
    expect(await screen.findByText('Scheme week 5 is this week.')).toBeInTheDocument();
    unmount();
    opened({ startsAt: null, endsAt: at(10) });
    expect(await screen.findByText('Bloom')).toBeInTheDocument();
    expect(screen.queryByText(/is this week/)).not.toBeInTheDocument();
  });

  it('call everything a link for a stretch of days leads to by that, and a grow read whole the whole grow', () => {
    const first = (over: Partial<PublicGrowPage>) => {
      const { unmount } = drawAt(<Diary page={{ ...phased, ...over }} address={publicAddress('phased')} base="/g/phased" now={NOW} />, { at: '/' });
      const said = within(screen.getByRole('list', { name: 'Phases of the grow' }))
        .getAllByRole('button')[0]
        .textContent.trim();
      unmount();
      return said;
    };
    expect(first({})).toBe('Whole grow');
    expect(first({ range: { startsAt: null, endsAt: at(10) }, endedAt: at(10) })).toBe('Whole grow');
    expect(first({ range: { startsAt: null, endsAt: at(10) } })).toBe('Everything');
    expect(first({ range: { startsAt: at(20), endsAt: NOW.toISO()! } })).toBe('Everything');
  });

  it('play a phase´s film through the address the page was read at', async () => {
    open('/shared/phased-token');
    fireEvent.click(await screen.findByRole('button', { name: 'Play film: Veg' }));

    const film = screen.getByRole('dialog', { name: 'Veg · Day 1 to 7' }).querySelector('video');
    expect(film?.getAttribute('src')).toContain('/v1/media/veg-film/content?share=phased-token');
    // One film has no arrows beside it, and is still reached with the keyboard, to pause and wind it.
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }).focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(film).toHaveFocus();
  });

  it('list the plants and the scheme with nothing to change on them', async () => {
    const { unmount } = open('/g/phased/plants');
    expect(await screen.findByText('B1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /B1/ })).not.toBeInTheDocument();
    unmount();

    open('/g/phased/feeding');
    expect(await screen.findByText('Bloom')).toBeInTheDocument();
    expect(screen.getByText(/strength 80 %/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add product' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('tell the report with the owner´s five figures, each chapter with its film and the way to its days, and no export', async () => {
    open('/g/phased/report');

    expect(await screen.findByText('37')).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in the diary: Veg' })).toHaveAttribute('href', '/g/phased?chapter=phase-1');
    expect(screen.getByRole('button', { name: 'Play film: Veg' })).toBeInTheDocument();
    // The reader's window opens after the grow began, so all of it is not the whole grow.
    expect(screen.getByRole('button', { name: 'Play film: Everything' })).toBeInTheDocument();
    expect(screen.queryByText('Export')).not.toBeInTheDocument();
  });

  it('open the diary at its top from a chapter far down the report', async () => {
    const scrolled = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    onTestFinished(() => {
      scrolled.mockRestore();
      window.scrollY = 0;
    });
    open('/g/phased/report');
    const link = await screen.findByRole('link', { name: 'Open in the diary: Veg' });
    window.scrollY = 600;
    fireEvent.click(link);

    await waitFor(() => expect(scrolled).toHaveBeenCalledWith(0, 0));
  });
});

describe('a public profile', () => {
  it('says of a diary that is over that it is over, which its own page says one click away', async () => {
    drawRoute('/@mia', '/:handle', <PublicProfileRoute />);

    // The final day and the day it finished on, beside the age of its last
    // line - three different figures, and the card used to draw the first and
    // the third as if the grow were still running.
    expect(await screen.findByText(/Day 218 · Curing · ended 24 Aug 2026 · entry \d+ d ago/)).toBeInTheDocument();
  });

  /** "vor 20 T" stood under a grow whose camera had taken a picture that morning: the age is of the newest sign of life, named. */
  it('dates a running grow by its newest picture or reading and says which', async () => {
    drawRoute('/@mia', '/:handle', <PublicProfileRoute />);

    expect(await screen.findByText(/^Day 22 · Veg · picture [45] min ago$/)).toBeInTheDocument();
  });
});

describe('an address nothing is at, signed out', () => {
  /** It was headed "Terp Control" and offered "Home" beside the frame's own "Open the app": two ways to one place. */
  it('names itself in the tab and offers the frame´s one way back', () => {
    drawRoute('/nothing-here', '/:handle', <PublicProfileRoute />);

    expect(screen.getByRole('heading', { name: 'Nothing at this address' })).toBeInTheDocument();
    expect(document.title).toBe('Nothing at this address · Terp Control');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });
});

describe('how old a page says it is', () => {
  it('is now while the window still reaches the present, and a dated snapshot once it does not', () => {
    expect(windowIsCurrent(null, NOW)).toBe(true);
    expect(windowIsCurrent(NOW.minus({ minutes: 1 }).toISO()!, NOW)).toBe(true);
    expect(windowIsCurrent(NOW.minus({ days: 7 }).toISO()!, NOW)).toBe(false);
  });
});

describe('a tent behind a link', () => {
  const sharedSpace = (measuredAt: string): SpaceOverview => ({
    spaceId: 'space-1',
    name: 'Tent 1',
    climates: [],
    kind: 'tent',
    roomId: null,
    deviceIds: null,
    // The server called it live when it answered, which is what a page held
    // open for an hour goes on carrying.
    values: [{ metric: 'temperature', value: 25.1, measuredAt, state: 'live' }],
    setpoints: [{ metric: 'temperature', value: 25, band: 1 }],
    targets: null,
    verdict: {
      deviceId: null,
      startsAt: at(1),
      endsAt: at(0),
      forSeconds: 86_400,
      stepSeconds: 120,
      rating: null,
      inBandFraction: null,
      metrics: [],
      actuators: [],
      trend: null,
    },
    grows: [],
    cameras: [],
    entries: [],
    events: [],
    readingNames: [],
    devices: [],
    plants: [],
    openAlerts: [],
    people: [],
  });

  it('dims a reading that has stopped moving, however fresh the answer said it was', () => {
    const { unmount } = drawAt(
      <SharedSpace space={sharedSpace(NOW.minus({ minutes: 1 }).toISO()!)} token="a-token" picture={publicPicture('spring-run')} now={NOW} />,
    );

    expect(screen.getByText('25.1').closest('[data-age]')).toHaveAttribute('data-age', 'live');
    unmount();

    drawAt(<SharedSpace space={sharedSpace(at(4))} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    // The pill above the tiles already aged it; the tiles under it kept saying live - and said no age of their own.
    const tile = screen.getByText('25.1').closest('[data-age]');
    expect(tile).toHaveAttribute('data-age', 'offline');
    expect(tile).toHaveTextContent(/last value \d\d:\d\d$|last value \d+ \w+ \d\d:\d\d$/);
  });

  /** A tent called "Zelt" read "Zelt" again under its name: the kind is said where the name does not say it. */
  it('says the kind of a place only where its name does not', () => {
    const { unmount } = drawAt(
      <SharedSpace space={{ ...sharedSpace(at(0)), grows: [] }} token="a-token" picture={publicPicture('spring-run')} now={NOW} />,
    );
    expect(screen.queryByText('Tent', { exact: true })).not.toBeInTheDocument();
    unmount();

    drawAt(
      <SharedSpace space={{ ...sharedSpace(at(0)), name: 'Mothers', grows: [] }} token="a-token" picture={publicPicture('spring-run')} now={NOW} />,
    );
    expect(screen.getByText('Tent', { exact: true })).toBeInTheDocument();
  });

  /**
   * A window that has closed has no "now", so the answer carries no values -
   * and read as a tent without readings, the page said nothing was ever
   * reported while the answer held the window's last day.
   */
  it('shows the last day of a window that has closed rather than saying nothing was reported', () => {
    const closed = sharedSpace(at(30));
    const space: SpaceOverview = {
      ...closed,
      values: [],
      verdict: {
        ...closed.verdict,
        startsAt: at(31),
        endsAt: at(30),
        metrics: [
          {
            metric: 'temperature',
            rating: null,
            minValue: 20.8,
            maxValue: 29,
            averageValue: 26.9,
            dayBand: null,
            nightBand: null,
            inBandSeconds: 0,
            outOfBandSeconds: 0,
            excursions: [],
          },
        ],
      },
    };

    drawAt(<SharedSpace space={space} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    expect(screen.queryByText('Nothing reported yet')).not.toBeInTheDocument();
    expect(screen.getByText(/^Last day of this window/)).toBeInTheDocument();
    expect(screen.getByText('26.9')).toBeInTheDocument();
    expect(screen.getByText('20.8 – 29.0')).toBeInTheDocument();
  });

  it('draws the place’s Timeline for the link, over a day, a week or a month, and offers no way into the app', async () => {
    vi.stubGlobal('fetch', fetchStub);
    reads.length = 0;
    drawAt(<SharedSpace space={sharedSpace(NOW.minus({ minutes: 1 }).toISO()!)} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    expect(await screen.findByRole('group', { name: 'Range' })).toBeInTheDocument();
    const chips = within(screen.getByRole('group', { name: 'Range' })).getAllByRole('button');
    expect(chips.map(chip => chip.textContent)).toEqual(['1 h', '24 h', '30 d', 'Choose range']);
    expect(screen.queryByRole('link', { name: /Charts/ })).not.toBeInTheDocument();
    await waitFor(() => expect(reads).toContainEqual({ path: '/spaces/space-1/timeline', share: 'a-token' }));
    // The link has no session, so nothing a session would read is asked for.
    expect(reads.some(read => read.path === '/devices' || read.path.startsWith('/grows'))).toBe(false);

    // The week is a tap away in "Choose range"; a link has no grow to offer there.
    fireEvent.click(screen.getByRole('button', { name: 'Choose range' }));
    const sheet = await screen.findByRole('dialog', { name: 'Choose range' });
    expect(within(sheet).queryByRole('button', { name: 'Grow' })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole('group', { name: 'Phase' })).not.toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: '7 d' }));
    await waitFor(() => expect(fetchStub).toHaveBeenLastCalledWith(expect.stringContaining('range=7d'), expect.anything()));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '30 d' }));
    await waitFor(() => expect(fetchStub).toHaveBeenLastCalledWith(expect.stringContaining('range=30d'), expect.anything()));
    vi.unstubAllGlobals();
  });

  it('holds its Timeline inside the window of a link made for a stretch, and a zoom inside it', async () => {
    vi.stubGlobal('fetch', fetchStub);
    const range = { startsAt: at(3, 0), endsAt: at(1, 0) };
    drawAt(<SharedSpace space={sharedSpace(at(1, 0))} token="a-token" picture={publicPicture('spring-run')} now={NOW} range={range} />);

    const section = (await screen.findByRole('heading', { name: 'Timeline' })).closest('section')!;
    await waitFor(() => expect(askedWindow()).toEqual([range.startsAt, range.endsAt].map(one => new Date(one).toISOString())));
    await expectWindowOnly(section, `${in2026('16 Sep')} to ${in2026('17 Sep')}`);

    fireEvent.click(within(section).getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(askedWindow()).not.toEqual([range.startsAt, range.endsAt].map(one => new Date(one).toISOString())));
    const [from, to] = askedWindow().map(one => new Date(one!).getTime());
    expect(from).toBeGreaterThanOrEqual(new Date(range.startsAt).getTime());
    expect(to).toBeLessThanOrEqual(new Date(range.endsAt).getTime());
    vi.unstubAllGlobals();
  });

  /**
   * "Licht 80 % · Licht 2 80 %" on a link onto a place whose controller lit at 80 % and its lamp module at 100 %: a
   * link is told neither lamp's device, and both strips, keyed alike, read the reading's level.
   */
  it('reads each lamp of the place at its own level on a link, numbered, the reading onto its own lamp', async () => {
    const light = (level: number) => ({
      output: 'light',
      deviceId: null,
      spans: [{ startsAt: sharedTimeline.startsAt, endsAt: sharedTimeline.endsAt }],
      heardUntil: sharedTimeline.endsAt,
      points: [12, 6, 0].map(hours => ({ measuredAt: NOW.minus({ hours }).toISO()!, heard: 12, on: 12, level })),
    });
    const measuredAt = NOW.minus({ seconds: 20 }).toISO()!;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      if (new URL(String(input), 'http://localhost').pathname.endsWith('/timeline'))
        return json({
          ...sharedTimeline,
          outputs: [light(100), { ...light(80), reading: true }],
          reading: {
            measuredAt,
            values: [{ metric: 'temperature', value: 24.5, measuredAt, state: 'live' }],
            outputs: [{ output: 'light', on: true, level: 80 }],
          },
        });
      return fetchStub(input);
    });
    drawAt(<SharedSpace space={sharedSpace(measuredAt)} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    const card = await screen.findByRole('region', { name: 'Cursor' });
    await waitFor(() => expect(card).toHaveTextContent('Light 1 100 %'));
    expect(card).toHaveTextContent('Light 2 80 %');
    vi.unstubAllGlobals();
  });

  /** "−", "+" and "Anpassen" stood beside "Nothing measures here": a link's whole window with no curve has nothing to zoom into or tick. */
  it('offers no zoom and no Adjust in a link`s window where nothing was ever measured', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/timeline')) {
        const [from, to] = [url.searchParams.get('from'), url.searchParams.get('to')];
        return json({ ...sharedTimeline, panels: [], outputs: [], lastReadingAt: null, startsAt: from, endsAt: to });
      }
      return fetchStub(input);
    });
    const range = { startsAt: at(3, 0), endsAt: at(1, 0) };
    drawAt(<SharedSpace space={sharedSpace(at(1, 0))} token="a-token" picture={publicPicture('spring-run')} now={NOW} range={range} />);

    const section = (await screen.findByRole('heading', { name: 'Timeline' })).closest('section')!;
    await waitFor(() => expect(within(section).getByText(/No device measures here/)).toBeInTheDocument());
    for (const name of ['Zoom in', 'Zoom out', 'Adjust']) expect(within(section).queryByRole('button', { name })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('explains the day’s in-band share where it states it', () => {
    const shown = sharedSpace(NOW.minus({ minutes: 1 }).toISO()!);
    const space: SpaceOverview = { ...shown, verdict: { ...shown.verdict, rating: 'good', inBandFraction: 0.93 } };

    drawAt(<SharedSpace space={space} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    expect(screen.getByRole('button', { name: '93 % in band' })).toHaveAccessibleDescription(/^The share of the last 24 hours/);
  });

  /**
   * "Zuletzt" is the diary's own line, as Start draws it: no name on it, the day it was written, and its
   * pictures counted in the line, which is the way to them at the link's own addresses.
   */
  /** The diary is what a link shows off: a line's pictures stand in it as thumbnails, each the way to itself. */
  it('says its latest lines as the diary does, draws a line´s pictures in it and opens them through the link', () => {
    const space: SpaceOverview = {
      ...sharedSpace(at(0)),
      entries: [entry({ id: 'e-photo', kind: 'photo', values: { kind: 'photo' }, text: 'The canopy from above', mediaIds: ['one', 'two'] })],
    };

    drawAt(<SharedSpace space={space} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    const latest = within(screen.getByRole('region', { name: 'Latest' }));
    const line = latest.getByRole('listitem');
    expect(line).toHaveTextContent(/^yesterdayPhoto: The canopy from above$/);
    expect(line.textContent).not.toMatch(/anna/);
    expect(within(line).getByRole('img', { name: 'Picture 1 of 2' })).toHaveAttribute('src', publicPicture('spring-run')('one', 200));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(within(line).getByRole('img', { name: 'Picture 2 of 2' }));
    const viewer = screen.getByRole('dialog');
    expect(viewer).toHaveAccessibleName('Picture 2 of 2');
    expect(viewer.querySelector('img')).toHaveAttribute('src', publicPicture('spring-run')('two', 1200));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Previous picture' }));
    expect(viewer.querySelector('img')).toHaveAttribute('src', publicPicture('spring-run')('one', 1200));
  });

  /** A line about one plant of several said nothing of which; the link names it as the diary does, by the names the answer carries. */
  it('names the plants a line is about where the answer names the grow´s plants, and none where it does not', () => {
    const plants = [
      { id: 'p1', growId: 'grow-1', label: 'A1' },
      { id: 'p2', growId: 'grow-1', label: 'B2' },
      { id: 'p3', growId: 'grow-1', label: 'C3' },
    ];
    const watered = entry({ id: 'e-b2', plantIds: ['p2'] });
    const drawn = drawAt(
      <SharedSpace space={{ ...sharedSpace(at(0)), entries: [watered], plants }} token="a-token" picture={publicPicture('spring-run')} now={NOW} />,
    );

    expect(within(screen.getByRole('region', { name: 'Latest' })).getByRole('listitem')).toHaveTextContent(/B2/);
    drawn.unmount();

    // The counts hidden, the answer names no plants and the line names none.
    drawAt(
      <SharedSpace
        space={{ ...sharedSpace(at(0)), entries: [{ ...watered, plantIds: [] }], plants: [] }}
        token="a-token"
        picture={publicPicture('spring-run')}
        now={NOW}
      />,
    );
    expect(within(screen.getByRole('region', { name: 'Latest' })).getByRole('listitem')).not.toHaveTextContent(/B2/);
  });

  /** A place's link with two grows: the owner's lines said whose they were, the reader's said nothing. */
  it('says of each grow there whether it is split or all cut, as the place´s own card does', () => {
    const cut = { ...growOf({ growId: 'grow-cut', name: 'Haze' }), plantCount: null, standingCount: null, allCut: true };
    const split = growOf({
      growId: 'grow-split',
      name: 'Kush',
      stageGroups: [
        { stage: 'flowering', plantCount: 2 },
        { stage: 'vegetative', plantCount: 1 },
      ],
    });
    drawAt(<SharedSpace space={{ ...sharedSpace(at(0)), grows: [cut, split] }} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    const row = (name: string) => screen.getByText(name).closest('li');
    expect(row('Haze')).toHaveTextContent('Day 29 · Every plant harvested');
    expect(row('Haze')).not.toHaveTextContent('Flower');
    expect(row('Kush')).toHaveTextContent('Day 29 · Flower · 2 of 3 plants');
  });

  it('names the grow of each line where two grow in the place, and none beside one', () => {
    const grow = (growId: string, name: string) => ({
      growId,
      name,
      dayNumber: 4,
      stage: null,
      strains: [],
      plantCount: 0,
      allCut: false,
      stageGroups: [],
    });
    const lines = [
      entry({ id: 'e-first', growId: 'grow-1', text: 'In the first', occurredAt: at(0, 2) }),
      entry({ id: 'e-second', growId: 'grow-2', text: 'In the second', occurredAt: at(0, 1) }),
    ];
    const drawn = drawAt(
      <SharedSpace
        space={{ ...sharedSpace(at(0)), entries: lines, grows: [grow('grow-1', 'Erstgrow'), grow('grow-2', 'Zweitgrow')] as never }}
        token="a-token"
        picture={publicPicture('spring-run')}
        now={NOW}
      />,
    );

    const said = within(screen.getByRole('region', { name: 'Latest' })).getAllByRole('listitem');
    expect(said.find(line => /In the first/.test(line.textContent ?? ''))).toHaveTextContent(/Erstgrow/);
    expect(said.find(line => /In the second/.test(line.textContent ?? ''))).toHaveTextContent(/Zweitgrow/);
    drawn.unmount();

    // One grow there: nothing to tell apart.
    drawAt(
      <SharedSpace
        space={{ ...sharedSpace(at(0)), entries: lines.slice(0, 1), grows: [grow('grow-1', 'Erstgrow')] as never }}
        token="a-token"
        picture={publicPicture('spring-run')}
        now={NOW}
      />,
    );
    expect(within(screen.getByRole('region', { name: 'Latest' })).getByRole('listitem')).not.toHaveTextContent(/Erstgrow/);
  });

  it('says an empty diary once: the curves´ own diary card says it, and no empty "Latest" follows', () => {
    drawAt(<SharedSpace space={sharedSpace(at(0))} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    expect(screen.queryByRole('region', { name: 'Latest' })).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing in the diary yet')).not.toBeInTheDocument();
  });

  it('still says nothing has been reported of a tent whose window is open', () => {
    const open = sharedSpace(at(1));
    const space: SpaceOverview = { ...open, values: [], verdict: { ...open.verdict, endsAt: NOW.toISO()! } };

    drawAt(<SharedSpace space={space} token="a-token" picture={publicPicture('spring-run')} now={NOW} />);

    // In the middle of its shape, as every page says that there is nothing here.
    expect(screen.getByText('Nothing reported yet').closest('p')).toHaveClass(pageState.nothing);
  });
});

describe('following a diary', () => {
  it('is offered to nobody without an account, and to nobody on the demo, because the server refuses both', async () => {
    const { ON_THE_DEMO, SIGNED_OUT } = await import('./session');

    state.session = SIGNED_OUT;
    const { unmount } = drawAt(<FollowButton growId="grow-1" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    unmount();

    state.session = ON_THE_DEMO;
    drawAt(<FollowButton growId="grow-1" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    state.session = SIGNED_OUT;
  });

  it('decides nothing until the stored session has been tried', async () => {
    const { SIGNED_IN, SIGNED_OUT } = await import('./session');

    // A public address restores the session as it loads; a button that decided
    // before that finished would tell a signed-in reader they cannot follow.
    state.session = { ...SIGNED_IN, restored: false };
    const { unmount } = drawAt(<FollowButton growId="grow-1" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    unmount();

    state.session = SIGNED_IN;
    drawAt(<FollowButton growId="grow-1" />);
    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument();

    state.session = SIGNED_OUT;
  });

  it('is on the diary itself for a reader who is signed in, which is where every screen says it is', async () => {
    const { SIGNED_IN, SIGNED_OUT } = await import('./session');
    state.session = SIGNED_IN;
    // Nothing else on a public address restores the stored session, and without
    // it the page has no reader to offer anything to.
    const restore = vi.spyOn(session, 'restore').mockResolvedValue();

    drawRoute('/g/spring-run', '/g/:slug', <PublicGrowRoute />);

    expect(await screen.findByRole('button', { name: 'Follow' })).toBeInTheDocument();
    expect(restore).toHaveBeenCalled();

    restore.mockRestore();
    state.session = SIGNED_OUT;
  });

  it('draws the curves of where the grow stood on a link for a stretch of days, opened on that stretch and read through the link', async () => {
    reads.length = 0;
    drawRoute('/shared/stretch-token', '/shared/:token', <SharedRoute />);

    expect(await screen.findByRole('heading', { name: 'Timeline · Tent 1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Spring run' })).toBeInTheDocument();
    await waitFor(() => expect(reads).toContainEqual({ path: '/spaces/space-1/timeline', share: 'stretch-token' }));
    const asked = new URL(
      String(
        vi
          .mocked(fetchStub)
          .mock.calls.map(call => call[0])
          .find(url => String(url).includes('/timeline')),
      ),
      'http://localhost',
    );
    expect([asked.searchParams.get('from'), asked.searchParams.get('to')]).toEqual([at(3, 0), at(1, 0)].map(one => new Date(one).toISOString()));
    await expectWindowOnly(
      screen.getByRole('heading', { name: 'Timeline · Tent 1' }).closest('section')!,
      `${in2026('16 Sep')} to ${in2026('17 Sep')}`,
    );
  });

  /** A link onto an ended grow said "Du liest alles bis jetzt", as if more were to come. */
  it('says a link onto a grow that has ended reads the whole grow, and one onto a running grow everything up to now', async () => {
    const { unmount } = drawRoute('/shared/ended-token', '/shared/:token', <SharedRoute />);
    expect(await screen.findByText('You are reading the whole grow')).toBeInTheDocument();
    expect(screen.queryByText(/up to now/)).not.toBeInTheDocument();
    unmount();

    drawRoute('/shared/a-token', '/shared/:token', <SharedRoute />);
    expect(await screen.findByRole('heading', { name: 'Spring run' })).toBeInTheDocument();
    expect(screen.queryByText('You are reading the whole grow')).not.toBeInTheDocument();
  });

  it('draws no curves on a link onto a running grow, which is its diary', async () => {
    reads.length = 0;
    drawRoute('/shared/a-token', '/shared/:token', <SharedRoute />);

    expect(await screen.findByRole('heading', { name: 'Spring run' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Timeline/ })).not.toBeInTheDocument();
    expect(reads.some(read => read.path.endsWith('/timeline'))).toBe(false);
  });

  it('is on no diary a link leads to, even a public one: a window onto somebody´s grow is not a subscription', async () => {
    const { SIGNED_IN, SIGNED_OUT } = await import('./session');
    state.session = SIGNED_IN;

    drawRoute('/shared/a-token', '/shared/:token', <SharedRoute />);

    expect(await screen.findByRole('heading', { name: 'Spring run' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Follow/ })).not.toBeInTheDocument();
    state.session = SIGNED_OUT;
  });
});
