import type { AppliedClimate, DeviceConfiguration, DeviceControl, GrowthStage, OperatingMode } from '@fg2/shared-types/v1';
import { workModesOf } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { germinationChoicesOf, type GerminationChoiceValues } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { SCHEDULED_MODES } from '@fg2/shared-types/v1-schemas/day-night.js';
import { dryingReturnOf, inDrying } from './dark-spells';

/**
 * The work mode: the one key of a fridge's or a controller's document that says
 * what the hardware does as a whole, and the one the server decides rather than
 * passes on.
 *
 * The firmware knows `off`, `small`, `full`, `temp`, `breed` and `dry`, and
 * treats any other word as off. A person decides three things about it
 * separately - whether the device regulates at all, which operating mode it
 * runs, and (a fridge's standard mode only) whether the back-wall fan rests with
 * the compressor - and a drying phase decides a fourth. One key cannot remember
 * the rest while it says `off` or `dry`, and the firmware drops a key it does
 * not know the next time it uploads its document, so what the device goes back
 * to is kept on the device row as `baseWorkmode`.
 *
 * Only a document that already carries a work mode is touched: a light, a plug
 * and a fan have none, and a document that never stated one is not given one
 * the device did not ask for.
 */

type BaseWorkmode = 'small' | 'full' | 'temp' | 'breed';

const BASE_MODES: readonly string[] = ['small', 'full', 'temp', 'breed'];
const RUNNING_MODES: readonly string[] = [...BASE_MODES, 'dry'];

/**
 * What germination is to do about the humidity, where a write says so
 * (`GerminationChoices`): a choice left out stands as the device keeps it.
 */
export type ChoicesSaid = Partial<GerminationChoiceValues>;

/** The settings a person changed one at a time, of which these are about the work mode and germination. */
export interface FieldsIntent {
  kind: 'fields';
  control?: boolean;
  drying?: boolean;
  mode?: OperatingMode;
  energySaving?: boolean;
  choices?: ChoicesSaid;
  /** Asked for at the device's own menu: what was there before comes back, and no climate nobody chose there is written. */
  atMenu?: true;
}

/** What a write is, which is what decides the work mode it leaves the device in. */
export type WriteIntent =
  /**
   * The targets saved by hand: a device that was switched off is switched on
   * again. `drying` says whether they are a drying room's - true dries, false
   * ends a drying spell - and left out a drying device stays drying.
   * `germination` is the same for germination in the dark, which false ends
   * for the standard mode. `bands` is the climate the place's thresholds go
   * back to, null for none, where a save that moved them is taken back.
   */
  | {
      kind: 'targets';
      drying?: boolean;
      germination?: boolean;
      choices?: ChoicesSaid;
      applied?: AppliedClimate | null;
      bands?: AppliedClimate | null;
    }
  /**
   * A climate preset, a phase, or a plan step, with the stage it is for. Drying
   * dries and germination germinates in the dark; any other stage - or a plan
   * step that names none - switches the device on, ends a drying spell and
   * brings it out of germination into its standard mode, and otherwise leaves
   * it on its own mode. `requested` is what a plan step carries itself.
   * `stated` names the night's figures the write brings of its own, which
   * coming out of germination otherwise puts back (see
   * `DeviceConfigurationService.store`). `applied` - here and on the targets -
   * is the preset the write puts the device on, kept to name it by; null is a
   * write that names none and clears the name.
   */
  | {
      kind: 'climate';
      stage: GrowthStage | null;
      requested?: unknown;
      stated?: readonly string[];
      choices?: ChoicesSaid;
      applied?: AppliedClimate | null;
    }
  | FieldsIntent
  /** The times of day moved onto the owner's clock, which decides nothing else. */
  | { kind: 'clock' };

/** The hardware whose firmware reads a work mode: the types offered one (`WORK_MODES_BY_TYPE`). */
export const hasWorkModes = (type: string): boolean => workModesOf(type).length > 0;

const isBase = (value: unknown): value is BaseWorkmode => typeof value === 'string' && BASE_MODES.includes(value);

const isRunning = (value: unknown): boolean => typeof value === 'string' && RUNNING_MODES.includes(value);

/** What the device goes back to: what it runs where that is its own mode, else what it was last running, else the standard. */
const standingOf = (current: unknown, base: string | null | undefined): BaseWorkmode => (isBase(current) ? current : isBase(base) ? base : 'small');

const modeOf = (workmode: BaseWorkmode): OperatingMode => (workmode === 'temp' ? 'greenhouse' : workmode === 'breed' ? 'germination' : 'standard');

/**
 * The work mode an operating mode is run in. A controller has no back-wall fan
 * and its firmware reads `full` as `small`, so energy saving is a fridge's.
 */
const workmodeOf = (type: string, mode: OperatingMode, energySaving: boolean): BaseWorkmode =>
  mode === 'greenhouse' ? 'temp' : mode === 'germination' ? 'breed' : energySaving && type === 'fridge' ? 'full' : 'small';

/** How the device stands, in the words the screens read. Null for hardware with no work mode, or no document yet. */
export const controlOf = (
  type: string,
  configuration: DeviceConfiguration | null,
  base: string | null | undefined,
  /** What a drying spell put aside (`dark-spells.ts`), which is told while it lasts. */
  beforeDrying: Record<string, number> | null = null,
  /** The night's figures germination put aside, told while the device germinates. */
  beforeGermination: Record<string, number> | null = null,
  /** What the grower chose germination to do about the humidity; null is the default. */
  germinationChoices: ChoicesSaid | null = null,
): DeviceControl | null => {
  const current = configuration?.workmode;
  if (!hasWorkModes(type) || typeof current !== 'string') return null;

  const standing = standingOf(current, base);
  return {
    running: isRunning(current),
    drying: current === 'dry',
    mode: modeOf(standing),
    energySaving: type === 'fridge' && standing === 'full',
    ...(current === 'dry' && beforeDrying && Object.keys(beforeDrying).length > 0 ? { afterDrying: dryingReturnOf(beforeDrying) } : {}),
    ...(standing === 'breed' && beforeGermination && Object.keys(beforeGermination).length > 0
      ? { afterGermination: dryingReturnOf(beforeGermination) }
      : {}),
    germinationChoices: germinationChoicesOf(germinationChoices),
  };
};

/** The first climate with light, which a germination ends on where no climate had a name before it (Chris, 2026-11-16). */
export const SEEDLING: AppliedClimate = { stage: 'seedling', preset: null };

/** The stages that keep a place dark. */
export const SPELL_STAGES: readonly GrowthStage[] = ['germination', 'drying'];

/**
 * The climate a device stood on before its spell: the one the spell kept, or - for a spell begun at the device's own
 * menu, which kept nothing - the name it still carries, unless that is the spell's own; null where none had a name.
 */
export const climateBefore = (device: {
  appliedClimate?: AppliedClimate | null;
  climateBeforeSpell?: AppliedClimate | null;
}): AppliedClimate | null => {
  if (device.climateBeforeSpell !== undefined) return device.climateBeforeSpell;
  const named = device.appliedClimate ?? null;
  return named && !SPELL_STAGES.includes(named.stage) ? named : null;
};

/**
 * What ending the spell that runs by its own button puts the device on (`DeviceControl.endsOn`): the climate it came
 * from, "Sämling · mit Licht" for a germination begun where none had a name, and none - the figures from before, no
 * stage's thresholds - for such a drying spell, and for such a germination while the device is switched off; nothing
 * told outside a spell.
 */
export const spellEndsOn = (
  control: DeviceControl | null,
  device: { appliedClimate?: AppliedClimate | null; climateBeforeSpell?: AppliedClimate | null },
): { endsOn?: AppliedClimate | null } =>
  control?.mode === 'germination'
    ? { endsOn: control.running && device.climateBeforeSpell === null ? SEEDLING : climateBefore(device) }
    : control?.drying
      ? { endsOn: climateBefore(device) }
      : {};

/**
 * Whether a climate device keeps its place dark: germinating or drying, or switched off from either with the way back
 * still open - the buds hang there all the same.
 */
export const darkIn = (
  type: string,
  configuration: DeviceConfiguration | null,
  base: string | null | undefined,
  beforeDrying: Record<string, number> | null | undefined = null,
): boolean => {
  const control = controlOf(type, configuration, base);
  return control !== null && (control.mode === 'germination' || inDrying(configuration, beforeDrying));
};

/** The standard mode a device comes back to from another: the one it last ran, energy saving included, which is a fridge's alone. */
const standardFor = (type: string, standard: string | null | undefined): BaseWorkmode =>
  standard === 'full' && type === 'fridge' ? 'full' : 'small';

/**
 * The work mode a write leaves the device in, and the one it goes back to
 * afterwards. `current` is what the stored document says now; `wanted` is the
 * document the write would store, whose own work mode is what a client sent and
 * is not believed - a page drawn a minute ago sends the mode it was drawn with.
 *
 * Germination is the one mode a stage puts a device into besides drying, and
 * it is dark: no write that is not about germination leaves a device in it.
 * Any other stage, a plan step with none, and targets saved with
 * `germination: false` bring it back to the standard mode, whose energy saving
 * stands where it was left.
 */
export const decideWorkmode = (
  type: string,
  current: unknown,
  base: string | null | undefined,
  intent: WriteIntent,
  /** The standard mode last run, which a return to the standard comes back to (see `standardOf`). */
  standard: string | null | undefined = null,
): { workmode: string; base: BaseWorkmode } | null => {
  if (!hasWorkModes(type) || typeof current !== 'string') return null;

  const standing = standingOf(current, base);
  switch (intent.kind) {
    case 'clock':
      return { workmode: current, base: standing };
    case 'targets': {
      const next =
        intent.germination === true ? 'breed' : intent.germination === false && standing === 'breed' ? standardFor(type, standard) : standing;
      if (intent.drying !== undefined) return { workmode: intent.drying ? 'dry' : next, base: next };
      if (intent.germination === true) return { workmode: 'breed', base: next };
      return { workmode: isRunning(current) && current !== 'breed' ? current : next, base: next };
    }
    case 'climate': {
      // A plan written before the switch carried the old app's whole document,
      // `small` or `full` included, and would put the switch back every hour; a
      // step that turns the device off, dries or runs another mode still does.
      const asked = intent.requested;
      if (typeof asked === 'string' && asked !== 'small' && asked !== 'full') return { workmode: asked, base: isBase(asked) ? asked : standing };
      if (intent.stage === 'germination') return { workmode: 'breed', base: 'breed' };
      // Only germination is dark, so any other write of a climate - a step that
      // names no stage among them - brings the device out of it, as it ends a
      // drying spell or an off. A step without a stage is still a climate with
      // light: the old app's recipes ran their germination step on `breed` and
      // every step after it on the standard mode, which the steps no longer say
      // since the small and the full went out of them.
      const next = standing === 'breed' ? standardFor(type, standard) : standing;
      return { workmode: intent.stage === 'drying' ? 'dry' : next, base: next };
    }
    case 'fields': {
      const now = controlOf(type, { workmode: current }, base)!;
      // Back to the standard from another mode, the energy-saving switch stands where it was left.
      const saving = intent.energySaving ?? (now.mode === 'standard' ? now.energySaving : standard === 'full');
      const next = workmodeOf(type, intent.mode ?? now.mode, saving);
      // Starting to dry starts the device; ending it goes back to the mode it ran.
      const running = intent.control ?? (intent.drying === true || now.running);
      const drying = intent.drying ?? now.drying;
      return { workmode: !running ? 'off' : drying ? 'dry' : next, base: next };
    }
  }
};

/** What a document the device uploaded says it goes back to, where it says so: the mode it runs, unless that is off or drying. */
export const baseFromUpload = (type: string, configuration: DeviceConfiguration): BaseWorkmode | null =>
  hasWorkModes(type) && isBase(configuration.workmode) ? configuration.workmode : null;

/** The standard mode a base is, where it is one: what is kept to come back to when another mode ends. */
export const standardOf = (base: string | null | undefined): 'small' | 'full' | null => (base === 'small' || base === 'full' ? base : null);

/** In a spell: germinating or drying, or switched off from either with the way back still open. */
export const inSpell = (
  configuration: DeviceConfiguration | null,
  base: string | null | undefined,
  beforeDrying: Record<string, number> | null | undefined,
): boolean => configuration?.workmode === 'breed' || (configuration?.workmode === 'off' && base === 'breed') || inDrying(configuration, beforeDrying);

/**
 * What a document sent from a device's own menu asks for where it ends a spell there: a drying spell by any other mode
 * that regulates, a germination by one with a day and a night - straight away or after an "off" in between. Null where
 * it ends none.
 */
export const endedAtMenu = (
  type: string,
  stored: DeviceConfiguration | null,
  reported: DeviceConfiguration,
  device: { baseWorkmode?: string | null; beforeDrying?: Record<string, number> | null },
): FieldsIntent | null => {
  const { workmode } = reported;
  if (!hasWorkModes(type) || !isBase(workmode)) return null;

  const germinated = stored?.workmode === 'breed' || (stored?.workmode === 'off' && device.baseWorkmode === 'breed');
  if (!inDrying(stored, device.beforeDrying) && !(germinated && SCHEDULED_MODES.includes(workmode))) return null;

  return { kind: 'fields', control: true, drying: false, mode: modeOf(workmode), energySaving: workmode === 'full', atMenu: true };
};

/** Whether a write switched a device's regulation off or on. */
export const regulationSwitched = (before: DeviceConfiguration | null, after: DeviceConfiguration): boolean =>
  typeof before?.workmode === 'string' && typeof after.workmode === 'string' && (before.workmode === 'off') !== (after.workmode === 'off');
