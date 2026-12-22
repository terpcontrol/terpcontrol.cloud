import { useTranslation } from 'react-i18next';
import type { Device } from '@fg2/shared-types/v1';
import { lightsOffOf } from '@fg2/shared-types/v1-schemas/day-night.js';
import { useDevices, useHeardAt, useLiveReads } from '@/api/devices';
import { darkSpellAmong, sensorFailed } from '@/ui/climate-hardware';
import { standingWith } from '@/ui/naming';
import { offlineLabel } from '@/ui/age';
import { useNow } from '@/ui/useNow';
import { offsetOf, wallClock } from '@/ui/wall-clock';
import { useZone } from '@/ui/zone';
import { figureText } from '../climate/figures';
import { LightCard } from '../climate/LightCard';
import { lampInTheDark } from '../held-light';
import { useSettings } from '../climate/saved';
import { nowHoldingOf, shapeOf } from '../targets/day-night';
import { scheduleTitle } from '../targets/schedule-words';
import { draftOf } from '../targets/targets-draft';
import { asController } from './said-settings';

/**
 * A LIGHT: when it comes on, for how long and how bright it gets, on the card
 * and the sheet a controller's lamp has. Its document keeps the two times and
 * the brightness at its top; its ramps and the temperature it protects itself
 * from stand under Erweitert on its page.
 */

/** The longest day a LIGHT can be told: it holds two times of day, and two equal ones are no day at all. */
const LONGEST_HOURS = 23.5;

export function LightPanel({ device, mayManage }: { device: Device; mayManage: boolean }) {
  const { t } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const settings = useSettings(device);
  const spell = darkSpellAmong(standingWith(device, useDevices().data?.items) ?? []);
  const heard = useHeardAt(device);
  const level = useLiveReads([device.id]).levels.get(device.id);
  const offset = offsetOf(now, zone);
  const { stored, pending } = asController(device, settings.pending);
  const lamp: Device = { ...device, configuration: stored };
  const baseline = draftOf(stored);
  const shape = shapeOf(lamp, baseline);
  // A lamp goes by its clock and says nothing of the half it is in: the schedule is its word.
  const holding = nowHoldingOf({
    device: lamp,
    shape,
    stored: baseline,
    live: null,
    offline: settings.offline,
    awaiting: true,
    now,
    clock: seconds => wallClock(seconds, offset),
  });

  return (
    <LightCard
      device={lamp}
      stored={stored}
      shape={shape}
      baseline={baseline}
      now={now}
      offset={offset}
      holding={holding}
      offline={settings.offline ? offlineLabel(heard, now, zone, true) : null}
      pending={pending}
      longest={LONGEST_HOURS}
      dark={spell ? lampInTheDark(t, spell, device, now, zone) : null}
      failed={sensorFailed({ device, level }, now)}
      mayManage={mayManage}
      busy={settings.busy}
      error={settings.error}
      onTimes={next =>
        settings.write({ lightsOn: next.lightsOn, lightsOff: lightsOffOf(next) }, held =>
          scheduleTitle(t, held.lightsOn === next.lightsOn ? next : baseline, offset),
        )
      }
      onLimit={value => settings.write({ brightness: value }, held => `${t('targets.aria.lightLimit')} ${figureText('lightLimit', held.brightness)}`)}
    />
  );
}
