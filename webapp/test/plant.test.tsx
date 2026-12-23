import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessNeed, Entry, GrowDiaryDay, GrowListItem, MeasurementDefinition, Plant } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import { ApiError } from '@/api/problem';
import { LogProvider } from '@/log/LogProvider';
import { useGrowPlants } from '@/api/grows';
import { headPicture } from '@/screens/grow/diary/days';
import { Plants } from '@/screens/grow/Plants';
import { PlantPage } from '@/screens/grow/plant/PlantPage';
import { drawAt, reading } from './harness';
import { spaceWhere, THE_HOST, YOU } from './session';
import { translate } from './translations';

/**
 * One plant's page: what is true of this plant and of no other.
 *
 * The readings it draws are the grow's series filtered to this plant, the lines
 * are the ones that name it alone, and its one write is what it is called. A
 * chart is drawn on a canvas jsdom does not have, so it stands in as the label
 * it would have carried - what the curve is made of is asserted elsewhere.
 */
vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/charts/Chart', () => ({ Chart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} /> }));

const who = vi.hoisted(() => ({ demo: false }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN, ON_THE_DEMO } = await import('./session');

  return { ...(await importOriginal<object>()), mediaUrl: (id: string) => `/media/${id}`, useSession: () => (who.demo ? ON_THE_DEMO : SIGNED_IN) };
});

const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

const height: MeasurementDefinition = { key: 'height', name: 'Height', unit: 'cm', perPlant: true, targetMin: null, targetMax: null, chart: true };

/** What the reader may do in Mother tent, where this grow stands: the whole of what the page offers. */
const state = { lines: [] as Entry[], series: null as unknown, plants: [] as Plant[], seriesFails: false, youMay: 'own' as AccessNeed };

const grow: GrowListItem = {
  id: 'grow-1',
  ownerId: 'user-1',
  name: 'Spring run',
  phases: [
    {
      id: 'p1',
      stage: 'flowering',
      preset: null,
      startedAt: at(35),
      source: 'human',
      plantIds: null,
      deviceId: null,
      targets: null,
      setBy: 'user-1',
    },
  ],
  placements: [{ id: 'pl-1', spaceId: 'space-2', startedAt: at(35), endedAt: null, plantIds: null }],
  measurements: [height],
  startedAt: at(35),
  summary: { dayNumber: 35, stage: 'flowering', preset: null, phaseDay: 35, weekNumber: 5, isAuto: false, groups: [], locations: [] },
} as unknown as GrowListItem;

const plant = (id: string, label: string): Plant =>
  ({ id, growId: 'grow-1', strain: 'Amnesia', label, status: 'active', harvest: null, createdAt: at(35) }) as Plant;

const plants = [plant('plant-1', 'Amnesia 1'), plant('plant-2', 'Amnesia 2')];

const series = {
  growId: 'grow-1',
  range: 'grow',
  startsAt: at(35),
  endsAt: at(0),
  originAt: at(35),
  dayFrom: 1,
  dayTo: 35,
  measurements: [
    {
      key: 'height',
      points: [
        { measuredAt: at(6), value: 52, plantId: 'plant-1', entryId: 'e-1' },
        { measuredAt: at(3), value: 58, plantId: 'plant-1', entryId: 'e-2' },
        { measuredAt: at(3), value: 54, plantId: 'plant-2', entryId: 'e-3' },
      ],
    },
  ],
};

const entry = (over: Partial<Entry>): Entry =>
  ({
    id: 'e-2',
    createdAt: at(3),
    kind: 'measurement',
    occurredAt: at(3),
    source: 'human',
    authorId: 'user-1',
    growId: 'grow-1',
    spaceId: null,
    deviceId: null,
    plantIds: ['plant-1'],
    cameraId: null,
    taskId: null,
    alertId: null,
    severity: null,
    text: null,
    message: null,
    values: { kind: 'measurement', readings: [{ key: 'height', value: 58, plantId: 'plant-1' }] },
    mediaIds: [],
    undoUntil: null,
    ...over,
  }) as Entry;

const lines = [
  entry({}),
  entry({ id: 'e-4', kind: 'training', occurredAt: at(17), text: 'Topped above node 5', values: { kind: 'training' } }),
  entry({ id: 'e-5', kind: 'photo', occurredAt: at(5), mediaIds: ['media-1'], values: { kind: 'photo' } }),
];

const spaces = () => [spaceWhere(state.youMay, { id: 'space-2', name: 'Mother tent' })];

const answers = (path: string) => {
  if (path.startsWith('/grows/grow-1/series')) {
    if (state.seriesFails) throw new ApiError({ status: 500, code: 'boom', title: 'Server error', detail: 'Something broke.', errors: [] });
    return state.series;
  }
  if (path === '/grows/grow-1/plants') return { items: state.plants, nextCursor: null };
  // The grow belongs to whoever the tent it stands in does, so the two halves of
  // one reader's standing cannot contradict each other.
  if (path === '/grows/grow-1') return { ...grow, ownerId: state.youMay === 'own' ? YOU : THE_HOST };
  if (path === '/spaces') return { items: spaces(), nextCursor: null };
  if (path === '/entries') return { items: state.lines, nextCursor: null };
  throw new Error(`nothing mocked for ${path}`);
};

const draw = () =>
  drawAt(
    <LogProvider>
      <Routes>
        <Route path="/grows/:growId/plants/:plantId" element={<PlantPage />} />
      </Routes>
    </LogProvider>,
    { at: '/grows/grow-1/plants/plant-1' },
  );

const drawLoaded = async () => {
  draw();
  await screen.findByRole('heading', { name: 'Amnesia 1' });
  await waitFor(() =>
    expect(api.get).toHaveBeenCalledWith(
      expect.stringContaining('/series'),
      expect.objectContaining({ measurements: expect.any(Array) }),
      expect.anything(),
    ),
  );
};

beforeAll(() => translate());

beforeEach(() => {
  who.demo = false;
  state.lines = lines;
  state.series = series;
  state.plants = plants;
  state.seriesFails = false;
  state.youMay = 'own';
  vi.mocked(api.get).mockImplementation((path: string) => Promise.resolve(answers(path)) as never);
  vi.mocked(api.patch).mockResolvedValue(plant('plant-1', 'Tall one') as never);
});

/**
 * The same plant, in a tent this account was let into rather than owns. The
 * plant's own moves are the grow's and want `manage`; a line is `log` when it
 * is your own and `manage` when it is somebody else's, which is the rule the
 * server keeps in one place and this row has to agree with.
 */
/** An action behind the plant's ⋯, which is opened for it where it is closed. */
const behindMore = (name: string): HTMLElement => {
  const more = screen.getByRole('button', { name: /^More for / });
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  return screen.getByRole('button', { name });
};

describe('a member who may only log', () => {
  beforeEach(() => {
    state.youMay = 'log';
  });

  it('is offered none of the plant’s moves', async () => {
    await drawLoaded();

    expect(screen.queryByRole('group', { name: 'What can be done with this plant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument();
  });

  it('may still correct its own line, and may not open somebody else’s', async () => {
    state.lines = [entry({}), entry({ id: 'e-host', authorId: THE_HOST, occurredAt: at(4) })];
    await drawLoaded();

    const own = within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem');
    expect(within(own[0]).getByRole('button', { name: /, Correct this line$/ })).toBeInTheDocument();
    expect(within(own[1]).queryByRole('button', { name: /, Correct this line$/ })).not.toBeInTheDocument();
  });

  it('is what the owner is not: the owner opens both lines and keeps the moves', async () => {
    state.youMay = 'own';
    state.lines = [entry({}), entry({ id: 'e-host', authorId: THE_HOST, occurredAt: at(4) })];
    await drawLoaded();

    const own = within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem');
    expect(within(own[0]).getByRole('button', { name: /, Correct this line$/ })).toBeInTheDocument();
    expect(within(own[1]).getByRole('button', { name: /, Correct this line$/ })).toBeInTheDocument();
    expect(behindMore('Rename')).toBeInTheDocument();
  });
});

describe('a plant of a grow', () => {
  /** A long name made a title of three lines at 390 px: it takes two and is cut there, as a grow's own does. */
  it('gives a long name two lines of title at most', () => {
    const sheet = readFileSync(resolve(__dirname, '../src/screens/grow/plant/Plant.module.css'), 'utf8');
    expect(sheet).toMatch(/\.titles h1 \{[^}]*-webkit-line-clamp: 2;/);
  });

  it('names the plant, the grow and which of its plants this is', async () => {
    await drawLoaded();

    expect(screen.getByRole('heading', { name: 'Amnesia 1' })).toBeInTheDocument();
    expect(screen.getByText(/Spring run/)).toHaveTextContent('1 of 2');
    expect(screen.getByText('Amnesia · Flower')).toBeInTheDocument();
  });

  it('draws its own figures: where its measurement stands, its last training and how far into the grow it is', async () => {
    await drawLoaded();

    expect(screen.getByText('58')).toBeInTheDocument();
    expect(screen.getByText('Height · cm · +6 in 3 d')).toBeInTheDocument();
    expect(screen.getAllByText('D 19')[0]).toHaveClass(/figureValue/);
    expect(screen.getByText('Day 35')).toBeInTheDocument();
  });

  it('charts what was measured on it, with the other plants of the grow beside it', async () => {
    await drawLoaded();

    expect(await screen.findByRole('img', { name: 'Height of Amnesia 1 over the grow' })).toBeInTheDocument();
    // One line per plant, each named: a per-plant measurement is not one curve across all of them.
    expect(screen.getByText('Amnesia 2')).toBeInTheDocument();
  });

  it('lists the lines that name this plant, by the day of the grow they happened on', async () => {
    await drawLoaded();

    const own = within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem');
    expect(own[0]).toHaveTextContent('D 33');
    expect(own[0]).toHaveTextContent('Height 58 cm');
    expect(own[1]).toHaveTextContent('Topped above node 5');
    expect(screen.getByText('grow entries apply too')).toBeInTheDocument();
  });

  /** "1 / own entries" stood as a figure over a second heading "Own entries": one heading says it, singular for one. */
  it('heads its own lines once, with how many there are, singular for one', async () => {
    state.lines = [entry({})];
    await drawLoaded();

    expect(screen.getByText('1 own entry')).toBeInTheDocument();
    expect(screen.queryByText('Own entries')).not.toBeInTheDocument();
    expect(screen.queryByText('own entries')).not.toBeInTheDocument();
  });

  /** A line with three pictures read "1 Foto" here and "3 Fotos" in the Bericht; the day card's cover was its last picture, the hero its first. */
  it('counts the pictures of its lines, and is headed by a line´s first picture as the day card is', async () => {
    state.lines = [entry({ id: 'e-5', kind: 'photo', occurredAt: at(5), mediaIds: ['media-1', 'media-2', 'media-3'], values: { kind: 'photo' } })];
    await drawLoaded();

    expect(screen.getByText('3 photos')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Amnesia 1, day/ }).getAttribute('src')).toContain('media-1');
    const day = { dayNumber: 4, date: '2026-11-10', still: null, entries: state.lines } as unknown as GrowDiaryDay;
    expect(headPicture(day)?.mediaId).toBe('media-1');
  });

  it('says what is missing rather than drawing an empty frame', async () => {
    state.lines = [];
    state.series = { ...series, measurements: [] };
    await drawLoaded();

    expect(screen.getByText('No photo of this plant yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing logged about this plant on its own')).toBeInTheDocument();
    expect(screen.getByText('Nothing measured for this plant yet')).toBeInTheDocument();
  });

  it('renames the plant, sending what was typed and nothing else', async () => {
    await drawLoaded();

    fireEvent.click(behindMore('Rename'));
    const sheet = screen.getByRole('dialog');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Label' }), { target: { value: 'Tall one' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(vi.mocked(api.patch).mock.calls[0][0]).toBe('/plants/plant-1');
    expect(vi.mocked(api.patch).mock.calls[0][1]).toEqual({ label: 'Tall one', strain: 'Amnesia' });

    // The write answers with what holds now, and taking it back sends the name it had.
    expect(await screen.findByText('Amnesia 1 is now called Tall one')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.patch).mock.calls[1][1]).toEqual({ label: 'Amnesia 1', strain: 'Amnesia' });
    expect(await screen.findByText(reading('Undone · Tall one is now called Amnesia 1'))).toBeInTheDocument();
  });

  /** Two plants of one grow under one name are one plant wherever a line names them. */
  it('does not save a name another plant of the grow has', async () => {
    await drawLoaded();

    fireEvent.click(behindMore('Rename'));
    const sheet = screen.getByRole('dialog');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Label' }), { target: { value: ' Amnesia 2 ' } });
    expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Another plant of this grow is already called “Amnesia 2”.');

    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Label' }), { target: { value: 'Amnesia 3' } });
    expect(within(sheet).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(sheet).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the sentence the server refused the rename with', async () => {
    vi.mocked(api.patch).mockRejectedValue(
      new ApiError({ status: 403, code: 'demo_session', title: 'Forbidden', detail: 'The demo account cannot change anything.', errors: [] }),
    );
    await drawLoaded();

    fireEvent.click(behindMore('Rename'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The demo account cannot change anything.');
  });

  it('shows the demo every form of a plant, whose saves are refused before they are sent', async () => {
    who.demo = true;
    await drawLoaded();

    expect(behindMore('Rename')).toBeInTheDocument();
    expect(behindMore('Move this plant')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest this plant' })).toBeInTheDocument();
  });

  it('opens the grow´s own sheets on this plant rather than sending the grower back to pick it again', async () => {
    await drawLoaded();

    fireEvent.click(behindMore('Move this plant'));
    const move = await screen.findByRole('dialog');
    // The picker opens on this plant alone, and the rest of the grow is still there to widen it to.
    expect(within(move).getByRole('button', { name: 'Amnesia 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(move).getByRole('button', { name: 'Amnesia 2' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(move).getByRole('button', { name: 'Mother tent' })).toBeInTheDocument();
  });

  /** Three of the five carried an icon: one form for all, words alone. */
  it('says its actions in one form, words without icons', async () => {
    await drawLoaded();

    // What comes next is the page's one button; what is done now and then is behind the ⋯ beside the name.
    const actions = screen.getByRole('group', { name: 'What happens to this plant' });
    expect(
      within(actions)
        .getAllByRole('button')
        .map(button => button.textContent),
    ).toEqual(['Harvest this plant']);
    expect(actions.querySelector('svg')).toBeNull();
    behindMore('Rename');
    expect(
      ['Move this plant', 'Split off from the rest', 'Rename', 'Delete plant'].filter(name => screen.queryByRole('button', { name })),
    ).toHaveLength(4);
  });

  /**
   * A choice leaves the page with the menu's list, so a sheet it opened had nothing to give the focus back to, and the
   * focus fell to the nearest control - the harvest button, one Enter from a harvest nobody asked for.
   */
  it('keeps the focus on the ⋯ a choice was made from, and returns it there when the delete question is cancelled', async () => {
    await drawLoaded();
    const more = screen.getByRole('button', { name: /^More for / });

    // The sheet takes the focus while it is open and gives it back to where it came from.
    fireEvent.click(behindMore('Rename'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(more).toHaveFocus());

    fireEvent.click(behindMore('Delete plant'));
    screen.getByRole('button', { name: 'Harvest this plant' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(more).toHaveFocus();
  });

  it('will not offer a harvest for a plant that is already down', async () => {
    state.plants = [{ ...plants[0], status: 'harvested', harvest: { harvestedAt: at(1), wetWeightG: 100, dryWeightG: null } }, plants[1]];
    await drawLoaded();

    expect(screen.queryByRole('button', { name: 'Harvest this plant' })).not.toBeInTheDocument();
    expect(behindMore('Move this plant')).toBeInTheDocument();
  });

  it('opens a line somebody wrote in the sheet it was written in, and takes it back from there', async () => {
    await drawLoaded();

    const own = within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem');
    fireEvent.click(within(own[0]).getByRole('button', { name: /, Correct this line$/ }));

    const sheet = await screen.findByRole('dialog', { name: 'Measure' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete this entry' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/entries/e-2'));
  });

  it('says the readings could not be read rather than that nothing was ever measured', async () => {
    state.seriesFails = true;
    draw();
    await screen.findByRole('heading', { name: 'Amnesia 1' });

    expect(await screen.findByText(/The readings could not be read just now/)).toBeInTheDocument();
    expect(screen.queryByText('Nothing measured for this plant yet')).not.toBeInTheDocument();
    // The lines are read separately and are still there to be read.
    expect(within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem')[0]).toHaveTextContent('Height 58 cm');
  });
});

/**
 * The harvest sheet's help says both weights may stay empty and be filled in later on the plant - and nothing in the
 * app could add or correct a weight once the harvest was written.
 */
describe('a harvest´s weights, later', () => {
  const cut = entry({
    id: 'cut',
    kind: 'harvest',
    occurredAt: at(4),
    plantIds: ['plant-1', 'plant-2'],
    values: { kind: 'harvest', wetWeightG: 1000, dryWeightG: null } as never,
  });
  const down = (plant: Plant): Plant => ({ ...plant, status: 'harvested', harvest: { harvestedAt: at(4), wetWeightG: 500, dryWeightG: null } });

  beforeEach(() => {
    state.plants = plants.map(down);
    state.lines = [cut];
  });

  it('adds the dry weight and puts a typo right on the harvest´s line, for the plants weighed together', async () => {
    vi.mocked(api.patch).mockResolvedValue(cut as never);
    await drawLoaded();

    fireEvent.click(await screen.findByRole('button', { name: 'Add the weight' }));
    const sheet = await screen.findByRole('dialog', { name: 'Harvest weight' });
    expect(within(sheet).getByText(/^Amnesia 1, Amnesia 2 · harvested on/)).toBeInTheDocument();
    expect((within(sheet).getByLabelText('Wet') as HTMLInputElement).value).toMatch(/^1,?000$/);
    fireEvent.change(within(sheet).getByLabelText('Wet'), { target: { value: '100' } });
    fireEvent.change(within(sheet).getByLabelText('Dry'), { target: { value: '220' } });
    expect(within(sheet).getByRole('status')).toHaveTextContent('Dry weighs more than wet here.');
    fireEvent.change(within(sheet).getByLabelText('Dry'), { target: { value: '22' } });
    expect(within(sheet).queryByRole('status')).not.toBeInTheDocument();
    expect(within(sheet).getByText(/100 g wet shared over 2 plants/)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/entries/cut', { values: { kind: 'harvest', wetWeightG: 100, dryWeightG: 22 } }));
    expect(await screen.findByText('dry 22 g saved')).toBeInTheDocument();
    expect(screen.getByText('Harvest Amnesia 1, Amnesia 2: wet 100 g')).toBeInTheDocument();
  });

  /** "Harvest · wet 1,000 g" on one plant's page read as that plant's own yield. */
  it('names the plants a harvest was weighed together with beside its total', async () => {
    await drawLoaded();

    const own = within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem');
    expect(own[0]).toHaveTextContent(/Harvested · wet 1000 g · with Amnesia 2/);
  });

  it('opens the harvest´s own line on its weights', async () => {
    await drawLoaded();

    const own = within(screen.getByRole('list', { name: 'Own entries' })).getAllByRole('listitem');
    fireEvent.click(within(own[0]).getByRole('button', { name: /, Correct this line$/ }));
    expect(await screen.findByRole('dialog', { name: 'Harvest weight' })).toBeInTheDocument();
  });

  it('corrects a plant no harvest line names on the plant itself', async () => {
    state.lines = [];
    state.plants = [{ ...down(plants[0]), harvest: { harvestedAt: at(4), wetWeightG: 500, dryWeightG: 120 } }, plants[1]];
    await drawLoaded();

    fireEvent.click(await screen.findByRole('button', { name: 'Correct the weight' }));
    const sheet = await screen.findByRole('dialog', { name: 'Harvest weight' });
    fireEvent.change(within(sheet).getByLabelText('Dry'), { target: { value: '110' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/plants/plant-1', { harvest: { harvestedAt: expect.any(String), wetWeightG: 500, dryWeightG: 110 } }),
    );
  });
});

/** A plant put in by mistake is taken out again: asked first, since nothing brings it back. */
/** Its "Neue Pflanze" taken back on its own page left "This plant is not part of this grow." with no title and no way back. */
describe('a plant that is gone', () => {
  it('leaves its grow´s Pflanzen open in its place', async () => {
    state.plants = plants.filter(one => one.id !== 'plant-1');
    drawAt(
      <LogProvider>
        <Routes>
          <Route path="/grows/:growId/plants/:plantId" element={<PlantPage />} />
          <Route path="/grows/:growId/plants" element={<h1>Plants of the grow</h1>} />
        </Routes>
      </LogProvider>,
      { at: '/grows/grow-1/plants/plant-1' },
    );

    expect(await screen.findByRole('heading', { name: 'Plants of the grow' })).toBeInTheDocument();
    // It asked nothing about the plant on the way: its lines answered 404.
    expect(vi.mocked(api.get).mock.calls.filter(([path]) => path === '/entries')).toEqual([]);
  });
});

describe('taking a plant out of its grow', () => {
  it('asks, deletes it and says so, with no way back', async () => {
    vi.mocked(api.delete).mockResolvedValue(undefined as never);
    await drawLoaded();

    fireEvent.click(behindMore('Delete plant'));
    expect(screen.getByText(/^Delete Amnesia 1\? The plant leaves the grow/)).toBeInTheDocument();
    expect(api.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/plants/plant-1'));
    expect(await screen.findByText('Amnesia 1 deleted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  /**
   * A harvested plant takes its own harvest's line out of the diary, weight and all; one cut with others leaves that
   * line as weighed. The question said "What the diary says about it stays" over both.
   */
  it('says that its own harvest goes with it, and that one shared with others stays as weighed', async () => {
    const harvest = (plantIds: string[]) =>
      entry({ id: 'cut', kind: 'harvest', plantIds, values: { kind: 'harvest', wetWeightG: 100, dryWeightG: 22 } as never });
    const down = { ...plants[0], status: 'harvested' as const, harvest: { harvestedAt: at(1), wetWeightG: 50, dryWeightG: 11 } };
    state.plants = [down, plants[1]];
    state.lines = [harvest(['plant-1'])];
    await drawLoaded();

    fireEvent.click(behindMore('Delete plant'));
    expect(await screen.findByText(/its harvest leaves the diary with its weight/)).toBeInTheDocument();
    expect(screen.queryByText(/What the diary says about it stays/)).not.toBeInTheDocument();
    cleanup();

    state.plants = [down, plants[1]];
    state.lines = [harvest(['plant-1', 'plant-2'])];
    await drawLoaded();
    fireEvent.click(behindMore('Delete plant'));
    expect(await screen.findByText(/Its harvest with Amnesia 2 stays in the diary as weighed and names only Amnesia 2/)).toBeInTheDocument();
  });
});

/** The Pflanzen tab: the grow's plants, and one more after the start - what replaces a dead one, a cutting that came later. */
describe('the plants of a grow', () => {
  function Tab({ ended = false, mayManage = true }: { ended?: boolean; mayManage?: boolean }) {
    const read = useGrowPlants('grow-1');
    return <Plants grow={{ ...grow, endedAt: ended ? at(1) : null }} plants={read} spaces={spaces()} mayManage={mayManage} />;
  }
  const drawTab = (props: { ended?: boolean; mayManage?: boolean } = {}) =>
    drawAt(
      <LogProvider>
        <Tab {...props} />
      </LogProvider>,
    );

  it('adds a plant of the last plant´s strain, numbered by the server where no name is typed, and offers to take it out again', async () => {
    vi.mocked(api.post).mockResolvedValue(plant('plant-3', 'Amnesia 3') as never);
    vi.mocked(api.delete).mockResolvedValue(undefined as never);
    drawTab();

    fireEvent.click(await screen.findByRole('button', { name: 'Add a plant' }));
    const sheet = screen.getByRole('dialog', { name: 'Add a plant' });
    expect(within(sheet).getByRole('textbox', { name: 'Strain' })).toHaveValue('Amnesia');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/grows/grow-1/plants', { strain: 'Amnesia' }));
    expect(await screen.findByText('New plant: Amnesia 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/plants/plant-3'));
  });

  it('does not add a plant under a name another plant of the grow has, nor one without a strain', async () => {
    drawTab();

    fireEvent.click(await screen.findByRole('button', { name: 'Add a plant' }));
    const sheet = screen.getByRole('dialog', { name: 'Add a plant' });
    fireEvent.change(within(sheet).getByRole('textbox', { name: /^Name/ }), { target: { value: 'Amnesia 2' } });
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Another plant of this grow is already called “Amnesia 2”.');
    expect(within(sheet).getByRole('button', { name: 'Add' })).toBeDisabled();

    fireEvent.change(within(sheet).getByRole('textbox', { name: /^Name/ }), { target: { value: '' } });
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Strain' }), { target: { value: ' ' } });
    expect(within(sheet).getByRole('button', { name: 'Add' })).toBeDisabled();
  });

  it('offers no plant to a grow that has ended', async () => {
    drawTab({ ended: true });
    expect(await screen.findByText('Amnesia 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a plant' })).not.toBeInTheDocument();
  });

  it('offers none to a reader who may not manage the grow', async () => {
    drawTab({ mayManage: false });
    expect(await screen.findByText('Amnesia 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a plant' })).not.toBeInTheDocument();
  });
});
