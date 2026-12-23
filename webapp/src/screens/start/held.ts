import type { CardSetpoint, Device, DeviceLive, OverviewTargets, PendingSetting } from '@fg2/shared-types/v1';
import { figureAt, isSection } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { TARGET_BAND } from '@fg2/shared-types/v1-schemas/steering.js';
import type { DateTime } from 'luxon';
import type { Translate } from '@/i18n/i18n';
import { fieldValue } from '@/ui/advanced/field-values';
import { FIGURES, MODE_PATHS, type PendingItem } from '@/screens/control/climate/figures';
import { figureRows, pendingLight, pendingTargets } from '@/screens/control/climate/pending-items';
import {
  asController,
  fanSettings,
  plugSettings,
  pointHalves,
  pointSettings,
  switchingOf,
  timerSettings,
} from '@/screens/control/devices/said-settings';
import { pendingOf } from '@/screens/control/devices/setting-words';
import { choicesOf } from '@/screens/control/germination/germination-choices';
import { offNotTaken } from '@/screens/control/rows';
import { halvesOf, setpointsOf, shapeOf, storedShapeOf, type Half } from '@/screens/control/targets/day-night';
import { draftOf } from '@/screens/control/targets/targets-draft';
import { holdingNowOf } from './place';

/**
 * A device nobody hears runs on what it was last handed, and the place's own
 * page says what holds there: every figure on it is the held one, and what is
 * stored since is said as that, in Steuerung's words.
 */

type Pending = ReadonlyMap<string, PendingSetting>;

/** The device as it runs: its document and its mode with what it has not been handed put back. */
export const asHeld = (device: Device, pending: Pending): Device => {
  if (pending.size === 0 || device.configuration === null) return device;
  const configuration = [...pending.values()].reduce<Record<string, unknown>>(
    (document, { field, held }) => withValue(document, field, valueOf(held)),
    device.configuration,
  );
  const mode = pending.get(MODE_PATHS[0]);
  return { ...device, configuration, ...(mode && device.control ? { control: controlIn(device.control, mode.held) } : {}) };
};

/** What the server says is held: a figure or a word as it stands, anything else as the JSON its diary line was written in. */
const valueOf = (held: PendingSetting['held']): unknown => {
  if (typeof held !== 'string') return held;
  try {
    return JSON.parse(held) as unknown;
  } catch {
    return held;
  }
};

/** A document with one value put at its dotted path, where an older client may have written it flat; null leaves it out. */
const withValue = (document: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> => {
  const { [path]: _flat, ...rest } = document;
  const [key, ...more] = path.split('.');
  if (more.length > 0) return { ...rest, [key]: withValue(isSection(rest[key]) ? rest[key] : {}, more.join('.'), value) };
  return value === null ? rest : { ...rest, [key]: value };
};

type Control = NonNullable<Device['control']>;

/** The firmware's word for a work mode as the control it is (`controlOf` on the server). Off and drying say nothing of the mode they go back to. */
const controlIn = (control: Control, workmode: PendingSetting['held']): Control => {
  const mode = ({ temp: 'greenhouse', breed: 'germination', small: 'standard', full: 'standard' } as const)[String(workmode)];
  return {
    ...control,
    running: workmode !== 'off',
    drying: workmode === 'dry',
    ...(mode ? { mode, energySaving: workmode === 'full' } : {}),
  };
};

/**
 * The targets a held device aims at, by half and the one that holds now, where
 * the server answers those of the stored document: null for one that holds none.
 */
export const heldTargets = (
  device: Device,
  live: DeviceLive | undefined,
  now: DateTime,
): { targets: OverviewTargets | null; setpoints: CardSetpoint[] } | null => {
  const { configuration } = device;
  const shape = storedShapeOf(device);
  if (!configuration || !shape) return null;
  if (shape.regime === 'off') return { targets: null, setpoints: [] };
  // An AIR fan aims at the readings its speed follows.
  const follows = device.type === 'fan' ? fieldValue(device, 'fanMode') : 'both';
  const rows = figureRows(device, configuration, shape).filter(({ key }) => follows === 'both' || follows === key);
  const half = (one: Half): CardSetpoint[] =>
    rows.flatMap(({ key, fields }) => {
      const field = halvesOf(shape.regime).includes(one) ? fields[one] : null;
      const value = field ? figureAt(configuration, FIGURES[field].path) : null;
      return value === null ? [] : [{ metric: key, value, band: TARGET_BAND[key] ?? null }];
    });
  const targets = { day: half('day'), night: half('night') };
  const holding = holdingNowOf(device, live, now, true)?.half ?? setpointsOf(live)?.active ?? null;
  return { targets, setpoints: holding ? targets[holding] : [] };
};

/** What a device has not been handed of what the place's page shows of it, as its cards under Steuerung say it. */
export const pendingHere = (
  t: Translate,
  device: Device,
  pending: Pending,
  { humidifier, offset }: { humidifier: boolean; offset: number },
): PendingItem[] => {
  if (pending.size === 0 || device.configuration === null) return [];
  if (device.type === 'plug') {
    const points = switchingOf(device);
    return pendingOf(device, { pending }, [
      ...plugSettings(t, device, offset),
      ...(points ? pointSettings(t, points, pointHalves(device)) : []),
      ...(fieldValue(device, 'plugMode') === 'timer' ? timerSettings(t, offset) : []),
    ]);
  }
  if (device.type === 'light') {
    const { stored, pending: asked } = asController(device, pending);
    const baseline = draftOf(stored);
    return pendingLight(t, { stored, baseline, regime: shapeOf({ ...device, configuration: stored }, baseline).regime, pending: asked, offset });
  }

  const stored = device.configuration;
  const baseline = draftOf(stored);
  const fan = device.type === 'fan' ? pendingOf(device, { pending }, fanSettings(t, device)) : [];
  if (device.type === 'fan' && fieldValue(device, 'fanMode') === 'fixed') return fan;
  // Read as Steuerung's cards are: one switched off as what it holds once it is on again.
  const on = device.control ? { ...device, control: { ...device.control, running: true } } : device;
  const shape = shapeOf(on, baseline, { humidified: humidifier && choicesOf(device).humidifierHolds });
  const targets = pendingTargets(t, { device: on, stored, shape, baseline, pending, off: offNotTaken(device, pending) !== null });
  const light = shape.regime === 'sensor' ? [] : pendingLight(t, { stored, baseline, regime: shape.regime, pending, offset });
  // A switch-on alone is the offline box's to say.
  return [...fan, ...(targets.length === 1 && light.length === 0 && targets[0].switchedOn ? [] : targets), ...light];
};
