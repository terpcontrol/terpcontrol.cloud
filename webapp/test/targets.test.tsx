import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { DateTime, Settings } from 'luxon';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GERMINATION_CHOICES } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import type { Device, DeviceConfiguration, DeviceLive, Me, PendingSettings, Plan, PlanStep, Setpoints } from '@fg2/shared-types/v1';
import type { Told } from '@/log/log-context';
import { Climate } from '@/screens/control/climate/Climate';
import { ControlOffSheet } from '@/screens/devices/ControlSwitch';
import { vapourPressureDeficit } from '@fg2/shared-types/v1-schemas/vpd.js';
import { nowHoldingOf, ownedBy, phaseOf, shapeOf } from '@/screens/control/targets/day-night';
import { draftOf, vpdOf, withDraft } from '@/screens/control/targets/targets-draft';
import { secondsOf, wallClock } from '@/ui/wall-clock';
import { STAGES_WITH_CLIMATE } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { CLIMATE_CHOICES, presetsOf } from '@/ui/presets';
import { deviceWith } from './fixtures';
import { drawAt, json } from './harness';
import { meWith } from './session';
import { Toast } from './toast';
import { translate } from './translations';

/**
 * What the climate cards under Steuerung promise: that nothing on the page is
 * a draft - each figure is saved from its own sheet as the device's whole
 * document with that one figure changed - that a write is answered by the
 * toast and can be taken back, that a plan which would write the figure back
 * is paused first and said so before the tap, that what a silent device has
 * not been handed is marked with what it still holds, and that a session
 * which may only look is offered nothing that writes.
 *
 * The API is stubbed at the wire rather than at the hook, because what matters
 * here is the exact document that leaves - a section written as `{ target }`
 * would take the rest of that section with it, and only the body says whether
 * it did.
 */

const NOW = DateTime.fromISO('2026-09-19T12:00:00.000Z');

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN } = await import('./session');

  return { ...(await importOriginal<object>()), useSession: () => SIGNED_IN };
});

/** What the controller is running: the six targets, and beside each the tuning a save must keep. */
const CONFIGURATION: DeviceConfiguration = {
  workmode: 'breed',
  day: { temperature: 25, humidity: 60, heating: 'hard' },
  night: { temperature: 20, humidity: 55 },
  co2: { target: 800, sunsetOff: 1 },
  lights: { sunrise: 15, sunset: 15 },
  'lights.limit': 80,
  daynight: { day: 21600, night: 64800, maxDehumidifySeconds: 120 },
};

const device = (over: Partial<Device> = {}, hardware: Record<string, string> = { co2: 'on' }): Device =>
  deviceWith({
    createdAt: NOW.minus({ days: 60 }).toISO()!,
    name: 'Blue Dream tent',
    configuration: CONFIGURATION,
    state: {
      lastSeenAt: DateTime.now().minus({ seconds: 20 }).toISO()!,
      claimedAt: NOW.minus({ days: 60 }).toISO()!,
      firmwareId: 'build-1',
      hardware,
    },
    ...over,
  });

/** A device with a control of its own, on its standard day and night. */
const CONTROL: NonNullable<Device['control']> = {
  running: true,
  drying: false,
  mode: 'standard',
  energySaving: false,
  germinationChoices: GERMINATION_CHOICES,
};

/** The step a running plan stands on: its own figures and twelve hours of light, the hour it comes on left to the device. */
const STEP: PlanStep = {
  id: 'step-1',
  name: 'Flower',
  stage: 'flowering',
  preset: null,
  duration: { value: 42, unit: 'days' },
  settings: { day: { temperature: 25, humidity: 50 }, night: { temperature: 20, humidity: 50 }, co2: { target: 1000 }, lights: { limit: 100 } },
  lightHours: 12,
  waitForConfirmation: false,
  confirmationMessage: null,
  germinationChoices: null,
};

const plan = (status: Plan['state']['status']): Plan => ({
  id: 'plan-1',
  createdAt: NOW.minus({ days: 30 }).toISO()!,
  deviceId: 'device-1',
  templateId: null,
  name: 'Autoflower, 12 weeks',
  steps: [STEP],
  loop: false,
  notify: { mode: 'off', email: null, writeEntries: true },
  state: {
    status,
    activeStepIndex: 0,
    stepStartedAt: NOW.minus({ days: 4 }).toISO()!,
    pausedElapsedMs: 0,
    pauseReason: null,
    lastAppliedAt: NOW.minus({ minutes: 20 }).toISO()!,
    confirmationNotifiedAt: null,
    confirmationAskedAt: null,
    confirmationAskTriedAt: null,
  },
});

/** The account, for the one thing this page reads off it: the zone its clock times are in. */
const account = (timezone: string): Me =>
  meWith({ preferences: { units: { temperature: 'celsius', weight: 'grams', volume: 'liters' }, locale: 'en', timezone } });

/* ------------------------------------------------------------- the wire */

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const wire = {
  plan: null as Plan | null,
  /** What the server says of the device right now; none answers 404, which leaves the page to the schedule. */
  live: null as Partial<Setpoints> | null,
  /** What the cloud stored that a silent device has not been handed. */
  pending: null as PendingSettings | null,
  /** The account's zone; none leaves the page on the browser's, which the test keeps on UTC. */
  zone: null as string | null,
  /** What PUT /configuration answers with instead of the document, when a refusal is wanted. */
  refuseSave: null as { status: number; code: string; detail: string; errors?: { field: string; code: string; detail: string }[] } | null,
  /** The roles of the sockets paired at the device; none answers 404, a device that reports no table. */
  sockets: null as string[] | null,
  /** The grow standing in the place, as its overview names it; none answers a place nothing grows in. */
  grow: null as { stage: string; preset: string | null } | null,
  /** The grows the account reads, by name, stage and the place they stand in. */
  grows: [] as { id: string; name: string; endedAt: null; summary: { stage: string; locations: { spaceId: string }[] } }[],
  /** What the place's overview says of the grows whose plants stand there. */
  cards: [] as { growId: string; stage: string; allCut: boolean }[],
  /** The climate the place's alarm thresholds followed before a save that moved them, where the save is to answer one. */
  bandsBefore: undefined as { stage: string; preset: string | null } | null | undefined,
  /** The document the server holds, which every save replaces. */
  stored: CONFIGURATION,
  calls: [] as Call[],
};

const problem = (status: number, code: string, detail: string, errors: { field: string; code: string; detail: string }[] = []) =>
  json({ status, code, title: code, detail, errors }, status);

vi.stubGlobal(
  'fetch',
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(/^\/v1/, '');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    wire.calls.push({ method, path, body });

    if (method === 'GET' && path === '/me') {
      return wire.zone ? json(account(wire.zone)) : problem(404, 'not_found', 'No account here.');
    }
    if (method === 'GET' && path === '/devices/device-1') return json(device({ configuration: wire.stored }));
    if (method === 'GET' && path === '/devices/device-1/live') {
      return wire.live
        ? json({
            deviceId: 'device-1',
            metrics: {},
            outputs: {},
            setpoints: { day: {}, night: {}, active: 'day', ...wire.live },
            pending: wire.pending,
          })
        : problem(404, 'not_found', 'Nothing heard.');
    }
    if (method === 'GET' && path === '/devices/device-1/sockets') {
      return wire.sockets
        ? json({
            items: wire.sockets.map((role, slot) => ({
              slot,
              role,
              hardwareId: '',
              address: `10.0.0.${slot + 2}`,
              state: 'off',
              override: null,
              timer: null,
              stateChangedAt: null,
            })),
            nextCursor: null,
          })
        : problem(404, 'not_found', 'No socket table.');
    }
    if (method === 'GET' && path === '/grows') return json({ items: wire.grows, nextCursor: null });
    if (method === 'GET' && path === '/spaces/space-1/overview') {
      return json({ spaceId: 'space-1', name: 'Tent', grows: wire.grow ? [{ growId: 'grow-1', ...wire.grow }] : wire.cards, climates: [] });
    }
    if (method === 'GET' && path === '/devices/device-1/plan') {
      return wire.plan ? json(wire.plan) : problem(404, 'plan_not_found', 'This device is not being run by a plan.');
    }
    if (method === 'DELETE' && path === '/devices/device-1/plan') {
      wire.plan = plan('stopped');
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && path === '/devices/device-1/plan/transitions') {
      wire.plan = plan(body.kind === 'pause' ? 'paused' : 'running');
      return json(wire.plan);
    }
    if (method === 'PATCH' && path === '/devices/device-1/configuration') {
      if (wire.refuseSave) return problem(wire.refuseSave.status, wire.refuseSave.code, wire.refuseSave.detail, wire.refuseSave.errors);
      return json({
        ...device({ type: 'fridge' }),
        control: { running: true, drying: false, mode: 'standard', energySaving: false, germinationChoices: GERMINATION_CHOICES, ...body.set },
      });
    }
    if (method === 'PUT' && path === '/devices/device-1/configuration') {
      if (wire.refuseSave) return problem(wire.refuseSave.status, wire.refuseSave.code, wire.refuseSave.detail, wire.refuseSave.errors);
      wire.stored = body.configuration;
      return json(wire.bandsBefore === undefined ? body : { ...body, bandsBefore: wire.bandsBefore });
    }
    return problem(404, 'not_found', `No stub for ${method} ${path}`);
  }),
);

const sent = (method: string) => wire.calls.filter(call => call.method === method);

/** What the toast was told: the line, and the way it is taken back. */
const told: Told[] = [];
/** A line of the toast as it reads: a figure is bound to its unit by a space that does not break. */
const said = () => told[0]?.label.replace(/\u00a0/g, ' ');

const draw = (one: Device = device(), mayManage = true) =>
  drawAt(
    <Toast told={told}>
      <Climate device={one} stored={one.configuration!} mayManage={mayManage} />
    </Toast>,
  );

/** The cards once the plan has been read, which is when they are drawn. */
const drawn = async (one?: Device, mayManage?: boolean) => {
  draw(one, mayManage);
  return screen.findByRole('table', { name: 'Targets' });
};

/** A figure's button, by the figure it changes. */
const figure = (name: string) => screen.getByRole('button', { name: new RegExp(`^Change ${name}, `) });

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

/** Types a figure into the stepper of the sheet that is open, and leaves the field. */
const type = (name: string, to: number) => {
  const field = within(screen.getByRole('dialog')).getByRole('spinbutton', { name });
  fireEvent.change(field, { target: { value: String(to) } });
  fireEvent.blur(field);
};

const save = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));

beforeAll(async () => {
  // The light window is said in the reader's own time; the document holds UTC, so the test reads in UTC.
  Settings.defaultZone = 'utc';
  await translate(['en', 'de']);
});

afterEach(async () => {
  await i18next.changeLanguage('en');
  Settings.now = () => Date.now();
  vi.useRealTimers();
});

afterAll(() => {
  Settings.defaultZone = 'system';
});

beforeEach(() => {
  wire.plan = null;
  wire.live = null;
  wire.pending = null;
  wire.zone = null;
  wire.refuseSave = null;
  wire.sockets = null;
  wire.grow = null;
  wire.stored = CONFIGURATION;
  wire.bandsBefore = undefined;
  wire.grows = [];
  wire.cards = [];
  wire.calls = [];
  told.length = 0;
});

describe('the climate under Steuerung', () => {
  /**
   * Two cards and no draft: when the light burns with the one button that
   * changes it, its limit stepped in place, and each target a button that
   * says what it changes - the day's beside the night's.
   */
  it('draws the light, its limit and each target as a button, the day beside the night', async () => {
    // Noon, so the schedule the test reads is on its day whatever the hour the suite runs at.
    Settings.now = () => NOW.toMillis();
    await drawn();

    expect(screen.getByText('On at 06:00 · 12 h')).toBeInTheDocument();
    expect(screen.getAllByText('off at 18:00')[0]).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change times' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Light limit' })).toHaveValue('80');
    expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['', 'Dayby the schedule', 'Night']);
    // Every figure of a reading carries its decimals, so the day's stands under the night's digit for digit.
    expect(figure('Day temperature')).toHaveTextContent('25.0 °C');
    expect(figure('Night temperature')).toHaveTextContent('20.0 °C');
    expect(figure('Day humidity')).toHaveTextContent('60 %');
    expect(figure('Night humidity')).toHaveTextContent('55 %');
    expect(figure('CO₂ target')).toHaveTextContent('800 ppm');
    expect(screen.getByText('no CO₂')).toBeInTheDocument();
    // Nothing on the page is a draft: no save bar, and the one figure stepped in place is the light limit.
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  /** "CO₂ auch nachts" was read by its own switch and by nothing else: the night's column went on saying "kein CO₂". */
  it('states the CO₂ target at night too where the device doses then, and as the one figure in the dark', async () => {
    const dosing = (over: Record<string, unknown> = {}) =>
      device({ configuration: { ...CONFIGURATION, co2: { ...CONFIGURATION.co2, night: 1 }, ...over } as Device['configuration'] });
    const { unmount } = draw(dosing());
    await screen.findByRole('table', { name: 'Targets' });
    expect(screen.queryByText('no CO₂')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /CO₂ target/ })).toHaveLength(2);
    unmount();

    await drawn(dosing({ daynight: { day: 21600, night: 21600 } }));
    expect(figure('CO₂ target')).toHaveTextContent('800 ppm');
    // What holds is not said to wait for a day.
    expect(screen.getByText(/^Day figures/).textContent).not.toContain('CO₂');
  });

  /** A fan cannot make it dark, and neither the end of a germination nor its choices were offered for one it was put into. */
  it('offers a fan every climate but germination', async () => {
    await drawn(
      device({
        type: 'fan',
        control: null,
        configuration: { mode: 1, day: { temperature: 25, humidity: 60 }, night: { temperature: 21, humidity: 55 } },
      }),
    );

    tap('Climate preset');
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('button', { name: 'Flower' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /^Germination/ })).not.toBeInTheDocument();
  });

  it('marks the half that holds now on the device’s word', async () => {
    wire.live = { active: 'night', period: 'night' };
    await drawn();

    await waitFor(() => expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['', 'Day', 'Nightin effect now']));
  });

  /**
   * A section written as `{ target }` would take the rest of that section
   * with it, and only the body says whether it did: a figure's sheet sends
   * the device's whole document with that one figure changed.
   */
  it('saves one figure from its sheet as the whole document with nothing else moved, and says so in the toast', async () => {
    await drawn();

    fireEvent.click(figure('Day temperature'));
    expect(screen.getByRole('dialog', { name: 'Day temperature' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' })).toBeDisabled();
    type('Day temperature', 24);
    save();

    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    expect(sent('PUT')[0].body).toEqual({
      configuration: {
        workmode: 'breed',
        day: { temperature: 24, humidity: 60, heating: 'hard' },
        night: { temperature: 20, humidity: 55 },
        co2: { target: 800, sunsetOff: 1 },
        lights: { sunrise: 15, sunset: 15, limit: 80 },
        daynight: { day: 21600, night: 64800, maxDehumidifySeconds: 120 },
      },
    });
    await waitFor(() => expect(told).toHaveLength(1));
    expect(said()).toBe('Day temperature 24.0 °C saved');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('POST')).toHaveLength(0);
  });

  it('takes a figure back from the toast by writing the one figure back', async () => {
    await drawn();
    fireEvent.click(figure('Night humidity'));
    type('Night humidity', 50);
    save();
    await waitFor(() => expect(told).toHaveLength(1));

    await act(async () => {
      await told[0].undo!();
    });

    expect(sent('PUT')).toHaveLength(2);
    expect((sent('PUT')[1].body as { configuration: DeviceConfiguration }).configuration.night).toEqual({ temperature: 20, humidity: 55 });
  });

  /** A figure set by hand clears the preset's name on the server; taking it back puts the name back with the figures. */
  it('takes a figure back with the preset the device was named by before', async () => {
    await drawn(device({ control: { ...CONTROL, preset: { stage: 'vegetative', preset: null } } }));
    fireEvent.click(figure('Night humidity'));
    type('Night humidity', 50);
    save();
    await waitFor(() => expect(told).toHaveLength(1));
    expect((sent('PUT')[0].body as { preset?: unknown }).preset).toBeUndefined();

    await act(async () => {
      await told[0].undo!();
    });

    expect((sent('PUT')[1].body as { preset?: unknown }).preset).toEqual({ stage: 'vegetative', preset: null });
  });

  /** The route replaces the document whole, so the way back reads it again: what was saved after the figure is not its to take back. */
  it('takes back only the figure that save moved, and keeps a setting saved after it', async () => {
    await drawn();
    fireEvent.click(figure('Day temperature'));
    type('Day temperature', 24);
    save();
    await waitFor(() => expect(told).toHaveLength(1));
    wire.stored = { ...wire.stored, lights: { sunrise: 15, sunset: 15, limit: 60 }, night: { temperature: 20, humidity: 50 } };

    await act(async () => {
      await told[0].undo!();
    });

    expect((sent('PUT')[1].body as { configuration: DeviceConfiguration }).configuration).toEqual({
      workmode: 'breed',
      day: { temperature: 25, humidity: 60, heating: 'hard' },
      night: { temperature: 20, humidity: 50 },
      co2: { target: 800, sunsetOff: 1 },
      lights: { sunrise: 15, sunset: 15, limit: 60 },
      daynight: { day: 21600, night: 64800, maxDehumidifySeconds: 120 },
    });
  });

  /** The page built the document on what it had read up to half a minute ago, and so undid what somebody else had set since. */
  it('keeps what was set elsewhere since the page read the device, for a figure and for a preset', async () => {
    await drawn();
    wire.stored = { ...CONFIGURATION, night: { temperature: 19, humidity: 55 }, lights: { sunrise: 30, sunset: 15, limit: 80 } };
    fireEvent.click(figure('Day temperature'));
    type('Day temperature', 24);
    save();
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    const put = () => (sent('PUT').at(-1)!.body as { configuration: DeviceConfiguration }).configuration;
    expect(put()).toMatchObject({ day: { temperature: 24 }, night: { temperature: 19 }, lights: { sunrise: 30 } });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    tap('Climate preset');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Flower' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(sent('PUT')).toHaveLength(2));
    // Every figure the preset names is the preset's, whatever stood there; what it says nothing of stays as it is now.
    expect(put()).toMatchObject({ night: { temperature: 20 }, lights: { sunrise: 30 } });
  });

  /** The device is read before it is written, and Save stood ready meanwhile: a second tap wrote a second time. */
  it('is busy from the tap on, while the device is still being read', async () => {
    await drawn();
    fireEvent.click(figure('Day temperature'));
    type('Day temperature', 24);
    save();
    expect(sent('PUT')).toHaveLength(0);
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: /^Sav/ })).toBeDisabled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('PUT')).toHaveLength(1);
  });

  it('says why a save was refused in the sheet that asked, and keeps the sheet', async () => {
    wire.refuseSave = { status: 422, code: 'validation_failed', detail: 'The settings do not fit what the device reads.' };
    await drawn();
    fireEvent.click(figure('Day temperature'));
    type('Day temperature', 24);
    save();

    expect(await within(screen.getByRole('dialog')).findByText(/The settings do not fit what the device reads/)).toBeInTheDocument();
    expect(told).toHaveLength(0);
  });

  /** The first step of a series would already pause a running plan, so the steps of one are one write. */
  it('sends the light limit once it rests, as one write for the steps of a series', async () => {
    await drawn();
    vi.useFakeTimers();

    tap('Lower the light limit');
    tap('Lower the light limit');
    expect(screen.getByRole('spinbutton', { name: 'Light limit' })).toHaveValue('70');
    expect(sent('PUT')).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    vi.useRealTimers();

    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    expect((sent('PUT')[0].body as { configuration: DeviceConfiguration }).configuration.lights).toEqual({ sunrise: 15, sunset: 15, limit: 70 });
    await waitFor(() => expect(said()).toBe('Light limit 70 % saved'));
  });

  /** "Widerrufen" put 80 back on the server, and the card went on showing 75: the next step then set out from there. */
  it('shows the stored light limit again once a stepped one was taken back', async () => {
    const at = (limit: number) => device({ configuration: { ...CONFIGURATION, lights: { ...CONFIGURATION.lights, limit } } });
    const shown = (one: Device) => (
      <Toast told={told}>
        <Climate device={one} stored={one.configuration!} mayManage />
      </Toast>
    );
    const { rerender } = drawAt(shown(at(80)));
    await screen.findByRole('table', { name: 'Targets' });
    vi.useFakeTimers();
    tap('Lower the light limit');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    vi.useRealTimers();
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    const limit = () => screen.getByRole('spinbutton', { name: 'Light limit' });
    rerender(shown(at(75)));
    expect(limit()).toHaveValue('75');
    rerender(shown(at(80)));
    expect(limit()).toHaveValue('80');
  });

  it('opens the light’s times on a sheet and saves them with the light plan’s own editor', async () => {
    await drawn();

    tap('Change times');
    const sheet = screen.getByRole('dialog', { name: 'Light times' });
    expect(within(sheet).getByRole('group', { name: 'Light plan' })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Light on for: more' }));
    expect(within(sheet).getByText(/draft/i)).toBeInTheDocument();
    save();

    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    expect((sent('PUT')[0].body as { configuration: DeviceConfiguration }).configuration.daynight).toEqual({
      day: 21600,
      night: 68400,
      maxDehumidifySeconds: 120,
    });
    await waitFor(() => expect(said()).toBe('Light on 06:00–19:00 · 13 h saved'));
  });

  /**
   * Typing 99 for the day temperature saved 35,0 °C, and "3" became 15,0: a figure outside its range is refused
   * under the field in words that name the range, Speichern waits, and nothing but what was typed is ever written.
   */
  describe('a figure outside its range', () => {
    it('is refused on the sheet with its range, and nothing is written', async () => {
      await drawn();
      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 99);

      const sheet = screen.getByRole('dialog');
      const field = within(sheet).getByRole('spinbutton', { name: 'Day temperature' });
      expect(field).toHaveValue('99.0');
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(within(sheet).getByText('Day temperature: that has to be between 15 and 35 °C.')).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();

      type('Day temperature', 3);
      expect(field).toHaveValue('3.0');
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(sent('PUT')).toHaveLength(0);
    });

    it('keeps text that is no figure, says so, and steps from it into the range', async () => {
      await drawn();
      fireEvent.click(figure('Night humidity'));
      const sheet = screen.getByRole('dialog');
      const field = within(sheet).getByRole('spinbutton', { name: 'Night humidity' });
      fireEvent.change(field, { target: { value: 'viel' } });
      fireEvent.blur(field);

      expect(field).toHaveValue('viel');
      expect(within(sheet).getByText('Night humidity: that is not a number.')).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();

      fireEvent.click(within(sheet).getByRole('button', { name: 'Night humidity: more' }));
      expect(field).toHaveValue('30');
      expect(within(sheet).queryByText(/not a number/)).not.toBeInTheDocument();
    });

    it('is said in the sheet’s own words where the server refuses it', async () => {
      wire.refuseSave = {
        status: 400,
        code: 'validation_failed',
        detail: 'The request does not match the contract.',
        errors: [{ field: 'configuration.day.temperature', code: 'too_big', detail: 'This target is set from 15 to 35.' }],
      };
      await drawn();
      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 24);
      save();

      expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Day temperature: that has to be between 15 and 35 °C.');
    });

    it('is refused for the light limit stepped in place, and never sent', async () => {
      await drawn();
      vi.useFakeTimers();
      const field = screen.getByRole('spinbutton', { name: 'Light limit' });
      fireEvent.change(field, { target: { value: '150' } });
      fireEvent.blur(field);

      expect(field).toHaveValue('150');
      expect(screen.getByText('Light limit: that has to be between 0 and 100 %.')).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      vi.useRealTimers();
      expect(sent('PUT')).toHaveLength(0);
    });

    /** Typing "30" drew "3 h" as the plan's length on the way, and left it there under the refusal of the "30". */
    it('is refused for the light’s length on its sheet once the field is left, the plan on the last length accepted, and the save waits', async () => {
      await drawn();
      tap('Change times');
      const sheet = screen.getByRole('dialog', { name: 'Light times' });
      const field = within(sheet).getByRole('spinbutton', { name: 'Light on for' });
      const title = () => within(sheet).getByRole('group', { name: 'Light plan' }).querySelector('p')!.textContent;
      const before = title();
      fireEvent.change(field, { target: { value: '3' } });
      fireEvent.change(field, { target: { value: '30' } });

      expect(within(sheet).queryByText(/Lasts: that has to be/)).not.toBeInTheDocument();
      expect(title()).toBe(before);
      fireEvent.blur(field);
      expect(within(sheet).getByText('Lasts: that has to be between 0 and 24 h.')).toBeInTheDocument();
      expect(title()).toBe(before);
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(sent('PUT')).toHaveLength(0);
    });

    /** The red sentence stood under "2" on the way to "26", a figure that was never going to be refused. */
    it('is said once the field is left or Save pressed, not on the first digit of a figure in its range', async () => {
      await drawn();
      fireEvent.click(figure('Day temperature'));
      const sheet = screen.getByRole('dialog');
      const field = within(sheet).getByRole('spinbutton', { name: 'Day temperature' });
      fireEvent.change(field, { target: { value: '2' } });
      expect(within(sheet).queryByText(/that has to be between/)).not.toBeInTheDocument();
      fireEvent.change(field, { target: { value: '26' } });
      fireEvent.blur(field);
      expect(within(sheet).queryByText(/that has to be between/)).not.toBeInTheDocument();

      fireEvent.change(field, { target: { value: '2' } });
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeEnabled();
      save();
      expect(within(sheet).getByText('Day temperature: that has to be between 15 and 35 °C.')).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(sent('PUT')).toHaveLength(0);
    });
  });

  describe('with a plan running', () => {
    /**
     * The engine re-applies the step it stands on within the hour, so saving
     * a figure the step writes pauses the plan first - said before the tap -
     * and taking the save back sets the plan going again.
     */
    it('says before the tap that saving a figure the plan writes pauses it, pauses first, and resumes on undo', async () => {
      wire.plan = plan('running');
      await drawn();
      expect(within(screen.getByRole('region', { name: 'Targets' })).getByText(/set by the running plan “Autoflower, 12 weeks”/)).toBeInTheDocument();

      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 24);
      expect(within(screen.getByRole('dialog')).getByText(/This pauses the plan “Autoflower, 12 weeks”/)).toBeInTheDocument();
      save();

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      const order = wire.calls.filter(call => call.method !== 'GET').map(call => `${call.method} ${call.path}`);
      expect(order).toEqual(['POST /devices/device-1/plan/transitions', 'PUT /devices/device-1/configuration']);
      expect(sent('POST')[0].body).toEqual({ kind: 'pause', reason: 'Targets set by hand' });

      await waitFor(() => expect(told).toHaveLength(1));
      // The answer names the pause, and its way back says the plan runs again.
      expect(said()).toBe('Day temperature 24.0 °C saved · plan paused');
      expect(told[0].undo && told[0].undone.replace(/\u00a0/g, ' ')).toBe('Day temperature 25.0 °C saved · plan running again');
      await act(async () => {
        await told[0].undo!();
      });
      expect(sent('POST')[1].body).toEqual({ kind: 'resume' });
    });

    /**
     * A tap on Speichern straight after typing skipped a sentence that came only once the field was left, and
     * Speichern stood grey while the new figure was typed: it is live, and the sentence stands, from the first key.
     */
    /** The plan stood paused with "von Hand gesetzt" though nothing had been set. */
    it('sets the plan going again where the save it was paused for is refused', async () => {
      wire.plan = plan('running');
      wire.refuseSave = { status: 422, code: 'validation_failed', detail: 'The settings do not fit what the device reads.' };
      await drawn();
      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 24);
      save();

      await waitFor(() => expect(sent('POST').map(call => (call.body as { kind: string }).kind)).toEqual(['pause', 'resume']));
      expect(await within(screen.getByRole('dialog')).findByText(/The settings do not fit what the device reads/)).toBeInTheDocument();
    });

    it('sets the plan going again where a spell could not be ended, or the control not be switched off', async () => {
      wire.plan = plan('running');
      wire.refuseSave = { status: 422, code: 'validation_failed', detail: 'The settings do not fit what the device reads.' };
      const moves = () => sent('POST').map(call => (call.body as { kind: string }).kind);
      const spell = device({ type: 'fridge', control: { ...CONTROL, mode: 'germination' } });
      const { unmount } = draw(spell);
      await screen.findByRole('table', { name: 'Targets' });
      tap('Climate preset');
      tap('End germination');
      tap('Apply');
      await waitFor(() => expect(moves()).toEqual(['pause', 'resume']));
      unmount();

      drawAt(
        <Toast told={told}>
          <ControlOffSheet device={device()} onClose={() => {}} />
        </Toast>,
      );
      await waitFor(() => expect(screen.getByRole('button', { name: 'Switch off' })).toBeEnabled());
      tap('Switch off');
      await waitFor(() => expect(moves()).toEqual(['pause', 'resume', 'pause', 'resume']));
      expect(told).toHaveLength(0);
    });

    it('says the pause and makes Speichern live from the first keystroke, before the field is left', async () => {
      wire.plan = plan('running');
      await drawn();

      fireEvent.click(figure('Day temperature'));
      const sheet = screen.getByRole('dialog');
      fireEvent.change(within(sheet).getByRole('spinbutton', { name: 'Day temperature' }), { target: { value: '26' } });

      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeEnabled();
      expect(within(sheet).getByText(/This pauses the plan “Autoflower, 12 weeks”/)).toBeInTheDocument();
      save();

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      expect((sent('PUT')[0].body as { configuration: DeviceConfiguration }).configuration.day).toMatchObject({ temperature: 26 });
    });

    it('leaves the plan running where the figure is none of the step’s', async () => {
      wire.plan = { ...plan('running'), steps: [{ ...STEP, settings: { day: { humidity: 50 } }, lightHours: null }] };
      await drawn();

      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 24);
      expect(within(screen.getByRole('dialog')).queryByText(/pauses the plan/)).not.toBeInTheDocument();
      save();

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      expect(sent('POST')).toHaveLength(0);
    });

    /** A paused plan is continued and stopped in one place, its own page: the cards neither say it nor offer it. */
    it('leaves a paused plan to the plan page', async () => {
      wire.plan = { ...plan('paused'), state: { ...plan('paused').state, pauseReason: 'Targets set by hand' } };
      await drawn();

      expect(screen.queryByText(/paused/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Resume|Stop/ })).not.toBeInTheDocument();
    });

    /**
     * A lone calendar glyph under the times and beside the limit said nothing to anybody who had not read the targets'
     * legend; then the light card said it in words of its own under the targets' mark and legend - one plan in two forms.
     */
    it('marks what of the light the plan sets as the targets are marked, with the legend in its own card', async () => {
      wire.plan = plan('running');
      await drawn();

      const legend = 'set by the running plan “Autoflower, 12 weeks” – again every hour.';
      const light = screen.getByRole('region', { name: 'Light' });
      expect(within(light).getAllByRole('img', { name: 'set by the running plan' }).length).toBeGreaterThan(0);
      expect(within(light).getByText(legend)).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'Targets' })).getByText(legend)).toBeInTheDocument();
      expect(screen.queryByText(/^Plan: /)).not.toBeInTheDocument();
    });
  });

  describe('a preset', () => {
    /**
     * A plan's Veg step happened to hold a flowering preset's figures, and Steuerung named that preset while the plan,
     * Start and the grow said Veg: a preset is named by what the device was put on, never by figures that match one.
     */
    it('is named by the preset the device was put on, not by figures that happen to be a preset´s', async () => {
      const flowerFigures = {
        ...CONFIGURATION,
        day: { temperature: 25, humidity: 50 },
        night: { temperature: 20, humidity: 50 },
        co2: { target: 1000 },
        'lights.limit': 100,
      };
      const matching = draw(device({ configuration: flowerFigures }));
      await screen.findByRole('table', { name: 'Targets' });
      expect(screen.getByRole('button', { name: 'Climate preset' })).toBeInTheDocument();
      matching.unmount();

      await drawn(device({ configuration: flowerFigures, control: { ...CONTROL, preset: { stage: 'vegetative', preset: null } } }));
      expect(screen.getByRole('button', { name: 'Climate preset: Veg' })).toBeInTheDocument();
    });

    /**
     * A target set by hand clears the preset on the server (Chris, 2026-11-14): the figures are the grower's own,
     * and the button names no preset - not the stage the grow is in, which said "Veg" over figures set by hand.
     */
    it('names no preset once none is stored, whatever stage the grow here is in', async () => {
      wire.grow = { stage: 'flowering', preset: 'late_flowering' };
      await drawn();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Climate preset' })).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: /^Climate preset: / })).not.toBeInTheDocument();
    });

    it('names a spell´s preset while the spell runs, and no spell it was not put on by one', async () => {
      const bare = draw(device({ type: 'fridge', control: { ...CONTROL, drying: true } }));
      await screen.findByRole('table', { name: 'Targets' });
      expect(screen.getByRole('button', { name: 'Climate preset' })).toBeInTheDocument();
      bare.unmount();

      await drawn(device({ type: 'fridge', control: { ...CONTROL, drying: true, preset: { stage: 'drying', preset: null } } }));
      expect(await screen.findByRole('button', { name: 'Climate preset: Drying' })).toBeInTheDocument();
    });

    /** A chip only shows what it would set; nothing is written before "Apply". */
    it('says what it would change before it is taken, and writes on Apply', async () => {
      await drawn();

      tap('Climate preset');
      const sheet = screen.getByRole('dialog', { name: 'Apply a climate preset' });
      expect(within(sheet).getByRole('button', { name: 'Apply' })).toBeDisabled();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));
      const sets = within(sheet).getByRole('list', { name: 'What the climate preset changes' });
      expect(within(sets).getByText('Day humidity').parentElement).toHaveTextContent('60 % → 50 %');
      expect(within(sets).getByText('CO₂ target').parentElement).toHaveTextContent('800 ppm → 1000 ppm');
      expect(sent('PUT')).toHaveLength(0);

      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      const body = sent('PUT')[0].body as { configuration: DeviceConfiguration; drying?: boolean; germination?: boolean; preset?: unknown };
      expect(body.configuration.day).toEqual({ temperature: 25, humidity: 50, heating: 'hard' });
      expect(body.configuration.co2).toEqual({ target: 1000, sunsetOff: 1 });
      // Kept on the device as what it was put on, which names it from then on.
      expect(body.preset).toEqual({ stage: 'flowering', preset: null });
      await waitFor(() => expect(said()).toBe('Climate preset Flower saved'));
      expect(told[0].undo).not.toBeNull();
    });

    it('names every grow of the place that stays in its phase', async () => {
      const standing = (id: string, name: string, stage: string) => ({
        id,
        name,
        endedAt: null,
        summary: { stage, locations: [{ spaceId: 'space-1' }] },
      });
      wire.grows = [standing('grow-1', 'First', 'flowering'), standing('grow-2', 'Second', 'vegetative')];
      await drawn();
      tap('Climate preset');
      const sheet = screen.getByRole('dialog', { name: 'Apply a climate preset' });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));

      expect(
        await within(sheet).findByText(/^This changes the targets only: First \(Flower\) and Second \(Veg\) stay in their phases\./),
      ).toBeInTheDocument();
    });

    /** A split grow was named by the stage most of it is in, wherever that part of it stands. */
    it('names the stage of the plants standing here, and none of a grow whose plants here are all cut', async () => {
      const standing = (id: string, name: string) => ({
        id,
        name,
        endedAt: null,
        summary: { stage: 'flowering', locations: [{ spaceId: 'space-1' }] },
      });
      wire.grows = [standing('grow-1', 'First'), standing('grow-2', 'Second')];
      wire.cards = [
        { growId: 'grow-1', stage: 'drying', allCut: false },
        { growId: 'grow-2', stage: 'flowering', allCut: true },
      ];
      await drawn();
      tap('Climate preset');
      const sheet = screen.getByRole('dialog', { name: 'Apply a climate preset' });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));

      expect(await within(sheet).findByText(/^This changes the targets only: First stays in the Drying phase\./)).toBeInTheDocument();
    });

    /** "Undo" puts back the alarm thresholds the save moved, or none where none were: the save answered which. */
    it('takes a preset back with the alarm thresholds from before it', async () => {
      for (const before of [{ stage: 'vegetative', preset: null }, null]) {
        wire.calls = [];
        told.length = 0;
        wire.bandsBefore = before;
        wire.stored = CONFIGURATION;
        const page = draw();
        await screen.findByRole('table', { name: 'Targets' });
        tap('Climate preset');
        const sheet = screen.getByRole('dialog', { name: 'Apply a climate preset' });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));
        fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(told).toHaveLength(1));

        await act(async () => {
          await told[0].undo!();
        });
        const back = sent('PUT')[1].body as { preset?: unknown; bands?: unknown };
        expect(back.bands).toEqual(before);
        // The targets before it were named by no preset, and are again.
        expect(back.preset).toBeNull();
        page.unmount();
      }
    });

    /**
     * Figures that already stand as a preset's are named by it again where the button names none: refused as "already
     * these figures", the name could only come back by way of another preset.
     */
    it('takes a preset whose figures already stand, where the button names none, to name them, and writes no figure', async () => {
      const flowerFigures = {
        ...CONFIGURATION,
        day: { temperature: 25, humidity: 50 },
        night: { temperature: 20, humidity: 50 },
        co2: { target: 1000 },
        'lights.limit': 100,
      };
      const named = draw(device({ configuration: flowerFigures, control: { ...CONTROL, preset: { stage: 'flowering', preset: null } } }));
      await screen.findByRole('table', { name: 'Targets' });
      tap('Climate preset: Flower');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Flower' }));
      expect(within(screen.getByRole('dialog')).getByText('These are this climate preset’s figures already.')).toBeInTheDocument();
      expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' })).toBeDisabled();
      named.unmount();

      await drawn(device({ configuration: flowerFigures }));
      tap('Climate preset');
      const sheet = screen.getByRole('dialog');
      fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));
      expect(within(sheet).getByText(/applying changes none and gives them its name/)).toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      const body = sent('PUT')[0].body as { configuration: DeviceConfiguration; preset?: unknown };
      expect(body.preset).toEqual({ stage: 'flowering', preset: null });
      expect(body.configuration.day).toMatchObject({ temperature: 25, humidity: 50 });
      await waitFor(() => expect(said()).toBe('Climate preset Flower saved'));
      expect(told[0].undo).toBeNull();
    });

    /** Where the name also moved the place's alarm thresholds, "Undo" takes both back like any other preset's. */
    it('takes back a preset whose figures already stood where it moved the alarm thresholds', async () => {
      const flowerFigures = {
        ...CONFIGURATION,
        day: { temperature: 25, humidity: 50 },
        night: { temperature: 20, humidity: 50 },
        co2: { target: 1000 },
        'lights.limit': 100,
      };
      wire.bandsBefore = null;
      await drawn(device({ configuration: flowerFigures }));
      tap('Climate preset');
      const sheet = screen.getByRole('dialog');
      fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(told).toHaveLength(1));
      expect(told[0].undo).not.toBeNull();

      await act(async () => {
        await told[0].undo!();
      });
      const back = sent('PUT')[1].body as { configuration: DeviceConfiguration; preset?: unknown; bands?: unknown };
      expect(back.bands).toBeNull();
      expect(back.preset).toBeNull();
      expect(back.configuration.day).toMatchObject({ temperature: 25, humidity: 50 });
    });

    /** Drying is a mode of the device as well as figures: the chip starts the spell, which is more than one write to take back. */
    it('starts a drying spell with the drying chip, says so first and offers no undo', async () => {
      await drawn(device({ type: 'fridge', control: CONTROL }));

      tap('Climate preset');
      const sheet = screen.getByRole('dialog');
      fireEvent.click(within(sheet).getByRole('button', { name: 'Drying' }));
      expect(within(sheet).getByText(/Applying starts drying/)).toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      expect(sent('PUT')[0].body).toMatchObject({ drying: true, germination: false });
      await waitFor(() => expect(told).toHaveLength(1));
      expect(told[0].undo).toBeNull();
    });

    it('offers what germination does about the humidity with the germination chip, and sends what was chosen', async () => {
      wire.sockets = ['humidifier'];
      await drawn(device({ type: 'fridge', control: CONTROL }));

      tap('Climate preset');
      const sheet = screen.getByRole('dialog');
      fireEvent.click(within(sheet).getByRole('button', { name: 'Germination · dark' }));
      fireEvent.click(await within(sheet).findByRole('switch', { name: 'Warn when it gets too humid' }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      expect(sent('PUT')[0].body).toMatchObject({ germination: true, germinationChoices: { warnTooHumid: true, humidifierHolds: true } });
    });

    /** The preset is the one place germination is set, so what it does about the humidity is changed there while it runs. */
    it('changes what a running germination does about the humidity without taking the preset again', async () => {
      wire.sockets = ['humidifier'];
      await drawn(device({ type: 'fridge', control: { ...CONTROL, mode: 'germination' } }));

      tap(/^Climate preset/);
      const sheet = screen.getByRole('dialog');
      expect(within(sheet).getByRole('button', { name: 'Apply' })).toBeDisabled();
      fireEvent.click(await within(sheet).findByRole('switch', { name: 'Hold the humidity with the humidifier' }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(sent('PUT')).toHaveLength(1));
      const body = sent('PUT')[0].body as { configuration: DeviceConfiguration };
      expect(body).toMatchObject({ germination: true, germinationChoices: { warnTooHumid: false, humidifierHolds: false } });
      expect(body.configuration.night).toEqual(CONFIGURATION.night);
      await waitFor(() => expect(said()).toBe('During germination saved'));
    });

    /**
     * A spell is ended where it was begun. Ending it is the server's own return - the mode it ran before, and the
     * figures the spell wrote over - so the sheet names those figures before the tap, and nothing takes it back.
     */
    it('ends a drying spell by itself: says what holds again, writes that it no longer dries and offers no undo', async () => {
      const afterDrying = { dayTemperature: 26, dayHumidity: 60, nightTemperature: 21, nightHumidity: 55, co2: 900, lightLimit: 100 };
      await drawn(device({ type: 'fridge', control: { ...CONTROL, drying: true, afterDrying } }));

      tap(/^Climate preset/);
      const sheet = screen.getByRole('dialog');
      expect(within(sheet).queryByRole('button', { name: 'End germination' })).not.toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole('button', { name: 'End drying' }));
      expect(within(sheet).getByRole('button', { name: 'End drying' })).toHaveAttribute('aria-pressed', 'true');
      const back = within(sheet).getByRole('list', { name: 'What applies again afterwards' });
      expect(within(back).getByText('Day temperature').parentElement).toHaveTextContent('25.0 °C → 26.0 °C');
      expect(within(back).getByText('Light limit').parentElement).toHaveTextContent('80 % → 100 %');
      // A figure the spell left where it was is not listed.
      expect(within(back).queryByText('Day humidity')).not.toBeInTheDocument();
      expect(within(sheet).getByText(/Applying ends drying/)).toBeInTheDocument();
      expect(sent('PATCH')).toHaveLength(0);

      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
      expect(sent('PATCH')[0]).toMatchObject({ path: '/devices/device-1/configuration', body: { set: { drying: false } } });
      expect(sent('PUT')).toHaveLength(0);
      await waitFor(() => expect(said()).toBe('Drying ended'));
      expect(told[0].undo).toBeNull();
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('ends a germination by itself with the standard mode, and pauses a plan that would begin it again', async () => {
      wire.plan = plan('running');
      const afterGermination = { dayTemperature: null, dayHumidity: null, nightTemperature: 18, nightHumidity: 50, co2: null, lightLimit: null };
      await drawn(device({ type: 'fridge', control: { ...CONTROL, mode: 'germination', afterGermination } }));

      tap(/^Climate preset/);
      const sheet = screen.getByRole('dialog');
      fireEvent.click(within(sheet).getByRole('button', { name: 'End germination' }));
      const back = within(sheet).getByRole('list', { name: 'What applies again afterwards' });
      expect(within(back).getByText('Night temperature').parentElement).toHaveTextContent('20.0 °C → 18.0 °C');
      expect(within(sheet).getByText(/Applying ends germination/)).toBeInTheDocument();
      expect(within(sheet).getByText(/This pauses the plan “Autoflower, 12 weeks”/)).toBeInTheDocument();
      // What germination does about the humidity is no question for one that ends.
      expect(within(sheet).queryByRole('switch')).not.toBeInTheDocument();

      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
      expect(sent('POST')[0].body).toEqual({ kind: 'pause', reason: 'Targets set by hand' });
      expect(sent('PATCH')[0].body).toEqual({ set: { mode: 'standard' } });
      await waitFor(() => expect(said()).toBe('Germination ended'));
    });

    /** What ending puts the device on is named before the tap: "Sämling · mit Licht" where no climate had a name (Chris, 2026-11-16). */
    it('says the climate a germination ends on, with its figures, and that a drying spell without one ends the alarms', async () => {
      const germinating = draw(device({ type: 'fridge', control: { ...CONTROL, mode: 'germination', endsOn: { stage: 'seedling', preset: null } } }));
      await screen.findByRole('table', { name: 'Targets' });
      tap(/^Climate preset/);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'End germination' }));
      expect(
        within(screen.getByRole('dialog')).getByText(/the climate Seedling · with light holds with its targets, and the alarms follow it\.$/),
      ).toBeInTheDocument();
      const back = within(screen.getByRole('dialog')).getByRole('list', { name: 'What applies again afterwards' });
      expect(within(back).getByText('Day humidity').parentElement).toHaveTextContent('60 % → 70 %');
      // That climate brings its light hours with it, which ending wrote without a word.
      expect(within(back).getByText('Light on for').parentElement).toHaveTextContent('12 → 18 h');
      germinating.unmount();

      await drawn(device({ type: 'fridge', control: { ...CONTROL, drying: true, endsOn: null } }));
      tap(/^Climate preset/);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'End drying' }));
      expect(within(screen.getByRole('dialog')).getByText(/The climate’s alarms go until a climate is set again\.$/)).toBeInTheDocument();
    });

    /** Switched off, a germination no named climate came before ends on the figures from before, never on a climate's. */
    it.each([
      [
        'en',
        /^Climate preset/,
        'End germination',
        'What applies again afterwards',
        /After that the targets from before hold again\./,
        /Seedling · with light/,
      ],
      ['de', /^Klima-Preset/, 'Keimung beenden', 'Was danach wieder gilt', /Danach gelten wieder die Zielwerte von vorher\./, /Sämling · mit Licht/],
    ])(
      'says that a germination ended while control is off gives the targets from before back (%s)',
      async (language, preset, end, returns, before, seedling) => {
        await i18next.changeLanguage(language);
        const afterGermination = { dayTemperature: null, dayHumidity: null, nightTemperature: 18, nightHumidity: 50, co2: null, lightLimit: null };
        draw(device({ type: 'fridge', control: { ...CONTROL, running: false, mode: 'germination', afterGermination, endsOn: null } }));
        fireEvent.click(await screen.findByRole('button', { name: preset }));
        const sheet = screen.getByRole('dialog');
        fireEvent.click(within(sheet).getByRole('button', { name: end }));

        const note = within(sheet).getByText(before);
        expect(note).not.toHaveTextContent(seedling);
        const back = within(sheet).getByRole('list', { name: returns });
        expect(
          within(back)
            .getAllByRole('listitem')
            .map(item => item.textContent),
        ).toEqual([expect.stringMatching(/18[.,]0\s°C$/), expect.stringMatching(/50\s%$/)]);
      },
    );

    it('offers to end nothing while no spell runs', async () => {
      await drawn(device({ type: 'fridge', control: CONTROL }));

      tap('Climate preset');
      expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /^End / })).not.toBeInTheDocument();
    });

    /** Germination begun by a preset is one write to take back: the figures from before, and the dark ended. */
    it('takes a preset into germination back with the figures from before', async () => {
      await drawn(device({ type: 'fridge', control: CONTROL }));

      tap('Climate preset');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Germination · dark' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(told).toHaveLength(1));
      expect(sent('PUT')[0].body).toMatchObject({ germination: true, configuration: { night: { temperature: 24, humidity: 75 } } });

      await told[0].undo!();
      expect(sent('PUT')).toHaveLength(2);
      expect(sent('PUT')[1].body).toMatchObject({ germination: false, configuration: { night: CONFIGURATION.night, day: CONFIGURATION.day } });
    });

    /** Out of germination the way back is two writes: the figures from before with the night germination had kept, then germination with its own night and choices. */
    it('takes a preset out of germination back so that it keeps the same night again', async () => {
      const afterGermination = { dayTemperature: null, dayHumidity: null, nightTemperature: 18, nightHumidity: 50, co2: null, lightLimit: null };
      const germinating = device({ type: 'fridge', control: { ...CONTROL, mode: 'germination', afterGermination } });
      await drawn(germinating);

      tap(/^Climate preset/);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Flower' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(told).toHaveLength(1));
      expect(sent('PUT')[0].body).toMatchObject({ germination: false });

      await told[0].undo!();
      const [, night, again] = sent('PUT').map(call => call.body as { configuration: DeviceConfiguration; germination?: boolean });
      // In the dark the server keeps the day it finds, so the day from before is written while the device is in the light.
      expect(night.configuration).toMatchObject({ day: CONFIGURATION.day, night: { temperature: 18, humidity: 50 }, co2: CONFIGURATION.co2 });
      expect(night.germination).toBeUndefined();
      const { 'lights.limit': limit, ...before } = CONFIGURATION;
      expect(again).toMatchObject({
        germination: true,
        germinationChoices: { warnTooHumid: false },
        configuration: { ...before, lights: { sunrise: 15, sunset: 15, limit } },
      });
    });

    it('offers no way back from a germination whose humidifier rested: its band is not kept across the two writes', async () => {
      wire.sockets = ['humidifier'];
      const choices = { warnTooHumid: false, humidifierHolds: false };
      await drawn(device({ type: 'fridge', control: { ...CONTROL, mode: 'germination', germinationChoices: choices } }));

      tap(/^Climate preset/);
      const sheet = screen.getByRole('dialog');
      await within(sheet).findByRole('switch', { name: 'Hold the humidity with the humidifier' });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Flower' }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(told).toHaveLength(1));
      expect(told[0].undo).toBeNull();
    });
  });

  describe('a device that is not heard', () => {
    /** Three in the afternoon, UTC, with a device last heard at one. */
    const THREE = Date.parse('2026-09-19T15:00:00.000Z');
    const HEARD = '2026-09-19T13:00:00.000Z';
    const silent = (): Device => ({ ...device(), state: { ...device().state, lastSeenAt: HEARD } });
    beforeEach(() => {
      Settings.now = () => THREE;
    });

    /**
     * Offline does not lock. What the cloud stored since the device was last
     * heard is marked and said with what the device still holds - by the
     * server's reckoning, which is all anybody knows of it.
     */
    it('marks a figure the device has not been handed and says what it still holds', async () => {
      wire.live = {};
      wire.pending = {
        since: HEARD,
        settings: [
          { field: 'day.temperature', held: 26, savedAt: '2026-09-19T14:31:00.000Z' },
          { field: 'lights.limit', held: null, savedAt: '2026-09-19T14:32:00.000Z' },
        ],
      };
      await drawn(silent());

      expect(
        await screen.findByText('Day temperature: 25.0 °C saved at 14:31. The device still holds 26.0 °C until it is back online.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Change Day temperature, 25.0 °C, not with the device yet' })).toHaveAttribute('data-pending');
      expect(figure('Night temperature')).not.toHaveAttribute('data-pending');
      // What it held is said only where the cloud knows it, and the limit is marked as the figures are: pending is one colour.
      expect(screen.getByText('Light limit: 80 % saved at 14:32. It reaches the device once it is back online.')).toBeInTheDocument();
      const limit = screen.getByRole('spinbutton', { name: 'Light limit' }).closest('[data-pending]');
      expect(limit).not.toBeNull();
      expect(limit).not.toHaveAttribute('data-changed');
    });

    /** A preset applied to a silent device moves six figures at once: one note for the card, which unfolds what the device still holds. */
    it('says several figures of a card in one note that unfolds them, each keeping its mark', async () => {
      wire.live = {};
      wire.pending = {
        since: HEARD,
        settings: [
          { field: 'day.temperature', held: 26, savedAt: '2026-09-19T14:30:00.000Z' },
          { field: 'day.humidity', held: 65, savedAt: '2026-09-19T14:31:00.000Z' },
          { field: 'night.humidity', held: null, savedAt: '2026-09-19T14:31:00.000Z' },
        ],
      };
      await drawn(silent());

      const note = (await screen.findByText('3 settings saved at 14:31, not with the device yet')).closest('details')!;
      expect(within(screen.getByRole('region', { name: 'Targets' })).queryAllByRole('status')).toHaveLength(0);
      expect(
        within(note)
          .getAllByRole('listitem', { hidden: true })
          .map(item => item.textContent?.replace(/\u00a0/g, ' ')),
      ).toEqual([
        'Day temperature: 25.0 °C · the device still holds 26.0 °C',
        'Day humidity: 60 % · the device still holds 65 %',
        'Night humidity: 55 %',
      ]);
      for (const name of ['Day temperature', 'Day humidity', 'Night humidity']) expect(figure(name)).toHaveAttribute('data-pending');
      expect(figure('Night temperature')).not.toHaveAttribute('data-pending');
    });

    it('says the light window the device still runs where a new one was stored', async () => {
      wire.live = {};
      wire.pending = { since: HEARD, settings: [{ field: 'daynight.night', held: 61200, savedAt: '2026-09-19T14:31:00.000Z' }] };
      await drawn(silent());

      expect(
        await screen.findByText('Light times: On at 06:00 · 12 h saved at 14:31. The device still runs On at 06:00 · 11 h until it is back online.'),
      ).toBeInTheDocument();
    });

    /** A stored mode changes what the card draws, so the card says that the device has not taken it. */
    it('says under the targets that a work mode stored since has not reached the device', async () => {
      wire.live = {};
      wire.pending = { since: HEARD, settings: [{ field: 'workmode', held: 'small', savedAt: '2026-09-19T14:31:00.000Z' }] };
      await drawn({ ...silent(), type: 'fridge', control: { ...CONTROL, drying: true } });

      expect(
        await screen.findByText('Operating mode: Drying saved at 14:31. The device still runs Standard until it is back online.'),
      ).toBeInTheDocument();
    });

    /**
     * Switched off while it was silent, the device regulates on: off is a setting it has not been handed. The page says
     * so with the way back, and the cards stay as the device still runs them.
     */
    it('keeps the cards of a device switched off while it was not heard, and says it still regulates', async () => {
      wire.live = {};
      wire.pending = { since: HEARD, settings: [{ field: 'workmode', held: 'small', savedAt: '2026-09-19T14:31:00.000Z' }] };
      await drawn({ ...silent(), type: 'fridge', control: { ...CONTROL, running: false } });

      expect(
        await screen.findByText('Control off saved at 14:31, not with the device yet: Blue Dream tent goes on controlling until it is back online.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('table', { name: 'Targets' })).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Light' })).toBeInTheDocument();
      expect(screen.queryByText('Control off.')).not.toBeInTheDocument();
      tap('Switch control on');
      await waitFor(() => expect(sent('PATCH')[0]?.body).toEqual({ set: { control: true } }));
      await waitFor(() => expect(said()).toBe('Control on saved, not with the device yet'));
    });

    /** Switched on while it was silent with control off, it is "Control on" that waits - never "Operating mode: Standard". */
    it('says a switch-on a silent device has not been handed as control on, stored', async () => {
      wire.live = {};
      wire.pending = { since: HEARD, settings: [{ field: 'workmode', held: 'off', savedAt: '2026-09-19T14:31:00.000Z' }] };
      await drawn({ ...silent(), type: 'fridge', control: { ...CONTROL, running: true } });

      expect(
        await screen.findByText('Control on saved at 14:31, not with the device yet: control stays off at the device until it is back online.'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/^Operating mode: Standard saved/)).not.toBeInTheDocument();
    });

    it('still saves, and the toast says when the device takes it over', async () => {
      await drawn(silent());

      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 24);
      save();

      await waitFor(() => expect(told).toHaveLength(1));
      expect(said()).toBe('Day temperature 24.0 °C saved, not with the device yet');
    });
  });

  /** A control the reader may not use is absent, not disabled. */
  it('shows a session that may only look the figures as text and offers nothing that writes', async () => {
    await drawn(device(), false);

    expect(screen.getByRole('table', { name: 'Targets' })).toHaveTextContent('25.0 °C');
    expect(screen.queryByRole('button', { name: /^Change|^Climate preset|light limit$/ })).not.toBeInTheDocument();
    expect(screen.getByText('80 %')).toBeInTheDocument();
  });

  describe('the shape of the grid', () => {
    it('leaves CO₂ out for a device without the sensor', async () => {
      await drawn(device({}, { co2: 'off' }));

      expect(screen.queryByRole('button', { name: /CO₂ target/ })).not.toBeInTheDocument();
    });

    it('is one column round the clock while drying, with no light to plan', async () => {
      await drawn(device({ type: 'fridge', control: { ...CONTROL, drying: true } }));

      expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['', 'Drying']);
      expect(screen.getByText('Light off · drying')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Change times' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Change Temperature while drying, 20.0 °C/ })).toBeInTheDocument();
      expect(screen.queryByRole('spinbutton', { name: 'Light limit' })).not.toBeInTheDocument();
    });

    it('holds no humidity in greenhouse mode', async () => {
      await drawn(device({ type: 'fridge', control: { ...CONTROL, mode: 'greenhouse' } }));

      expect(screen.queryByRole('button', { name: /humidity/ })).not.toBeInTheDocument();
      expect(figure('Day temperature')).toBeInTheDocument();
    });

    it('keeps the night it cannot show at 24 hours of light, and says so', async () => {
      await drawn(device({ configuration: { ...CONFIGURATION, daynight: { day: 21600, night: 21599 } } }));

      expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['', 'round the clock']);
      expect(screen.getByText('Light on round the clock · 24 h')).toBeInTheDocument();
      expect(screen.getByText(/Night figures – apply again as soon as there is a night/)).toHaveTextContent('20 °C · 55 %');
    });

    /** Switched off there is no table, because the device holds none of it - and the one way out stands beside the sentence. */
    it('is the sentence and the way to switch on while control is off', async () => {
      draw(device({ type: 'fridge', control: { ...CONTROL, running: false } }));

      // Off is Betriebsart's first state, said by the card over the climate with the one tap that switches it on.
      expect(within(await screen.findByRole('region', { name: 'Operating mode' })).getByText('Off')).toBeInTheDocument();
      tap('Switch control on');
      await waitFor(() => expect(sent('PATCH')[0]?.body).toEqual({ set: { control: true } }));
      await waitFor(() => expect(said()).toBe('Control on'));
    });

    /**
     * The question that switched control off says any change to the light or the targets switches it back on, so
     * they stay in view while it is off - read as what holds once it is on, and saving them switches it on and says
     * so. The banner says the way back as the question does.
     */
    it('keeps the light and the targets while control is off, and a save switches it on and says so', async () => {
      await drawn(device({ type: 'fridge', control: { ...CONTROL, running: false } }));

      expect(screen.getByRole('region', { name: 'Operating mode' })).toHaveTextContent(
        /Any change to the light or the targets switches control back on\.Switch control on$/,
      );
      expect(screen.getByRole('region', { name: 'Light' })).toBeInTheDocument();
      expect(screen.getAllByText('The light and the targets apply once control is on again.')).toHaveLength(1);
      // Nothing holds while it is off, so no column is marked as the one in effect.
      expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['', 'Day', 'Night']);

      fireEvent.click(figure('Day temperature'));
      type('Day temperature', 24);
      expect(within(screen.getByRole('dialog')).getByText('This switches control back on.')).toBeInTheDocument();
      save();

      await waitFor(() => expect(said()).toBe('Day temperature 24.0 °C saved · control on'));
      // Taken back, the figure goes back and control is off again.
      await act(async () => {
        await told[0].undo!();
      });
      expect(sent('PATCH').at(-1)?.body).toEqual({ set: { control: false } });
    });
  });
});

/**
 * The chips here and the preset sheet on the overview used to read two lists:
 * one offered "Auto · Flower", the other had never heard of it. Both read the
 * one list now, and every chip is a stage and a preset the sheet offers too.
 */
/**
 * At 320 px the plan's calendar mark beside "Temperatur" widened that row's first column alone - each row was a grid of
 * its own - and its figures stood 18 px right of the rows under it. The rows share the table's columns now.
 */
describe('the targets table', () => {
  const sheet = readFileSync(resolve(__dirname, '../src/screens/control/climate/Climate.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => new RegExp(`(^|\\n)${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(sheet)?.[2] ?? '';

  it('keeps every row on the table´s columns, whatever stands beside a row´s name', () => {
    expect(rule('.grid')).toMatch(/grid-template-columns: minmax\(min-content, 1fr\) repeat\(2, minmax\(0, 1fr\)\)/);
    expect(rule('.grid[data-single]')).toMatch(/grid-template-columns: minmax\(min-content, 1fr\) minmax\(0, 1fr\)/);
    expect(rule('.gridRow')).toMatch(/grid-template-columns: subgrid/);
    expect(rule('.gridRow')).toMatch(/grid-column: 1 \/ -1/);
  });
});

describe('the one list of presets', () => {
  it('offers on every screen each preset a chip stands for', () => {
    for (const chip of CLIMATE_CHOICES) {
      expect(STAGES_WITH_CLIMATE).toContain(chip.stage);
      if (chip.preset) expect(presetsOf(chip.stage)).toContain(chip.preset);
    }
    expect(presetsOf('vegetative')).toEqual(['autoflower']);
    expect(presetsOf('flowering')).toEqual(['late_flowering', 'autoflower']);
    expect(presetsOf('curing')).toEqual([]);
  });
});

describe('the document a draft becomes', () => {
  it('turns the account´s wall clock into the document´s seconds and back, round midnight where it must', () => {
    const kolkata = 5.5 * 3600;
    const berlinInWinter = 3600;

    expect(wallClock(21600, kolkata)).toBe('11:30');
    expect(secondsOf('11:30', kolkata)).toBe(21600);
    expect(secondsOf('03:00', kolkata)).toBe(21.5 * 3600);
    expect(wallClock(21.5 * 3600, kolkata)).toBe('03:00');
    expect(secondsOf('00:30', berlinInWinter)).toBe(23.5 * 3600);
    expect(secondsOf('24:00', 0)).toBeNull();
    expect(secondsOf('', 0)).toBeNull();
    // A second before midnight is midnight on a clock.
    expect(wallClock(86399, 7200)).toBe('02:00');
  });

  it('writes a day-long light as a day that never ends, keeping the hour it came on, and reads the older form as 24 hours too', () => {
    const draft = { ...draftOf(CONFIGURATION), lightHours: 24 };
    const written = withDraft(CONFIGURATION, draft);

    expect(written.daynight).toMatchObject({ day: 2 * 86400 + 21601, night: 2 * 86400 + 21600 });
    expect(draftOf(written)).toMatchObject({ lightHours: 24, lightsOn: 21600 });
    // One second short of a day, as 24 hours was written before.
    expect(draftOf({ daynight: { day: 21600, night: 21599 } })).toMatchObject({ lightHours: 24, lightsOn: 21600 });
  });

  /** The firmware compares strictly: off at the second it comes on is never day. An older client wrote that for "24 hours" and kept the tent dark. */
  it('reads a light that goes off the second it comes on as the firmware does: no light at all', () => {
    expect(draftOf({ daynight: { day: 21600, night: 21600 } }).lightHours).toBe(0);
  });

  it('keeps the hour the light comes on and moves when it goes off, past midnight if it must', () => {
    const draft = { ...draftOf(CONFIGURATION), lightHours: 20 };

    expect(withDraft(CONFIGURATION, draft).daynight).toEqual({ day: 21600, night: (21600 + 20 * 3600) % 86400, maxDehumidifySeconds: 120 });
  });

  it('never writes a light that goes off at midnight UTC on the dot, which the firmware would cut without its ramp, and reads it back whole', () => {
    const written = withDraft(CONFIGURATION, { ...draftOf(CONFIGURATION), lightHours: 18 });

    expect(written.daynight).toMatchObject({ day: 21600, night: 86399 });
    expect(draftOf(written).lightHours).toBe(18);
  });

  it('writes the drying figures into both halves, and every other half as the draft has it', () => {
    const draft = { ...draftOf(CONFIGURATION), dayTemperature: 26, nightTemperature: 18, nightHumidity: 58 };

    expect(withDraft(CONFIGURATION, draft, false, 'drying')).toMatchObject({
      day: { temperature: 18, humidity: 58 },
      night: { temperature: 18, humidity: 58 },
    });
    expect(withDraft(CONFIGURATION, draft, false, 'both')).toMatchObject({
      day: { temperature: 26, humidity: 60 },
      night: { temperature: 18, humidity: 58 },
    });
  });

  it("reads a document that states nothing yet with the firmware's own defaults", () => {
    expect(draftOf({})).toEqual({
      dayTemperature: 25,
      dayHumidity: 60,
      nightTemperature: 25,
      nightHumidity: 60,
      lightLimit: 100,
      lightsOn: 21600,
      lightHours: 16,
      co2: 400,
    });
  });

  it('works the VPD out along the contract´s own curve, which is the one the server charts a reading with', () => {
    // The server rounds the same figure to two decimals before it stores it;
    // the page shows one. Neither side draws the curve itself any more.
    expect(vpdOf(26, 60, -2)).toBe(vapourPressureDeficit(26, 24, 60));
    expect(vapourPressureDeficit(26, 24, 60)).toBeCloseTo(0.97, 2);
  });
});

/**
 * Day and night are the firmware's clock: strict comparisons, a window past
 * midnight wrapping round it, and the ramps inside the day.
 */
describe('which half holds when', () => {
  const ramps = { up: 15, down: 15 };
  const H = 3600;
  /** The phase a schedule of `hours` from `on` (seconds past midnight UTC) is in at `t` seconds past midnight UTC. */
  const phaseAt = (on: number, hours: number, t: number, with_ = ramps) =>
    phaseOf({ ...draftOf(CONFIGURATION), lightsOn: on, lightHours: hours }, with_, DateTime.fromISO('2026-09-19T00:00:00.000Z').plus({ seconds: t }));

  it('is day strictly between on and off, and night otherwise', () => {
    expect(phaseAt(6 * H, 12, 12 * H)).toBe('day');
    expect(phaseAt(6 * H, 12, 6 * H)).toBe('night');
    expect(phaseAt(6 * H, 12, 18 * H)).toBe('night');
    expect(phaseAt(6 * H, 12, 2 * H)).toBe('night');
  });

  it('wraps a window that runs past midnight', () => {
    expect(phaseAt(22 * H, 12, 2 * H)).toBe('day');
    expect(phaseAt(22 * H, 12, 23 * H)).toBe('day');
    expect(phaseAt(22 * H, 12, 12 * H)).toBe('night');
  });

  it('is never day with no hours of light, and day on every second at 24 hours, without a dip', () => {
    expect(phaseAt(6 * H, 0, 12 * H)).toBe('night');
    expect(phaseAt(6 * H, 24, 6 * H)).toBe('day');
    expect(phaseAt(6 * H, 24, 6 * H - 300)).toBe('day');
    expect(phaseAt(6 * H, 24, 6 * H + 300)).toBe('day');
    expect(phaseAt(6 * H, 24, 18 * H)).toBe('day');
  });

  it('names the ramps inside the day, the evening one before a light that goes off at midnight UTC included', () => {
    expect(phaseAt(6 * H, 12, 6 * H + 600)).toBe('sunrise');
    expect(phaseAt(6 * H, 12, 18 * H - 600)).toBe('sunset');
    expect(phaseAt(6 * H, 18, 24 * H - 600)).toBe('sunset');
    expect(phaseAt(22 * H, 12, 10 * H - 60, { up: 30, down: 15 })).toBe('sunset');
  });
});

/**
 * What a device's targets are made of, by its mode and its light schedule:
 * which table the page draws, and what every other screen calls a target.
 */
describe('the shape of a device’s day', () => {
  const fridge = (control: Partial<NonNullable<Device['control']>>) =>
    device({
      type: 'fridge',
      control: { running: true, drying: false, mode: 'standard', energySaving: false, germinationChoices: GERMINATION_CHOICES, ...control },
    });
  const draft = draftOf(CONFIGURATION);

  it('is a day and a night in the standard and greenhouse modes, the greenhouse holding no humidity', () => {
    expect(shapeOf(fridge({}), draft)).toEqual({ regime: 'cycle', greenhouse: false });
    expect(shapeOf(fridge({ mode: 'greenhouse' }), draft)).toEqual({ regime: 'cycle', greenhouse: true });
  });

  it('is one climate round the clock while drying or germinating, whatever the schedule says', () => {
    expect(shapeOf(fridge({ drying: true }), draft).regime).toBe('drying');
    expect(shapeOf(fridge({ mode: 'germination' }), draft).regime).toBe('germination');
    // The chip tapped last decides, before it is saved.
    expect(shapeOf(fridge({}), draft, { drying: true }).regime).toBe('drying');
  });

  it('is a day without a night at 24 hours, a night without a day at none, and nothing with control off', () => {
    expect(shapeOf(fridge({}), { ...draft, lightHours: 24 }).regime).toBe('always');
    expect(shapeOf(fridge({}), { ...draft, lightHours: 0 }).regime).toBe('never');
    expect(shapeOf(fridge({ running: false }), draft).regime).toBe('off');
  });

  it('is an AIR fan’s light sensor for a fan', () => {
    expect(shapeOf(device({ type: 'fan' }), draft).regime).toBe('sensor');
  });
});

describe('what holds now', () => {
  const live = (setpoints: object): DeviceLive => ({
    deviceId: 'device-1',
    pending: null,
    metrics: {},
    outputs: {},
    setpoints: { day: {}, night: {}, active: 'day', ...setpoints },
  });
  const holdingAt = (time: string, over: Partial<Parameters<typeof nowHoldingOf>[0]> = {}) =>
    nowHoldingOf({
      device: device({ type: 'fridge' }),
      shape: { regime: 'cycle', greenhouse: false },
      stored: draftOf(CONFIGURATION),
      live: undefined,
      offline: false,
      now: DateTime.fromISO(`2026-09-19T${time}:00.000Z`),
      clock: seconds => wallClock(seconds, 0),
      ...over,
    });

  it('is the server’s period, else its active half, for a device that is heard', () => {
    expect(holdingAt('12:00', { live: live({ active: 'night' }) })).toMatchObject({ half: 'night', by: 'device' });
    expect(holdingAt('12:00', { live: live({ active: 'day', period: 'night' }) })).toMatchObject({ half: 'night', by: 'device' });
    expect(holdingAt('12:00', { live: live({ active: 'night', period: 'constant' }) })).toMatchObject({ half: 'night', by: 'device' });
  });

  it('is the schedule’s for a device that is not heard, or whose word has not come', () => {
    expect(holdingAt('12:00', { live: live({ active: 'night' }), offline: true })).toMatchObject({ half: 'day', by: 'schedule' });
    expect(holdingAt('02:00')).toMatchObject({ half: 'night', by: 'schedule' });
    // While the word of a device that is heard is on its way, the schedule stands in without naming itself.
    expect(holdingAt('02:00', { awaiting: true })).toMatchObject({ half: 'night', by: 'device' });
    expect(holdingAt('02:00', { awaiting: true, offline: true })).toMatchObject({ half: 'night', by: 'schedule' });
  });

  it('is the one column of a regime with one climate, and none with control off', () => {
    expect(holdingAt('12:00', { shape: { regime: 'drying', greenhouse: false } }).half).toBe('night');
    expect(holdingAt('12:00', { shape: { regime: 'always', greenhouse: false } }).half).toBe('day');
    expect(holdingAt('12:00', { shape: { regime: 'off', greenhouse: false } }).half).toBeNull();
  });

  it('glides a fridge over its ramps, by the server’s word where it gives one', () => {
    const transition = { until: '2026-09-19T19:00:00.000Z', from: 'day', to: 'night', gliding: true, targets: {} };
    // Until the lamp's switch, not until the hour the climate is given after it.
    expect(holdingAt('17:50', { live: live({ transition }) }).glide).toEqual({ to: 'night', until: '18:00' });
    // The hour after the switch is no glide: the targets have arrived.
    expect(holdingAt('18:30', { live: live({ active: 'night', period: 'night', transition: { ...transition, gliding: false } }) }).glide).toBeNull();
    // A device whose answer says no transition is not gliding; one that says nothing of it, or is not heard yet, glides by the schedule.
    expect(holdingAt('06:05', { live: live({ transition: null }) }).glide).toBeNull();
    expect(holdingAt('06:05', { live: live({}) }).glide).toEqual({ to: 'day', until: '06:15' });
    expect(holdingAt('06:05').glide).toEqual({ to: 'day', until: '06:15' });
    expect(holdingAt('06:05', { device: device() }).glide).toBeNull();
  });
});

describe('what a running plan writes', () => {
  it('is the figures its step carries and the light hours it names, and the hour only where it carries one', () => {
    expect([...ownedBy(STEP)].sort()).toEqual([
      'co2',
      'dayHumidity',
      'dayTemperature',
      'lightHours',
      'lightLimit',
      'nightHumidity',
      'nightTemperature',
    ]);
    expect([...ownedBy({ ...STEP, lightHours: null, settings: { daynight: { day: 3600, night: 50400 } } })].sort()).toEqual([
      'lightHours',
      'lightsOn',
    ]);
    expect(ownedBy(null).size).toBe(0);
  });
});
