import type { DateTime } from 'luxon';
import type {
  Device,
  DeviceConfiguration,
  GerminationChoices,
  GrowthStage,
  Plan,
  PlanNotify,
  PlanReplace,
  PlanStep,
  StepDuration,
} from '@fg2/shared-types/v1';
import { climatePreset, GERMINATION_HUMIDITY, GERMINATION_TEMPERATURE, type ClimatePreset } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { figureAt, sectionOf, TARGET_RANGES, type TargetPath } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { lightWindowOf, roundTheClock } from '@fg2/shared-types/v1-schemas/day-night.js';
import { hasCo2Sensor } from '@/ui/climate-hardware';
import { keptPreset } from '@/ui/presets';
import { elapsedMs, isGoing } from './plan-clock';

/**
 * The recipe while it is being written, and what saving it would do to the tent
 * that is being run by it.
 *
 * A step's id is the whole reason an edit can be promised anything: the server
 * finds the step the device is standing on again by that id, so a step inserted
 * above it moves the plan down the list with it, and a step that the edit
 * removed leaves nothing to continue. A step that is new to the plan therefore
 * carries no id at all and is given one when it is saved - which is why the
 * draft keeps a key of its own to draw the list by.
 *
 * What is worked out here is the same lookup `positionIn` does on the server.
 * It is worked out before the save rather than reported after it, because "the
 * step it is on starts again from zero" is not something to find out from a
 * clock that has gone back to nothing.
 */

export interface StepDraft {
  /** What the list is drawn by while it is being edited; a step that is new to the plan has no id to use. */
  key: string;
  /** Absent for a step the plan has never had. The server fills it in, and the step keeps it from then on. */
  id?: string;
  name: string;
  stage: GrowthStage | null;
  preset: string | null;
  duration: StepDuration;
  settings: DeviceConfiguration;
  /** How long the light is on while the step runs; null leaves the photoperiod as it is. */
  lightHours: number | null;
  waitForConfirmation: boolean;
  confirmationMessage: string | null;
  /** What a germination step does about the humidity; null on every other step, and where it leaves the device's own. */
  germinationChoices: GerminationChoices | null;
}

export interface PlanDraft {
  name: string;
  templateId: string | null;
  loop: boolean;
  notify: PlanNotify;
  steps: StepDraft[];
}

let drawn = 0;

/** A step as the editor holds it, with a key of its own to draw the list by. */
export const keyedStep = (step: Omit<StepDraft, 'key'>): StepDraft => ({ ...step, key: `draft-${++drawn}` });

const stepDraftOf = (step: Omit<PlanStep, 'id'> & { id?: string }): StepDraft =>
  keyedStep({ ...step, lightHours: step.lightHours ?? null, germinationChoices: step.germinationChoices ?? null });

export const draftOf = (plan: Plan): PlanDraft => ({
  name: plan.name,
  templateId: plan.templateId,
  loop: plan.loop,
  notify: { ...plan.notify },
  steps: plan.steps.map(stepDraftOf),
});

/**
 * The steps of a template, as steps this plan has never had. The ids are left
 * behind on purpose: they belong to the template, and a plan that shared them
 * would look to a later edit like a plan that had always carried these steps.
 */
export const draftFromTemplate = (steps: PlanStep[], name: string, templateId: string | null, notify: PlanNotify): PlanDraft => ({
  name,
  templateId,
  loop: false,
  notify,
  steps: steps.map(({ id: _id, ...step }) => stepDraftOf(step)),
});

export const emptyDraft = (name: string, notify: PlanNotify): PlanDraft => ({ name, templateId: null, loop: false, notify, steps: [] });

export const newStep = (name: string): StepDraft =>
  keyedStep({
    name,
    stage: null,
    preset: null,
    duration: { value: 1, unit: 'weeks' },
    settings: {},
    lightHours: null,
    waitForConfirmation: false,
    confirmationMessage: null,
    germinationChoices: null,
  });

/** The draft as the route takes it. A step that is new goes without an id, which is what asks for one. */
export const replaceBody = (draft: PlanDraft): PlanReplace => ({
  templateId: draft.templateId,
  name: draft.name,
  loop: draft.loop,
  notify: draft.notify,
  steps: draft.steps.map(({ key: _key, ...step }) => step),
});

/** The light hours a step may name: the targets page's own range. */
export const LIGHT_HOURS = { min: 0, max: 24 } as const;

/** Whether a step names light hours the server takes, or none at all. */
export const lightHoursFit = (step: Pick<StepDraft, 'lightHours'>): boolean =>
  step.lightHours === null || (step.lightHours >= LIGHT_HOURS.min && step.lightHours <= LIGHT_HOURS.max);

/** Whether a length was read as one the route takes: a number, and at least `min` - nought is a step of no length. */
export const durationFits = (duration: StepDuration, min: 0 | 1): boolean => Number.isFinite(duration.value) && duration.value >= min;

/** A figure a step carries outside the range Steuerung holds it to, with that range. */
export interface FigureRefused {
  figure: Figure;
  min: number;
  max: number;
}

/** The range a step's figure is held to: the one a target set by hand is held to everywhere, which the server refuses beyond. */
export const rangeOf = (figure: Figure): { min: number; max: number } => TARGET_RANGES[`${figure.section}.${figure.field}` as TargetPath];

/**
 * The figures of a step that lie outside their range: refused in words, never pulled back into it. A figure the
 * step already carried as it was saved (`stored`, its settings then) is not held to the range again, as the server
 * does not: a recipe migrated from the old app keeps what it was written with until somebody changes it.
 */
export const figuresRefused = (step: StepDraft, device: Device, stored: DeviceConfiguration | null = null): FigureRefused[] =>
  figuresFor(device, step.stage).flatMap(figure => {
    const value = figureOf(step.settings, figure);
    const { min, max } = rangeOf(figure);
    const kept = stored !== null && value === figureOf(stored, figure);
    return value !== null && !kept && (value < min || value > max) ? [{ figure, min, max }] : [];
  });

/** The settings a step of the plan carried as it was saved, found by its id; null for a step new to the plan. */
export const storedSettings = (plan: Plan | null, step: StepDraft): DeviceConfiguration | null =>
  (step.id === undefined ? undefined : plan?.steps.find(one => one.id === step.id)?.settings) ?? null;

/** A step one place up or down. Out of the list at either end is no move at all rather than a wrap-around. */
export const moveStep = (steps: StepDraft[], index: number, by: -1 | 1): StepDraft[] => {
  const to = index + by;
  if (to < 0 || to >= steps.length) return steps;

  const moved = [...steps];
  [moved[index], moved[to]] = [moved[to], moved[index]];

  return moved;
};

/* ------------------------------------------------------------ the settings */

/**
 * The climate a step writes, as the device's own configuration document states
 * it. The paths are the firmware's and are the ones the server reads a setpoint
 * and a phase's target band from; the figures behind them are not copied to this
 * side, because the one table of what a stage is worth lives on the server.
 */
export interface Figure {
  key: string;
  section: string;
  field: string;
}

/** The night's humidity, which is also what a germination step holds. */
export const NIGHT_HUMIDITY: Figure = { key: 'nightHumidity', section: 'night', field: 'humidity' };

export const CLIMATE_FIGURES: Figure[] = [
  { key: 'dayTemperature', section: 'day', field: 'temperature' },
  { key: 'dayHumidity', section: 'day', field: 'humidity' },
  { key: 'nightTemperature', section: 'night', field: 'temperature' },
  NIGHT_HUMIDITY,
  { key: 'co2', section: 'co2', field: 'target' },
  { key: 'light', section: 'lights', field: 'limit' },
];

const CLIMATE_SECTIONS = [...new Set(CLIMATE_FIGURES.map(figure => figure.section))];

/**
 * The figures a step may write to this controller.
 *
 * A controller that reports no CO2 sensor is one the firmware holds at a target
 * of zero: it forces `co2.target` to nothing as it reads a document, whatever
 * the document says. A step offering the figure would therefore be offering to
 * store a number nobody runs, on the same tab whose manual targets page draws
 * that row dead and says what it needs.
 */
export const figuresFor = (device: Device, stage: GrowthStage | null = null): Figure[] =>
  (heldInTheDark(stage) ?? CLIMATE_FIGURES).filter(figure => hasCo2Sensor(device) || figure.section !== 'co2');

/**
 * What a drying step holds: the night's temperature and humidity, round the
 * clock in the dark. A step into drying switches the device into its drying
 * mode, which knows no day - no light, no CO2 - so the day's figures, the light
 * limit and the light hours would be written for nothing.
 */
const DRYING_FIGURES: Figure[] = CLIMATE_FIGURES.filter(figure => figure.section === 'night');

/**
 * What a germination step holds: the night's temperature, round the clock in
 * the dark, and the night's humidity, which a humidifier socket holds there. A
 * step into germination switches the device into its germination mode, which
 * holds no day, no light and no CO2.
 */
const GERMINATION_FIGURES: Figure[] = CLIMATE_FIGURES.filter(figure => figure.key === 'nightTemperature' || figure.key === 'nightHumidity');

/** What a preset calls each of a step's figures. */
const PRESET_FIGURES: Readonly<Record<string, keyof ClimatePreset>> = { light: 'lightLimit' };

/** The figures of a step a preset sets on this device: a fan drives no lamp and doses no CO2, whatever the preset says of them. */
const setByPreset = (device: Device, stage: GrowthStage, preset: ClimatePreset): { figure: Figure; value: number }[] =>
  figuresFor(device, stage).flatMap(figure => {
    const value = preset[PRESET_FIGURES[figure.key] ?? (figure.key as keyof ClimatePreset)];
    return typeof value !== 'number' || (device.type === 'fan' && (figure.section === 'co2' || figure.section === 'lights'))
      ? []
      : [{ figure, value }];
  });

const presetHours = (device: Device, stage: GrowthStage, preset: ClimatePreset): number | null =>
  isDarkStage(stage) || device.type === 'fan' ? null : (preset.lightHours ?? null);

/**
 * A step put on one of its stage's climates (Chris, 2026-12-22): the preset names the phase more closely and fills in
 * the step's figures and its light hours, which stay the grower's to change. A figure the preset leaves out stays as
 * the step has it.
 */
export const withPreset = (step: StepDraft, device: Device, stage: GrowthStage, preset: string | null): Partial<StepDraft> => {
  const climate = climatePreset(stage, preset);
  if (!climate) return { preset };
  return {
    preset,
    settings: setByPreset(device, stage, climate).reduce((settings, { figure, value }) => withFigure(settings, figure, value), step.settings),
    lightHours: presetHours(device, stage, climate) ?? step.lightHours,
  };
};

/** Whether a step holds the figures and the light hours of a climate of its stage as the preset sets them. */
export const holdsPreset = (step: StepDraft, device: Device, stage: GrowthStage, preset: string | null): boolean => {
  const climate = climatePreset(stage, preset);
  if (!climate) return false;
  const hours = presetHours(device, stage, climate);
  return (
    setByPreset(device, stage, climate).every(({ figure, value }) => figureOf(step.settings, figure) === value) &&
    (hours === null || stepLightHours(step) === hours)
  );
};

/** Whether a step sets no figure and no light hours, so that there is nothing on it to compare with a climate or to take back. */
export const statesNoFigures = (step: StepDraft): boolean =>
  CLIMATE_FIGURES.every(figure => figureOf(step.settings, figure) === null) && stepLightHours(step) === null;

/** A step without the figures and the light hours a climate fills in; what else it carries stays. */
const emptied = (step: StepDraft): Pick<StepDraft, 'settings' | 'lightHours'> => ({
  settings: CLIMATE_FIGURES.reduce((settings, figure) => withFigure(settings, figure, null), withoutStepLightsOn(step).settings ?? step.settings),
  lightHours: null,
});

/** A step that leaves the climate as it is and sets the phase alone. */
export const leftAlone = (step: StepDraft): Partial<StepDraft> => ({ preset: null, ...emptied(step) });

/**
 * A step put into another phase. A climate it was filled in with belongs to the phase it had, so it gives way to the new
 * phase's: left standing, a step moved on to flower went on lighting for eighteen hours without a word. One figure the
 * grower changed makes them all the grower's, and they stay; the line under the chips then says that they differ.
 *
 * What germination fills in by itself was chosen by nobody and goes with it; a phase without a climate has nothing to
 * put in the old one's place. A step taken out of every phase keeps its figures, which then belong to none.
 */
export const movedToStage = (step: StepDraft, device: Device, stage: GrowthStage | null): Partial<StepDraft> => {
  const preset = stage ? keptPreset(stage, step.preset) : null;
  const filledIn = stage !== null && step.stage !== null && stage !== step.stage && holdsPreset(step, device, step.stage, step.preset);
  if (!filledIn) return { stage, preset, ...heldByStage(step, stage) };

  const empty = { ...step, ...emptied(step), preset };
  const next = step.stage === 'germination' || !climatePreset(stage, preset) ? empty : { ...empty, ...withPreset(empty, device, stage, preset) };
  return { stage, preset, ...heldByStage(next, stage) };
};

/** What a germination step is given where it names nothing: the germination climate's own two figures. */
const GERMINATION_DEFAULTS: Readonly<Record<string, number>> = {
  nightTemperature: GERMINATION_TEMPERATURE,
  nightHumidity: GERMINATION_HUMIDITY,
};

/** The figures a stage held in the dark keeps, or null for a stage with a day and a night. */
const heldInTheDark = (stage: GrowthStage | null): Figure[] | null =>
  stage === 'drying' ? DRYING_FIGURES : stage === 'germination' ? GERMINATION_FIGURES : null;

/** Whether a step's stage keeps the device dark round the clock: drying and germination, which have no light hours to set. */
export const isDarkStage = (stage: GrowthStage | null): boolean => heldInTheDark(stage) !== null;

/** A step's settings with the figures its stage does not hold taken out, so that it writes what it shows. */
export const heldByStage = (step: StepDraft, stage: GrowthStage | null): Pick<StepDraft, 'settings' | 'lightHours'> => {
  const held = heldInTheDark(stage);
  if (!held) return { settings: step.settings, lightHours: step.lightHours };

  const settings = CLIMATE_FIGURES.filter(figure => !held.includes(figure)).reduce((kept, figure) => withFigure(kept, figure, null), step.settings);
  if (stage !== 'germination') return { settings, lightHours: null };
  // Germination holds its temperature and its humidity or the night's, whatever that is: it is given what seeds
  // sprout at. A step turned into germination loses the humidity it named besides: in the light that was where a
  // dehumidifier starts drying a leafy plant's air, and a humidifier holding it in the dark would leave seeds dry.
  const turned = step.stage !== 'germination';
  const given = GERMINATION_FIGURES.reduce(
    (kept, figure) =>
      figureOf(kept, figure) === null || (turned && figure.key === 'nightHumidity')
        ? withFigure(kept, figure, GERMINATION_DEFAULTS[figure.key])
        : kept,
    settings,
  );
  return { settings: given, lightHours: null };
};

/**
 * A draft with every figure this controller cannot run taken out of its steps,
 * which is what opening the editor for one hands to the fields.
 *
 * Hiding the row would leave a plan carrying a CO2 target that goes on being
 * published and stored while nothing on the screen says so; taking it out means
 * the step writes what the step shows. The section goes with the last figure in
 * it, so a step that asked for nothing else says it writes nothing.
 */
export const asWritableBy = (draft: PlanDraft, device: Device): PlanDraft => {
  const dropped = CLIMATE_FIGURES.filter(figure => !figuresFor(device).includes(figure));
  if (dropped.length === 0 && !draft.steps.some(step => isDarkStage(step.stage))) return draft;

  // A drying or germination step holds its own figures and nothing else, so it is opened as it is shown.
  return {
    ...draft,
    steps: draft.steps.map(step => {
      const held = { ...step, ...heldByStage(step, step.stage) };
      return { ...held, settings: dropped.reduce((settings, figure) => withFigure(settings, figure, null), held.settings) };
    }),
  };
};

/** One figure of a step, nested or flat, as the server reads a setpoint out of the same document. */
export const figureOf = (settings: DeviceConfiguration, figure: Figure): number | null => figureAt(settings, `${figure.section}.${figure.field}`);

/**
 * A figure put into, or taken out of, the settings a step carries.
 *
 * The server merges a step into each section the controller is running, so a
 * step carries the figures it writes and nothing else: the rest of the section -
 * the other figures, the heating behaviour, the dehumidifier's timing - stays
 * what the controller has. A figure left empty is therefore one the controller
 * keeps, and clearing the last figure of a section removes the section, which
 * is the step saying it writes nothing there at all.
 */
export const withFigure = (settings: DeviceConfiguration, figure: Figure, value: number | null): DeviceConfiguration => {
  const flat = `${figure.section}.${figure.field}`;
  const section = { ...sectionOf(settings, figure.section) };
  const next: DeviceConfiguration = { ...settings };
  delete next[flat];

  if (value === null) {
    delete section[figure.field];
    const others = CLIMATE_FIGURES.filter(one => one.section === figure.section && one.key !== figure.key);
    const stillWritten = others.some(one => figureOf({ [figure.section]: section }, one) !== null);

    if (!stillWritten) delete next[figure.section];
    else next[figure.section] = section;

    return next;
  }

  next[figure.section] = { ...section, [figure.field]: value };
  return next;
};

/* -------------------------------------------------------------- the light */

const LIGHTS_ON: Figure = { key: 'lightsOn', section: 'daynight', field: 'day' };
const LIGHTS_OFF: Figure = { key: 'lightsOff', section: 'daynight', field: 'night' };

/**
 * The hour the light comes on that a step brings with it, in seconds past
 * midnight UTC, or null where it keeps the device's. A recipe migrated from
 * the old app carries two fixed times of day in its settings, and the engine
 * sends them every hour: the step then decides when the light comes on, not
 * the targets page.
 */
export const stepLightsOn = (settings: DeviceConfiguration): number | null => figureOf(settings, LIGHTS_ON);

/** How long the light is on while a step runs: its light hours, or the hours its own two times make; null where it leaves them. */
export const stepLightHours = (step: Pick<StepDraft, 'settings' | 'lightHours'>): number | null => {
  if (step.lightHours !== null && step.lightHours !== undefined) return step.lightHours;
  const on = figureOf(step.settings, LIGHTS_ON);
  const off = figureOf(step.settings, LIGHTS_OFF);
  return on !== null && off !== null ? lightWindowOf(on, off).lightHours : null;
};

/**
 * A step's own light-on time moved, keeping the hours it lights for: the
 * server puts a step's light hours after its own time where it has one, and a
 * step that names no hours sends its two times as they are, so the second one
 * moves with the first.
 */
export const withStepLightsOn = (step: StepDraft, seconds: number): Partial<StepDraft> => {
  const daynight = { ...((step.settings.daynight as Record<string, unknown> | undefined) ?? {}) };
  const off = figureOf(step.settings, LIGHTS_OFF);
  const on = figureOf(step.settings, LIGHTS_ON);
  daynight.day = seconds;
  if (step.lightHours === null && off !== null && on !== null) daynight.night = roundTheClock(off + seconds - on);
  const settings: DeviceConfiguration = { ...step.settings, daynight };
  delete settings['daynight.day'];
  delete settings['daynight.night'];
  return { settings };
};

/**
 * A step without times of its own: the light then comes on at the device's
 * hour, as a step written in this app does, for as long as the step's times
 * made it - so taking the time away changes when the light comes on and
 * nothing else.
 */
export const withoutStepLightsOn = (step: StepDraft): Partial<StepDraft> => {
  const hours = stepLightHours(step);
  const settings: DeviceConfiguration = { ...step.settings };
  const daynight = { ...((settings.daynight as Record<string, unknown> | undefined) ?? {}) };
  delete daynight.day;
  delete daynight.night;
  delete settings['daynight.day'];
  delete settings['daynight.night'];
  if (Object.keys(daynight).length > 0) settings.daynight = daynight;
  else delete settings.daynight;
  return { settings, lightHours: hours === null ? step.lightHours : Math.round(hours * 10) / 10 };
};

/** Whether a section carries nothing but the light's two times, which the light hours field shows rather than names. */
const onlyTimes = (section: unknown): boolean =>
  typeof section === 'object' && section !== null && Object.keys(section).every(key => key === 'day' || key === 'night');

/** What a step writes besides the climate - a migrated recipe carries whole documents - said rather than silently kept. */
export const otherSections = (settings: DeviceConfiguration): string[] =>
  Object.keys(settings).filter(key => !CLIMATE_SECTIONS.includes(key) && !(key === 'daynight' && onlyTimes(settings[key])));

export const writesNothing = (settings: DeviceConfiguration): boolean => Object.keys(settings).length === 0;

/* --------------------------------------------------- what a save would move */

export interface PlanEditEffect {
  /** The plan is neither running nor paused, so an edit moves nothing: starting it begins at the first step. */
  atRest: boolean;
  /** The step the device is on survives, with the time it has already served, at this place in the list. */
  keeps: { name: string; from: number; to: number; servedMs: number; relength: boolean } | null;
  /** The step the device is on is gone from the list, so the step standing at its place starts from zero. */
  restarts: { gone: string; starts: string; at: number } | null;
  /** Nothing is left to run, so the plan stops and stands at rest. */
  empties: boolean;
  /** The step is sent to the controller again on the next pass rather than within the hour. */
  resends: boolean;
}

/**
 * What saving this draft would do to the tent being run by the plan. The step
 * the device is standing on is looked up by its id, which is the same lookup the
 * server does when it stores the new steps.
 */
export const editEffect = (plan: Plan, steps: StepDraft[], now: DateTime): PlanEditEffect => {
  const nothing: PlanEditEffect = { atRest: false, keeps: null, restarts: null, empties: false, resends: false };
  if (!isGoing(plan.state)) return { ...nothing, atRest: true };
  if (steps.length === 0) return { ...nothing, empties: true };

  const from = plan.state.activeStepIndex;
  const standing = plan.steps[from] ?? null;
  const kept = standing === null ? -1 : steps.findIndex(step => step.id === standing.id);

  if (kept >= 0) {
    const relength =
      standing !== null && (standing.duration.value !== steps[kept].duration.value || standing.duration.unit !== steps[kept].duration.unit);
    return {
      ...nothing,
      keeps: { name: steps[kept].name, from: from + 1, to: kept + 1, servedMs: elapsedMs(plan.state, now), relength },
      resends: plan.state.status === 'running',
    };
  }

  const at = Math.min(Math.max(from, 0), steps.length - 1);
  return {
    ...nothing,
    restarts: { gone: standing?.name ?? '', starts: steps[at].name, at: at + 1 },
    resends: plan.state.status === 'running',
  };
};
