import type { Device, DeviceConfiguration, PendingSetting } from '@fg2/shared-types/v1';
import {
  FAN_MODES,
  PLUG_MODES,
  PLUG_SWITCHING,
  switchPointName,
  type PlugSwitching,
  type TimerWindow,
} from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { FIRMWARE_LIGHTS_OFF, FIRMWARE_LIGHTS_ON } from '@fg2/shared-types/v1-schemas/day-night.js';
import type { Translate } from '@/i18n/i18n';
import { fieldValue, type FieldValue } from '@/ui/advanced/field-values';
import { UNIT } from '@/ui/units';
import { wallClock } from '@/ui/wall-clock';
import { PLUG_READING, RISING } from './own-summary';
import { figureSaid, onOff, type SaidSetting } from './setting-words';

/**
 * The settings of a Plantalytix Socket, an AIR fan and a LIGHT as their panels
 * under Steuerung name them, which the place's own page says what they have not
 * been handed by.
 */

export type Half = 'day' | 'night';
export type Edge = 'on' | 'off';

/** What a socket switches by, where that has two points: by a reading, or by the CO₂, which it doses by day only. */
export const switchingOf = (device: Device): PlugSwitching | 'co2' | null => {
  const mode = fieldValue(device, 'plugMode');
  return typeof mode === 'string' && (mode === 'co2' || (PLUG_SWITCHING as readonly string[]).includes(mode))
    ? (mode as PlugSwitching | 'co2')
    : null;
};

export const plugSettings = (t: Translate, device: Device, offset: number): SaidSetting[] => {
  const clock = (value: FieldValue) => (typeof value === 'number' ? wallClock(value, offset) : '');
  return [
    {
      name: 'plugMode',
      label: t('plugSettings.mode.label'),
      say: value => ((PLUG_MODES as readonly FieldValue[]).includes(value) ? t(`plugSettings.mode.${value as string}`) : ''),
    },
    { name: 'dayNight', label: splitLabel(t, device), say: value => onOff(t, value) },
    { name: 'dayFrom', label: t('plugSettings.dayFrom'), say: clock },
    { name: 'nightFrom', label: t('plugSettings.nightFrom'), say: clock },
  ];
};

/** What the switch for the night is called: a socket dosing CO₂ keeps no points of its own there, it rests. */
export const splitLabel = (t: Translate, device: Device): string =>
  t(fieldValue(device, 'plugMode') === 'co2' ? 'plugSettings.dayOnly' : 'plugSettings.dayNight');

/** The halves a socket's points stand in: two only where the night has its own. */
export const pointHalves = (device: Device): readonly Half[] =>
  switchingOf(device) !== 'co2' && fieldValue(device, 'dayNight') === true ? ['day', 'night'] : ['day'];

/** The words and the names of a socket's switch points, by half and by edge. */
export const pointWords = (t: Translate, mode: PlugSwitching | 'co2', halves: readonly Half[]) => {
  const metric = PLUG_READING[mode];
  const edge = (one: Edge) => t(`plugSettings.edge.${RISING.includes(mode) ? 'rising' : 'falling'}.${one}`);
  const half = (one: Half) => (halves.length > 1 ? t(`plugSettings.${one}`) : t('plugSettings.points'));
  return {
    edge,
    half,
    point: (when: Half, which: Edge) => (halves.length > 1 ? t('plugSettings.pointName', { edge: edge(which), half: half(when) }) : edge(which)),
    nameOf: (when: Half, which: Edge) => (mode === 'co2' ? (which === 'on' ? 'co2On' : 'co2Off') : switchPointName(mode, when, which)),
    say: figureSaid(UNIT[metric] ?? '', metric === 'temperature' ? 1 : 0),
  };
};

export const pointSettings = (t: Translate, mode: PlugSwitching | 'co2', halves: readonly Half[]): SaidSetting[] => {
  const words = pointWords(t, mode, halves);
  return halves.flatMap(half =>
    (['on', 'off'] as const).map(edge => ({ name: words.nameOf(half, edge), label: words.point(half, edge), say: words.say })),
  );
};

/** "10:00–10:10": a window of the timer, over midnight where it runs that long. */
export const windowSpan = (window: TimerWindow, offset: number): string =>
  `${wallClock(window.ontime, offset)}–${wallClock(window.ontime + window.duration * 60, offset)}`;

export const timerSettings = (t: Translate, offset: number): SaidSetting[] => [
  {
    name: 'timerWindows',
    label: t('plugSettings.windows.label'),
    say: list =>
      Array.isArray(list) && list.length > 0 ? list.map(window => windowSpan(window, offset)).join(', ') : t('plugSettings.summary.noWindows'),
  },
];

/** The speeds an AIR fan is set to: the two it runs at, or what following a reading may run it at. */
export const fanSpeeds = (device: Device): readonly string[] =>
  fieldValue(device, 'fanMode') === 'fixed' ? ['fixedDay', 'fixedNight'] : ['mostDay', 'mostNight', 'least'];

export const fanSettings = (t: Translate, device: Device): SaidSetting[] => [
  {
    name: 'fanMode',
    label: t('fanSettings.mode.label'),
    say: value => ((FAN_MODES as readonly FieldValue[]).includes(value) ? t(`fanSettings.mode.${value as string}`) : ''),
  },
  ...fanSpeeds(device).map(name => ({ name, label: t(`fanSettings.aria.${name}`), say: figureSaid(t('targets.unit.percent')) })),
];

/** Where a controller's document keeps what a LIGHT keeps at the top of its own. */
const AS_LAMP: Readonly<Record<string, string>> = { day: 'daynight.day', night: 'daynight.night', limit: 'lights.limit' };

/** A LIGHT's document and what it has not been handed, read as a controller's are, which the light card draws. */
export const asController = (
  device: Device,
  pending: ReadonlyMap<string, PendingSetting>,
): { stored: DeviceConfiguration; pending: ReadonlyMap<string, PendingSetting> } => {
  const figure = (name: string, fallback: number): number => {
    const value = fieldValue(device, name);
    return typeof value === 'number' ? value : fallback;
  };
  return {
    stored: {
      daynight: { day: figure('lightsOn', FIRMWARE_LIGHTS_ON), night: figure('lightsOff', FIRMWARE_LIGHTS_OFF) },
      lights: { limit: figure('brightness', 100), sunrise: figure('sunrise', 0), sunset: figure('sunset', 0) },
    },
    pending: new Map([...pending].map(([path, held]) => [AS_LAMP[path] ?? path, held])),
  };
};
