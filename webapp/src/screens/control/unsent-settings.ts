import type { Device } from '@fg2/shared-types/v1';
import type { Translate } from '@/i18n/i18n';
import { awaitingClimate } from '@/ui/climate-hardware';
import { deviceTitle } from '@/ui/naming';
import { climateChoiceName } from '@/ui/presets';

/**
 * Why nothing can be set on a device whose settings have not arrived, on
 * Steuerung and on the place's own page alike; null for one that sent them. A
 * device named beside `here` carries the tail of its id where another of its
 * kind stands there, as its card does.
 */
export const unsentSettings = (t: Translate, device: Device, here: readonly Device[] | undefined): string | null => {
  if (device.configuration !== null) return null;
  // A current device sends its settings as it connects: one never heard is waited for, and nobody is sent to the device.
  const unheard = device.state.lastSeenAt === null;
  // A climate its place was put on meanwhile is said as what it will be set to, not as a climate to be set here.
  const awaited = device.state.awaitedClimate ?? null;
  const key = awaitingClimate(device)
    ? awaited
      ? unheard
        ? 'targets.unheardAwaited'
        : 'targets.waitingAwaited'
      : unheard
        ? 'targets.unheard'
        : 'targets.waiting'
    : device.type === 'plug' || device.type === 'light'
      ? unheard
        ? 'ownPanel.unheard'
        : 'ownPanel.waiting'
      : null;
  return key ? t(key, { device: deviceTitle(device, t, here), climate: awaited ? climateChoiceName(t, awaited) : null }) : null;
};
