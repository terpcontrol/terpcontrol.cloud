import { fireEvent, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import { DateTime, Settings } from 'luxon';
import { useState, type ReactNode } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { climatePreset, GERMINATION_CHOICES } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import type { Device, Plan, PlanReplace, PlanStep, PlanTemplate, PlanTransition } from '@fg2/shared-types/v1';
import { ApiError } from '@/api/problem';
import type { Told } from '@/log/log-context';
import { planLineOf } from '@/screens/start/plan-line';
import { ContinuePlan } from '@/screens/control/ContinuePlan';
import { PlanEditor } from '@/screens/control/PlanEditor';
import { PlanPanel } from '@/screens/control/PlanPanel';
import { emptyDraft, newStep, type PlanDraft } from '@/screens/control/plan-edit';
import { followsGermination, stepMeta } from '@/screens/control/plan-labels';
import { READY_PLANS, readyDraft } from '@/screens/control/ready-plans';
import { climateLanding } from '@/ui/climate-hardware';
import { deviceWith } from './fixtures';
import { drawAt } from './harness';
import { THE_HOST, YOU } from './session';
import { Toast } from './toast';
import { catalogue, translate } from './translations';

/**
 * What came back of the old app's plans: light hours in a step, which is what
 * a photoperiod plan turns to flower with; the two ready-made plans a fridge
 * starts from; going on with a plan at a step of one's choosing; and the line
 * on Start that says where a running plan stands.
 */

const NOW = DateTime.fromISO('2026-09-19T12:00:00.000Z');

const state = vi.hoisted(() => ({
  plan: null as Plan | null,
  planError: null as unknown,
  saved: [] as PlanReplace[],
  sent: [] as PlanTransition[],
  templates: { items: [] as unknown[], nextCursor: null },
  thrownAway: [] as string[],
  removeError: null as unknown,
  grows: [] as unknown[],
  diary: true,
  lead: null as string | null,
}));

vi.mock('@/log/underneath', async importOriginal => ({ ...(await importOriginal<object>()), usePlaceGrow: () => state.lead }));

vi.mock('@/api/layers', async importOriginal => ({ ...(await importOriginal<object>()), useDiaryLayer: () => state.diary }));

vi.mock('@/api/grows', async importOriginal => ({
  ...(await importOriginal<object>()),
  useGrows: () => ({ data: { items: state.grows, nextCursor: null }, isPending: false }),
}));

vi.mock('@/api/devices', async importOriginal => ({
  ...(await importOriginal<object>()),
  useDevices: () => ({ data: { items: [], nextCursor: null }, isPending: false, refetch: () => {} }),
  useHeardAt: () => null,
}));

vi.mock('@/api/plans', async importOriginal => ({
  ...(await importOriginal<object>()),
  useDevicePlan: () => ({
    data: state.plan,
    isPending: false,
    isError: state.planError !== null,
    error: state.planError,
    dataUpdatedAt: NOW.toMillis(),
    refetch: () => {},
  }),
  usePlanTransition: () => ({
    mutate: (body: PlanTransition, options?: { onSuccess?: () => void }) => {
      state.sent.push(body);
      options?.onSuccess?.();
    },
    error: null,
    isPending: false,
  }),
  useStopPlan: () => ({ mutate: () => {}, error: null, isPending: false }),
  useRemovePlan: () => ({ mutate: () => {}, error: null, isPending: false }),
  useSavePlan: () => ({ mutate: (body: PlanReplace) => state.saved.push(body), error: null, isPending: false }),
  usePlanTemplates: () => ({ data: state.templates, isPending: false, error: null }),
  // A template thrown away is gone from the list the next read brings; a refusal leaves it and is said.
  useSavePlanTemplate: () => ({
    mutate: (_: unknown, options?: { onSuccess?: () => void }) => options?.onSuccess?.(),
    mutateAsync: () => Promise.resolve(),
    error: null,
    isPending: false,
  }),
  useDeletePlanTemplate: () => {
    const [error, setError] = useState<unknown>(null);
    return {
      mutate: (id: string, options?: { onSuccess?: () => void }) => {
        state.thrownAway.push(id);
        if (state.removeError) return setError(state.removeError);
        setError(null);
        state.templates = { ...state.templates, items: state.templates.items.filter(one => (one as PlanTemplate).id !== id) };
        options?.onSuccess?.();
      },
      reset: () => setError(null),
      error,
      isPending: false,
    };
  },
}));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN } = await import('./session');
  return { ...(await importOriginal<object>()), useSession: () => SIGNED_IN };
});

const step = (over: Partial<PlanStep> = {}): PlanStep => ({
  id: 'step-1',
  name: 'Veg',
  stage: 'vegetative',
  preset: null,
  duration: { value: 2, unit: 'weeks' },
  settings: { day: { temperature: 26 } },
  lightHours: 18,
  waitForConfirmation: false,
  confirmationMessage: null,
  germinationChoices: null,
  ...over,
});

const plan = (over: Partial<Plan> = {}, stateOver: Partial<Plan['state']> = {}): Plan => ({
  id: 'plan-1',
  createdAt: NOW.minus({ days: 30 }).toISO()!,
  deviceId: 'device-1',
  templateId: null,
  name: 'Photoperiod',
  steps: [step(), step({ id: 'step-2', name: 'Flower', stage: 'flowering', lightHours: 12, duration: { value: 6, unit: 'weeks' } })],
  loop: false,
  notify: { mode: 'off', email: null, writeEntries: true },
  ...over,
  state: {
    status: 'running',
    activeStepIndex: 0,
    stepStartedAt: NOW.minus({ days: 4 }).toISO()!,
    pausedElapsedMs: 0,
    pauseReason: null,
    lastAppliedAt: NOW.minus({ minutes: 20 }).toISO()!,
    confirmationNotifiedAt: null,
    confirmationAskedAt: null,
    confirmationAskTriedAt: null,
    ...stateOver,
  },
});

const device = (type = 'fridge', hardware: Record<string, string> = {}): Device =>
  deviceWith({
    createdAt: NOW.minus({ days: 60 }).toISO()!,
    type: type as Device['type'],
    name: 'Fridge',
    configuration: { day: { temperature: 25, humidity: 60 }, daynight: { day: 6 * 3600, night: 0 }, lights: { limit: 80 } },
    control: { running: true, drying: false, mode: 'standard', energySaving: false, germinationChoices: GERMINATION_CHOICES },
    state: { lastSeenAt: DateTime.now().toISO()!, claimedAt: null, hardware },
  });

const t = (key: string, options?: Record<string, unknown>) => i18next.t(key, options);

const noPlan = new ApiError({ status: 404, code: 'plan_not_found', title: 'Not found', detail: 'none', errors: [] });

beforeAll(() => translate());

/** What the panel answered a move with. */
let told: Told[] = [];
const drawn = (node: ReactNode) => drawAt(<Toast told={told}>{node}</Toast>);

beforeEach(() => {
  told = [];
  state.plan = plan();
  state.planError = null;
  state.saved = [];
  state.sent = [];
  state.templates = { items: [], nextCursor: null };
  state.thrownAway = [];
  state.removeError = null;
  state.grows = [];
  state.diary = true;
  state.lead = null;
});

describe('light hours in a step', () => {
  const draft = (over: Partial<PlanDraft['steps'][number]> = {}): PlanDraft => ({
    ...emptyDraft('A plan', { mode: 'off', email: null, writeEntries: true }),
    steps: [{ ...newStep('Flower'), ...over }],
  });

  it('says them in the step´s line, and a step of light hours alone is no step that writes nothing', () => {
    expect(stepMeta(t, { ...step({ lightHours: 12 }), settings: {} })).toBe('Veg · 2 wk · 12 h light');
    expect(stepMeta(t, { ...step({ lightHours: null }), settings: {} })).toContain('changes nothing');
  });

  /** Germination darkens by its stage alone, and a step says what it chose about the humidity where that is not the default. */
  it('say a germination step writes by its stage, and name its choices about the humidity', () => {
    const germination = { ...step({ stage: 'germination', lightHours: null }), settings: {} };
    expect(stepMeta(t, germination)).toBe('Germination · dark · 2 wk');
    expect(stepMeta(t, { ...germination, germinationChoices: { warnTooHumid: false, humidifierHolds: true } })).toBe('Germination · dark · 2 wk');
    expect(stepMeta(t, { ...germination, germinationChoices: { warnTooHumid: true, humidifierHolds: false } })).toBe(
      'Germination · dark · 2 wk · “Too humid” warns · humidifier rests',
    );
  });

  /**
   * "A week of germination, then go on": the step "+ Add step" makes after a
   * germination step names nothing, and the server ends the germination with
   * it. The line says so where it would otherwise say "changes nothing".
   */
  it('say that a step of nothing after a germination step ends it, in the editor and on the plan', () => {
    const germination = { ...newStep('Keimung'), stage: 'germination' as const, settings: { night: { temperature: 24 } } };
    const after = newStep('Weiter');
    expect(followsGermination([germination, after], 1, false)).toBe(true);
    expect(followsGermination([germination, after], 0, false)).toBe(false);
    expect(followsGermination([after, germination], 0, true)).toBe(true);
    expect(stepMeta(t, after, null, true)).toBe('No phase · 1 wk · ends germination');

    drawAt(
      <PlanEditor
        device={device()}
        plan={null}
        draft={{ ...emptyDraft('Keimtest', { mode: 'off', email: null, writeEntries: true }), steps: [germination, after] }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('No phase · 1 wk · ends germination')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit / })[1]);
    expect(screen.getByText(/This step only ends the germination before it/)).toBeInTheDocument();
    expect(screen.queryByText(/This step changes nothing/)).not.toBeInTheDocument();
  });

  /**
   * "Klima-Preset" named the phase and set no figure, so a step on "Späte Blüte" changed nothing at all. It fills in the
   * step's figures now (Chris, 2026-12-22), which stay the grower's to change.
   */
  it('are filled in with the figures by a climate preset, and each can be changed after', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft({ stage: 'flowering' })} onClose={() => {}} />);
    const save = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
      return state.saved.at(-1)!.steps[0];
    };
    const figures = (preset: string | null) => {
      const one = climatePreset('flowering', preset)!;
      return {
        lightHours: one.lightHours,
        settings: {
          day: { temperature: one.dayTemperature, humidity: one.dayHumidity },
          night: { temperature: one.nightTemperature, humidity: one.nightHumidity },
          co2: { target: one.co2 },
          lights: { limit: one.lightLimit },
        },
      };
    };
    const row = within(screen.getByRole('group', { name: 'Climate preset' }));
    // A phase alone holds no climate, and the first chip says so.
    expect(screen.getByText(/This step changes nothing/)).toBeInTheDocument();
    expect(row.getAllByRole('button').filter(one => one.getAttribute('aria-pressed') === 'true')).toEqual([
      row.getByRole('button', { name: 'Leave as they are' }),
    ]);

    fireEvent.click(row.getByRole('button', { name: 'Late flower' }));
    expect(save()).toMatchObject({ stage: 'flowering', preset: 'late_flowering', ...figures('late_flowering') });
    expect(screen.queryByText(/The figures below differ/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Light on for' }), { target: { value: '10' } });
    expect(screen.getByText('The figures below differ from “Late flower”. Tap “Late flower” to take its figures over.')).toBeInTheDocument();
    expect(save()).toMatchObject({ preset: 'late_flowering', lightHours: 10 });

    // The stage's own climate is one of them.
    fireEvent.click(row.getByRole('button', { name: 'Flower' }));
    expect(row.getByRole('button', { name: 'Flower' })).toHaveAttribute('aria-pressed', 'true');
    expect(save()).toMatchObject({ preset: null, ...figures(null) });
  });

  /** A step filled in for vegetative and moved on to flower kept lighting for eighteen hours, and nothing said so. */
  it('go over to the climate of a phase chosen after them, and stay, said to differ, once one was changed', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft({ stage: 'vegetative' })} onClose={() => {}} />);
    const phase = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Phase' })).getByRole('button', { name }));
    const climate = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Climate preset' })).getByRole('button', { name }));
    const save = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
      return state.saved.at(-1)!.steps[0];
    };
    const flower = climatePreset('flowering', null)!;

    climate('Veg');
    expect(save().lightHours).toBe(18);
    phase('Flower');
    expect(save()).toMatchObject({
      stage: 'flowering',
      lightHours: flower.lightHours,
      settings: { day: { temperature: flower.dayTemperature, humidity: flower.dayHumidity }, lights: { limit: flower.lightLimit } },
    });
    expect(screen.queryByText(/The figures below differ/)).not.toBeInTheDocument();

    // Into the dark and out of it: what germination fills in by itself goes with it.
    phase('Drying');
    expect(save().settings).toEqual({ night: { temperature: 18, humidity: 58 } });
    phase('Germination · dark');
    phase('Veg');
    expect(save()).toMatchObject({ stage: 'vegetative', settings: {}, lightHours: null });

    climate('Veg');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Light on for' }), { target: { value: '20' } });
    phase('Flower');
    expect(save()).toMatchObject({ stage: 'flowering', lightHours: 20 });
    expect(screen.getByText('The figures below differ from “Flower”. Tap “Flower” to take its figures over.')).toBeInTheDocument();
  });

  it('are not said to differ where a saved step names a preset and sets none', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft({ stage: 'flowering', preset: 'late_flowering' })} onClose={() => {}} />);

    expect(screen.getByText(/This step changes nothing/)).toBeInTheDocument();
    expect(screen.queryByText(/The figures below differ/)).not.toBeInTheDocument();
  });

  it('are filled in for a stage nothing refines, and with nothing a drying room does not hold', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft({ stage: 'drying' })} onClose={() => {}} />);

    fireEvent.click(within(screen.getByRole('group', { name: 'Climate preset' })).getByRole('button', { name: 'Drying' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    const drying = climatePreset('drying', null)!;
    expect(state.saved[0].steps[0]).toMatchObject({
      lightHours: null,
      settings: { night: { temperature: drying.nightTemperature, humidity: drying.nightHumidity } },
    });
    expect(Object.keys(state.saved[0].steps[0].settings)).toEqual(['night']);
  });

  it('are typed into the step and saved with it, and an empty field leaves the photoperiod alone', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft()} onClose={() => {}} />);

    const field = screen.getByRole('spinbutton', { name: 'Light on for' });
    expect(field).toHaveValue(null);
    fireEvent.change(field, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));

    expect(state.saved[0].steps[0]).toMatchObject({ name: 'Flower', lightHours: 12 });

    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved[1].steps[0].lightHours).toBeNull();
  });

  it('may be none at all, which is the night round the clock', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft({ lightHours: 0 })} onClose={() => {}} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save the plan' })).toBeEnabled();
  });

  it('are not saved outside a day, and the step says why', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft({ lightHours: 30 })} onClose={() => {}} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Light on for: between 0 and 24 h, or leave it empty.');
    expect(screen.getByRole('button', { name: 'Save the plan' })).toBeDisabled();
    // Tied to the field and to Save, where the step saying it may be folded away.
    expect(screen.getByRole('spinbutton', { name: 'Light on for' })).toBeInvalid();
    expect(screen.getByRole('button', { name: 'Save the plan' })).toHaveAccessibleDescription(
      'Flower – Light on for: between 0 and 24 h, or leave it empty.',
    );
  });

  it('ask before an Escape throws away what was changed, and close at once with nothing changed', () => {
    const onClose = vi.fn();
    drawAt(<PlanEditor device={device()} plan={null} draft={draft()} onClose={onClose} />);

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Light on for' }), { target: { value: '12' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('What you entered here is not saved yet.')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('said as the window they make', () => {
    // The window is said on the account's clock; with no account read, the browser's, held at UTC here.
    beforeAll(() => {
      Settings.defaultZone = 'utc';
    });
    afterAll(() => {
      Settings.defaultZone = 'system';
    });

    it('from the hour the device´s light comes on', () => {
      drawAt(<PlanEditor device={device()} plan={null} draft={draft()} onClose={() => {}} />);

      fireEvent.change(screen.getByRole('spinbutton', { name: 'Light on for' }), { target: { value: '12' } });
      expect(screen.getByText('Light on 06:00–18:00 · 12 h – from the time under Targets.')).toBeInTheDocument();
    });

    /**
     * A recipe migrated from the old app carries two fixed times of day and no
     * light hours. The editor said "Light on for —", as though the step left
     * the light alone, and named the section by its firmware key - while the
     * engine set the light to those times every hour.
     */
    it('from a step´s own time where it brings one, which can be moved or handed back to the targets page', () => {
      const migrated = draft({ lightHours: null, settings: { daynight: { day: 7 * 3600, night: 19 * 3600 } } });
      drawAt(<PlanEditor device={device()} plan={null} draft={migrated} onClose={() => {}} />);

      expect(screen.getByRole('spinbutton', { name: 'Light on for' })).toHaveValue(12);
      expect(screen.getByLabelText('Light on at')).toHaveValue('07:00');
      expect(screen.getByText(/^Light on 07:00–19:00 · 12 h – this step brings the time with it/)).toBeInTheDocument();
      expect(screen.queryByText(/daynight/)).not.toBeInTheDocument();
      expect(stepMeta(t, { ...step({ lightHours: null }), settings: migrated.steps[0].settings }, 0)).toBe('Veg · 2 wk · 12 h light from 07:00');

      fireEvent.change(screen.getByLabelText('Light on at'), { target: { value: '08:00' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
      expect(state.saved[0].steps[0]).toMatchObject({ lightHours: null, settings: { daynight: { day: 8 * 3600, night: 20 * 3600 } } });

      fireEvent.click(screen.getByRole('button', { name: 'Use the time under Targets' }));
      expect(screen.queryByLabelText('Light on at')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
      expect(state.saved[1].steps[0].lightHours).toBe(12);
      expect(state.saved[1].steps[0].settings).not.toHaveProperty('daynight');
    });
  });

  /**
   * A step into drying switches the device into its drying mode, which knows
   * no day: the editor offered the day's figures, CO₂, the light limit and
   * eighteen hours of light under it all the same.
   */
  it('are not offered for a drying step, which holds the drying room´s two figures and nothing else', () => {
    const veg = draft({
      lightHours: 18,
      settings: { day: { temperature: 26, humidity: 62 }, night: { temperature: 22, humidity: 58 }, co2: { target: 900 }, lights: { limit: 80 } },
    });
    drawAt(<PlanEditor device={device()} plan={null} draft={veg} onClose={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Drying' }));
    expect(screen.queryByRole('spinbutton', { name: 'Light on for' })).not.toBeInTheDocument();
    expect(screen.queryByText('Day · temperature')).not.toBeInTheDocument();
    expect(screen.queryByText('Light limit')).not.toBeInTheDocument();
    expect(screen.getByText('Drying · temperature')).toBeInTheDocument();
    expect(screen.getByText(/^In drying the light stays off/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved[0].steps[0]).toMatchObject({ stage: 'drying', lightHours: null, settings: { night: { temperature: 22, humidity: 58 } } });
    expect(state.saved[0].steps[0].settings).not.toHaveProperty('day');
    expect(state.saved[0].steps[0].settings).not.toHaveProperty('co2');
  });

  /** Germination is dark and holds one temperature, the one seeds sprout at unless the step names another. */
  it('are germination´s temperature and humidity for a germination step, in the dark, the ones seeds sprout at', () => {
    const veg = draft({
      lightHours: 18,
      settings: { day: { temperature: 26, humidity: 62 }, night: { humidity: 58 }, co2: { target: 900 }, lights: { limit: 80 } },
    });
    drawAt(<PlanEditor device={device()} plan={null} draft={veg} onClose={() => {}} />);

    const stages = screen.getAllByRole('button', { name: / · (dark|with light)$/ }).map(chip => chip.textContent);
    expect(stages).toEqual(['Germination · dark', 'Seedling · with light']);
    fireEvent.click(screen.getByRole('button', { name: 'Germination · dark' }));
    expect(screen.queryByRole('spinbutton', { name: 'Light on for' })).not.toBeInTheDocument();
    expect(screen.queryByText('Day · temperature')).not.toBeInTheDocument();
    expect(screen.queryByText('Night · humidity')).not.toBeInTheDocument();
    expect(screen.getByText('Germination · temperature')).toBeInTheDocument();
    expect(screen.getByText('Germination · humidity')).toBeInTheDocument();
    expect(
      screen.getByText(/^In germination it is dark and the device holds this temperature round the clock; a humidifier holds the humidity/),
    ).toBeInTheDocument();

    // The humidity the step carried for a leafy plant was a dehumidifier's line; germination brings its own 75 %.
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved[0].steps[0]).toMatchObject({ stage: 'germination', lightHours: null, settings: { night: { temperature: 24, humidity: 75 } } });
    expect(Object.keys(state.saved[0].steps[0].settings)).toEqual(['night']);
    // The step says what germination does about the humidity, starting from what the device does now.
    expect(state.saved[0].steps[0].germinationChoices).toEqual({ warnTooHumid: false, humidifierHolds: true });
  });

  /** A germination step carries what it does about the humidity, which the plan puts on the device with it. */
  it('give a germination step that names no humidity germination´s 75 %, which its humidifier switch says', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Germination · dark' }));

    const humidity = screen.getByText('Germination · humidity').closest('label')!;
    expect(within(humidity).getByRole('spinbutton')).toHaveValue(75);
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved.at(-1)?.steps[0].settings).toEqual({ night: { temperature: 24, humidity: 75 } });
  });

  it('keep a germination step´s choices about the humidity, and drop them where the step stops germinating', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft()} onClose={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Germination · dark' }));
    const choices = screen.getByRole('group', { name: 'During germination' });
    fireEvent.click(within(choices).getByRole('switch', { name: 'Warn when it gets too humid' }));
    expect(within(choices).getByText('“Too humid” warns during germination above 90 %.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved.at(-1)?.steps[0].germinationChoices).toEqual({ warnTooHumid: true, humidifierHolds: true });

    fireEvent.click(screen.getByRole('button', { name: 'Seedling · with light' }));
    expect(screen.queryByRole('group', { name: 'During germination' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved.at(-1)?.steps[0].germinationChoices).toBeNull();
  });

  it('offer a germination step the temperature the device holds only while it germinates', () => {
    const lit = device();
    lit.configuration = { ...lit.configuration, night: { temperature: 21, humidity: 55 } };
    const { unmount } = drawAt(<PlanEditor device={lit} plan={null} draft={draft()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Germination · dark' }));
    // A night with the light on is no temperature to sprout seeds at, so 24 °C stays.
    expect(screen.queryByRole('button', { name: 'Take what the device holds now' })).not.toBeInTheDocument();
    unmount();

    const dark = { ...lit, configuration: { ...lit.configuration, workmode: 'breed', night: { temperature: 23, humidity: 55 } } };
    dark.control = { running: true, drying: false, mode: 'germination', energySaving: false, germinationChoices: GERMINATION_CHOICES };
    drawAt(<PlanEditor device={dark} plan={null} draft={draft()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Germination · dark' }));
    fireEvent.click(screen.getByRole('button', { name: 'Take what the device holds now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    expect(state.saved.at(-1)?.steps[0]).toMatchObject({ stage: 'germination', settings: { night: { temperature: 23, humidity: 55 } } });
  });

  it('take the hours the controller holds now along with its figures', () => {
    drawAt(<PlanEditor device={device()} plan={null} draft={draft()} onClose={() => {}} />);

    // The device's light comes on at 06:00 UTC and goes off at midnight: eighteen hours.
    fireEvent.click(screen.getByRole('button', { name: 'Take what the device holds now' }));
    expect(screen.getByRole('spinbutton', { name: 'Light on for' })).toHaveValue(18);
  });
});

describe('the two ready-made plans', () => {
  it('run a photoperiod grow from seedling to drying, with 12/12 for flower and a question at each big step', () => {
    const photoperiod = readyDraft(t, READY_PLANS[0], { mode: 'off', email: null, writeEntries: true });

    expect(photoperiod.name).toBe('Photoperiod');
    expect(photoperiod.steps.map(one => [one.name, one.stage, one.preset, one.duration.value, one.lightHours, one.waitForConfirmation])).toEqual([
      ['Seedling', 'seedling', null, 14, 18, false],
      ['Vegetative', 'vegetative', null, 28, 18, true],
      ['Early flowering', 'flowering', null, 42, 12, false],
      ['Late flowering', 'flowering', 'late_flowering', 21, 12, true],
      ['Drying', 'drying', null, 10, null, true],
    ]);
    expect(photoperiod.steps[1].confirmationMessage).toMatch(/^Ready for flowering\? From now on the light runs 12\/12/);
    // The figures are the shared table's, and every step is new to the plan.
    expect(photoperiod.steps[2].settings).toMatchObject({
      day: { temperature: 25, humidity: 50 },
      night: { temperature: 20 },
      lights: { limit: 100 },
    });
    expect(photoperiod.steps.every(one => one.id === undefined)).toBe(true);
  });

  it('keep an autoflower at 18 hours of light throughout', () => {
    const autoflower = readyDraft(t, READY_PLANS[1], { mode: 'off', email: null, writeEntries: true });

    expect(autoflower.steps.map(one => one.lightHours)).toEqual([18, 18, 18, 18, null]);
    expect(autoflower.steps.reduce((days, one) => days + one.duration.value, 0)).toBe(80);
  });

  it('are where a fridge without a plan starts, and open in the editor rather than being saved', () => {
    state.plan = null;
    state.planError = noPlan;
    const fridge = device();
    drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);

    fireEvent.click(screen.getByRole('button', { name: 'Choose a ready-made plan' }));
    const sheet = screen.getByRole('dialog', { name: 'Start from a template' });
    expect(within(sheet).getByText('Ready-made plans')).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: /^Autoflower/ }));

    const editor = screen.getByRole('dialog', { name: 'Write a plan' });
    expect(within(editor).getByDisplayValue('Autoflower')).toBeInTheDocument();
    expect(state.saved).toHaveLength(0);
  });

  it('say before a plan is started which stage it puts the grow into', () => {
    state.plan = plan({}, { status: 'stopped', stepStartedAt: null, lastAppliedAt: null });
    const fridge = device();
    // Where no grow stands, starting puts none into a stage, and says nothing of one.
    const bare = drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);
    expect(screen.getByRole('button', { name: 'Start the plan' })).toBeInTheDocument();
    expect(screen.queryByText(/^Starting puts a grow/)).not.toBeInTheDocument();
    bare.unmount();

    state.grows = [{ id: 'grow-1', endedAt: null, summary: { locations: [{ spaceId: fridge.spaceId }] } }];
    const view = drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);
    expect(screen.getByText('Starting puts a grow here into Veg.')).toBeInTheDocument();

    // A paused plan goes on where it stood, so resuming it says nothing of the kind.
    view.unmount();
    state.plan = plan({}, { status: 'paused' });
    drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);
    expect(screen.queryByText(/^Starting puts a grow/)).not.toBeInTheDocument();
  });

  it('are not offered for a tent controller', () => {
    state.plan = null;
    state.planError = noPlan;
    const tent = device('controller');
    drawn(<PlanPanel device={tent} mayManage landing={climateLanding(tent)} />);

    expect(screen.queryByRole('button', { name: 'Choose a ready-made plan' })).not.toBeInTheDocument();
  });

  /** Nothing is explained over the buttons: what a plan is stands behind the (i) beside the sentence that there is none. */
  it('leave a device without a plan one sentence and its buttons, with what a plan is behind the help', () => {
    state.plan = null;
    state.planError = noPlan;
    const fridge = device();
    const { container } = drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);

    expect(container.querySelectorAll('p')).toHaveLength(1);
    expect(screen.getByText('No plan yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'About Grow plan' })).toHaveAccessibleDescription(/Saving a plan does not start it,/);
  });
});

describe('throwing a saved template away', () => {
  const template = (id: string, name: string, ownerId: string): PlanTemplate => ({
    id,
    createdAt: NOW.toISO()!,
    ownerId,
    name,
    isPublic: ownerId !== YOU,
    steps: [step(), step()],
  });

  /** The fridge offers its ready-made plans above what was saved; a tent controller only what was saved. */
  const openSheet = (type = 'fridge') => {
    state.plan = null;
    state.planError = noPlan;
    const one = device(type);
    drawn(<PlanPanel device={one} mayManage landing={climateLanding(one)} />);
    fireEvent.click(screen.getByRole('button', { name: type === 'fridge' ? 'Choose a ready-made plan' : 'Start from a template' }));
    return screen.getByRole('dialog', { name: 'Start from a template' });
  };
  const rowOf = (sheet: HTMLElement, name: string) =>
    within(sheet)
      .getByRole('button', { name: new RegExp(`^${name}`) })
      .closest('li')!;

  beforeEach(() => {
    state.templates = {
      items: [template('tpl-mine', 'Rooting cuttings', YOU), template('tpl-shared', 'Shared one', THE_HOST)],
      nextCursor: null,
    };
  });

  it('is offered for the account´s own templates only - not for one somebody else published, nor for a ready-made plan', () => {
    const sheet = openSheet();

    expect(within(rowOf(sheet, 'Rooting cuttings')).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(within(rowOf(sheet, 'Shared one')).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(within(sheet).getAllByRole('button', { name: 'Delete' })).toHaveLength(1);
  });

  it('asks first, naming the template, and opens no plan; Cancel leaves it as it was', () => {
    const sheet = openSheet();
    fireEvent.click(within(rowOf(sheet, 'Rooting cuttings')).getByRole('button', { name: 'Delete' }));

    expect(screen.queryByRole('dialog', { name: 'Write a plan' })).not.toBeInTheDocument();
    expect(within(sheet).getByText(/^Delete the template “Rooting cuttings”\? Plans already started from it run on\./)).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(state.thrownAway).toEqual([]);
    expect(within(sheet).queryByText(/^Delete the template/)).not.toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /^Rooting cuttings/ })).toBeInTheDocument();
  });

  it('says that a plan was kept as one, by the name it was given', () => {
    drawn(<PlanPanel device={device()} mayManage landing="document" />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep as a template' }));
    const sheet = screen.getByRole('dialog', { name: 'Keep as a template' });
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Name' }), { target: { value: 'Summer' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep the template' }));

    expect(sheet).not.toBeInTheDocument();
    expect(told).toEqual([expect.objectContaining({ label: 'Template “Summer” saved' })]);
  });

  it('throws it away on the yes, says so with no way back, and leaves the sheet open', () => {
    const sheet = openSheet();
    fireEvent.click(within(rowOf(sheet, 'Rooting cuttings')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete it' }));

    expect(state.thrownAway).toEqual(['tpl-mine']);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ label: 'Template “Rooting cuttings” deleted', undo: null });
    expect(screen.getByRole('dialog', { name: 'Start from a template' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /^Rooting cuttings/ })).not.toBeInTheDocument();
  });

  it('says there are none once the last is gone where no ready-made plan stands', () => {
    state.templates = { items: [template('tpl-mine', 'Rooting cuttings', YOU)], nextCursor: null };
    const sheet = openSheet('controller');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete it' }));

    expect(within(sheet).getByText(/^No templates yet\./)).toBeInTheDocument();
  });

  it('keeps the template where the server refuses, says why, and tries again on the yes', () => {
    state.removeError = new ApiError({ status: 403, code: 'insufficient_access', title: 'Forbidden', detail: 'Not yours to delete.', errors: [] });
    const sheet = openSheet();
    fireEvent.click(within(rowOf(sheet, 'Rooting cuttings')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete it' }));

    expect(within(sheet).getByRole('alert')).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /^Rooting cuttings/ })).toBeInTheDocument();
    expect(told).toHaveLength(0);

    state.removeError = null;
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete it' }));
    expect(state.thrownAway).toEqual(['tpl-mine', 'tpl-mine']);
    expect(told[0]).toMatchObject({ label: 'Template “Rooting cuttings” deleted' });
  });
});

describe('a plan in a place with two grows', () => {
  it('names the grow whose phases its steps set, and nothing where one grow stands', () => {
    const fridge = device();
    const standing = (id: string, name: string) => ({ id, name, endedAt: null, summary: { locations: [{ spaceId: fridge.spaceId }] } });
    state.plan = plan({ growId: 'grow-1' });
    state.grows = [standing('grow-1', 'First grow'), standing('grow-2', 'Second grow')];
    const view = drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);
    expect(screen.getByText('The plan moves First grow into the phases of its steps.')).toBeInTheDocument();
    view.unmount();

    state.grows = [standing('grow-1', 'First grow')];
    drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);
    expect(screen.queryByText(/into the phases of its steps/)).not.toBeInTheDocument();
  });

  /** Before the tap it names the grow it will move - the place's lead, as every page leads with it - and starts for it. */
  it('names the grow a start moves, the place´s lead, and starts the plan for it', () => {
    const fridge = device();
    const standing = (id: string, name: string) => ({ id, name, endedAt: null, summary: { locations: [{ spaceId: fridge.spaceId }] } });
    state.plan = plan({}, { status: 'stopped', stepStartedAt: null, lastAppliedAt: null });
    state.grows = [standing('grow-2', 'Seedlings'), standing('grow-1', 'First grow')];
    state.lead = 'grow-1';
    drawn(<PlanPanel device={fridge} mayManage landing={climateLanding(fridge)} />);

    expect(screen.getByText('Starting puts First grow into Veg.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start the plan' }));
    expect(state.sent).toEqual([{ kind: 'resume', growId: 'grow-1' }]);
  });
});

describe('going on with a plan at a step', () => {
  /** It stands under the steps it chooses among, for whoever may move the plan - and not where a climate could not land. */
  it('is offered under the plan to whoever may change it, and to nobody else', () => {
    const { unmount } = drawn(<PlanPanel device={device()} mayManage landing="document" />);
    expect(screen.getByRole('combobox', { name: 'Step' })).toBeInTheDocument();
    unmount();

    drawn(<PlanPanel device={device()} mayManage={false} landing="document" />);
    expect(screen.queryByRole('combobox', { name: 'Step' })).not.toBeInTheDocument();
  });

  it('asks before it sends, says the step starts over, and sends the step by its id', () => {
    drawn(<ContinuePlan device={device()} />);

    const which = screen.getByRole('combobox', { name: 'Step' });
    // The step after the one the plan stands on is the one offered first.
    expect(which).toHaveValue('step-2');
    fireEvent.change(which, { target: { value: 'step-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue here' }));

    const question = screen.getByText(/^“Photoperiod” carries on at 1 · Veg\. The step starts from the beginning/);
    // Asked as every move of a plan is, and read first: the question takes the focus.
    expect(question).toHaveFocus();
    expect(state.sent).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Continue at step 1' }));

    expect(state.sent).toEqual([{ kind: 'goto', stepId: 'step-1' }]);
    // Answered by the toast, which names the step: the question is gone, and no line of its own stays under the plan.
    expect(told.map(one => one.label)).toEqual(['The plan is now running at step 1, Veg']);
    expect(question).not.toBeInTheDocument();
  });

  it('promises values only for a step that writes some', () => {
    state.plan = plan({ steps: [step(), step({ id: 'step-2', name: 'Flower', stage: 'flowering', settings: {}, lightHours: null })] });
    drawn(<ContinuePlan device={device()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Continue here' }));
    expect(screen.getByText(/carries on at 2 · Flower/)).toHaveTextContent(/This step changes nothing: the device keeps what it has\.$/);
    expect(screen.queryByText(/its values reach the device/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Step' }), { target: { value: 'step-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue here' }));
    expect(screen.getByText(/carries on at 1 · Veg/)).toHaveTextContent(/Its values reach the device within a minute\.$/);
  });

  /** A step of nothing but a phase over a germination ends it as "Keimung beenden" does, and says on what. */
  it('names the climate a step that only ends the germination ends it on', () => {
    state.plan = plan({ steps: [step(), step({ id: 'step-2', name: 'Seedling', stage: 'seedling', settings: {}, lightHours: null })] });
    const germinating = (endsOn: { stage: 'seedling'; preset: null } | null) => {
      const one = device('controller');
      return { ...one, control: { ...one.control!, mode: 'germination' as const, endsOn } };
    };
    const view = drawn(<ContinuePlan device={germinating({ stage: 'seedling', preset: null })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue here' }));
    expect(screen.getByText(/carries on at 2 · Seedling/)).toHaveTextContent(
      /This step only ends the germination\. After that the climate Seedling · with light holds with its targets, and the alarms follow it\.$/,
    );
    view.unmount();

    drawn(<ContinuePlan device={germinating(null)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue here' }));
    expect(screen.getByText(/carries on at 2 · Seedling/)).toHaveTextContent(
      /This step only ends the germination\. After that the targets from before hold again\./,
    );
  });

  it('draws nothing for a device that runs no plan', () => {
    state.plan = null;
    state.planError = noPlan;
    const { container } = drawn(<ContinuePlan device={device()} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('Start´s line for a running plan', () => {
  it('says the step, how long it has left and what follows', () => {
    expect(planLineOf(t, plan(), NOW)).toBe('Veg, 10 days to go, then Flower');
    expect(planLineOf(t, plan({}, { activeStepIndex: 1, stepStartedAt: NOW.minus({ days: 42 }).plus({ hours: 5 }).toISO()! }), NOW)).toBe(
      'Flower, 5 h to go, then the plan is done',
    );
  });

  it('counts a step´s last hour in minutes, and a step of a few minutes never as an hour', () => {
    const short = plan(
      { steps: [step({ duration: { value: 40, unit: 'minutes' } }), step({ id: 'step-2', name: 'Flower' })] },
      { stepStartedAt: NOW.minus({ minutes: 10 }).toISO()! },
    );
    expect(planLineOf(t, short, NOW)).toBe('Veg, 30 min to go, then Flower');
    const ending = plan(
      { steps: [step({ duration: { value: 1, unit: 'hours' } }), step({ id: 'step-2', name: 'Flower' })] },
      { stepStartedAt: NOW.minus({ minutes: 59, seconds: 30 }).toISO()! },
    );
    expect(planLineOf(t, ending, NOW)).toBe('Veg, 1 min to go, then Flower');
  });

  it('says a step that waits is waiting, and one with no length runs until it is moved on', () => {
    const waits = plan({
      steps: [step({ waitForConfirmation: true, duration: { value: 1, unit: 'days' } }), step({ id: 'step-2', name: 'Flower' })],
    });
    expect(planLineOf(t, waits, NOW)).toBe('Veg is waiting for you to confirm');

    const open = plan({ steps: [step({ duration: { value: 0, unit: 'days' } })] });
    expect(planLineOf(t, open, NOW)).toBe('Veg, until you move it on');
  });

  /** A step named by its number is said in the reader's language, as Steuerung says it: never "Schritt 2" in English. */
  it('names a step that has no name of its own by its number, in the reader´s language', async () => {
    // What `usePlanWords` fetches once a plan says something the session's own catalogue does not know.
    i18next.addResourceBundle('de', 'translation', await catalogue('de'));
    try {
      const numbered = plan({ steps: [step({ name: 'Schritt 1' }), step({ id: 'step-2', name: '' })] });
      expect(planLineOf(t, numbered, NOW)).toBe('Step 1, 10 days to go, then Step 2');
    } finally {
      i18next.removeResourceBundle('de', 'translation');
    }
  });

  it('says a paused plan stands still, and nothing about one put away', () => {
    expect(planLineOf(t, plan({}, { status: 'paused' }), NOW)).toMatch(/, paused – resume under Control$/);
    expect(planLineOf(t, plan({}, { status: 'stopped' }), NOW)).toBeNull();
  });
});

describe('the plan editor in an account without the diary', () => {
  // A plan of one step opens on it.
  const open = () =>
    drawAt(
      <PlanEditor
        device={device()}
        plan={null}
        draft={{ ...emptyDraft('A plan', { mode: 'off', email: null, writeEntries: true }), steps: [newStep('Veg')] }}
        onClose={() => {}}
      />,
    );

  it('offers no diary to write in and no grow the step puts into its phase', () => {
    state.diary = false;
    open();

    expect(screen.getByRole('button', { name: 'Edit Veg', expanded: true })).toBeInTheDocument();
    expect(screen.queryByText('Write it in the diary')).not.toBeInTheDocument();
    expect(screen.queryByText(/puts the grow here/)).not.toBeInTheDocument();
  });

  it('offers both where the diary is kept', () => {
    open();

    expect(screen.getByText('Write it in the diary')).toBeInTheDocument();
    expect(screen.getByText(/puts the grow here into this phase/)).toBeInTheDocument();
  });
});
