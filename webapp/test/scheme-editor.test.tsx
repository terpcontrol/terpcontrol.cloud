import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { createMemoryRouter, Link, RouterProvider, useLocation } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrowListItem, GrowScheme, GrowthStage, SchemeWeek } from '@fg2/shared-types/v1';
import type { Told } from '@/log/log-context';
import { Feeding } from '@/screens/grow/Feeding';
import { forgetSchemeEdit } from '@/screens/grow/scheme/edit-store';
import { drawAt, json, testClient } from './harness';
import { ON_THE_DEMO, SIGNED_IN } from './session';
import { Toast } from './toast';
import { translate } from './translations';

/**
 * What the Feeding tab promises: that it draws the grid the grow carries and
 * not the chart it came from, that one Save sends that whole grid with the
 * figure just typed in it and nothing else moved, that a refusal is said where
 * the tap was, and that a session which may only look is offered no control it
 * would be refused.
 *
 * The API is stubbed at the wire rather than at the hook, because the body is
 * the point: a grid patched a cell at a time, or patched without its `edited`
 * flag, would pass every test written against the screen alone.
 */

const session = { user: SIGNED_IN };

vi.mock('@/api/session', async importOriginal => ({ ...(await importOriginal<object>()), useSession: () => session.user }));

const amounts = (grow: number | null, bloom: number | null, calMag: number | null) => [
  { productKey: 'bio_grow', name: 'Bio·Grow', value: grow, unit: 'ml/l' },
  { productKey: 'bio_bloom', name: 'Bio·Bloom', value: bloom, unit: 'ml/l' },
  { productKey: 'cal_mag', name: 'Cal·Mag', value: calMag, unit: 'g/l' },
];

const GRID: SchemeWeek[] = [
  { week: 1, stage: 'seedling', ecTarget: 0.4, amounts: amounts(1, null, null) },
  { week: 2, stage: 'vegetative', ecTarget: 0.8, amounts: amounts(2, null, 0.5) },
  { week: 3, stage: 'vegetative', ecTarget: 0.8, amounts: amounts(2, 1, 0.5) },
  { week: 4, stage: 'flowering', ecTarget: 1.2, amounts: amounts(2, 2, 0.5) },
  { week: 5, stage: 'flowering', ecTarget: 1.4, amounts: amounts(null, 2, 0.5) },
  { week: 6, stage: 'flowering', ecTarget: null, amounts: amounts(null, 3, 0.5) },
];

const SCHEME: GrowScheme = {
  origin: { type: 'asset', assetId: 'biobizz-light-mix', version: '2025-05' },
  strength: 1,
  waterEc: 0.4,
  plantType: 'light_mix',
  flipWeek: 4,
  edited: true,
  grid: GRID,
};

const onDay = (day: number): string => new Date(Date.UTC(2026, 7, day, 9)).toISOString();
const begun = (stage: GrowthStage, day: number) => ({ id: `${stage}-${day}`, stage, preset: null, startedAt: onDay(day), plantIds: null });

const growOn = (scheme: GrowScheme | null): GrowListItem =>
  ({
    id: 'grow-1',
    ownerId: 'user-1',
    name: 'Spring run',
    type: 'photoperiod',
    scheme,
    measurements: [],
    startedAt: onDay(1),
    endedAt: null,
    phases: [begun('vegetative', 1), begun('flowering', 25)],
    summary: {
      dayNumber: 35,
      stage: 'flowering',
      preset: 'flower',
      phaseDay: 11,
      weekNumber: 5,
      zone: 'UTC',
      isAuto: false,
      groups: [],
      locations: [],
    },
  }) as unknown as GrowListItem;

const INDEX = {
  schemes: [
    {
      id: 'biobizz-light-mix',
      name: 'Biobizz · Light·Mix',
      manufacturer: 'Biobizz',
      version: '2025-05',
      plantTypes: [
        { key: 'light_mix', name: 'Light·Mix' },
        { key: 'coco_mix', name: 'Coco·Mix' },
      ],
      defaultPlantType: 'light_mix',
      weeks: 6,
      flipWeek: 4,
      source: { title: 'chart', url: 'https://example.invalid', readAt: '2026-09-22' },
    },
  ],
};

interface Call {
  method: string;
  path: string;
  body: any;
}

const wire = {
  calls: [] as Call[],
  refuseSave: null as { status: number; code: string; detail: string } | null,
};

const problem = (status: number, code: string, detail: string) => json({ status, code, title: code, detail, errors: [] }, status);

vi.stubGlobal(
  'fetch',
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/v1/, '');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    wire.calls.push({ method, path, body });

    if (path === '/assets/schemes/index.json') return json(INDEX);
    if (path === '/assets/schemes/biobizz-light-mix.json') return json({ ...INDEX.schemes[0], notes: [], grid: GRID });
    if (method === 'GET' && path === '/schemes') return json({ items: [], nextCursor: null });
    if (method === 'POST' && path === '/schemes') return json({ id: 'own-1', createdAt: '2026-09-22T10:00:00.000Z', ownerId: 'user-1', ...body });
    if (method === 'PATCH' && path === '/grows/grow-1') {
      return wire.refuseSave ? problem(wire.refuseSave.status, wire.refuseSave.code, wire.refuseSave.detail) : json({ ...growOn(body.scheme) });
    }
    return problem(404, 'not_found', `No stub for ${method} ${path}`);
  }),
);

/**
 * Whether the grid may be changed is the grow page's question, asked of the
 * tent this grow stands in; this screen is handed the answer. `rerender` takes
 * the grow rather than the tree, because what moves under this screen is the grow.
 */
const told: Told[] = [];

const tab = (grow: GrowListItem, mayManage: boolean) => (
  <Toast told={told}>
    <Feeding grow={grow} mayManage={mayManage} />
  </Toast>
);

const draw = (grow: GrowListItem, mayManage = true) => {
  const drawn = drawAt(tab(grow, mayManage));
  return { ...drawn, rerender: (next: GrowListItem) => drawn.rerender(tab(next, mayManage)) };
};

/** The tab once the shipped index has been read, which is when the scheme has a name rather than an id. */
const drawn = async (grow = growOn(SCHEME), mayManage = true) => {
  draw(grow, mayManage);
  return screen.findByText('Biobizz · Light·Mix');
};

const patched = () => wire.calls.filter(call => call.method === 'PATCH');

const posted = () => wire.calls.filter(call => call.method === 'POST' && call.path === '/schemes');

beforeAll(() => translate(['en', 'de']));

beforeEach(() => {
  told.length = 0;
  wire.calls = [];
  wire.refuseSave = null;
  session.user = SIGNED_IN;
  // One edit is held for the life of a tab, so each test is a fresh tab.
  forgetSchemeEdit();
});

describe('the feeding tab', () => {
  it('says a grow is fed nothing, and offers the one thing that helps', () => {
    draw(growOn(null));

    expect(screen.getByText('No feeding scheme')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a scheme' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('still offers a grow that is over the grid, which is its record, and explains nothing above the button', () => {
    // The grid a finished grow carries is what it really got: its report and
    // its export read it, so filling one in afterwards is a repair rather than
    // advice about a grow that is still going.
    draw({ ...growOn(null), endedAt: '2026-08-24T15:31:56.000Z' });

    expect(screen.queryByText(/fed no scheme|follows no scheme/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a scheme' })).toBeInTheDocument();
  });

  it('draws where the grid came from, what the grow decided for itself, and the week grid with this week marked', async () => {
    await drawn();

    expect(screen.getByText('Based on')).toBeInTheDocument();
    expect(screen.getByText(/edited · v2025-05/)).toBeInTheDocument();

    // The four the grow decides rather than the chart.
    expect(screen.getByRole('combobox', { name: 'Strength' })).toHaveValue('1');
    expect(screen.getByRole('textbox', { name: 'Water EC' })).toHaveValue('0.4');
    // The figure says what it is: "tap water · EC 0.4", never a bare "tap 0.4".
    expect(screen.getByText('tap water · EC')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('light_mix');
    expect(screen.getByRole('combobox', { name: 'Flip' })).toHaveValue('4');

    // A row per product, a column per week, and the week the grow is in named.
    expect(screen.getByRole('columnheader', { name: 'w1' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'w5' })).toHaveAttribute('data-current', 'true');
    expect(screen.getByRole('rowheader', { name: /Bio·Grow/ })).toBeInTheDocument();
    // The litre is drawn a capital: the face's small "l" reads as an "I". The stored unit stays "g/l".
    expect(screen.getByRole('rowheader', { name: /Cal·Mag/ })).toHaveTextContent('g/L');
    expect(screen.getByRole('button', { name: /^Bio·Bloom, week 5:/ })).toHaveTextContent('2');
    // A week the row is not dosed in is "not this week" rather than nothing at all.
    expect(screen.getByRole('button', { name: /^Bio·Grow, week 5:/ })).toHaveTextContent('–');

    // Which week it is, and behind it how the grid is read: nothing is explained above the buttons.
    expect(screen.getByRole('button', { name: 'Scheme week 5 is this week.' })).toHaveAccessibleDescription(/A scheme on your own shelf is a copy/);
    expect(screen.queryByText(/The flip to flower is week 4/)).not.toBeInTheDocument();
  });

  it('marks no week as this week on a grow that has ended, because its last week is not this one', async () => {
    // The summary is frozen at the day the grow finished, so its week number is
    // its final week - and on a scheme fifteen columns wide, week 32 of a real
    // grow is not even a column that is drawn.
    await drawn({ ...growOn(SCHEME), endedAt: '2026-08-24T15:31:56.000Z' });

    expect(screen.queryByText(/is this week/)).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'w5' })).not.toHaveAttribute('data-current', 'true');
    // How the grid is read and filled in is still a tap away.
    expect(screen.getByRole('button', { name: /The grid/ })).toBeInTheDocument();
  });

  /** The chart flips in week 4, on day 22; a grow rarely does. */
  it('is on the scheme´s first flowering week from an early flip on, and says so', async () => {
    const early = growOn(SCHEME);
    await drawn({
      ...early,
      phases: [begun('vegetative', 1), begun('flowering', 10)] as GrowListItem['phases'],
      summary: { ...early.summary, dayNumber: 12 },
    });

    expect(screen.getByRole('columnheader', { name: 'w4' })).toHaveAttribute('data-current', 'true');
    expect(screen.getByRole('button', { name: 'Scheme week 4 is this week: flower, week 1.' })).toBeInTheDocument();
  });

  it('holds the last week before the flip while the grow does not flower, and says until when', async () => {
    await drawn({ ...growOn(SCHEME), phases: [begun('vegetative', 1)] as GrowListItem['phases'] });

    expect(screen.getByRole('columnheader', { name: 'w3' })).toHaveAttribute('data-current', 'true');
    expect(screen.getByRole('button', { name: 'Scheme week 3 holds until the grow goes into flower.' })).toBeInTheDocument();
  });

  it('reads an autoflower by the grow´s own weeks and asks for no flip', async () => {
    await drawn({ ...growOn(SCHEME), type: 'autoflower', phases: [begun('vegetative', 1)] as GrowListItem['phases'] });

    expect(screen.getByRole('button', { name: 'Scheme week 5 is this week.' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Flip' })).not.toBeInTheDocument();
  });

  it('puts the flip back with the grid it belongs to', async () => {
    await drawn({ ...growOn({ ...SCHEME, flipWeek: 2 }) });

    fireEvent.click(screen.getByRole('button', { name: /^Reset to/ }));
    expect(screen.getByRole('combobox', { name: 'Flip' })).toHaveValue('4');
  });

  /** The old help read the field as the week of the grower's own flip, and a flip moved to it feeds bloom too early or too late. */
  it('says that the flip is not the scheme´s and offers it back, also where no figure was changed', async () => {
    await drawn(growOn({ ...SCHEME, edited: false, flipWeek: 3 }));

    expect(screen.getByRole('button', { name: 'The scheme begins flower in w4; it is set to w3.' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Reset to/ }));
    expect(screen.getByRole('combobox', { name: 'Flip' })).toHaveValue('4');
    expect(screen.queryByText(/The scheme begins flower/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reset to/ })).not.toBeInTheDocument();
  });

  it('says nothing of the flip of a grid the grower edited, which is right for that grid', async () => {
    await drawn(growOn({ ...SCHEME, edited: true, flipWeek: 3 }));

    expect(screen.queryByText(/The scheme begins flower/)).not.toBeInTheDocument();
  });

  it('leaves "none" alone, which is a choice', async () => {
    await drawn(growOn({ ...SCHEME, edited: false, flipWeek: null }));

    expect(screen.queryByText(/The scheme begins flower/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reset to/ })).not.toBeInTheDocument();
  });

  it('sends the whole grid with the one figure changed, and nothing else moved', async () => {
    await drawn();

    fireEvent.click(screen.getByRole('button', { name: /^Bio·Bloom, week 5:/ }));
    fireEvent.change(screen.getByLabelText('Bio·Bloom, week 5'), { target: { value: '3' } });
    fireEvent.blur(screen.getByLabelText('Bio·Bloom, week 5'));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patched()).toHaveLength(1));
    expect(patched()[0].path).toBe('/grows/grow-1');
    expect(patched()[0].body).toEqual({
      scheme: {
        ...SCHEME,
        edited: true,
        grid: GRID.map(week => (week.week === 5 ? { ...week, amounts: amounts(null, 3, 0.5) } : week)),
      },
    });
    // The save answers, and the grid that fed the plants until now is one tap away.
    await waitFor(() => expect(told).toHaveLength(1));
    expect(told[0]).toMatchObject({ label: 'Feeding scheme saved', undone: 'Feeding scheme as before the change' });
    await act(() => told[0].undo?.());
    expect(patched()[1].body).toEqual({ scheme: SCHEME });
  });

  /** A dose and the water's EC are figures a grower reads and types: "2,5" in German, never "2.5" beside an EC of "0,8". */
  it('writes and reads every figure as the reader’s language does', async () => {
    await i18next.changeLanguage('de');
    try {
      draw(growOn(SCHEME));
      await screen.findByText('Biobizz · Light·Mix');

      expect(screen.getByRole('button', { name: /^Cal·Mag, Woche 2:/ })).toHaveTextContent('0,5');
      expect(screen.getByRole('textbox', { name: 'Wasser-EC' })).toHaveValue('0,4');

      fireEvent.click(screen.getByRole('button', { name: /^Cal·Mag, Woche 2:/ }));
      expect(screen.getByLabelText('Cal·Mag, Woche 2')).toHaveValue('0,5');
      fireEvent.change(screen.getByLabelText('Cal·Mag, Woche 2'), { target: { value: '2,5' } });
      fireEvent.blur(screen.getByLabelText('Cal·Mag, Woche 2'));
      expect(screen.getByRole('button', { name: /^Cal·Mag, Woche 2:/ })).toHaveTextContent('2,5');

      fireEvent.change(screen.getByRole('textbox', { name: 'Wasser-EC' }), { target: { value: '0,6' } });
      fireEvent.blur(screen.getByRole('textbox', { name: 'Wasser-EC' }));
      expect(screen.getByRole('textbox', { name: 'Wasser-EC' })).toHaveValue('0,6');

      fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
      await waitFor(() => expect(patched()).toHaveLength(1));
      expect(patched()[0].body.scheme.waterEc).toBe(0.6);
      expect(patched()[0].body.scheme.grid[1].amounts[2].value).toBe(2.5);
    } finally {
      await act(() => i18next.changeLanguage('en'));
    }
  });

  /** A scheme chosen is drawn at once and feeds nothing until it is saved: the bar that says so comes with it, without a reload. */
  /** A scheme chosen is one decision with a button of its own: written at once, answered with the way back. */
  it('saves a scheme as it is chosen, answers with its name and offers the grow as it stood', async () => {
    draw(growOn(null));

    fireEvent.click(screen.getByRole('button', { name: 'Choose a scheme' }));
    fireEvent.click(await screen.findByRole('button', { name: /Biobizz · Light·Mix/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Switch to this scheme' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Switch to this scheme' }));

    await waitFor(() => expect(told).toHaveLength(1));
    expect(patched()).toHaveLength(1);
    // Taking it back leaves the grow as it stood: on no scheme.
    expect(told[0]).toMatchObject({ label: expect.stringMatching(/^Feeding scheme: Biobizz/), undone: 'Grow without a feeding scheme' });
    expect(screen.queryByText('not saved')).not.toBeInTheDocument();
  });

  it('says what the server said when the save was refused, and keeps the edit on the screen', async () => {
    wire.refuseSave = { status: 422, code: 'measurement_key_twice', detail: 'This grow already measures that.' };
    await drawn();

    fireEvent.click(screen.getByRole('button', { name: /^Bio·Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio·Grow, week 1'), { target: { value: '2' } });
    fireEvent.blur(screen.getByLabelText('Bio·Grow, week 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This grow already measures that.');
    expect(screen.getByRole('button', { name: /^Bio·Grow, week 1:/ })).toHaveTextContent('2');
  });

  /** "abc" in a cell became a week nobody doses, without a word: what is not a dose is refused, naming the cell. */
  it('refuses a dose it cannot read, names the cell, and keeps what the cell had', async () => {
    await drawn();

    fireEvent.click(screen.getByRole('button', { name: /^Bio·Grow, week 1:/ }));
    const cell = screen.getByLabelText('Bio·Grow, week 1');
    fireEvent.change(cell, { target: { value: 'abc' } });
    fireEvent.keyDown(cell, { key: 'Enter' });

    // Enter leaves the cell open on what was typed, the sentence under the grid says why.
    expect(screen.getByRole('alert')).toHaveTextContent('Bio·Grow, week 1: that is not a number. The cell stays as it was.');
    expect(screen.getByLabelText('Bio·Grow, week 1')).toHaveAttribute('aria-invalid', 'true');

    // Leaving it closes it on what it had, and the sentence stays.
    fireEvent.change(cell, { target: { value: '-2' } });
    fireEvent.blur(cell);
    expect(screen.getByRole('alert')).toHaveTextContent('Bio·Grow, week 1: a dose is 0 or more.');
    expect(screen.getByRole('button', { name: /^Bio·Grow, week 1:/ })).toHaveTextContent(/^1$/);
    expect(screen.queryByText('not saved')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Bio·Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio·Grow, week 1'), { target: { value: '1,5' } });
    fireEvent.blur(screen.getByLabelText('Bio·Grow, week 1'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Bio·Grow, week 1:/ })).toHaveTextContent('1.5');
  });

  it('adds a product to every week at once, and takes one away again', async () => {
    await drawn();

    fireEvent.click(screen.getByRole('button', { name: '+ product' }));
    fireEvent.change(screen.getByLabelText('Product'), { target: { value: 'Silica' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByRole('button', { name: /^Silica, week 1:/ })).toHaveTextContent('–');
    expect(screen.getByRole('button', { name: /^Silica, week 6:/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Silica' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Silica' }));
    expect(screen.queryByRole('button', { name: /^Silica, week 1:/ })).not.toBeInTheDocument();
  });

  it('lengthens the bloom by repeating its last week, and stops offering to once it is long enough', async () => {
    await drawn();

    fireEvent.click(screen.getByRole('button', { name: 'Stretch to 10 flower weeks' }));

    expect(screen.getByRole('columnheader', { name: 'w13' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Bio·Bloom, week 13:/ })).toHaveTextContent('3');
    expect(screen.queryByRole('button', { name: /Stretch to/ })).not.toBeInTheDocument();
  });

  it('keeps the grid on the grower’s own shelf, with the asset and version it started from', async () => {
    await drawn();

    fireEvent.click(screen.getByRole('button', { name: /, Feeding scheme$/ }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Biobizz, my way' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toEqual({ name: 'Biobizz, my way', origin: { assetId: 'biobizz-light-mix', version: '2025-05' }, grid: GRID });
    expect(await screen.findByText('Kept as Biobizz, my way.')).toBeInTheDocument();
    // Saving a copy is not a change to the grow, so nothing was patched.
    expect(patched()).toHaveLength(0);
  });

  /**
   * The EC row is the chart's target read back on the grower's own water, and
   * the one row nobody types into: it is what the doses and the water amount
   * to, so it moves when one of those does.
   */
  it('draws the chart\u2019s EC target on top of the water the grow is fed, and never as a cell to edit', async () => {
    await drawn();

    const row = screen.getByRole('row', { name: /EC target/ });
    // The grow's water measures 0.4, so a chart figure of 0.8 is a meter reading of 1.2.
    expect(
      within(row)
        .getAllByRole('cell')
        .map(cell => cell.textContent),
    ).toEqual(['0.8', '1.2', '1.2', '1.6', '1.8', '\u2013']);
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Water EC' }), { target: { value: '0.9' } });
    expect(within(screen.getByRole('row', { name: /EC target/ })).getAllByRole('cell')[0]).toHaveTextContent('1.3');
  });

  it('leaves the EC row out where the chart publishes none', async () => {
    const plain = GRID.map(week => ({ ...week, ecTarget: null }));
    await drawn(growOn({ ...SCHEME, grid: plain }));

    expect(screen.queryByRole('row', { name: /EC target/ })).not.toBeInTheDocument();
  });

  /**
   * The grid belongs to the grow and not to the reader, so a screen with
   * nothing typed into it follows what the grow says - otherwise the figures on
   * a second device go on being the ones that used to feed these plants, and
   * the bar says "not saved" about a change nobody made.
   */
  it('follows a correction saved elsewhere while nothing has been typed here', async () => {
    const { rerender } = draw(growOn(SCHEME));
    await screen.findByText('Biobizz \u00b7 Light\u00b7Mix');

    const elsewhere = { ...SCHEME, grid: GRID.map(week => (week.week === 1 ? { ...week, amounts: amounts(3, null, null) } : week)) };
    rerender(growOn(elsewhere));

    expect(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ })).toHaveTextContent('3');
    expect(screen.queryByText('not saved')).not.toBeInTheDocument();
  });

  /**
   * The other half of the same rule: a grid that moved under somebody who *is*
   * part way through changing it is a choice, never a silent overwrite.
   */
  it('says the grid was changed elsewhere rather than putting the older one back over it', async () => {
    const { rerender } = draw(growOn(SCHEME));
    await screen.findByText('Biobizz \u00b7 Light\u00b7Mix');

    fireEvent.click(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio\u00b7Grow, week 1'), { target: { value: '5' } });
    fireEvent.blur(screen.getByLabelText('Bio\u00b7Grow, week 1'));

    const elsewhere = { ...SCHEME, grid: GRID.map(week => (week.week === 1 ? { ...week, amounts: amounts(3, null, null) } : week)) };
    rerender(growOn(elsewhere));

    expect(screen.getByRole('alert')).toHaveTextContent('changed elsewhere');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Take theirs' }));
    expect(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ })).toHaveTextContent('3');
    expect(screen.queryByText('changed elsewhere')).not.toBeInTheDocument();
  });

  it('keeps the edit when the reader decides theirs is the grid that stands, and sends that one', async () => {
    const { rerender } = draw(growOn(SCHEME));
    await screen.findByText('Biobizz \u00b7 Light\u00b7Mix');

    fireEvent.click(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio\u00b7Grow, week 1'), { target: { value: '5' } });
    fireEvent.blur(screen.getByLabelText('Bio\u00b7Grow, week 1'));

    const elsewhere = { ...SCHEME, grid: GRID.map(week => (week.week === 1 ? { ...week, amounts: amounts(3, null, null) } : week)) };
    rerender(growOn(elsewhere));
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patched()).toHaveLength(1));
    expect(patched()[0].body.scheme.grid[0].amounts[0].value).toBe(5);
  });

  /**
   * Typed cells are not let go without a word (Chris, 2026-11-13): leaving the grow asks first, in the bar that
   * says they are not saved, and so does the browser's own leaving. A switch to another of the grow's tabs keeps
   * them and asks nothing.
   */
  it('asks before the grow is left with cells typed, and lets it go only once they are discarded', async () => {
    function Address() {
      const at = useLocation();
      return <span data-testid="address">{at.pathname}</span>;
    }
    const page = (
      <Toast told={told}>
        <Feeding grow={growOn(SCHEME)} mayManage />
        <Link to="/grows/grow-1">Diary</Link>
        <Link to="/">Home</Link>
        <Address />
      </Toast>
    );
    const router = createMemoryRouter(
      [
        { path: '/grows/grow-1/feeding', element: page },
        { path: '*', element: <Address /> },
      ],
      { initialEntries: ['/grows/grow-1/feeding'] },
    );
    render(
      <QueryClientProvider client={testClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText('Biobizz \u00b7 Light\u00b7Mix');
    const leaving = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leaving()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio\u00b7Grow, week 1'), { target: { value: '7' } });
    fireEvent.blur(screen.getByLabelText('Bio\u00b7Grow, week 1'));
    expect(leaving()).toBe(true);

    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByText('What you entered here is not saved yet.')).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('/grows/grow-1/feeding');
    expect(screen.getByRole('button', { name: 'Discard' }).className).toMatch(/dangerFilled/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('not saved')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ })).toHaveTextContent('7');

    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/$/));
    expect(leaving()).toBe(false);
    expect(patched()).toEqual([]);
  });

  it('asks nothing when only another tab of the grow is opened, which keeps the typed cells', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/grows/grow-1/feeding',
          element: (
            <Toast told={told}>
              <Feeding grow={growOn(SCHEME)} mayManage />
              <Link to="/grows/grow-1">Diary</Link>
            </Toast>
          ),
        },
        { path: '/grows/grow-1', element: <p>the diary</p> },
      ],
      { initialEntries: ['/grows/grow-1/feeding'] },
    );
    render(
      <QueryClientProvider client={testClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText('Biobizz \u00b7 Light\u00b7Mix');
    fireEvent.click(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio\u00b7Grow, week 1'), { target: { value: '7' } });
    fireEvent.blur(screen.getByLabelText('Bio\u00b7Grow, week 1'));

    fireEvent.click(screen.getByRole('link', { name: 'Diary' }));
    expect(await screen.findByText('the diary')).toBeInTheDocument();
  });

  /** The grow page mounts one tab at a time, so leaving the tab must not be how a half-filled grid is thrown away. */
  it('still has the unsaved grid after the tab was left and come back to', async () => {
    const { unmount } = draw(growOn(SCHEME));
    await screen.findByText('Biobizz \u00b7 Light\u00b7Mix');

    fireEvent.click(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ }));
    fireEvent.change(screen.getByLabelText('Bio\u00b7Grow, week 1'), { target: { value: '7' } });
    fireEvent.blur(screen.getByLabelText('Bio\u00b7Grow, week 1'));
    unmount();

    await drawn();
    expect(screen.getByRole('button', { name: /^Bio\u00b7Grow, week 1:/ })).toHaveTextContent('7');
    expect(screen.getByText('not saved')).toBeInTheDocument();
  });

  // The demo and a member who may only write lines reach this tab the same way:
  // the grow page works out what they may do and hands it down, and the tab
  // draws the figures either way.
  it('shows somebody who may not change it the same figures and none of the controls', async () => {
    session.user = ON_THE_DEMO;
    await drawn(growOn(SCHEME), false);

    expect(screen.getAllByRole('cell', { name: '2' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Bio·Bloom, week 5:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ product' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /, Feeding scheme$/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Tap a cell to edit/)).not.toBeInTheDocument();
  });
});
