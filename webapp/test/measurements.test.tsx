import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AccessNeed, Entry, GrowListItem, MeasurementDefinition, Plant } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import { ApiError } from '@/api/problem';
import { LogProvider } from '@/log/LogProvider';
import { MeasureSheet } from '@/screens/grow/measurements/MeasureSheet';
import { Measurements } from '@/screens/grow/measurements/Measurements';
import { drawAt, reading } from './harness';
import { spaceWhere, THE_HOST, YOU } from './session';
import { translate } from './translations';

/**
 * What a grow measures, and taking a reading.
 *
 * Both are about the three rules a definition lives under, because every
 * reading ever written points at its key: the list is sent whole, a key is a
 * key once, and what has been measured settles the scope and keeps the row.
 * Every request is the app's own client, mocked at that one seam, so what is
 * asserted is what would go on the wire.
 */
// A chart is a canvas, which jsdom has not got; what it draws is held by Verlauf's model.
vi.mock('@/charts/Chart', () => ({ Chart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} /> }));

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const who = vi.hoisted(() => ({ demo: false }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN, ON_THE_DEMO } = await import('./session');

  return { ...(await importOriginal<object>()), mediaUrl: (id: string) => `/media/${id}`, useSession: () => (who.demo ? ON_THE_DEMO : SIGNED_IN) };
});

const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

const height: MeasurementDefinition = { key: 'height', name: 'Height', unit: 'cm', perPlant: true, targetMin: null, targetMax: null, chart: true };
const ec: MeasurementDefinition = {
  key: 'ec_input',
  name: 'EC · input',
  unit: 'mS/cm',
  perPlant: false,
  targetMin: 1.4,
  targetMax: 1.8,
  chart: true,
};
const runoff: MeasurementDefinition = {
  key: 'runoff_ec',
  name: 'Runoff EC',
  unit: 'mS/cm',
  perPlant: false,
  targetMin: null,
  targetMax: null,
  chart: false,
};

const plant = (id: string, label: string): Plant =>
  ({ id, growId: 'grow-1', strain: 'Amnesia', label, status: 'active', harvest: null, createdAt: at(35) }) as Plant;

const plants = [plant('plant-1', 'Amnesia 1'), plant('plant-2', 'Amnesia 2')];

const heights = [
  { measuredAt: at(6), value: 52, plantId: 'plant-1' as string | null, entryId: 'e-1' },
  { measuredAt: at(3), value: 58, plantId: 'plant-1', entryId: 'e-2' },
  { measuredAt: at(3), value: 54, plantId: 'plant-2', entryId: 'e-3' },
];

/** What the reader may do in the tent the grow stands in, which is what decides the form. */
const state = { measurements: [] as MeasurementDefinition[], plants, heights, seriesFails: false, youMay: 'own' as AccessNeed };

const grow = (measurements: MeasurementDefinition[]): GrowListItem =>
  ({
    id: 'grow-1',
    ownerId: state.youMay === 'own' ? YOU : THE_HOST,
    name: 'Spring run',
    measurements,
    startedAt: at(35),
    phases: [],
    placements: [{ id: 'pl-1', spaceId: 'space-1', startedAt: at(35), endedAt: null, plantIds: null }],
    summary: { dayNumber: 35, stage: 'flowering', groups: [], locations: [] },
  }) as unknown as GrowListItem;

/** Height has been measured on both plants; the EC of the input never has been. */
const series = {
  growId: 'grow-1',
  range: 'grow',
  startsAt: at(35),
  endsAt: at(0),
  originAt: at(35),
  dayFrom: 1,
  dayTo: 35,
};

const measured: Entry = {
  id: 'e-2',
  createdAt: at(3),
  kind: 'measurement',
  occurredAt: at(3),
  source: 'human',
  authorId: 'user-1',
  editedBy: null,
  growId: 'grow-1',
  spaceId: null,
  deviceId: null,
  plantIds: [],
  cameraId: null,
  taskId: null,
  alertId: null,
  severity: null,
  text: null,
  message: null,
  values: {
    kind: 'measurement',
    readings: [
      { key: 'height', value: 58, plantId: 'plant-1' },
      { key: 'height', value: 54, plantId: 'plant-2' },
      { key: 'ec_input', value: 1.6, plantId: null },
    ],
  },
  mediaIds: [],
  undoUntil: null,
  firmware: null,
};

const answers = (path: string) => {
  if (path.startsWith('/grows/grow-1/series')) {
    if (state.seriesFails) throw new ApiError({ status: 500, code: 'boom', title: 'Server error', detail: 'Something broke.', errors: [] });
    return { ...series, measurements: [{ key: 'height', points: state.heights }] };
  }
  if (path === '/grows/grow-1/plants') return { items: state.plants, nextCursor: null };
  if (path === '/grows/grow-1') return grow(state.measurements);
  if (path === '/entries') return { items: [measured], nextCursor: null };
  if (path === '/spaces') return { items: [spaceWhere(state.youMay)], nextCursor: null };
  throw new Error(`nothing mocked for ${path}`);
};

const target = { key: 'grow:grow-1', label: 'Spring run', growId: 'grow-1', spaceId: null, plantIds: [], dayNumber: 35, standsIn: 'space-1' };

const draw = (node: React.ReactNode, path = '/grows/grow-1/measurements') =>
  drawAt(
    <LogProvider>
      <Routes>
        <Route path="/grows/:growId/measurements" element={node} />
        <Route path="*" element={node} />
      </Routes>
    </LogProvider>,
    { at: path },
  );

const drawScreen = async () => {
  draw(<Measurements />);
  await screen.findByRole('heading', { name: 'Measurements' });
};

const sent = () => vi.mocked(api.patch).mock.calls[0];

/** The template chips, which carry the same names as the cards above them. */
const templates = () => within(screen.getByRole('group', { name: 'Templates' }));

beforeAll(() => translate());

beforeEach(() => {
  who.demo = false;
  state.measurements = [height, ec, runoff];
  state.plants = plants;
  state.heights = heights;
  state.seriesFails = false;
  state.youMay = 'own';
  vi.mocked(api.get).mockImplementation((path: string) => Promise.resolve(answers(path)) as never);
  vi.mocked(api.patch).mockImplementation(
    (_path: string, body: unknown) => Promise.resolve(grow((body as { measurements: MeasurementDefinition[] }).measurements)) as never,
  );
  vi.mocked(api.post).mockResolvedValue({ id: 'entry-new', kind: 'measurement', undoUntil: null } as never);
});

describe('what a grow measures', () => {
  it('says so where nothing is measured yet, and offers the templates', async () => {
    state.measurements = [];
    await drawScreen();

    expect(screen.getByText(/Nothing is measured here yet/)).toBeInTheDocument();
    expect(templates().getByRole('button', { name: /Water temp/ })).toBeEnabled();
    expect(screen.getByText(/A measurement is a Measure tile on the Log sheet/)).toBeInTheDocument();
  });

  it('draws each definition with its unit, its scope, its band and the rule no band can hold', async () => {
    await drawScreen();

    const rows = within(screen.getByRole('list', { name: 'Yours' })).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Height · cm');
    expect(rows[0]).toHaveTextContent('per plant');
    expect(rows[1]).toHaveTextContent('per grow · target 1.4–1.8');
    // A target that is not a band at all stays words beside the figure.
    expect(rows[2]).toHaveTextContent('aim for less than the input EC plus a fifth');
    expect(within(rows[2]).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  it('draws the curve of each measurement switched on, over the grow, with what it ran between and what was read last', async () => {
    await drawScreen();

    const rows = within(screen.getByRole('list', { name: 'Yours' })).getAllByRole('listitem');
    // Height is switched on and was measured three times: its curve stands on this page, place or no place.
    expect(await within(rows[0]).findByRole('img', { name: 'Height over the grow: 3 readings between 52 and 58 cm' })).toBeInTheDocument();
    // What was read last is each plant's own: one figure for both said "last 54" of nobody.
    expect(rows[0]).toHaveTextContent('52 to 58 · last Amnesia 1: 58 cm · Amnesia 2: 54 cm');
    // Switched on and never measured, and switched off: no curve to draw.
    expect(within(rows[1]).queryByRole('img')).not.toBeInTheDocument();
    expect(within(rows[2]).queryByRole('img')).not.toBeInTheDocument();
  });

  it('names a reading of the whole grow beside those of its plants, after a plant deleted since', async () => {
    state.heights = [
      { measuredAt: at(1), value: 60, plantId: null, entryId: 'e-4' },
      { measuredAt: at(2), value: 40, plantId: 'plant-gone', entryId: 'e-5' },
      ...heights,
    ];
    await drawScreen();

    expect(
      await screen.findByText(reading(/last Amnesia 1: 58 cm · Amnesia 2: 54 cm · deleted plant: 40 cm · Whole grow: 60 cm$/)),
    ).toBeInTheDocument();
  });

  it('says how many plants a curve is of where they are too many to name', async () => {
    state.plants = Array.from({ length: 6 }, (_, index) => plant(`plant-${index}`, `Amnesia ${index}`));
    state.heights = state.plants.map(({ id }, index) => ({ measuredAt: at(2), value: 50 + index, plantId: id, entryId: `e-${index}` }));
    await drawScreen();

    expect(await screen.findByText('50 to 55 · 6 plants')).toBeInTheDocument();
  });

  it('adds a template in one tap, sending the list it already had with the new row on the end', async () => {
    await drawScreen();

    fireEvent.click(templates().getByRole('button', { name: /Pot size/ }));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(sent()[0]).toBe('/grows/grow-1');
    expect(sent()[1]).toEqual({
      measurements: [
        height,
        ec,
        runoff,
        { key: 'pot_size', name: 'Pot size', unit: 'L', perPlant: true, targetMin: null, targetMax: null, chart: false },
      ],
    });

    // One tap wrote it, so the answer says so and offers the list as it stood.
    expect(await screen.findByText('Pot size is measured now')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.patch).mock.calls[1][1]).toEqual({ measurements: [height, ec, runoff] });
    expect(await screen.findByText(reading('Undone · Pot size is no longer measured'))).toBeInTheDocument();
  });

  it('will not offer a template the grow already measures', async () => {
    state.measurements = [{ key: 'water_temp', name: 'Water temp', unit: '°C', perPlant: false, targetMin: null, targetMax: null, chart: true }];
    await drawScreen();

    expect(templates().getByRole('button', { name: /Water temp/ })).toBeDisabled();
  });

  it('offers pH, but not where a measurement made by hand is called that', async () => {
    await drawScreen();
    expect(templates().getByRole('button', { name: 'pH' })).toBeEnabled();
    cleanup();

    state.measurements = [{ ...ec, key: 'measurement_2', name: 'PH' }];
    await drawScreen();
    expect(templates().getByRole('button', { name: 'pH' })).toBeDisabled();
  });

  it('takes a measurement off the chart with the switch, and changes nothing else about it', async () => {
    await drawScreen();

    fireEvent.click(screen.getByRole('switch', { name: 'EC · input as a curve' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(sent()[1]).toEqual({ measurements: [height, { ...ec, chart: false }, runoff] });
  });

  it('shows the sentence the server refused with, rather than one of its own', async () => {
    vi.mocked(api.patch).mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'measurement_key_twice',
        title: 'Unprocessable',
        detail: 'Two measurements of a grow cannot share a key.',
        errors: [{ field: 'measurements', code: 'duplicate', detail: 'height' }],
      }),
    );
    await drawScreen();

    fireEvent.click(templates().getByRole('button', { name: /Leaf temp/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Two measurements of a grow cannot share a key.');
  });

  it('says the readings could not be read rather than quietly saying nothing about them', async () => {
    state.seriesFails = true;
    await drawScreen();

    expect(await screen.findByText(/What has been measured could not be read just now/)).toBeInTheDocument();
  });

  it('offers the one template whose rule cannot be a band', async () => {
    state.measurements = [];
    await drawScreen();

    fireEvent.click(templates().getByRole('button', { name: /Runoff EC/ }));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(sent()[1]).toEqual({
      measurements: [{ key: 'runoff_ec', name: 'Runoff EC', unit: 'mS/cm', perPlant: false, targetMin: null, targetMax: null, chart: true }],
    });
  });

  it('shows the demo the same form, whose saves are refused before they are sent', async () => {
    who.demo = true;
    await drawScreen();

    expect(screen.getByRole('group', { name: 'Templates' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Height as a curve' })).toBeEnabled();
  });
});

/**
 * The same grow, standing in a tent this account was let into. What a grow
 * measures is part of the grow, so changing it is `manage` there - and a member
 * who may only write lines reads the list and is offered no way to change it.
 */
describe('a member who may only log', () => {
  it('sees the definitions and is offered no templates, no edit and no chart switch', async () => {
    state.youMay = 'log';
    await drawScreen();

    const rows = within(screen.getByRole('list', { name: 'Yours' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Height · cm');
    expect(screen.queryByRole('group', { name: 'Templates' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /, Edit Height$/ })).toBeDisabled();
    expect(within(rows[2]).getByRole('switch')).toBeDisabled();
  });

  it('is what the owner is not: the owner gets the templates and the edit', async () => {
    await drawScreen();

    expect(screen.getByRole('group', { name: 'Templates' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /, Edit Height$/ })).toBeEnabled();
  });
});

describe('changing one measurement', () => {
  const openSheet = async (name: string) => {
    await drawScreen();
    // The series read says which keys have readings, so the sheet knows what is settled.
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(
        expect.stringContaining('/series'),
        expect.objectContaining({ measurements: expect.any(Array) }),
        expect.anything(),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`, Edit ${name}$`) }));
  };

  it('holds the scope and does not offer a delete once anything has been measured under it', async () => {
    await openSheet('Height');

    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('button', { name: 'per plant' })).toBeDisabled();
    expect(within(sheet).getByText('Chosen once, and this one has readings.')).toBeInTheDocument();
    expect(within(sheet).getByText('3 readings are written under this one, so it stays. Turn its curve off instead.')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('deletes one nothing has been written under, once it has been asked about', async () => {
    await openSheet('Runoff EC');

    const sheet = screen.getByRole('dialog');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete it' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(sent()[1]).toEqual({ measurements: [height, ec] });
    expect(await screen.findByText('Runoff EC is no longer measured')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('keeps the key when the name changes, so every reading already written stays named', async () => {
    await openSheet('EC · input');

    const sheet = screen.getByRole('dialog');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Name' }), { target: { value: 'EC in' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(sent()[1]).toEqual({ measurements: [height, { ...ec, name: 'EC in' }, runoff] });
    expect(await screen.findByText('Measurement “EC in” saved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(reading('Undone · Measurement “EC · input” as before the change'))).toBeInTheDocument();
  });

  it('refuses a target that runs downwards and a name another measurement has, each under its field', async () => {
    await openSheet('EC · input');
    const sheet = within(screen.getByRole('dialog'));
    const save = sheet.getByRole('button', { name: 'Save' });

    const from = sheet.getByRole('textbox', { name: 'from' });
    fireEvent.change(from, { target: { value: '50' } });
    expect(from).toHaveAccessibleDescription('“from” is above “to”. A target runs from the lower value to the higher.');
    expect(save).toBeDisabled();
    fireEvent.change(from, { target: { value: '1,8' } });
    expect(save).toBeEnabled();

    const name = sheet.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: ' runoff ec' } });
    expect(name).toHaveAccessibleDescription('Another measurement of this grow is already called “runoff ec”.');
    expect(save).toBeDisabled();
    // Its own name is no other's.
    fireEvent.change(name, { target: { value: 'ec · input' } });
    expect(save).toBeEnabled();
  });

  it('refuses a new measurement under the name of one the grow has, whose key it would share', async () => {
    await drawScreen();
    fireEvent.click(templates().getByRole('button', { name: /own/ }));
    const sheet = within(screen.getByRole('dialog'));

    const name = sheet.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'height' } });
    expect(name).toHaveAccessibleDescription('Another measurement of this grow is already called “height”.');
    expect(sheet.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('says that an end is no number under the field, and keeps it from being dropped', async () => {
    await openSheet('EC · input');
    const sheet = within(screen.getByRole('dialog'));

    const to = sheet.getByRole('textbox', { name: 'to' });
    fireEvent.change(to, { target: { value: 'abc' } });
    expect(to).toHaveAccessibleDescription('to: that is not a number.');
    expect(sheet.getByRole('textbox', { name: 'from' })).not.toHaveAttribute('aria-invalid');
    expect(sheet.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  /** Stored before either was refused: the server takes every change beside it, and so does the sheet. */
  it('leaves a target stored upside down and a name stored twice alone while something else is changed', async () => {
    const odd = { ...ec, name: 'runoff ec', targetMin: 50.12345, targetMax: 10 };
    state.measurements = [odd, runoff];
    await openSheet('runoff ec');
    const sheet = within(screen.getByRole('dialog'));

    expect(sheet.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.change(sheet.getByRole('textbox', { name: 'Unit' }), { target: { value: 'mS' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(sent()[1]).toEqual({ measurements: [{ ...odd, unit: 'mS' }, runoff] });
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('offers no way back to a list the server would refuse now', async () => {
    state.measurements = [
      { ...ec, targetMin: 50, targetMax: 10 },
      { ...runoff, name: 'pH' },
      { ...runoff, key: 'measurement', name: 'PH' },
    ];
    await openSheet('EC · input');
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'from' }), { target: { value: '5' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(reading('Measurement “EC · input” saved'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /, Edit PH$/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete it' }));
    expect(await screen.findByText('PH is no longer measured')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });
});

describe('the Measure sheet', () => {
  const openMeasure = async () => {
    draw(<MeasureSheet target={target} onClose={() => {}} />);
    await screen.findByRole('button', { name: /Height/ });
  };

  it('opens on the first plant and writes one line of what was typed, keyed by measurement and plant', async () => {
    await openMeasure();

    // What was measured last time, and for the plant beside it.
    expect(screen.getByText(reading(/^last 58 cm · .* · Amnesia 2 was 54$/))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(screen.getByRole('status')).toHaveTextContent('62');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe('/entries');
    expect(vi.mocked(api.post).mock.calls[0][1]).toEqual({
      kind: 'measurement',
      growId: 'grow-1',
      // Dated when it was written, so a line that only gets through later is still of that moment.
      occurredAt: expect.any(String),
      sendId: expect.any(String),
      values: { kind: 'measurement', readings: [{ key: 'height', value: 62, plantId: 'plant-1' }] },
    });
  });

  it('dates the round to the moment chosen in its corner', async () => {
    const day = at(10).slice(0, 10);
    await openMeasure();

    fireEvent.click(screen.getByRole('button', { name: /^Change when/ }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: day } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '07:45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const body = vi.mocked(api.post).mock.calls[0][1] as { occurredAt: string };
    // The day is the reader´s, and the stamp may name the one beside it.
    expect(Math.abs(Date.parse(body.occurredAt) - Date.parse(`${day}T07:45:00Z`))).toBeLessThan(86_400_000);
  });

  /** As for every other line: the round was sent, and came back refused with all that was typed. */
  it('takes no moment before the grow began, and saves nothing while one is asked for', async () => {
    await openMeasure();
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: /^Change when/ }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: at(60).slice(0, 10) } });

    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save and next plant' })).toBeDisabled();
  });

  it('offers only what is measured of the grow while the whole grow is chosen', async () => {
    await openMeasure();

    fireEvent.click(screen.getByRole('button', { name: 'Whole grow' }));

    expect(screen.queryByRole('button', { name: /Height/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /EC · input/ })).toBeInTheDocument();
    // A round of plants is over: there is one figure to take, and Save takes it.
    expect(screen.queryByRole('button', { name: 'Save and next plant' })).not.toBeInTheDocument();
  });

  it('tries a round´s line again as the same line, and as another once it was put right', async () => {
    await openMeasure();
    const next = () => fireEvent.click(screen.getByRole('button', { name: 'Save and next plant' }));
    const ids = () => vi.mocked(api.post).mock.calls.map(([, body]) => (body as { sendId: string }).sendId);
    vi.mocked(api.post).mockRejectedValueOnce(new Error('lost')).mockRejectedValueOnce(new Error('lost'));

    fireEvent.click(screen.getByRole('button', { name: '6' }));
    next();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and next plant' })).toBeEnabled());
    next();
    await waitFor(() => expect(ids()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and next plant' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    next();
    await waitFor(() => expect(ids()).toHaveLength(3));
    expect(ids()[1]).toBe(ids()[0]);
    expect(ids()[2]).not.toBe(ids()[0]);
  });

  it('sends nothing at all until something has been typed', async () => {
    await openMeasure();

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('takes the figure from a keyboard as readily as from the keypad', async () => {
    await openMeasure();

    for (const key of ['8', '2', ',', '4']) fireEvent.keyDown(document, { key });
    // The comma is a decimal point, because that is where a German keyboard puts one.
    expect(screen.getByRole('status')).toHaveTextContent('82.4');

    fireEvent.keyDown(document, { key: 'Backspace' });
    expect(screen.getByRole('status')).toHaveTextContent('82.');
  });

  /** A figure that is none was left out without a word, and the rest saved: the reading was lost. */
  it('names a figure it cannot read, and saves nothing until it is put right', async () => {
    await openMeasure();
    fireEvent.keyDown(document, { key: '.' });
    expect(screen.getByRole('alert')).toHaveTextContent(/Height/);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.keyDown(document, { key: '5' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  /** The key said "," and the figure said "1.85": a German reader sees the comma the key carries, in the field and on its chip. */
  it('writes what is typed with the reader´s decimal mark, in the figure and on the chip', async () => {
    await translate(['en', 'de'], 'de');
    onTestFinished(() => translate());
    draw(<MeasureSheet target={target} onClose={() => {}} />);
    await screen.findByRole('button', { name: /Height/ });

    for (const key of ['1', ',', '8', '5']) fireEvent.click(screen.getByRole('button', { name: key }));
    expect(screen.getByRole('status')).toHaveTextContent('1,85');
    expect(screen.getByRole('button', { name: /Height/ })).toHaveTextContent('1,85');
    expect(screen.getByRole('status')).not.toHaveTextContent('1.85');
  });

  it('says a reading belongs to a grow where there is none, and offers to start one', async () => {
    const tent = { ...target, key: 'space:space-1', label: 'Cutting fridge', growId: null, spaceId: 'space-1', dayNumber: null };
    draw(<MeasureSheet target={tent} onClose={() => {}} />);

    expect(await screen.findByText('A reading belongs to a grow, and nothing is growing here yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a grow here' })).toHaveAttribute('href', '/grows/new?space=space-1');
    expect(screen.queryByText(/measures nothing beyond the climate/)).not.toBeInTheDocument();
  });
});
