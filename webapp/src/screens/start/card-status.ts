import { DateTime } from 'luxon';
import { useTranslation } from 'react-i18next';
import type { Device, HomeSpaceCard } from '@fg2/shared-types/v1';
import { serverNow } from '@/api/clock';
import { airlessPlugOf } from '@/ui/climate-hardware';
import { maintenanceQuiet, type Quiet } from '@/ui/maintenance';
import { offsetOf } from '@/ui/wall-clock';
import { useZone } from '@/ui/zone';
import { ownStatusOf } from '@/screens/control/devices/own-summary';
import { leadOf, leadValuesOf } from '@/screens/control/lead';
import { judgedBy } from './attention';
import { contradictedModeOf, controlOffOf, failedLampOf, openWords, statusOf, statusText } from './place';
import { useHumidifierHold, useLamp, usePlaceAlerts } from './reads';

/**
 * What a place says about itself away from its own page - on its Start card
 * and in the header's choice of place: the status sentence of its Start, from
 * the same arithmetic, so the three never disagree about a tent.
 *
 * A place has one climate, its lead device's (`leadOf`), and what else stands
 * there is listed under Steuerung.
 */
export const useCardStatus = (card: HomeSpaceCard & { spaceId: string }, devices: Device[] | undefined, now: DateTime) => {
  const { t } = useTranslation();
  const zone = useZone();
  const here = (devices ?? []).filter(device => card.deviceIds.includes(device.id));
  const device = leadOf(here, card.climates);
  const lamp = useLamp(device, here, now);
  const failedLamp = failedLampOf(lamp.lit, device, here, now);
  const airlessPlug = airlessPlugOf(device, lamp.live, now);
  const { climate, values: read, placeWide } = leadValuesOf(device, card.climates, card.values, lamp.live);
  const values = airlessPlug ? [] : read;
  const setpoints = climate?.setpoints ?? (placeWide ? card.setpoints : []);
  const quiet = here.map(one => maintenanceQuiet(one, DateTime.max(now, serverNow()))).find((one): one is Quiet => one !== null) ?? null;
  const humidifierHold = useHumidifierHold(device);
  // The place lives and falls silent with the device that holds its climate, as its own Start judges it.
  const judging = judgedBy(values, here, device, now, airlessPlug !== null || (device !== null && failedLamp?.device.id === device.id));
  const silence = judging.silence;
  const silentSince = silence && !silence.waiting ? silence.since : null;
  const openAlerts = usePlaceAlerts(card.openAlerts, here, now);
  const status = statusOf(
    {
      ...card,
      values: judging.values,
      setpoints,
      openAlerts,
      leadId: device?.id,
      quiet,
      controlOff: controlOffOf(here),
      humidifierHold,
      silentSince,
      mode: contradictedModeOf(device, card.grow?.stage),
      failedLamp,
      airlessPlug,
    },
    now,
  );
  const own = status.kind === 'noTargets' ? ownStatusOf(t, device, offsetOf(now, zone), airlessPlug === null) : null;
  // `said` whole for a line of its own; `words` and `behind` apart where what stands open is drawn in its own colour.
  const words = own ?? statusText(t, status, now, zone, false);
  const behind = openWords(t, status);

  return { here, device, lamp, values, setpoints, status, said: [words, behind].filter(Boolean).join(' · '), words, behind };
};
