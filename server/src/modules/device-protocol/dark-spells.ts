import type { DeviceConfiguration, DryingReturn, PhaseTargets } from '@fg2/shared-types/v1';
import { GERMINATION_HUMIDITY } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { finiteOrNull, nestedAt, TARGET_RANGES, valueAt } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { SCHEDULED_MODES } from '@fg2/shared-types/v1-schemas/day-night.js';
import { withFigures } from './configuration-fields';

/**
 * The two dark spells, drying and germination: what each puts aside as it begins and what comes back as it ends.
 *
 * Drying is a climate of its own - 18 °C, 58 %, no light, no CO2 - written over the targets the device held, and
 * germination holds one temperature and one humidity round the clock, written over the night's. What a spell writes over
 * is kept on the device row (`beforeDrying`, `beforeGermination`) and written back when it ends, except for the figures
 * the write that ends it brings itself. `spellTurn` decides both for every write, the cloud's and the device's own menu's,
 * however the two follow on each other: a tent dried, germinated in and lit again is lit at what it held before the
 * drying.
 */

/** The figures a drying climate sets, by their paths in the document. */
export const DRYING_FIGURES = ['day.temperature', 'day.humidity', 'night.temperature', 'night.humidity', 'co2.target', 'lights.limit'] as const;

/** What the firmware lights at out of the box: what a spell nobody kept anything from comes back to, rather than staying dark. */
const FACTORY_LIGHT_LIMIT = 100;

const numberAt = (configuration: DeviceConfiguration | null, path: string): number | null => finiteOrNull(nestedAt(configuration, path));

/** The figures of a document a spell is about to write over, as they are kept: by path, the ones it states. */
export const keptForDrying = (configuration: DeviceConfiguration | null): Record<string, number> =>
  Object.fromEntries(DRYING_FIGURES.flatMap(path => (numberAt(configuration, path) === null ? [] : [[path, numberAt(configuration, path)!]])));

/**
 * Whether a device is in a drying spell: it dries, or it was switched off at its own menu while it did, and what the
 * spell wrote over (`beforeDrying`) still waits for it to regulate again. Given back with the "off", a device set to
 * drying again from its menu - which changes the mode alone - would dry at the climate from before. The app's own
 * "off" ends the spell at once.
 */
export const inDrying = (configuration: DeviceConfiguration | null, beforeDrying: Record<string, number> | null | undefined): boolean =>
  configuration?.workmode === 'dry' || (configuration?.workmode === 'off' && Object.keys(beforeDrying ?? {}).length > 0);

/**
 * What germination may write over: the night's temperature, which it holds
 * round the clock, and the night's humidity, which a humidifier that holds goes
 * by and which may be set for the seeds. The ones the document states.
 */
export const GERMINATION_FIGURES = ['night.temperature', 'night.humidity'] as const;

export const keptForGermination = (configuration: DeviceConfiguration | null): Record<string, number> =>
  Object.fromEntries(GERMINATION_FIGURES.flatMap(path => (numberAt(configuration, path) === null ? [] : [[path, numberAt(configuration, path)!]])));

/**
 * What to bring back where nothing was kept - a spell begun before anything
 * was: the targets the record holds from before it, and a lamp the spell left
 * dark lit again at the firmware's own limit.
 */
export const recordedReturn = (recorded: PhaseTargets | null, current: DeviceConfiguration | null): Record<string, number> => ({
  ...Object.fromEntries(
    (
      [
        ['day.temperature', recorded?.day.temperature],
        ['day.humidity', recorded?.day.humidity],
        ['night.temperature', recorded?.night.temperature],
        ['night.humidity', recorded?.night.humidity],
        ['co2.target', recorded?.co2],
      ] as const
    ).flatMap(([path, value]) => (typeof value === 'number' ? [[path, value]] : [])),
  ),
  ...(numberAt(current, 'lights.limit') === 0 ? { 'lights.limit': FACTORY_LIGHT_LIMIT } : {}),
});

/** The kept figures as the screens read them. */
export const dryingReturnOf = (kept: Record<string, number>): DryingReturn => ({
  dayTemperature: kept['day.temperature'] ?? null,
  dayHumidity: kept['day.humidity'] ?? null,
  nightTemperature: kept['night.temperature'] ?? null,
  nightHumidity: kept['night.humidity'] ?? null,
  co2: kept['co2.target'] ?? null,
  lightLimit: kept['lights.limit'] ?? null,
});

/** What of a dark spell the device row keeps. */
export interface SpellMemory {
  beforeDrying: Record<string, number> | null;
  beforeGermination: Record<string, number> | null;
}

/** The firmware keeps its figures in single precision and sends 22.1 back as 22.10000038. */
const sameFigure = (one: unknown, other: unknown): boolean =>
  typeof one === 'number' && typeof other === 'number' ? Math.abs(one - other) < 0.01 : one === other;

/** What a write may move that a climate preset sets: the targets, the light's limit, its hours and its ramps. */
const CLIMATE_PATHS = [...Object.keys(TARGET_RANGES), 'daynight.day', 'daynight.night', 'lights.sunrise', 'lights.sunset'];

export const climateMoved = (before: DeviceConfiguration | null, after: DeviceConfiguration): boolean =>
  CLIMATE_PATHS.some(path => !sameFigure(valueAt(before, path), valueAt(after, path)));

/** Whether a write moves a figure itself, which then stands over what a spell put aside. */
export const movedBy = (before: DeviceConfiguration | null, asked: DeviceConfiguration, path: string): boolean =>
  !sameFigure(nestedAt(before, path), nestedAt(asked, path));

/**
 * What a write does about the dark spell a device is in, begins or ends: the document with what comes back, the
 * document as it stood before the spells (`origin`), and what stays put aside.
 *
 * `kept` is what the drying spell this write ends put aside, nothing where it ends none. `brings` says which figures the
 * write brings itself: they stand. `base` is the mode the device goes back to after the spell.
 */
export const spellTurn = ({
  before,
  asked,
  memory,
  workmode,
  base,
  dries,
  kept,
  brings,
  seedsHumidity,
}: {
  before: DeviceConfiguration | null;
  asked: DeviceConfiguration;
  memory: SpellMemory;
  workmode: unknown;
  base: string | null | undefined;
  /** Whether the device is in a drying spell after the write, one paused by an "off" at its menu included. */
  dries: boolean;
  kept: Record<string, number>;
  brings: (path: string) => boolean;
  /** Whether a germination begun gets its own humidity where the write names none. At the menu it keeps what stands there. */
  seedsHumidity: boolean;
}): SpellMemory & { configuration: DeviceConfiguration; origin: DeviceConfiguration | null } => {
  const dried = inDrying(before, memory.beforeDrying);
  const given = (figures: Record<string, number>) => Object.entries(figures).filter(([path]) => !brings(path));
  const lit = withFigures(asked, given(kept));

  const night = memory.beforeGermination;
  const begins = workmode === 'breed' && before?.workmode !== 'breed' && night === null;
  // Ended while switched off, it is over with that write too: the device comes back on in a mode with a day and a night.
  const next = workmode === 'off' ? base : workmode;
  const back = night !== null && !dries && typeof next === 'string' && SCHEDULED_MODES.includes(next);
  const origin = before && withFigures(before, [...Object.entries(kept), ...(back ? Object.entries(night) : [])]);
  // A drying spell begun out of germination for good - the drying chip, a drying stage - ends it too, and puts aside the
  // night from before germination, not germination's 75 %. One begun while germinating that goes back to germination (its
  // base stays `breed`) keeps the memory for then.
  const over = night !== null && dries && !dried && base !== 'breed';

  return {
    configuration: back
      ? withFigures(lit, given(night))
      : begins && seedsHumidity && !brings(GERMINATION_HUMIDITY_PATH)
        ? withFigures(lit, [[GERMINATION_HUMIDITY_PATH, GERMINATION_HUMIDITY]])
        : lit,
    origin,
    beforeDrying: !dries ? null : dried ? memory.beforeDrying : keptForDrying(over && before ? withFigures(before, Object.entries(night)) : before),
    beforeGermination: begins ? keptForGermination(origin) : back || over ? null : night,
  };
};

/** Where germination's own humidity is written: the night's, the one half the dark mode holds. */
const GERMINATION_HUMIDITY_PATH = 'night.humidity';

/** The work modes germination is left for: those that hold a day and a night again, and drying. */
const LEFT_FOR = [...SCHEDULED_MODES, 'dry'];

/** Whether a write takes a device out of germination: from `breed` to a mode that regulates otherwise. Switched off it still germinates. */
export const leavesGermination = (before: unknown, after: unknown): boolean =>
  before === 'breed' && typeof after === 'string' && LEFT_FOR.includes(after);
