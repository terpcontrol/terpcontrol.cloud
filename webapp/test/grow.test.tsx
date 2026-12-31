import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { DateTime } from 'luxon';
import { LogProvider } from '@/log/LogProvider';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type {
  Entry,
  GrowDiaryDay,
  GrowDiaryWeek,
  ExportState,
  GrowListItem,
  Media,
  MediaRenderStatus,
  Plant,
  TimelineDevice,
} from '@fg2/shared-types/v1';
import { useUpdateGrow } from '@/api/grows';
import { mediaUrl } from '@/api/session';
import { useCorrecting } from '@/log/corrections';
import { DayCard } from '@/screens/grow/diary/DayCard';
import { dayLines, dayTitle, filedBySilence, onTheirDay, shownLines, type DiaryReader } from '@/screens/grow/diary/days';
import { Diary } from '@/screens/grow/diary/Diary';
import { forgetKept } from '@/ui/kept';
import { growStanding } from '@/ui/session-access';
import { GrowHead } from '@/screens/grow/GrowPage';
import { Pictures } from '@/screens/grow/pictures/Pictures';
import { Report } from '@/screens/grow/Report';
import { AlsoHere } from '@/screens/space/AlsoHere';
import { GrowRow } from '@/screens/start/Rows';
import { drawAt, json, reading } from './harness';
import { growOf } from './place-wire';
import { ON_THE_DEMO, SIGNED_IN } from './session';
import { catalogue, translate } from './translations';

// A picture's address needs the session's media token, and what a screen offers
// depends on who is looking, so both are answered here rather than reached for.
const session = { user: SIGNED_IN };

vi.mock('@/api/session', async importOriginal => ({
  ...(await importOriginal<object>()),
  mediaUrl: (id: string) => `/media/${id}`,
  useSession: () => session.user,
}));

/**
 * The grow page draws what the server worked out and nothing else: its head
 * from the grow's summary, a day of the diary from the server's own answer -
 * the picture, the climate and the share inside its targets, what the devices
 * did and the day's lines with who wrote them.
 */

const NOW = DateTime.fromISO('2026-09-18T12:00:00.000Z');
const at = (daysAgo: number, hour = 10) => NOW.minus({ days: daysAgo }).set({ hour }).toISO()!;

const grow: GrowListItem = {
  id: 'grow-1',
  ownerId: 'user-1',
  name: 'Spring run',
  description: null,
  type: 'photoperiod',
  phases: [
    {
      id: 'p1',
      stage: 'vegetative',
      preset: null,
      startedAt: at(34),
      source: 'human',
      plantIds: null,
      deviceId: null,
      targets: null,
      setBy: 'user-1',
    },
    {
      id: 'p2',
      stage: 'flowering',
      preset: 'flower',
      startedAt: at(10),
      source: 'preset',
      plantIds: null,
      deviceId: null,
      targets: null,
      setBy: null,
    },
  ],
  placements: [{ id: 'pl1', spaceId: 'space-1', startedAt: at(34), endedAt: null, plantIds: null }],
  scheme: {
    origin: { type: 'asset', assetId: 'biobizz', version: '1' },
    strength: 1,
    waterEc: null,
    plantType: 'soil',
    flipWeek: 4,
    edited: false,
    grid: [],
  },
  measurements: [
    { key: 'height', name: 'Height', unit: 'cm', perPlant: false, targetMin: null, targetMax: null, chart: true },
    { key: 'ph', name: 'pH', unit: '', perPlant: false, targetMin: 6.3, targetMax: 6.3, chart: true },
  ],
  visibility: 'private',
  slug: 'spring-run',
  coverMediaId: null,
  filmMediaId: null,
  startedAt: at(34),
  endedAt: null,
  createdAt: at(34),
  updatedAt: at(0),
  owner: null,
  summary: {
    dayNumber: 35,
    stage: 'flowering',
    preset: 'flower',
    phaseDay: 11,
    stageWeek: 2,
    weekNumber: 5,
    zone: 'UTC',
    isAuto: true,
    groups: [],
    headPlantIds: [],
    locations: [{ spaceId: 'space-1', plantIds: ['plant-1'] }],
  },
};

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

/** A day of the diary as the server answers it: `back` dates ago, numbered as the grow's day. */
const day = (back: number, over: Partial<GrowDiaryDay> = {}): GrowDiaryDay => ({
  date: NOW.minus({ days: back }).toISODate()!,
  dayNumber: 35 - back,
  startsAt: NOW.minus({ days: back }).startOf('day').toISO()!,
  endsAt:
    back === 0
      ? NOW.toISO()!
      : NOW.minus({ days: back - 1 })
          .startOf('day')
          .toISO()!,
  still: null,
  climate: null,
  events: [],
  entries: [],
  ...over,
});

const diaryWeek = (weekNumber: number, days: GrowDiaryDay[], over: Partial<GrowDiaryWeek> = {}): GrowDiaryWeek => ({
  weekNumber,
  dayFrom: weekNumber * 7 - 6,
  dayTo: weekNumber * 7,
  stage: 'flowering',
  preset: null,
  stageWeek: weekNumber - 3,
  film: null,
  days,
  ...over,
});

const people = [{ id: 'user-anna', handle: 'anna' }];

// A day of the diary and a report chapter open a line to be corrected, which is the shell's sheet.
const draw = (node: React.ReactNode) => drawAt(<LogProvider>{node}</LogProvider>);

beforeAll(() => translate());

/**
 * The export is a job rather than a file: the button asks for it, the row it
 * names is polled, and only a row that is ready is offered as something to
 * download. The wire is stubbed rather than the hooks, because the point is
 * which requests the screen makes and in what order.
 */
const EXPORT_ROW = (status: MediaRenderStatus, error: string | null = null): Media =>
  ({
    id: 'media-export',
    createdAt: at(0),
    kind: 'export',
    mime: 'application/zip',
    bytes: 12_582_912,
    capturedAt: at(0),
    exportJob: { status, scope: 'grow', growId: 'grow-1', startedAt: null, endedAt: null, error },
    render: null,
  }) as unknown as Media;

const REPORT = { dayCount: 35, totals: { entryCount: 4, waterCount: 1, feedCount: 2, photoCount: 1 }, harvest: null, phases: [], people: [] };

const wire = {
  calls: [] as string[],
  /** The same requests with what each asked for. */
  asked: [] as string[],
  writes: [] as { method: string; path: string; body: unknown }[],
  zip: { media: null } as ExportState,
  grows: [] as GrowListItem[],
  entries: [] as Entry[],
  report: REPORT as unknown,
  plants: [] as { id: string; growId: string; label: string }[],
  /** The diary's pages by cursor; the first under ''. */
  diary: {} as Record<string, { items: GrowDiaryWeek[]; nextCursor: string | null; people: { id: string; handle: string }[]; earlier?: Entry[] }>,
  /** Holds a read back until the returned promise settles; it is handed the read's signal. */
  hold: null as ((asked: string, signal: AbortSignal | undefined) => Promise<void> | null) | null,
  /** The reads, path and query, refused instead of answered. */
  refused: [] as string[],
};

/** The pictures read of a diary page: the same weeks, each day with its still and the lines that carry a picture. */
const picturesOf = ({ items, nextCursor }: (typeof wire.diary)[string]) => ({
  items: items.map(({ days, weekNumber, dayFrom, dayTo, stage, preset, stageWeek, film }) => ({
    weekNumber,
    dayFrom,
    dayTo,
    stage,
    preset,
    stageWeek,
    film,
    days: days.map(({ date, dayNumber, still, entries }) => ({ date, dayNumber, still, entries: entries.filter(line => line.mediaIds.length > 0) })),
  })),
  nextCursor,
});

vi.stubGlobal(
  'fetch',
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace(/^\/v1/, '');
    wire.calls.push(path);
    wire.asked.push(`${path}${url.search}`);
    if (init?.method && init.method !== 'GET') {
      if (path === '/media/media-export/downloads') return json({ token: 'only-this-file', validUntil: at(0) }, 201);
      if (path === '/grows/grow-1/export') {
        wire.zip = { media: init.method === 'POST' ? EXPORT_ROW('queued') : null };
        return json(wire.zip, init.method === 'POST' ? 202 : 200);
      }
      wire.writes.push({ method: init.method, path, body: JSON.parse(String(init.body)) });
      return json(path === '/entries' ? entry({ id: 'written' }) : { ...grow, ...(JSON.parse(String(init.body)) as object) });
    }

    await wire.hold?.(`${path}${url.search}`, init?.signal ?? undefined);
    if (wire.refused.includes(`${path}${url.search}`))
      return json({ status: 503, code: 'unavailable', title: 'unavailable', detail: '', errors: [] }, 503);

    const page = wire.diary[url.searchParams.get('cursor') ?? ''] ?? { items: [], nextCursor: null, people: [] };
    if (path === '/grows/grow-1/diary') return json({ earlier: [], ...page });
    if (path === '/grows/grow-1/pictures') return json(picturesOf(page));

    if (path === '/grows/grow-1/report') return json(wire.report);
    if (path === '/grows/grow-1/plants') return json({ items: wire.plants, nextCursor: null });
    if (path === '/grows') return json({ items: wire.grows, nextCursor: null });
    if (path === '/entries') return json({ items: wire.entries, nextCursor: null });
    if (path === '/spaces') return json({ items: [{ id: 'space-1', name: 'Tent 1', kind: 'tent', roomId: null }], nextCursor: null });
    if (path === '/grows/grow-1') return json(grow);
    if (path === '/grows/grow-1/export') return json(wire.zip);

    return json({ status: 404, code: 'not_found', title: 'not_found', detail: `No stub for ${path}`, errors: [] }, 404);
  }),
);

beforeEach(() => {
  wire.calls = [];
  wire.writes = [];
  wire.diary = {};
  wire.hold = null;
  wire.refused = [];
  wire.asked = [];
  forgetKept();
  wire.zip = { media: null };
  wire.report = REPORT;
  wire.plants = [];
  wire.grows = [];
  wire.entries = [];
  session.user = SIGNED_IN;
});

describe('the report tab', () => {
  // Getting a whole grow out as a zip is the owner's; the grow page works out
  // whose the grow is and hands the answer down.
  const drawReport = (mayOwn = true) =>
    draw(<Report grow={grow} spaces={[]} mayOwn={mayOwn} now={NOW} chapters={[]} films={[]} picturesTo="/grow/pictures" diaryTo="/grow" />);

  it('plays the film of the whole grow over its chapters, and has no card of it where nothing was filmed', async () => {
    const film = { mediaId: 'whole-film', dayFrom: 1, dayTo: 34, lengthSeconds: 60 };
    const { unmount } = draw(
      <Report grow={grow} spaces={[]} mayOwn now={NOW} chapters={[]} films={[film]} picturesTo="/grow/pictures" diaryTo="/grow" />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Play film: Whole grow' }));
    expect(screen.getByRole('dialog', { name: 'Whole grow · Day 1 to 34' }).querySelector('video')!.getAttribute('src')).toContain('whole-film');
    unmount();

    drawReport();
    expect(await screen.findByText('Export')).toBeInTheDocument();
    expect(screen.queryByText('Whole grow')).not.toBeInTheDocument();
    cleanup();

    // The only chapter plays the very same film.
    const only = { phaseId: 'veg', stage: 'vegetative', preset: null, dayFrom: 1, dayTo: null, split: null, coverMediaId: null } as const;
    draw(
      <Report
        grow={grow}
        spaces={[]}
        mayOwn
        now={NOW}
        chapters={[{ ...only, films: [film] }]}
        films={[]}
        picturesTo="/grow/pictures"
        diaryTo="/grow"
      />,
    );
    expect(await screen.findByText('Export')).toBeInTheDocument();
    expect(screen.queryByText('Whole grow')).not.toBeInTheDocument();
  });

  /** The Bericht of a grow split into flowering said only "Veg": a split's chapter names how many plants it is of. */
  it('names a split´s chapter by the plants it is of', async () => {
    const chapterOf = (phaseId: string, stage: string) => ({
      phaseId,
      stage,
      preset: null,
      startedAt: at(10),
      endedAt: null,
      dayFrom: 25,
      dayTo: null,
      dayCount: 11,
      spaceIds: [],
      coverMediaId: null,
      films: [],
      climate: [],
      lightHours: null,
      inBandPercent: null,
      waterCount: 0,
      feedCount: 0,
      training: [],
    });
    const splitGrow: GrowListItem = {
      ...grow,
      phases: [
        { ...grow.phases[0], id: 'veg' },
        { ...grow.phases[1], id: 'split', preset: null, plantIds: ['plant-a'] },
      ],
    };
    wire.plants = [
      { id: 'plant-a', growId: 'grow-1', label: 'A' },
      { id: 'plant-b', growId: 'grow-1', label: 'B' },
    ];
    wire.report = { ...REPORT, phases: [chapterOf('split', 'flowering'), chapterOf('veg', 'vegetative')] };
    draw(<Report grow={splitGrow} spaces={[]} mayOwn now={NOW} chapters={[]} films={[]} picturesTo="/grow/pictures" diaryTo="/grow" />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Flower · 1 of 2 plants' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Veg' })).toBeInTheDocument();
    // A chapter of one day is that day: "Day 1 to 1" named it twice.
    cleanup();
    wire.report = { ...REPORT, phases: [{ ...chapterOf('veg', 'vegetative'), endedAt: at(9), dayFrom: 1, dayTo: 1, dayCount: 1 }] };
    draw(<Report grow={splitGrow} spaces={[]} mayOwn now={NOW} chapters={[]} films={[]} picturesTo="/grow/pictures" diaryTo="/grow" />);
    expect(await screen.findByText(reading('Day 1 · 1 day'))).toBeInTheDocument();
  });

  it('says how long a grow ran that ended without a phase, rather than waiting for its first', async () => {
    wire.report = { ...REPORT, dayCount: 19, endedAt: at(0) };
    draw(
      <Report
        grow={{ ...grow, phases: [], endedAt: at(0) }}
        spaces={[]}
        mayOwn
        now={NOW}
        chapters={[]}
        films={[]}
        picturesTo="/grow/pictures"
        diaryTo="/grow"
      />,
    );

    expect(await screen.findByText('19 days without a phase · so the report has no chapters')).toBeInTheDocument();
    expect(screen.queryByText(/No phase yet/)).not.toBeInTheDocument();
  });

  /**
   * A chapter states how the tent was kept, the hours of light among it. They
   * were the figure it once dropped: the server measures the lamp's
   * switchings to split the day from the night averages beside them, so the
   * photoperiod was worked out for every chapter and then thrown away.
   */
  it('states the hours of light of the chapter, beside the climate it was kept at', async () => {
    wire.report = {
      ...REPORT,
      phases: [
        {
          phaseId: 'phase-1',
          stage: 'flowering',
          preset: 'flower',
          startedAt: at(10),
          endedAt: null,
          dayFrom: 25,
          dayTo: null,
          dayCount: 11,
          spaceIds: [],
          coverMediaId: null,
          films: [],
          climate: [
            { metric: 'temperature', minValue: 20, maxValue: 27, averageValue: 23.6, dayAverage: 26.4, nightAverage: 20.8 },
            { metric: 'humidity', minValue: 55, maxValue: 66, averageValue: 60.2, dayAverage: 62, nightAverage: 58 },
          ],
          lightHours: 12.2,
          inBandPercent: 91,
          waterCount: 1,
          feedCount: 2,
          training: [
            entry({
              id: 'trained',
              kind: 'training',
              text: 'Lower shoots defoliated',
              authorId: 'user-1',
              occurredAt: at(2, 9),
              values: { kind: 'training' },
            }),
          ],
        },
      ],
    };
    drawReport();

    // Read as the line reads: the figures are facts side by side, each whole, and "in band" is a term of its own.
    expect(await screen.findByText(reading('26.4 / 20.8 °C · 60 % · 12 h · 91 % in band'))).toBeInTheDocument();
    // What was trained is a line of the diary, as a day's card draws it: the day in words, its date, and what was done.
    const trained = screen.getByRole('listitem');
    expect(trained.textContent?.replace(/\u00a0/g, ' ')).toMatch(/^Day \d+ · \d+ \w+Training: Lower shoots defoliated/);
    expect(within(trained).getByRole('button', { name: /Lower shoots defoliated/ })).toBeInTheDocument();
  });

  /** Only the first chapter's "% in band" carried the help's underline: the others read as figures nobody explains. */
  it('gives every chapter`s share in band its help alike', async () => {
    const chapter = (phaseId: string, inBandPercent: number) => ({
      phaseId,
      stage: 'vegetative' as const,
      preset: null,
      startedAt: at(10),
      endedAt: null,
      dayFrom: 1,
      dayTo: null,
      dayCount: 11,
      spaceIds: [],
      coverMediaId: null,
      films: [],
      climate: [{ metric: 'temperature' as const, minValue: 20, maxValue: 27, averageValue: 23.6, dayAverage: 26.4, nightAverage: 20.8 }],
      lightHours: 18,
      inBandPercent,
      waterCount: 0,
      feedCount: 0,
      training: [],
    });
    wire.report = { ...REPORT, phases: [chapter('phase-1', 91), chapter('phase-2', 78)] };
    drawReport();

    for (const name of ['91 % in band', '78 % in band'])
      expect(await screen.findByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
  });

  /** "1 days", "1 entries" and a weight written "12.5 g" beside a diary that says "12,5 g": each figure as its language counts and writes it. */
  it('counts each total in its own number, and writes the harvest´s weights in the reader´s format', async () => {
    wire.report = {
      ...REPORT,
      dayCount: 1,
      totals: { entryCount: 1, waterCount: 1, feedCount: 2, photoCount: 1 },
      harvest: { harvestedAt: at(0), wetWeightG: 60, dryWeightG: 12.5 },
    };
    drawReport();

    expect(await screen.findByText('day')).toBeInTheDocument();
    expect(screen.getByText('entry')).toBeInTheDocument();
    expect(screen.getByText('watering')).toBeInTheDocument();
    expect(screen.getByText('feedings')).toBeInTheDocument();
    expect(screen.getByText('photo')).toBeInTheDocument();
    expect(screen.getByText('Harvested · wet 60 g · dry 12.5 g')).toBeInTheDocument();

    await translate(['en', 'de'], 'de');
    onTestFinished(() => translate());
    expect(await screen.findByText('Geerntet · nass 60 g · trocken 12,5 g')).toBeInTheDocument();
    expect(screen.getByText('Tag')).toBeInTheDocument();
    expect(screen.getByText('Eintrag')).toBeInTheDocument();
  });

  /** One plant of three cut is that plant's harvest; the grow is harvested when its last plant is. */
  it('names the plants a harvest is of while others still grow, and says the grow´s harvest once none does', async () => {
    wire.plants = [{ id: 'plant-2', growId: 'grow-1', label: 'B2' }];
    wire.report = { ...REPORT, harvest: { harvestedAt: at(0), wetWeightG: 60, dryWeightG: null, plantIds: ['plant-2'] } };
    const { unmount } = drawReport();
    expect(await screen.findByText('B2 harvested · wet 60 g')).toBeInTheDocument();
    unmount();

    wire.report = { ...REPORT, harvest: { harvestedAt: at(0), wetWeightG: 60, dryWeightG: null, plantIds: [] } };
    drawReport();
    expect(await screen.findByText('Harvested · wet 60 g')).toBeInTheDocument();
  });

  it('asks for the zip and says where the job has got to, with nothing to download until there is', async () => {
    drawReport();
    const ask = await screen.findByRole('button', { name: 'Export this grow' });
    await waitFor(() => expect(ask).toBeEnabled());
    fireEvent.click(ask);

    expect(await screen.findByRole('status')).toHaveTextContent('queued');
    expect(screen.queryByRole('button', { name: /Download/ })).not.toBeInTheDocument();
  });

  it('offers the last file from the start, and no more once a new one is asked for', async () => {
    wire.zip = { media: EXPORT_ROW('ready') };
    drawReport();

    // A button rather than a link: the token in the address lives for minutes.
    expect(await screen.findByRole('button', { name: /Download/ })).toHaveTextContent('12.0 MB');
    expect(screen.getByText('The file is deleted 24 hours after it was built.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Build a new one' }));
    expect(await screen.findByRole('status')).toHaveTextContent('queued');
    expect(screen.queryByRole('button', { name: /Download/ })).not.toBeInTheDocument();
  });

  it('shows a zip being built on arrival, which can be cancelled for a new one', async () => {
    wire.zip = { media: EXPORT_ROW('rendering') };
    drawReport();

    expect(await screen.findByRole('status')).toHaveTextContent('building the file');
    expect(screen.getByRole('button', { name: 'Export this grow' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel the export' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export this grow' })).toBeEnabled());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Export this grow' }));
    expect(await screen.findByRole('status')).toHaveTextContent('queued');
  });

  it('leaves the file to the browser´s own download, under a token asked for on the press', async () => {
    wire.zip = { media: EXPORT_ROW('ready') };
    const opened: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push(this.href);
    });

    try {
      drawReport();
      fireEvent.click(await screen.findByRole('button', { name: /Download/ }));

      await waitFor(() => expect(opened).toEqual([expect.stringMatching(/\/v1\/media\/media-export\/content\?token=only-this-file$/)]));
    } finally {
      click.mockRestore();
    }
  });

  /**
   * The size is a figure a person reads, so it is written in the language the
   * app is being read in - not in the browser's, which on an English machine
   * with the app switched to Deutsch is the other one. This button wrote
   * "171.9 MB" under chapter lines of its own reading "18,5 °C · 66 %", because
   * it was the one caller that never told the formatter which language it was
   * in. It now tells nobody anything, and the writer asks the app.
   */
  it('writes the size with the decimal the app is being read in, not the browser´s', async () => {
    i18next.addResourceBundle('de', 'translation', await catalogue('de'));
    await i18next.changeLanguage('de');

    try {
      wire.zip = { media: EXPORT_ROW('ready') };
      drawReport();

      expect(await screen.findByRole('button', { name: /Herunterladen/ })).toHaveTextContent('12,0 MB');
    } finally {
      // The screen is still up, and every line of it is redrawn in English.
      await act(() => i18next.changeLanguage('en'));
    }
  });

  /** A diary of a fortnight is a few dozen kilobytes, and "0.0 MB" would read as an export that came out empty. */
  it('gives a small zip its own unit rather than rounding it away to nothing', async () => {
    wire.zip = { media: { ...EXPORT_ROW('ready'), bytes: 44_512 } };
    drawReport();

    expect(await screen.findByRole('button', { name: /Download/ })).toHaveTextContent('43 kB');
  });

  it('says in the builder\u2019s own words why a zip could not be built, rather than building for ever', async () => {
    wire.zip = { media: EXPORT_ROW('failed', 'The pictures could not be read.') };
    drawReport();

    expect(await screen.findByRole('alert')).toHaveTextContent('The pictures could not be read.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  /** A demo session, and a member of somebody's tent, own nothing to export, so the tab offers them nothing. */
  it('offers somebody who does not own the grow no export at all', async () => {
    session.user = ON_THE_DEMO;
    drawReport(false);

    expect(await screen.findByText('35')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export this grow' })).not.toBeInTheDocument();
  });
});

describe('the head of a grow´s page', () => {
  const tent = [{ id: 'space-1', name: 'Tent 1' } as never];

  it('says the day, the phase with its week and where the grow stands, over the bar of how far it has come', () => {
    draw(<GrowHead grow={grow} plants={[]} spaces={tent} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Spring run' })).toBeInTheDocument();
    expect(screen.getByText('Day 35')).toBeInTheDocument();
    expect(screen.getByText(/Flower/)).toBeInTheDocument();
    expect(screen.getByText('week 2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tent 1' })).toHaveAttribute('href', '/spaces/space-1');
    expect(screen.getByRole('img')).toHaveAccessibleName('Phase progress, now in Flower');
  });

  /** A plant cut is in no stage any more: counted as harvested, not among the stages of the plants still standing. */
  it('counts a harvested plant as harvested, beside the stages of the plants still standing', () => {
    const split: GrowListItem = {
      ...grow,
      summary: {
        ...grow.summary,
        groups: [
          { stage: 'seedling', preset: null, phaseDay: 3, plantIds: ['a', 'b'] },
          { stage: 'vegetative', preset: null, phaseDay: 1, plantIds: ['c'] },
        ],
      },
    };
    const plant = (id: string, status: Plant['status']) =>
      ({ id, growId: 'grow-1', strain: 'X', label: id, status, harvest: null, createdAt: at(3) }) as Plant;
    draw(<GrowHead grow={split} plants={[plant('a', 'harvested'), plant('b', 'active'), plant('c', 'active')]} spaces={tent} />);

    expect(screen.getByText(/· 1 Seedling, 1 Veg, 1 harvested/)).toBeInTheDocument();
    expect(screen.queryByText(/2 Seedling/)).not.toBeInTheDocument();
  });

  /** Reopened with every plant down, its head read "Noch keine Phase" while Start said "Alle Pflanzen geerntet". */
  it('says every plant is down of a grow reopened after its last plant came down, as Start does', () => {
    const cut: GrowListItem = { ...grow, summary: { ...grow.summary, stage: null, preset: null, phaseDay: null, stageWeek: null, groups: [] } };
    const plant = (id: string) => ({ id, growId: 'grow-1', strain: 'X', label: id, status: 'harvested', harvest: null, createdAt: at(3) }) as Plant;
    draw(<GrowHead grow={cut} plants={[plant('a'), plant('b')]} spaces={tent} />);

    expect(screen.getAllByText(/Every plant harvested/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/No phase yet/)).not.toBeInTheDocument();
  });

  it('says so too where the grow still carries the stage its plants were cut in', () => {
    const plant = (id: string) => ({ id, growId: 'grow-1', strain: 'X', label: id, status: 'harvested', harvest: null, createdAt: at(3) }) as Plant;
    draw(<GrowHead grow={grow} plants={[plant('a'), plant('b')]} spaces={tent} />);

    expect(screen.getAllByText(/Every plant harvested/).length).toBeGreaterThan(0);
    expect(screen.queryByText('week 2')).not.toBeInTheDocument();
  });

  /** "Blüte, Woche 1 · 1 Blüte, 1 Veg" read as if the whole grow flowered: a split is named by the plants in its stage. */
  it('names a split by the plants in the stage at its head, without the whole grow´s week', () => {
    const split: GrowListItem = {
      ...grow,
      summary: {
        ...grow.summary,
        groups: [
          { stage: 'flowering', preset: 'flower', phaseDay: 1, plantIds: ['a'] },
          { stage: 'vegetative', preset: null, phaseDay: 35, plantIds: ['b'] },
        ],
      },
    };
    draw(<GrowHead grow={split} plants={[]} spaces={tent} />);

    const facts = screen.getByRole('heading', { level: 1, name: 'Spring run' }).nextElementSibling!;
    expect(facts).toHaveTextContent(/^Day 35 · Flower · 1 of 2 plants · /);
    expect(screen.queryByText('week 2')).not.toBeInTheDocument();
    expect(screen.queryByText(/1 Veg/)).not.toBeInTheDocument();
  });

  /** Start said "Blüte · Woche 1" over a tent where one plant of two was still in Veg: the same words as the head. */
  it('names a split on Start´s grow row as the head does', () => {
    const card = growOf({
      stageWeek: 1,
      stageGroups: [
        { stage: 'flowering', plantCount: 1 },
        { stage: 'vegetative', plantCount: 1 },
      ],
    });
    draw(<GrowRow grow={card} to="/grow" />);

    expect(screen.getByRole('link')).toHaveTextContent(/Flower · 1 of 2 plants/);
    expect(screen.getByRole('link')).not.toHaveTextContent(/week 1/i);
  });

  /** A grow without a phase said no day in its head, and ended no length, while its diary counted "Tag 21". */
  /** The server counted no day before a grow's first phase, while its diary counted "Tag 21": it counts them now, and the head says them. */
  it('says the days of a grow that never entered a phase, and ended how long it ran', () => {
    const begun = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const bare: GrowListItem = {
      ...grow,
      phases: [],
      startedAt: begun,
      summary: { ...grow.summary, dayNumber: 21, stage: null, preset: null, phaseDay: null, stageWeek: null, weekNumber: 3, isAuto: false },
    };
    draw(<GrowHead grow={bare} plants={[]} spaces={tent} />);
    expect(screen.getByText('Day 21')).toBeInTheDocument();
    expect(screen.getByText(/No phase yet/)).toBeInTheDocument();
    cleanup();

    draw(
      <GrowHead grow={{ ...bare, startedAt: at(20), endedAt: at(0, 15), summary: { ...bare.summary, locations: [] } }} plants={[]} spaces={tent} />,
    );
    expect(screen.getByText('21 days · ended 18 Sep 2026')).toBeInTheDocument();
  });

  /** A second grow started in its place pushed this one out of sight: each grow's page names the other, as the way to it. */
  it('names the other grow running in its place under the head, as the way to its page', async () => {
    const gelato = { ...grow, id: 'grow-2', name: 'Gelato', summary: { ...grow.summary, dayNumber: 1 } };
    const elsewhere = { ...grow, id: 'grow-3', name: 'Balcony run', summary: { ...grow.summary, locations: [{ spaceId: 'space-9', plantIds: [] }] } };
    wire.grows = [grow, gelato, elsewhere, { ...grow, id: 'grow-4', name: 'Done', endedAt: at(1) }];
    draw(<AlsoHere growId="grow-1" spaceId="space-1" />);

    const link = await screen.findByRole('link', { name: /^Gelato · Day 1\s›$/ });
    expect(link).toHaveAttribute('href', '/grows/grow-2');
    expect(link.closest('p')).toHaveTextContent(/^Also growing here: Gelato · Day 1\s›$/);
    // A finger's 44 px target, not the 16 px of its words, nor the 36 px of a quiet button.
    expect(link).toHaveClass(/grow/);
    expect(readFileSync(resolve(__dirname, '../src/screens/space/AlsoHere.module.css'), 'utf8')).toMatch(
      /\.grow \{[^}]*min-height: var\(--control-height\);/,
    );
  });

  it('is one head under both of the grow´s addresses: the way to every grow beside its name, and nothing leading back', () => {
    draw(<GrowHead grow={grow} plants={[]} spaces={tent} />);

    expect(screen.getByRole('link', { name: 'All grows' })).toHaveAttribute('href', '/grows');
    expect(screen.queryByRole('link', { name: /^Back to/ })).not.toBeInTheDocument();
  });

  describe('of a grow that has ended', () => {
    const finished: GrowListItem = { ...grow, endedAt: at(0, 15), summary: { ...grow.summary, locations: [] } };

    it('says how long it ran and the day it ended, rather than a day it is on', () => {
      draw(<GrowHead grow={finished} plants={[]} spaces={tent} />);

      expect(screen.getByText('35 days · ended 18 Sep 2026')).toBeInTheDocument();
      expect(screen.queryByText('Day 35')).not.toBeInTheDocument();
      expect(screen.getByRole('img')).toHaveAccessibleName('Phase progress, ended in Flower');
    });

    it('says how long it ran where it ended without a phase, rather than that none has come yet', () => {
      const phaseless: GrowListItem = { ...finished, phases: [], summary: { ...finished.summary, stage: null, preset: null, stageWeek: null } };
      draw(<GrowHead grow={phaseless} plants={[]} spaces={tent} />);

      expect(screen.getByRole('img')).toHaveAccessibleName('35 days · ended 18 Sep 2026');
      expect(screen.queryByText(/No phase yet/)).not.toBeInTheDocument();
    });

    it('names the tent it stood in, which its own report names on every chapter', () => {
      // An ended grow has no open placement, so "where the plants are" is empty.
      draw(<GrowHead grow={finished} plants={[]} spaces={tent} />);

      expect(screen.getByRole('link', { name: 'last place: Tent 1' })).toHaveAttribute('href', '/spaces/space-1');
    });
  });
});

describe('what a day of the diary is called', () => {
  const t = (key: string, values?: Record<string, unknown>) => i18next.t(key, values);
  const today = NOW.toISODate()!;

  it('is today, yesterday, then the weekday while a weekday names one day, then the date', () => {
    expect(dayTitle(t as never, day(0), today)).toBe('Today · Day 35');
    expect(dayTitle(t as never, day(1), today)).toBe('Yesterday · Day 34');
    // 18 September 2026 is a Friday.
    expect(dayTitle(t as never, day(2), today)).toBe('Wednesday · Day 33');
    expect(dayTitle(t as never, day(6), today)).toBe('Saturday · Day 29');
    expect(dayTitle(t as never, day(7), today)).toBe('Fri 11 Sep · Day 28');
  });
});

/** A name as it reads: a figure is bound to the word after it so that no line ends on one, and the dot between two facts stands between them. */
const reads = (pattern: RegExp) => (name: string) => pattern.test(name.replace(/\u00a0/g, ' ').replace(/\s*·\s*/g, ' · '));

describe('a day of the diary', () => {
  const today = NOW.toISODate()!;
  const seen: string[] = [];

  /** The card as the grow's own page hands it its reader: the sheet that corrects a line, the curve of a moment. */
  function Card({
    one,
    live,
    cameras = ['camera-1'],
    devices,
  }: {
    one: GrowDiaryDay;
    live: boolean;
    cameras?: string[];
    devices?: TimelineDevice[];
  }) {
    const correcting = useCorrecting();
    const reader: DiaryReader = {
      zone: null,
      readingNames: grow.measurements,
      picture: mediaUrl,
      curvesOf: () => null,
      cameras,
      byline: session.user.user?.isDemo !== true,
      plants: [],
      devices,
      thumbnails: false,
      correct: (line, dayNumber) => correcting(line, { label: grow.name, dayNumber, ...growStanding(grow) }),
      curveOf: (metric, moment) => `/timeline?space=space-1${metric ? `&focus=${metric}` : ''}&at=${moment}`,
    };

    return (
      <DayCard day={one} reader={reader} people={people} today={today} now={NOW} live={live} onPicture={picture => seen.push(picture.mediaId)} />
    );
  }
  const drawDay = (one: GrowDiaryDay, live = false) => draw(<Card one={one} live={live} />);
  const linesOf = () => screen.getAllByRole('listitem').map(line => line.textContent?.replace(/\u00a0/g, ' ') ?? '');
  const note = (id: string, hour: number) =>
    entry({ id, kind: 'note', text: `Note ${id}`, authorId: 'user-1', occurredAt: at(1, hour), values: { kind: 'note' } });
  const out = (hour: number, minutes: number, above = true) => ({
    kind: 'excursion' as const,
    at: at(1, hour),
    endedAt: DateTime.fromISO(at(1, hour)).plus({ minutes }).toISO()!,
    metric: 'humidity' as const,
    above,
    extremeValue: 70,
  });

  beforeEach(() => {
    seen.length = 0;
  });

  it('says how the climate was and how much of the day stood inside its targets', () => {
    drawDay(day(1, { climate: { temperature: 25.34, humidity: 57.2, inBandFraction: 0.957 } }));

    expect(screen.getByRole('heading', { name: 'Yesterday · Day 34' })).toBeInTheDocument();
    expect(screen.getByText('Ø 25.3 °C · 57 %')).toBeInTheDocument();
    expect(screen.getByText('96 % of the time on target')).toBeInTheDocument();
  });

  it('says nothing of a share the server did not state, rather than a number', () => {
    drawDay(day(1, { climate: { temperature: 25, humidity: 57, inBandFraction: null } }));

    expect(screen.getByText('Ø 25.0 °C · 57 %')).toBeInTheDocument();
    expect(screen.queryByText(/on target/)).not.toBeInTheDocument();
  });

  it('draws no frame for a picture where the day has none', () => {
    const { container } = drawDay(day(1, { climate: { temperature: 25, humidity: 57, inBandFraction: 1 } }));

    expect(container.querySelector('img')).toBeNull();
  });

  it('marks only what a device did without a person: the lamp, not what somebody wrote nor the maintenance somebody switched', () => {
    drawDay(
      day(1, {
        events: [
          { kind: 'light', at: at(1, 6), on: true, still: false },
          { kind: 'maintenance', at: at(1, 7), endedAt: DateTime.fromISO(at(1, 7)).plus({ minutes: 2 }).toISO()! },
          { kind: 'light', at: at(1, 18), on: false, still: false },
        ],
        entries: [entry({ id: 'own', authorId: 'user-1', occurredAt: at(1, 8) })],
      }),
    );

    const lines = linesOf();
    expect(lines[0]).toMatch(/You watered/);
    expect(lines[0]).not.toMatch(/automatic/);
    // On and off are one line, and a person's.
    expect(lines[1]).toBe('07:00Maintenance · 2 min');
    // A day that is over says the hours the lamp burned in one line.
    expect(lines[2]).toMatch(/^06:00Light 06:00–18:00automatic$/);
    expect(lines).toHaveLength(3);
  });

  /** Regulation switched off and on left no line, where maintenance does: the day's incident lost its cause. */
  it('says regulation switched off as maintenance is said: one line, a person´s, for off and on - and still off where nobody switched it on', () => {
    drawDay(
      day(1, {
        events: [
          { kind: 'controlOff', at: at(1, 9), endedAt: DateTime.fromISO(at(1, 9)).plus({ minutes: 12 }).toISO()! },
          { kind: 'controlOff', at: at(1, 20), endedAt: null },
        ],
      }),
    );

    expect(linesOf()).toEqual(['20:00Control is off', '09:00Control off · 12 min']);
  });

  it('gives a lamp that has not gone off no end: on since then while it is known to burn, and only that it came on otherwise', () => {
    drawDay(day(0, { events: [{ kind: 'light', at: at(0, 6), on: true, still: true }] }), true);
    expect(linesOf()).toEqual(['06:00Light on since 06:00automatic']);
    cleanup();

    // A day that is over, or a device that fell silent: nobody says what the lamp did after it came on.
    drawDay(day(1, { events: [{ kind: 'light', at: at(1, 18), on: true, still: false }] }));
    expect(linesOf()).toEqual(['18:00Light on at 18:00automatic']);
  });

  it('does not take a lamp going off in the morning for the end of the evening it came on in', () => {
    drawDay(
      day(1, {
        events: [
          { kind: 'light', at: at(1, 0), on: false, still: false },
          { kind: 'light', at: at(1, 18), on: true, still: false },
        ],
      }),
    );

    expect(linesOf()).toEqual(['18:00Light off at 00:00 · on again at 18:00automatic']);
  });

  it('says when another device took over the measuring, by its name or else by its kind, as a line nobody wrote', () => {
    drawDay(day(1, { events: [{ kind: 'device', at: at(1, 23), name: 'Controller B', type: 'controller' }] }));
    // The stamp says when: the line does not say the hour a second time.
    expect(linesOf()).toEqual(['23:00Controller B measures from here on ›automatic']);
    // It leads to the curves of that moment, as a stretch outside the targets does, with no reading marked.
    expect(screen.getByRole('link', { name: reads(/Controller B measures from here on/) }).getAttribute('href')).toMatch(
      /^\/timeline\?space=space-1&at=/,
    );
    cleanup();

    // A claim stores the type where nobody said a name, and a type is a key, not a word.
    drawDay(day(1, { events: [{ kind: 'device', at: at(1, 23), name: 'controller', type: 'controller' }] }));
    expect(linesOf()).toEqual([expect.stringMatching(/^23:00Controller measures from here on/)]);
  });

  it('says a reading that left its targets as one line however often and on whichever side, and leads to the curve of that moment', () => {
    const { unmount } = drawDay(day(1, { events: [out(20, 22), out(22, 18)] }));

    const line = screen.getByRole('link', { name: reads(/Humidity too high 2× · 40 min in all/) });
    expect(line.getAttribute('href')).toMatch(/^\/timeline\?space=space-1&focus=humidity&at=/);
    // The sign that it leads somewhere is bound to its last word, and is not said.
    expect(line.textContent).toMatch(/all\u00a0›$/);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    unmount();

    drawDay(day(1, { events: [out(20, 22), out(22, 18, false)] }));
    expect(linesOf()).toEqual([expect.stringMatching(/Humidity off target 2× · 40 min in all/)]);
  });

  it('opens a line somebody wrote in the sheet it was written in', async () => {
    drawDay(day(1, { entries: [entry({ kind: 'training', authorId: 'user-1', text: 'Defoliated', values: { kind: 'training' } })] }));

    fireEvent.click(screen.getByRole('button', { name: /Defoliated/ }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('opens a photo´s line to be corrected like any other', async () => {
    drawDay(
      day(1, {
        entries: [entry({ id: 'photo', kind: 'photo', authorId: 'user-1', text: 'First flowers', mediaIds: ['photo-1'], values: { kind: 'photo' } })],
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /First flowers/ }));

    const sheet = await screen.findByRole('dialog', { name: 'Photo' });
    expect(within(sheet).getByRole('textbox')).toHaveValue('First flowers');
    expect(within(sheet).getByRole('button', { name: 'Delete this entry' })).toBeInTheDocument();
  });

  it('says of a camera´s picture somebody made a line of that it was kept, not taken', () => {
    drawDay(
      day(1, {
        entries: [entry({ id: 'kept', kind: 'photo', authorId: 'user-1', cameraId: 'camera-1', mediaIds: ['still-1'], values: { kind: 'photo' } })],
      }),
    );

    expect(linesOf()[0]).toMatch(/You kept a camera picture/);
  });

  it('names an alarm by its rule, with the reading and the edge it crossed in words under it, and leaves it inert', () => {
    const alarm = entry({
      id: 'e3',
      kind: 'alarm',
      source: 'alarm',
      authorId: null,
      severity: 'warning',
      message: { key: 'message-alarm-triggered', params: ['Too warm (temperature), value=31.2, upper threshold=28, lower threshold=n/a'] },
      values: { kind: 'alarm' },
    });
    drawDay(day(1, { entries: [alarm] }));

    // Still open: no "automatic" on its line, which read as over by itself.
    expect(linesOf()).toEqual([expect.stringMatching(/Alarm: Too warmTemperature above 28 °C$/)]);
    expect(screen.queryByRole('button', { name: /Too warm/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Too warm/ })).not.toBeInTheDocument();
  });

  /** A card that folds shows an alarm's end wherever it shows its start: an alarm that ended is no alarm standing open. */
  it('says an alarm that ended as one line at its end, its start and its end together', () => {
    const alarm = (id: string, hour: number, rule: string, fired: boolean) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        severity: 'critical',
        occurredAt: at(1, hour),
        message: {
          key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved',
          params: [`${rule} (temperature), value=31.2, upper threshold=28, lower threshold=n/a`],
        },
        values: { kind: 'alarm' },
      });
    const lines = dayLines(
      i18next.t.bind(i18next) as never,
      i18next,
      day(1, {
        entries: [note('c', 14), note('b', 13), note('a', 12), alarm('hot-over', 9, 'Too warm', false), alarm('hot', 8, 'Too warm', true)].concat(
          alarm('dry-over', 7, 'Too dry', false),
          alarm('dry', 6, 'Too dry', true),
        ),
      }),
      null,
    );

    expect(lines.map(line => line.key)).toEqual(['c', 'b', 'a', 'hot-over', 'dry-over']);
    expect(lines.filter(line => line.what.kind === 'alarm').map(line => line.what.kind === 'alarm' && line.what.over)).toEqual([true, true]);
    // An alarm that is over is a device's line like any other: one line more is shown rather than folded.
    expect(shownLines(lines)).toHaveLength(5);
  });

  /**
   * A camera's silence is named as Meldungen names it, and a silence counts from when it was last heard, as Meldungen
   * counts it - not from when the cloud noticed. A window of maintenance ended at once has no length to state.
   */
  it('names a camera´s silence and dates a silence from when it was last heard, as Meldungen does', () => {
    const quiet = (id: string, hour: number, fired: boolean, param: string, cameraId: string | null = null) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        cameraId,
        severity: fired ? 'warning' : 'info',
        occurredAt: at(1, hour),
        message: { key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved', params: [param] },
        values: { kind: 'alarm' },
      });
    const lines = dayLines(
      i18next.t.bind(i18next) as never,
      i18next,
      day(1, {
        entries: [
          quiet('cam-back', 9, false, 'Terp Cam, back after 2 h', 'cam-1'),
          quiet('cam', 7, true, 'Terp Cam, last heard 30 min ago', 'cam-1'),
          quiet('off-2', 6, true, 'Device offline, last heard 11 min ago'),
          quiet('off-1-back', 5, false, 'Device offline, back after 1 h'),
          quiet('off-1', 3, true, 'Device offline, last heard 11 min ago'),
        ],
        events: [{ kind: 'maintenance', at: at(1, 2), endedAt: DateTime.fromISO(at(1, 2)).plus({ seconds: 20 }).toISO()! } as never],
      }),
      null,
    );
    const alarms = lines.flatMap(line => (line.what.kind === 'alarm' ? [line.what] : []));

    // Each silence is a line of its own: the one since 05:49 is not "2× seit 02:49" of the one that ended at 05:00.
    expect(alarms.map(one => [one.rule, one.over, one.count, one.until])).toEqual([
      ['Terp Cam without a picture', true, 1, at(1, 9)],
      ['Device offline', false, 1, undefined],
      ['Device offline', true, 1, at(1, 5)],
    ]);
    // A line stands where its silence began, as Start's banner dates it - not when the alarm was raised.
    expect(lines.find(line => line.key === 'off-2')?.at).toBe(DateTime.fromISO(at(1, 6)).minus({ minutes: 11 }).toUTC().toISO());
    expect(lines.find(line => line.key === 'off-1-back')?.at).toBe(DateTime.fromISO(at(1, 3)).minus({ minutes: 11 }).toUTC().toISO());
    expect(lines.find(line => line.key.startsWith('maintenance'))?.what).toMatchObject({ words: 'Maintenance · under 1 min' });
  });

  /**
   * Saturday's card said "18:35 Gerät offline · 8× seit 13. Nov 18:36" of a device quiet since Friday evening: the
   * cloud had raised the one silence again on Saturday. Its lines stand on the day it began, as one line from its start
   * until its end - "09:48 Gerät offline · bis 12:07", not "12:07 Gerät offline · behoben".
   */
  it('files a silence under the day it began, as one line from its start until its end', () => {
    const quiet = (id: string, occurredAt: string, alertId: string, param: string, fired = true) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        deviceId: 'device-1',
        alertId,
        severity: fired ? 'critical' : 'info',
        occurredAt,
        message: { key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved', params: [param] },
        values: { kind: 'alarm' },
      });
    // Quiet from Wednesday 18:00 on, raised at 18:10 and twice more on Thursday, back on Thursday at 11:00.
    const raised = DateTime.fromISO(at(2, 18)).plus({ minutes: 10 }).toISO()!;
    const wednesday = day(2, { entries: [quiet('raised', raised, 'alert-1', 'Device offline, last heard 10 min ago, silent=600')] });
    const thursday = day(1, {
      entries: [
        quiet('back', at(1, 11), 'alert-3', 'Device offline, back after 3 h', false),
        quiet('again-2', at(1, 8), 'alert-3', `Device offline, last heard 14 h ago, silent=${14 * 3600}`),
        quiet('again-1', at(1, 2), 'alert-2', `Device offline, last heard 8 h ago, silent=${8 * 3600}`),
      ],
    });
    const [week] = filedBySilence(i18next, [diaryWeek(5, [thursday, wednesday])]);
    const [filedThursday, filedWednesday] = week.days;

    expect(filedThursday.entries).toEqual([]);
    const lines = dayLines(i18next.t.bind(i18next) as never, i18next, filedWednesday, null);
    expect(lines.map(line => [line.at, line.what.kind === 'alarm' && [line.what.count, line.what.over, line.what.until]])).toEqual([
      [DateTime.fromISO(at(2, 18)).toUTC().toISO(), [1, true, at(1, 11)]],
    ]);

    // Start's newest lines take a silence's raise along with its end, though it was raised on another day.
    const ended = quiet('ended', at(1, 11), 'alert-1', 'Device offline, back after 17 h', false);
    expect(onTheirDay(i18next, [ended, ...wednesday.entries], null).map(one => one.id)).toEqual(['ended', 'raised']);
  });

  /**
   * Verlauf read "09:44 Gerät offline · 2× bis 15:20 · behoben" once a second silence after a restart was over too,
   * while Meldungen gave each its own times: each silence stays a line of its own, from its start until its end.
   */
  it('keeps two silences parted by a restart two lines once both are over', () => {
    const quiet = (id: string, hour: number, alertId: string, fired: boolean) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        deviceId: 'device-1',
        alertId,
        severity: fired ? 'critical' : 'info',
        occurredAt: at(1, hour),
        message: {
          key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved',
          params: [fired ? 'Device offline, last heard 10 min ago, silent=600' : 'Device offline, back after 1 h'],
        },
        values: { kind: 'alarm' },
      });
    const entries = [
      quiet('back-2', 15, 'alert-2', false),
      quiet('again', 12, 'alert-2', true),
      quiet('back-1', 11, 'alert-1', false),
      quiet('first', 9, 'alert-1', true),
    ];
    const lines = dayLines(i18next.t.bind(i18next) as never, i18next, day(1, { entries }), null);

    const minus10 = (hour: number) => DateTime.fromISO(at(1, hour)).minus({ minutes: 10 }).toUTC().toISO();
    expect(lines.map(line => [line.at, line.what.kind === 'alarm' && [line.what.count, line.what.over, line.what.until]])).toEqual([
      [minus10(12), [1, true, at(1, 15)]],
      [minus10(9), [1, true, at(1, 11)]],
    ]);
  });

  /**
   * Friday's card read "18:35 Gerät offline · bis 09:44 · von allein" of a silence that ended on Sunday: "bis 09:44"
   * read as Saturday morning. A moment of another day than the card's says which.
   */
  it('gives a silence´s end its day where it lies on another day than the card´s', () => {
    const quiet = (id: string, occurredAt: string, fired: boolean) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        deviceId: 'device-1',
        alertId: 'alert-1',
        severity: fired ? 'critical' : 'info',
        occurredAt,
        message: {
          key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved',
          params: [fired ? 'Device offline, last heard 10 min ago, silent=600' : 'Device offline, back after 1 d 15 h'],
        },
        values: { kind: 'alarm' },
      });
    drawDay(day(2, { entries: [quiet('raised', at(2, 18), true), quiet('back', at(0, 9), false)] }));

    const end = DateTime.fromISO(at(0, 9));
    expect(linesOf()).toEqual([expect.stringMatching(new RegExp(`^17:50.*Device offline · until ${end.toFormat('ccc')} 09:00 · over`))]);
  });

  /** Its rule went to rest with regulation: the alarm stood red and open in the diary for good. */
  it('ends an alarm whose rule began to rest, without saying that the reading came back', () => {
    const line = (id: string, key: string, hour: number, severity: 'warning' | 'info') =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        severity,
        occurredAt: at(1, hour),
        message: { key, params: ['Too warm (temperature), value=31.2, upper threshold=28, lower threshold=n/a'] },
        values: { kind: 'alarm' },
      });
    drawDay(day(1, { entries: [line('raised', 'message-alarm-triggered', 8, 'warning'), line('rested', 'message-alarm-rested', 9, 'info')] }));

    expect(linesOf()).toEqual([expect.stringMatching(/Too warm · rested after that/)]);
    expect(linesOf()[0]).not.toMatch(/over/);
  });

  /** A card with room for one more line keeps a critical alarm that is over before a warning's of the same minute. */
  it('folds a warning before a critical alarm, never the other way round', () => {
    const over = (id: string, rule: string, severity: 'warning' | 'critical', hour: number, fired: boolean) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        severity: fired ? severity : 'info',
        occurredAt: at(1, hour),
        message: {
          key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved',
          params: [`${rule} (temperature), value=31.2, upper threshold=28, lower threshold=n/a`],
        },
        values: { kind: 'alarm' },
      });
    const lines = dayLines(
      i18next.t.bind(i18next) as never,
      i18next,
      day(1, {
        entries: [
          note('c', 14),
          note('b', 13),
          note('a', 12),
          over('warm-over', 'Too warm', 'warning', 9, false),
          over('mould-over', 'Mould risk', 'critical', 9, false),
          over('warm', 'Too warm', 'warning', 8, true),
          over('mould', 'Mould risk', 'critical', 8, true),
        ],
        events: [out(6, 30)],
      }),
      null,
    );

    expect(shownLines(lines).map(line => line.key)).toEqual(['c', 'b', 'a', 'mould-over']);
  });

  /** Zuletzt listed "Zu warm" above "Schimmelgefahr" when the warning fired seconds after the critical alarm. */
  it('lists a critical alarm above a warning of the same minute, and keeps the minutes in their order', () => {
    const fired = (id: string, rule: string, severity: 'warning' | 'critical', when: string) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        severity,
        occurredAt: when,
        message: { key: 'message-alarm-triggered', params: [`${rule} (temperature), value=31.2, upper threshold=28, lower threshold=n/a`] },
        values: { kind: 'alarm' },
      });
    const minute = (hour: number, second: number) => NOW.minus({ days: 1 }).set({ hour, minute: 39, second }).toUTC().toISO()!;
    const lines = dayLines(
      i18next.t.bind(i18next) as never,
      i18next,
      day(1, {
        entries: [
          fired('warm-later', 'Too warm', 'warning', minute(18, 2)),
          fired('warm', 'Too warm again', 'warning', minute(17, 20)),
          fired('mould', 'Mould risk', 'critical', minute(17, 5)),
        ],
      }),
      null,
    );

    expect(lines.map(line => line.key)).toEqual(['warm-later', 'mould', 'warm']);
  });

  /**
   * A rule is its device's: a controller and a socket of one place both carry "Device offline", and the socket's
   * clearing made the controller's open alarm read "resolved". Each is a line of its own, open or over by its own
   * newest line, and says its device.
   */
  it('keeps two devices´ alarms of one name apart, each open or over by its own lines, and names each device', async () => {
    const offline = (id: string, hour: number, deviceId: string, fired: boolean) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        deviceId,
        severity: fired ? 'warning' : 'info',
        occurredAt: at(1, hour),
        message: {
          key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved',
          params: [fired ? 'Device offline, last heard 11 min ago' : 'Device offline, back after 1 h'],
        },
        values: { kind: 'alarm' },
      });
    const entries = [offline('plug-back', 9, 'plug-1', false), offline('plug', 8, 'plug-1', true), offline('ctrl', 7, 'ctrl-1', true)];
    const lines = dayLines(i18next.t.bind(i18next) as never, i18next, day(1, { entries }), null);
    const alarms = lines.flatMap(line => (line.what.kind === 'alarm' ? [line.what] : []));

    expect(alarms.map(one => [one.entry.id, one.over, one.stands, one.twin])).toEqual([
      ['plug-back', true, false, true],
      ['ctrl', false, true, true],
    ]);

    const before = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      json({
        items: [
          { id: 'plug-1', type: 'plug', name: null },
          { id: 'ctrl-1', type: 'controller', name: null },
        ],
        nextCursor: null,
      }),
    );
    onTestFinished(() => void (globalThis.fetch = before));
    drawDay(day(1, { entries }));

    await waitFor(() =>
      expect(linesOf()).toEqual([
        // A silence stands where it began, eleven minutes before it was raised, and one that is over says until when.
        expect.stringMatching(/^07:49Alarm: Device offline · Plantalytix Socket · until 09:00/),
        expect.stringMatching(/^06:49Alarm: Device offline · Controller/),
      ]),
    );
  });

  /**
   * With a controller and a lamp module in one place, "15:00 Gerät hat neu gestartet" (the lamp's) stood under the
   * controller's lines, and "Zu feucht · Luftfeuchte über 60 %" named no device though Start and Meldungen did. A
   * device's own line says which device where its place holds another; alone in its place it needs no name.
   */
  it('names the device of an alarm´s or a restart´s line where its place holds another device', async () => {
    const humid = entry({
      id: 'humid',
      kind: 'alarm',
      source: 'alarm',
      authorId: null,
      deviceId: 'lamp-1',
      severity: 'warning',
      occurredAt: at(1, 9),
      message: { key: 'message-alarm-triggered', params: ['Too humid (humidity), value=72, upper threshold=60, lower threshold=n/a'] },
      values: { kind: 'alarm' },
    });
    const restart = (id: string, deviceId: string, spaceId = 'space-1') =>
      entry({
        id,
        kind: 'system',
        source: 'device',
        authorId: null,
        deviceId,
        spaceId,
        occurredAt: at(1, 8),
        message: { key: 'message-device-booted', params: ['POWERON'] },
        values: { kind: 'system' } as never,
      });
    const before = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      json({
        items: [
          { id: 'lamp-1', type: 'light', name: null, spaceId: 'space-1' },
          { id: 'ctrl-1', type: 'controller', name: null, spaceId: 'space-1' },
          { id: 'alone-1', type: 'controller', name: 'Cellar', spaceId: 'space-2' },
        ],
        nextCursor: null,
      }),
    );
    onTestFinished(() => void (globalThis.fetch = before));
    drawDay(day(1, { entries: [humid, restart('restart', 'lamp-1'), restart('restart-alone', 'alone-1', 'space-2')] }));

    await waitFor(() => expect(linesOf()[0]).toMatch(/Too humid · Lamp module/));
    expect(linesOf()).toEqual([
      expect.stringMatching(/Too humid · Lamp module/),
      expect.stringMatching(/rebooted · Lamp module/),
      expect.not.stringMatching(/ · (Controller|Cellar)/),
    ]);
  });

  /**
   * "15:00 Gerät offline · bis 15:12" stood unnamed between two "· Zeltcontroller" lines: the lamp had been given up, and
   * the diary knew no name for a device the reader no longer holds. It names it as Verlauf does, from what the answer
   * says the devices of its lines are called - with its tag beside another of its kind.
   */
  it('names a device the reader holds no longer as Verlauf does, from what the diary was told', async () => {
    const offline = (id: string, deviceId: string) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        deviceId,
        severity: 'warning',
        occurredAt: at(1, 9),
        message: { key: 'message-alarm-triggered', params: ['Device offline, last heard 11 min ago'] },
        values: { kind: 'alarm' },
      });
    const before = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      json({
        items: [
          { id: 'ctrl-1', type: 'controller', name: null, spaceId: 'space-1' },
          { id: 'lamp-held', type: 'light', name: null, spaceId: 'space-1' },
        ],
        nextCursor: null,
      }),
    );
    onTestFinished(() => void (globalThis.fetch = before));
    draw(
      <Card
        one={day(1, { entries: [offline('named', 'lamp-named'), offline('unnamed', 'lamp-gone')] })}
        live={false}
        devices={[
          { deviceId: 'lamp-named', name: 'c8 Lampe', type: 'light' },
          { deviceId: 'lamp-gone', name: null, type: 'light' },
        ]}
      />,
    );

    await waitFor(() => expect(linesOf().join('\n')).toMatch(/Device offline · Lamp module · GONE/));
    expect(linesOf().join('\n')).toMatch(/Device offline · c8 Lampe/);
  });

  /**
   * "19:44 Gerät offline" in the diary, "Gerät offline · c10 Probecontroller" in Verlauf: a lamp module stood beside
   * the controller that day and was given up since. A line is named among the devices of its day, as Verlauf's among
   * those of its window - and on a day the controller stood alone, it needs no name.
   */
  it('names a device among the devices that stood there that day, one given up since among them', async () => {
    const offline = entry({
      id: 'ctrl-off',
      kind: 'alarm',
      source: 'alarm',
      authorId: null,
      deviceId: 'ctrl-1',
      spaceId: 'space-1',
      severity: 'warning',
      occurredAt: at(1, 9),
      message: { key: 'message-alarm-triggered', params: ['Device offline, last heard 11 min ago'] },
      values: { kind: 'alarm' },
    });
    const before = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      json({ items: [{ id: 'ctrl-1', type: 'controller', name: 'Probe', spaceId: 'space-1' }], nextCursor: null }),
    );
    onTestFinished(() => void (globalThis.fetch = before));
    const devices = [
      { deviceId: 'ctrl-1', name: 'Probe', type: 'controller' },
      { deviceId: 'lamp-gone', name: 'c10 Lampe', type: 'light' },
    ];

    const { unmount } = draw(<Card one={day(1, { entries: [offline], deviceIds: ['ctrl-1', 'lamp-gone'] })} live={false} devices={devices} />);
    await waitFor(() => expect(linesOf().join('\n')).toMatch(/Device offline · Probe/));
    unmount();

    draw(<Card one={day(1, { entries: [offline], deviceIds: ['ctrl-1'] })} live={false} devices={devices} />);
    await waitFor(() => expect(linesOf().join('\n')).toMatch(/Device offline/));
    expect(linesOf().join('\n')).not.toMatch(/Probe/);
  });

  /** "Wartung in der App gestartet" is somebody's doing, though a device wrote it: no "von allein". */
  it('marks no line a person´s doing that a device wrote as the device´s own', () => {
    const switched = (key: string, params: string[] = []) =>
      entry({ id: key, kind: 'system', source: 'device', authorId: null, message: { key, params }, values: { kind: 'system' } as never });
    drawDay(
      day(1, {
        entries: [
          switched('message-maintenance-mode-activated-remote', ['15']),
          switched('message-device-booted', ['REMOTE']),
          switched('message-device-booted', ['BROWNOUT']),
        ],
      }),
    );

    expect(screen.getAllByRole('listitem').map(line => line.textContent?.endsWith('automatic'))).toEqual([false, false, true]);
  });

  it('offers the demo the way into a line, whose form it may look at and not save', () => {
    session.user = ON_THE_DEMO;
    drawDay(day(1, { entries: [entry({ kind: 'training', text: 'Defoliated', values: { kind: 'training' } })] }));

    expect(screen.getByRole('button', { name: /Defoliated/ })).toBeInTheDocument();
  });

  it('never folds the grower´s own lines behind a device´s: six of their own, then the fold', () => {
    const own = [1, 2, 3, 4, 5, 6, 7, 8].map(n => note(`n${n}`, 6 + n));
    drawDay(day(1, { entries: own.reverse(), events: [{ kind: 'light', at: at(1, 6), on: true, still: false }, out(20, 22)] }));

    expect(linesOf().every(line => /Note n/.test(line))).toBe(true);
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    // Two notes, the lamp and the humidity.
    fireEvent.click(screen.getByRole('button', { name: '+ 4 more' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
  });

  it('fills what is left of four lines with what the devices did, what is out of the ordinary before the lamp', () => {
    const lines = dayLines(
      i18next.t.bind(i18next) as never,
      i18next,
      day(1, {
        entries: [note('a', 9), note('b', 8)],
        events: [
          { kind: 'light', at: at(1, 6), on: true, still: false },
          { kind: 'light', at: at(1, 18), on: false, still: false },
          out(20, 22),
          { ...out(21, 5), metric: 'temperature' as const },
        ],
      }),
      null,
    );

    expect(lines).toHaveLength(5);
    // One line more than fits is shown rather than folded behind a button as tall as itself.
    expect(shownLines(lines)).toHaveLength(5);
    // With more behind the fold: two of their own, and two of the device lines - the readings outside their
    // targets before the lamp.
    const more = [...lines, { ...lines[0], key: 'outside-co2' }];
    expect(shownLines(more).map(line => line.key)).toEqual(['outside-temperature', 'outside-humidity', 'a', 'b']);
  });

  it('leads from today´s picture to the camera, and opens the picture of a day that is over', () => {
    const still = { mediaId: 'still-1', cameraId: 'camera-1', capturedAt: at(0, 9) };
    const { unmount } = drawDay(day(0, { still }), true);
    expect(screen.getByRole('link', { name: /Camera picture of day 35/ })).toHaveAttribute('href', '/cameras/camera-1');
    unmount();

    drawDay(day(1, { still: { ...still, capturedAt: at(1, 13) } }));
    fireEvent.click(screen.getByRole('button', { name: /Camera picture of day 34/ }));
    expect(seen).toEqual(['still-1']);
  });

  it.each([
    ['no camera', []],
    ['another one: this one was carried to a place that is not theirs', ['camera-2']],
  ])('opens today´s picture too for a reader who has %s', (_, cameras) => {
    draw(<Card one={day(0, { still: { mediaId: 'still-1', cameraId: 'camera-1', capturedAt: at(0, 9) } })} live cameras={cameras} />);

    expect(screen.queryByRole('link', { name: /Camera picture/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Camera picture of day 35/ }));
    expect(seen).toEqual(['still-1']);
  });

  it('is headed by a photo written that day where no camera pictured it', () => {
    drawDay(day(1, { entries: [entry({ id: 'photo', kind: 'photo', mediaIds: ['photo-1'], values: { kind: 'photo' } })] }));

    expect(screen.getByRole('img', { name: 'Photo of day 34' })).toHaveAttribute('src', '/media/photo-1');
  });

  it('says an alarm that fired over and over in one line, so a reading hovering at its threshold does not bury the day', () => {
    const alarm = (id: string, minute: number, fired: boolean) =>
      entry({
        id,
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        severity: fired ? 'warning' : 'info',
        occurredAt: DateTime.fromISO(at(1, 2)).plus({ minutes: minute }).toISO()!,
        message: {
          key: fired ? 'message-alarm-triggered' : 'message-alarm-resolved',
          params: [`Too humid (humidity), value=${fired ? 60.4 : 59.7}, upper threshold=60, lower threshold=n/a`],
        },
        values: { kind: 'alarm' },
      });
    const storm = [5, 4, 3, 2, 1, 0].map(minute => alarm(`a${minute}`, minute, minute % 2 === 0));
    const once = [alarm('cleared', 30, false), alarm('fired', 20, true)].map(one => ({
      ...one,
      message: { ...one.message!, params: [one.message!.params[0].replace('Too humid', 'Too dry')] },
    }));
    drawDay(day(1, { entries: [...once, ...storm, entry({ id: 'own', authorId: 'user-1', occurredAt: at(1, 1) })] }));

    const lines = linesOf();
    // The rule that fired three times is one line, which says it is over because its newest line is the clearing - as
    // Alerts has it under "Resolved"; the one that fired once is one line too, its start and its end together; the
    // watering stays in sight.
    expect(lines).toHaveLength(3);
    // A moment of the card's own day is its clock, as the card's stamps are.
    expect(lines.filter(line => /Too humid/.test(line))).toEqual([expect.stringMatching(/Too humid · 3× since 02:00 · over/)]);
    expect(lines.filter(line => /Too dry/.test(line))).toEqual([expect.stringMatching(/Too dry · over(automatic)?$/)]);
    expect(lines[2]).toMatch(/You watered/);
  });

  /** Fifteen pills in one card said nothing new: lines the devices wrote in a row carry "automatic" once, at the head of the run. */
  it('marks a run of the devices´ lines once, at its head, and a run after a person´s line again', () => {
    const step = (id: string, hour: number, index: number) =>
      entry({
        id,
        kind: 'plan',
        source: 'plan',
        authorId: null,
        occurredAt: at(1, hour),
        message: { key: 'message-recipe-advanced', params: [String(index)] },
        values: { kind: 'plan', planId: 'plan-1', stepIndex: index, transition: null },
      });
    drawDay(day(1, { entries: [step('e', 9, 5), note('n', 8), step('c', 7, 3), step('b', 6, 2), step('a', 5, 1)] }));

    const lines = screen.getAllByRole('listitem');
    expect(lines.map(line => line.hasAttribute('data-marked'))).toEqual([true, false, true, true, true]);
    // Each line is marked in the markup; the sheet shows the mark on the first of a run only.
    const sheet = readFileSync(resolve(__dirname, '../src/ui/Lines.module.css'), 'utf8');
    expect(sheet).toMatch(/\.line\[data-marked\]\s*\+\s*\.line\[data-marked\]\s+\.mark\s*\{\s*display:\s*none;/);
  });

  it('folds a run of the same machine line into one, as every summary does', () => {
    const step = (id: string, hour: number) =>
      entry({
        id,
        kind: 'plan',
        source: 'plan',
        authorId: null,
        occurredAt: at(1, hour),
        message: { key: 'message-recipe-advanced', params: ['2'] },
        values: { kind: 'plan', planId: 'plan-1', stepIndex: 1, transition: null },
      });

    expect(dayLines(i18next.t.bind(i18next) as never, i18next, day(1, { entries: [step('c', 9), step('b', 8), step('a', 7)] }), null)).toHaveLength(
      1,
    );
  });
});

/** At 390 "Bereits geerntet" broke "Haze 3, Haze 4" after "Haze" to keep the date and weights beside it. */
describe('a row of a lifecycle sheet', () => {
  it('keeps its name on one line where it fits, and puts what stands beside it under it, at the right', () => {
    const sheet = readFileSync(resolve(__dirname, '../src/screens/grow/Lifecycle.module.css'), 'utf8');

    expect(sheet).toMatch(/\.row :has\(> \.rowMeta\)\s*\{\s*flex-wrap: wrap;/);
    expect(sheet).toMatch(/\.rowMeta\s*\{[^}]*margin-left: auto;/);
  });
});

describe('the diary', () => {
  const written = (id: string, back: number) => entry({ id, kind: 'note', text: `Note ${id}`, occurredAt: at(back, 9), values: { kind: 'note' } });
  const climate = { temperature: 25, humidity: 55, inBandFraction: 1 };
  const drawDiary = (of: GrowListItem = grow) => draw(<Diary grow={of} now={NOW} picturesTo="/grow/pictures" />);

  beforeEach(() => {
    wire.diary[''] = {
      // Days 35 to 29 are week 5, days 28 to 22 week 4.
      items: [
        diaryWeek(
          5,
          [0, 1, 2, 3, 4, 5, 6].map(back => day(back, { climate, entries: back === 4 ? [written('a', 4)] : [] })),
        ),
        diaryWeek(
          4,
          [7, 8, 9].map(back => day(back, { climate, still: { mediaId: `still-${back}`, cameraId: 'camera-1', capturedAt: at(back, 13) } })),
          {
            film: { mediaId: 'film-4', dayFrom: 22, dayTo: 28, lengthSeconds: 20 },
          },
        ),
      ],
      nextCursor: 'earlier',
      people,
    };
    wire.diary.earlier = { items: [diaryWeek(3, [day(14, { climate })])], nextCursor: null, people: [] };
  });

  it('opens the newest three days as cards and folds the days before them into their weeks', async () => {
    drawDiary();

    expect(await screen.findByRole('heading', { name: 'Today · Day 35' })).toBeInTheDocument();
    expect(screen.getAllByRole('article').map(card => card.getAttribute('aria-label'))).toEqual([
      'Today · Day 35',
      'Yesterday · Day 34',
      'Wednesday · Day 33',
    ]);
    // The rest of the week the cards began in, then the week before with what it holds.
    expect(screen.getByRole('button', { name: reads(/^Day 29 to 32 · Flower, week 2/) })).toHaveTextContent('1 entry');
    expect(screen.getByRole('button', { name: reads(/^Day 26 to 28 · Flower, week 1/) })).toHaveTextContent('3 pictures · Weekly film');
  });

  /** A grow ended yesterday and opened again today: the diary read before ends on yesterday, which is not "Today". */
  it('names today from the clock, and is read again once the grow is reopened', async () => {
    const days = (backs: number[]) => ({
      items: [
        diaryWeek(
          5,
          backs.map(back => day(back, { climate, entries: back === 0 ? [] : [written(`n${back}`, back)] })),
        ),
      ],
      nextCursor: null,
      people,
    });
    function Reopen() {
      const update = useUpdateGrow('grow-1');
      return (
        <button type="button" onClick={() => update.mutate({ endedAt: null })}>
          reopen
        </button>
      );
    }
    wire.diary[''] = days([1, 2]);
    draw(
      <>
        <Diary grow={grow} now={NOW} picturesTo="/grow/pictures" />
        <Reopen />
      </>,
    );

    expect(await screen.findByRole('article', { name: 'Yesterday · Day 34' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /^Today/ })).not.toBeInTheDocument();

    wire.diary[''] = days([0, 1, 2]);
    fireEvent.click(screen.getByRole('button', { name: 'reopen' }));

    expect(await screen.findByRole('article', { name: 'Today · Day 35' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Yesterday · Day 34' })).toBeInTheDocument();
    // The grower's own page opens on today's card, whose picture a phone lays across its head; no day before it leads.
    expect(screen.getByRole('article', { name: 'Today · Day 35' })).toHaveAttribute('data-lead', 'true');
    expect(screen.getByRole('article', { name: 'Yesterday · Day 34' })).not.toHaveAttribute('data-lead');
    expect(wire.calls.filter(path => path === '/grows/grow-1/diary')).toHaveLength(2);
  });

  /** The week still running is named by today's stage; the days of it folded away are named by most of their own. */
  it('names a row of folded days by the stage most of them lay in, not by the week´s', async () => {
    const lay = (stage: 'vegetative' | 'flowering', stageWeek: number) => ({ phase: { stage, preset: null, stageWeek } });
    wire.diary[''] = {
      items: [
        diaryWeek(
          5,
          [0, 1, 2, 3, 4, 5, 6].map(back => day(back, { climate, ...(back < 4 ? lay('flowering', 1) : lay('vegetative', 4)) })),
        ),
      ],
      nextCursor: null,
      people,
    };
    drawDiary();

    expect(await screen.findByRole('button', { name: reads(/^Day 29 to 32 · Veg, week 4/) })).toBeInTheDocument();
  });

  it('opens a week´s days where they stand, with its film', async () => {
    drawDiary();

    const row = await screen.findByRole('button', { name: reads(/^Day 26 to 28/) });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(row);

    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('heading', { name: 'Fri 11 Sep · Day 28' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Weekly film · Flower, week 1/ })[0]).toHaveTextContent('Day 22 to 28 in 20 seconds');
  });

  it('is found as it was left by whoever comes back to it: the week opened stays open', async () => {
    const first = drawDiary();
    fireEvent.click(await screen.findByRole('button', { name: reads(/^Day 26 to 28/) }));
    first.unmount();

    // The same entry of the history, come back to.
    drawDiary();

    expect(await screen.findByRole('button', { name: reads(/^Day 26 to 28/) })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('heading', { name: 'Fri 11 Sep · Day 28' })).toBeInTheDocument();
  });

  /** A link that names a day - the camera's "Im Tagebuch zeigen" - finds the diary open on it. */
  describe('opened on a day', () => {
    const into = vi.fn();
    const drawOn = (dayNumber: number) =>
      drawAt(
        <LogProvider>
          <Diary grow={grow} now={NOW} picturesTo="/grow/pictures" />
        </LogProvider>,
        { at: `/grows/grow-1?day=${dayNumber}` },
      );

    beforeEach(() => {
      into.mockClear();
      // jsdom draws nothing, so it has nothing to scroll.
      Element.prototype.scrollIntoView = into;
    });

    it('has the week that holds the day open and its card in view, and leaves the other weeks folded', async () => {
      drawOn(27);

      const card = await screen.findByRole('article', { name: 'Thu 10 Sep · Day 27' });
      expect(screen.getByRole('button', { name: reads(/^Day 26 to 28/) })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('button', { name: reads(/^Day 29 to 32/) })).toHaveAttribute('aria-expanded', 'false');
      expect(into).toHaveBeenCalledTimes(1);
      expect(into.mock.contexts[0]).toBe(card);
    });

    it('reads the weeks before until they hold the day', async () => {
      drawOn(21);

      const card = await screen.findByRole('article', { name: 'Fri 4 Sep · Day 21' });
      expect(wire.asked.filter(call => call.includes('/diary'))).toEqual(['/grows/grow-1/diary', '/grows/grow-1/diary?cursor=earlier&limit=8']);
      expect(into.mock.contexts).toEqual([card]);
    });

    it('brings a day of the open cards into view without unfolding anything', async () => {
      drawOn(34);

      const card = await screen.findByRole('article', { name: 'Yesterday · Day 34' });
      expect(into.mock.contexts).toEqual([card]);
      expect(screen.getByRole('button', { name: reads(/^Day 26 to 28/) })).toHaveAttribute('aria-expanded', 'false');
    });

    it('is left where it was scrolled to for whoever comes back to it', async () => {
      const first = drawOn(27);
      await screen.findByRole('article', { name: 'Thu 10 Sep · Day 27' });
      first.unmount();

      // The same entry of the history, come back to.
      drawOn(27);

      expect(await screen.findByRole('article', { name: 'Thu 10 Sep · Day 27' })).toBeInTheDocument();
      expect(into).toHaveBeenCalledTimes(1);
    });
  });

  it('reads the weeks before only when asked for them, eight at a time', async () => {
    let answer = () => {};
    wire.hold = asked => (asked.includes('cursor=earlier') ? new Promise<void>(resolve => (answer = resolve)) : null);
    drawDiary();

    const earlier = await screen.findByRole('button', { name: 'Earlier weeks' });
    earlier.focus();
    fireEvent.click(earlier);
    // While it asks it says so, and keeps the focus: disabling it dropped the focus, whose ring then read as a button of its own.
    await waitFor(() => expect(earlier).toHaveAttribute('aria-busy', 'true'));
    expect(earlier).toHaveAccessibleName('loading');
    expect(earlier.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(earlier).not.toBeDisabled();
    expect(earlier).toHaveFocus();
    fireEvent.click(earlier);
    act(() => answer());

    expect(await screen.findByRole('button', { name: reads(/^Day 21/) })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Earlier weeks' })).not.toBeInTheDocument();
    expect(wire.asked.filter(call => call.includes('/diary'))).toEqual(['/grows/grow-1/diary', '/grows/grow-1/diary?cursor=earlier&limit=8']);
  });

  it('keeps today´s card where nothing happened yet, and leaves an empty day of the past out', async () => {
    wire.diary[''] = { items: [diaryWeek(5, [day(0), day(1), day(2, { entries: [written('b', 2)] })])], nextCursor: null, people };
    drawDiary();

    expect(await screen.findByText('Nothing written today yet')).toBeInTheDocument();
    expect(screen.getAllByRole('article').map(card => card.getAttribute('aria-label'))).toEqual(['Today · Day 35', 'Wednesday · Day 33']);
  });

  it('has no today for a grow that has ended: its days are dates', async () => {
    wire.diary[''] = { items: [diaryWeek(5, [day(0), day(1, { entries: [written('c', 1)] })])], nextCursor: null, people };
    drawDiary({ ...grow, endedAt: at(0, 9) });

    expect(await screen.findByRole('heading', { name: 'Thu 17 Sep · Day 34' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Today/ })).not.toBeInTheDocument();
  });

  it('keeps what was written for a moment before the grow began in sight, after the last day and without a day of its own', async () => {
    wire.diary[''] = {
      items: [diaryWeek(5, [day(0, { entries: [written('d', 0)] })])],
      nextCursor: null,
      people,
      earlier: [entry({ id: 'early', kind: 'note', authorId: 'user-1', text: 'Seeds arrived', occurredAt: at(40, 9), values: { kind: 'note' } })],
    };
    drawDiary();

    const before = await screen.findByRole('article', { name: 'Before the start' });
    expect(within(before).getByRole('button', { name: /Seeds arrived/ })).toBeInTheDocument();
    expect(within(before).getByRole('listitem')).toHaveTextContent(/^9 Aug 09:00/);
  });
});

describe('the pictures of a grow', () => {
  const still = (back: number) => ({ mediaId: `still-${back}`, cameraId: 'camera-1', capturedAt: at(back, 13) });
  const photo = entry({
    id: 'photo',
    kind: 'photo',
    authorId: 'user-1',
    occurredAt: at(1, 18),
    text: 'First flowers',
    mediaIds: ['photo-1'],
    values: { kind: 'photo' },
  });

  beforeEach(() => {
    wire.diary[''] = {
      items: [
        diaryWeek(5, [day(0, { still: still(0) }), day(1, { still: still(1), entries: [photo] })]),
        diaryWeek(4, [day(7, { still: still(7) })], { film: { mediaId: 'film-4', dayFrom: 22, dayTo: 28, lengthSeconds: 20 } }),
      ],
      nextCursor: null,
      people,
    };
  });

  const drawPictures = () => draw(<Pictures grow={grow} now={NOW} />);

  it('lists them week by week, the camera´s named by their day and a photo as one´s own, under the newest week film', async () => {
    drawPictures();

    expect(await screen.findByRole('heading', { name: 'This week · from day 29' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Flower, week 1 · Day 22 to 28' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map(tile => tile.textContent)).toEqual(['Day 35', 'Your photo', 'Day 34', 'Day 28']);
    expect(screen.getByRole('button', { name: /^Weekly film · Flower, week 1/ })).toBeInTheDocument();
  });

  it('reads a phase alone where one is chosen, and says so where it has no picture', async () => {
    const early = { phaseId: 'phase-0', stage: 'seedling' as const, preset: null, dayFrom: 1, dayTo: 7, split: null, coverMediaId: null, films: [] };
    wire.diary[''] = { items: [], nextCursor: null, people };
    draw(<Pictures grow={grow} now={NOW} chapter={early} />);

    expect(await screen.findByText('No pictures in this phase')).toBeInTheDocument();
    expect(wire.asked).toContain('/grows/grow-1/pictures?dayFrom=1&dayTo=7&limit=8');
  });

  it('shows the photos alone or the camera alone', async () => {
    drawPictures();

    fireEvent.click(await screen.findByRole('button', { name: 'Your photos' }));
    expect(screen.getAllByRole('listitem').map(tile => tile.textContent)).toEqual(['Your photo']);

    fireEvent.click(screen.getByRole('button', { name: 'Camera' }));
    expect(screen.getAllByRole('listitem').map(tile => tile.textContent)).toEqual(['Day 35', 'Day 34', 'Day 28']);
  });

  it('keeps which pictures are shown in the address, so a reload and a link keep it', async () => {
    drawAt(
      <LogProvider>
        <Pictures grow={grow} now={NOW} />
      </LogProvider>,
      { at: '/grow/pictures?show=photos' },
    );

    expect(await screen.findByRole('button', { name: 'Your photos' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Day 35' })).not.toBeInTheDocument();
  });

  it('offers the camera´s pictures as a choice only where a camera watched, and keeps a still somebody made a line of among them', async () => {
    const kept = entry({
      id: 'kept',
      kind: 'photo',
      authorId: 'user-1',
      cameraId: 'camera-1',
      occurredAt: at(2, 13),
      mediaIds: ['still-2'],
      values: { kind: 'photo' },
    });
    wire.diary[''] = { items: [diaryWeek(5, [day(1, { entries: [photo] }), day(2, { entries: [kept] })])], nextCursor: null, people };
    const { unmount } = drawPictures();

    fireEvent.click(await screen.findByRole('button', { name: 'Camera' }));
    expect(screen.getAllByRole('img').map(image => image.getAttribute('src'))).toEqual(['/media/still-2']);
    unmount();

    // Nothing but photos off a phone, and no camera where the grow stands: nothing to choose.
    wire.diary[''] = { items: [diaryWeek(5, [day(1, { entries: [photo] })])], nextCursor: null, people };
    drawPictures();
    expect(await screen.findByRole('button', { name: 'Your photos' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Camera' })).not.toBeInTheDocument();
  });

  it('reads back to the newest weeks that have a picture, and says there is none only once it has read them all', async () => {
    wire.diary[''] = { items: [diaryWeek(5, [day(0)])], nextCursor: 'earlier', people };
    wire.diary.earlier = { items: [diaryWeek(4, [day(7, { still: still(7) })])], nextCursor: 'first', people };
    wire.diary.first = { items: [diaryWeek(3, [day(14)])], nextCursor: null, people };
    drawPictures();

    expect(await screen.findByRole('button', { name: /Day 28$/ })).toBeInTheDocument();
    expect(wire.asked.filter(call => call.includes('cursor=first'))).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Your photos' }));
    expect(await screen.findByText(/^No photos/)).toBeInTheDocument();
    expect(wire.asked.filter(call => call.includes('cursor=first'))).toHaveLength(1);
  });

  it('does not say of weeks without a picture that the grow has none, while earlier weeks could not be read', async () => {
    wire.diary[''] = { items: [diaryWeek(5, [day(0)])], nextCursor: 'earlier', people };
    wire.refused = ['/grows/grow-1/pictures?cursor=earlier&limit=8'];
    drawPictures();

    expect(await screen.findByText('No pictures in these weeks')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Earlier weeks' })).toBeInTheDocument();
  });

  describe('the weeks before', () => {
    const EARLIER = '/grows/grow-1/pictures?cursor=earlier&limit=8';

    beforeEach(() => {
      wire.diary[''] = { items: [diaryWeek(5, [day(0, { still: still(0) })])], nextCursor: 'earlier', people };
      wire.diary.earlier = { items: [diaryWeek(4, [day(7, { still: still(7) })])], nextCursor: null, people };
    });

    it('come eight at a time from the read of the pictures, not of the diary, with the button saying it is busy meanwhile', async () => {
      let answer = () => {};
      wire.hold = asked => (asked === EARLIER ? new Promise<void>(resolve => (answer = resolve)) : null);
      drawPictures();

      const earlier = await screen.findByRole('button', { name: 'Earlier weeks' });
      earlier.focus();
      fireEvent.click(earlier);

      await waitFor(() => expect(earlier).toHaveAttribute('aria-busy', 'true'));
      expect(earlier).toHaveAccessibleName('loading');
      expect(earlier).toHaveAttribute('aria-disabled', 'true');
      expect(earlier.querySelector('[aria-hidden="true"]')).not.toBeNull();
      expect(earlier).not.toBeDisabled();
      expect(earlier).toHaveFocus();
      // A second press while it asks asks for nothing more.
      fireEvent.click(earlier);

      act(() => answer());
      expect(await screen.findByRole('heading', { name: 'Flower, week 1 · Day 22 to 28' })).toBeInTheDocument();
      expect(screen.getAllByRole('listitem').map(tile => tile.textContent)).toEqual(['Day 35', 'Day 28']);
      expect(screen.queryByRole('button', { name: 'Earlier weeks' })).not.toBeInTheDocument();
      expect(wire.asked.filter(call => call.startsWith('/grows/grow-1/'))).toEqual(['/grows/grow-1/pictures', EARLIER]);
    });

    it('leave the pictures shown and the button to ask again when they could not be read', async () => {
      wire.refused = [EARLIER];
      drawPictures();

      fireEvent.click(await screen.findByRole('button', { name: 'Earlier weeks' }));

      expect(await screen.findByText(/^Could not refresh/)).toBeInTheDocument();
      const again = screen.getByRole('button', { name: 'Earlier weeks' });
      expect(again).not.toHaveAttribute('aria-busy');
      expect(screen.getAllByRole('listitem').map(tile => tile.textContent)).toEqual(['Day 35']);
    });

    it('are let go of when the page is left while they come', async () => {
      let asking: AbortSignal | undefined;
      wire.hold = (asked, signal) => (asked === EARLIER ? ((asking = signal), new Promise<void>(() => {})) : null);
      const { unmount } = drawPictures();

      fireEvent.click(await screen.findByRole('button', { name: 'Earlier weeks' }));
      await waitFor(() => expect(asking).toBeDefined());
      unmount();

      expect(asking?.aborted).toBe(true);
    });
  });

  it('makes a line of the diary out of the camera´s picture of a day', async () => {
    drawPictures();
    fireEvent.click(await screen.findByRole('button', { name: /Camera picture of day 34/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add to the diary as an entry' }));

    await waitFor(() => expect(wire.writes).toHaveLength(1));
    expect(wire.writes[0]).toMatchObject({
      method: 'POST',
      path: '/entries',
      body: { kind: 'photo', growId: 'grow-1', cameraId: 'camera-1', mediaIds: ['still-1'], occurredAt: at(1, 13) },
    });
  });

  it('makes a picture the grow´s cover, and offers no line for a picture that already is one', async () => {
    drawPictures();
    fireEvent.click(await screen.findByRole('button', { name: /Photo of day 34/ }));
    const viewer = screen.getByRole('dialog');
    expect(within(viewer).queryByRole('button', { name: 'Add to the diary as an entry' })).not.toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Use as cover' }));

    await waitFor(() => expect(wire.writes).toEqual([{ method: 'PATCH', path: '/grows/grow-1', body: { coverMediaId: 'photo-1' } }]));
  });

  it('offers the demo the cover, whose save is refused before it is sent', async () => {
    session.user = ON_THE_DEMO;
    drawPictures();
    fireEvent.click(await screen.findByRole('button', { name: /Camera picture of day 34/ }));

    const viewer = screen.getByRole('dialog');
    expect(within(viewer).getByRole('button', { name: 'Use as cover' })).toBeInTheDocument();
  });
});
