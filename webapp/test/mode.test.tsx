import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DateTime, Settings } from 'luxon';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Device, PendingSettings } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import type { Told } from '@/log/log-context';
import { ModeCard } from '@/screens/control/ModeCard';
import { hasModeCard } from '@/screens/control/rows';
import { drawAt } from './harness';
import { Toast } from './toast';
import { catalogue, translate } from './translations';

/**
 * Betriebsart, the card over a fridge's or a controller's climate: what runs,
 * off included, and behind "Change" every mode its hardware has. Standard and
 * greenhouse are written on the tap; off asks first; germination and drying
 * open the climate preset, which starts and ends them (ADR 0007).
 */

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN } = await import('./session');
  return { ...(await importOriginal<object>()), useSession: () => SIGNED_IN };
});

const CONTROL = { running: true, drying: false, mode: 'standard', energySaving: false } as NonNullable<Device['control']>;

const device = (type = 'fridge', over: Partial<Device> = {}, lastSeenAt = DateTime.now().toISO()): Device =>
  ({
    id: 'device-1',
    type,
    name: 'Fridge',
    spaceId: 'space-1',
    configuration: { workmode: 'small', night: { temperature: 21, humidity: 55 } },
    settings: { vpdLeafOffsetDay: -2, vpdLeafOffsetNight: 0, ppfdLuxFactor: 0.015 },
    control: CONTROL,
    state: { lastSeenAt, hardware: {}, socketStateChangedAt: {}, socketsReportedAt: null, maintenanceUntil: null },
    ...over,
  }) as Device;

/** What the device's live read says it has not been handed; nothing else of the API answers. */
const live = (pending: PendingSettings | null) =>
  vi
    .mocked(api.get)
    .mockImplementation((path: string) =>
      path === '/devices/device-1/live' && pending
        ? (Promise.resolve({ deviceId: 'device-1', metrics: {}, outputs: {}, setpoints: null, pending }) as never)
        : (Promise.reject(new Error(`no stub for ${path}`)) as never),
    );

const told: Told[] = [];
const said = () => told[0]?.label.replace(/\u00a0/g, ' ');

const presets: [string, boolean][] = [];

const draw = (one: Device, mayManage = true, storedAt: string | null = null) =>
  drawAt(
    <Toast told={told}>
      <ModeCard device={one} mayManage={mayManage} storedAt={storedAt} onPreset={(spell, end) => presets.push([spell, end])} />
    </Toast>,
  );

const card = () => screen.getByRole('region', { name: 'Operating mode' });
const sheet = () => screen.getByRole('dialog', { name: 'Operating mode' });
const tile = (name: RegExp) => within(sheet()).getByRole('radio', { name });

beforeAll(async () => {
  Settings.defaultZone = 'utc';
  await translate();
});

afterAll(() => {
  Settings.defaultZone = 'system';
});

beforeEach(() => {
  vi.mocked(api.patch).mockReset();
  vi.mocked(api.patch).mockResolvedValue(device() as never);
  live(null);
  told.length = 0;
  presets.length = 0;
});

afterEach(() => {
  Settings.now = () => Date.now();
});

describe('the mode card', () => {
  it('is drawn for the devices with work modes, a fridge and a tent controller, and for nothing else', () => {
    expect(hasModeCard(device('fridge'))).toBe(true);
    expect(hasModeCard(device('controller'))).toBe(true);
    expect(hasModeCard(device('plug', { control: null }))).toBe(false);
    expect(hasModeCard(device('fan', { control: null }))).toBe(false);
  });

  /** Off was a row of the device's page that growers did not find: it is a tile beside the other modes now. */
  it('offers a fridge and a tent controller every mode with off first', () => {
    const view = draw(device());
    expect(card()).toHaveTextContent('Operating modeStandardHolds temperature, humidity, light and CO₂ to the targets.Change');
    fireEvent.click(screen.getByRole('button', { name: 'Change, Standard' }));
    expect(
      within(sheet())
        .getAllByRole('radio')
        .map(one => one.querySelector('span span')?.textContent),
    ).toEqual(['Off', 'Standard', 'Greenhouse', 'Germination · dark', 'Drying']);
    expect(tile(/^Standard/)).toHaveAttribute('aria-checked', 'true');
    view.unmount();

    draw(device('controller'));
    fireEvent.click(screen.getByRole('button', { name: 'Change, Standard' }));
    expect(
      within(sheet())
        .getAllByRole('radio')
        .map(one => one.querySelector('span span')?.textContent),
    ).toEqual(['Off', 'Standard', 'Greenhouse', 'Germination · dark', 'Drying']);
    // A controller cools with its sockets, not with a compressor.
    expect(tile(/^Greenhouse/)).toHaveTextContent(
      'Temperature only: light and CO₂ run, the dehumidifier and exhaust sockets only cool, only a humidifier socket holds the humidity.',
    );
  });

  it('writes greenhouse on the tap and answers with the way back', async () => {
    draw(device());
    fireEvent.click(screen.getByRole('button', { name: 'Change, Standard' }));
    expect(tile(/^Greenhouse/)).toHaveTextContent('Temperature only: light and CO₂ run, the compressor only cools, humidity is not controlled.');
    fireEvent.click(tile(/^Greenhouse/));

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/devices/device-1/configuration', { set: { mode: 'greenhouse' } }));
    await waitFor(() => expect(said()).toBe('Operating mode Greenhouse saved'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      await told[0].undo!();
    });
    expect(api.patch).toHaveBeenLastCalledWith('/devices/device-1/configuration', { set: { mode: 'standard' } });
  });

  /** Off stops every output at once, so it is asked as it always was, in the one danger style. */
  it('asks before off, with what stops', () => {
    draw(device());
    fireEvent.click(screen.getByRole('button', { name: 'Change, Standard' }));
    fireEvent.click(tile(/^Off/));

    const asked = screen.getByRole('dialog', { name: 'Switch control off?' });
    expect(within(asked).getByText(/Heater, compressor, light, CO₂ valve and fans go off/)).toBeInTheDocument();
    expect(within(asked).getByRole('button', { name: 'Switch off' }).className).toMatch(/dangerFilled/);
    expect(api.patch).not.toHaveBeenCalled();
  });

  /** The stage decides the work mode (ADR 0007): the tiles lead to the climate preset that starts them. */
  it('leads germination and drying to the climate preset instead of writing them', () => {
    draw(device());
    fireEvent.click(screen.getByRole('button', { name: 'Change, Standard' }));
    expect(tile(/^Drying/)).toHaveTextContent('Starts with the climate preset');
    fireEvent.click(tile(/^Drying/));

    expect(presets).toEqual([['drying', false]]);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('reads a spell that runs, leaves only off beside it, and ends it with the climate preset', () => {
    draw(device('fridge', { control: { ...CONTROL, mode: 'germination' } }));
    expect(card()).toHaveTextContent('Germination · dark');
    fireEvent.click(screen.getByRole('button', { name: 'Change, Germination · dark' }));

    expect(tile(/^Off/)).toBeEnabled();
    expect(tile(/^Standard/)).toBeDisabled();
    expect(tile(/^Greenhouse/)).toBeDisabled();
    expect(
      within(sheet()).getByText('Germination · dark ends with the climate preset; until then, off is the only other choice here.'),
    ).toBeInTheDocument();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'End germination' }));
    expect(presets).toEqual([['germination', true]]);
  });

  it('switches a fridge’s energy saving in its standard mode only, and names it on the card', async () => {
    const view = draw(device());
    fireEvent.click(screen.getByRole('button', { name: 'Change, Standard' }));
    fireEvent.click(within(sheet()).getByRole('switch', { name: 'Energy saving' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/devices/device-1/configuration', { set: { energySaving: true } }));
    await waitFor(() => expect(said()).toBe('Energy saving: on saved'));
    view.unmount();

    const saving = draw(device('fridge', { control: { ...CONTROL, energySaving: true } }));
    expect(card()).toHaveTextContent('Standard · Energy saving');
    saving.unmount();

    draw(device('fridge', { control: { ...CONTROL, mode: 'greenhouse' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Change, Greenhouse' }));
    expect(within(sheet()).queryByRole('switch')).not.toBeInTheDocument();
  });
});

describe('control switched off', () => {
  /** The question said the fans go off where the note under it named four outputs without them. */
  it('lists what stands still in the note as the question that switched it off listed it, in both languages', async () => {
    const languages = { en: await catalogue('en'), de: await catalogue('de') } as unknown as Record<
      string,
      { climateControl: Record<string, Record<string, string>> }
    >;
    for (const [language, last] of [
      ['en', 'fans'],
      ['de', 'Lüfter'],
    ] as const) {
      const words = languages[language].climateControl;
      for (const kind of ['fridge', 'controller']) {
        const list = (sentence: string) => sentence.slice(0, sentence.indexOf(last) + last.length);
        expect(list(words.offLine[kind])).toBe(list(words.stops[kind]));
      }
    }
  });

  it('is the card’s state, with the one tap that switches it on and is answered', async () => {
    draw(device('fridge', { control: { ...CONTROL, running: false } }));

    expect(card()).toHaveTextContent(/^Operating modeOffHeater, compressor, light, CO₂ valve and fans are off/);
    expect(screen.queryByRole('button', { name: /^Change/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Switch control on' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/devices/device-1/configuration', { set: { control: true } }));
    await waitFor(() => expect(said()).toBe('Control on'));
  });

  /** Off stored for a silent device is not yet taken: it goes on regulating, and the card says so. */
  it('says off stored for a silent device as stored', () => {
    Settings.now = () => Date.parse('2026-09-19T15:00:00.000Z');
    draw(device('fridge', { control: { ...CONTROL, running: false } }, '2026-09-19T13:00:00.000Z'), true, '2026-09-19T14:31:00.000Z');
    expect(within(card()).getByRole('status')).toHaveTextContent(/14:31/);
  });

  /** A control the reader may not use is absent: the mode is a fact, and no choice is drawn that they could not make. */
  it('offers a session that may only look nothing that writes', () => {
    const { unmount } = draw(device('fridge', { control: { ...CONTROL, running: false } }), false);
    expect(screen.queryByRole('button', { name: /Switch|Change/ })).toBeNull();
    unmount();

    draw(device('fridge', { control: { ...CONTROL, energySaving: true } }), false);
    expect(card()).toHaveTextContent('Operating modeStandard · Energy saving');
    expect(screen.queryByRole('button', { name: /^Change/ })).not.toBeInTheDocument();
  });
});
