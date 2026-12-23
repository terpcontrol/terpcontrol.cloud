import type { Device, DeviceConfiguration, PendingSetting } from '@fg2/shared-types/v1';
import type { Translate } from '@/i18n/i18n';
import { figureOf, hasCo2Sensor } from '@/ui/climate-hardware';
import { unbroken } from '@/ui/fact-text';
import { dosesAtNight, halvesOf, hasDay, holdsHumidity, type Half, type Regime, type Shape } from '../targets/day-night';
import { scheduleTitle, windowWords } from '../targets/schedule-words';
import type { LightSchedule, TargetsDraft } from '../targets/targets-draft';
import { figureName, figureText, pendingFigure, pendingMode, pendingWindow, type FigureField, type PendingItem } from './figures';

/**
 * What a silent device has not been handed of its climate and its light, as
 * the notes on Steuerung's two cards and the one on the place's own page say
 * it: one list, so the two pages never name a different setting.
 */

type Pending = ReadonlyMap<string, PendingSetting>;

interface FigureRow {
  key: 'temperature' | 'humidity' | 'co2';
  fields: Record<Half, FigureField | null>;
}

/** The figures a device holds in each half, a row a reading. CO₂ is dosed by day only, unless "CO₂ auch nachts" is on: the one target then holds in both. */
export const figureRows = (device: Device, stored: DeviceConfiguration, shape: Shape): FigureRow[] => {
  const co2Night = dosesAtNight(stored, shape.regime);
  return [
    { key: 'temperature', fields: { day: 'dayTemperature', night: 'nightTemperature' } },
    ...(holdsHumidity(shape) ? [{ key: 'humidity', fields: { day: 'dayHumidity', night: 'nightHumidity' } } as const] : []),
    ...(hasCo2Sensor(device) && (hasDay(shape.regime) || co2Night)
      ? [{ key: 'co2', fields: { day: 'co2', night: co2Night ? 'co2' : null } } as const]
      : []),
  ];
};

const shownFigures = (rows: readonly FigureRow[], regime: Regime): FigureField[] => [
  ...new Set(rows.flatMap(row => halvesOf(regime).flatMap(half => row.fields[half] ?? []))),
];

/** `off`: regulation off is stored for a device that goes on regulating, which has a sentence of its own. */
export const pendingTargets = (
  t: Translate,
  {
    device,
    stored,
    shape,
    baseline,
    pending,
    off,
  }: { device: Device; stored: DeviceConfiguration; shape: Shape; baseline: TargetsDraft; pending: Pending; off: boolean },
): PendingItem[] => {
  // A mode stored for a silent device changes what the card shows, while the device still runs the mode it had.
  const mode = off ? null : pendingMode(t, device, pending);
  return [
    ...(mode ? [mode] : []),
    ...shownFigures(figureRows(device, stored, shape), shape.regime).flatMap(field => {
      const held = pendingFigure(pending, field);
      return held
        ? [
            {
              name: figureName(t, field, shape.regime),
              value: figureText(field, baseline[field]),
              held: typeof held.held === 'number' ? figureText(field, held.held) : null,
              savedAt: held.savedAt,
            },
          ]
        : [];
    }),
  ];
};

export const pendingLight = (
  t: Translate,
  {
    stored,
    baseline,
    regime,
    pending,
    offset,
  }: { stored: DeviceConfiguration; baseline: TargetsDraft; regime: Regime; pending: Pending; offset: number },
): PendingItem[] => {
  const window = pendingWindow(pending, { day: figureOf(stored, 'daynight', 'day'), night: figureOf(stored, 'daynight', 'night') });
  const limit = hasDay(regime) ? pendingFigure(pending, 'lightLimit') : undefined;
  return [
    ...(window
      ? [
          {
            name: t('control.light.times'),
            value: scheduleWords(t, baseline, offset),
            held: window.held ? scheduleWords(t, window.held, offset) : null,
            savedAt: window.savedAt,
            one: true,
          },
        ]
      : []),
    ...(limit
      ? [
          {
            name: t('targets.aria.lightLimit'),
            value: figureText('lightLimit', baseline.lightLimit),
            held: typeof limit.held === 'number' ? figureText('lightLimit', limit.held) : null,
            savedAt: limit.savedAt,
          },
        ]
      : []),
  ];
};

/** "An um 06:00 · 18 Std", or the words for a lamp that never goes off or never comes on. */
const scheduleWords = (t: Translate, schedule: LightSchedule, offset: number): string => {
  const words = windowWords(schedule, offset);
  return words.always || words.never ? scheduleTitle(t, schedule, offset) : unbroken(t('control.light.on', { time: words.on, hours: words.hours }));
};
