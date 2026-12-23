import { useTranslation } from 'react-i18next';
import type { Device } from '@fg2/shared-types/v1';
import { useDevices } from '@/api/devices';
import { fieldValue } from '@/ui/advanced/field-values';
import { statesTargets } from '@/ui/climate-hardware';
import { standingWith } from '@/ui/naming';
import { enough, useMayWith } from '@/ui/session-access';
import ui from '@/ui/ui.module.css';
import { Climate } from './climate/Climate';
import { FanPanel } from './devices/FanPanel';
import { lampsAmong } from './held-light';
import { LightPanel } from './devices/LightPanel';
import { PlugPanel } from './devices/PlugPanel';
import { unsentSettings } from './unsent-settings';

/**
 * What one device is set to that is its own: the light and the targets of a
 * controller or a fridge, an AIR fan's control with the targets it follows,
 * the switching of a Plantalytix Socket, the window of a LIGHT. Steuerung
 * draws it for the place's climate, a device's own page for every other one.
 *
 * What may be done is asked of the device rather than of the screen: the same
 * reader owns one tent and only reads the next. A device whose document has
 * not arrived is waited for by name - one never heard until it is online.
 */
export function OwnSettings({ device }: { device: Device }) {
  const { t } = useTranslation();
  const mayManage = enough(useMayWith()(device), 'manage');
  const all = useDevices();
  const configuration = device.configuration;
  // The lamps of the place, each set on its own: a light card names the one it sets where another burns beside it.
  const lamps = lampsAmong((device.spaceId ? standingWith(device, all.data?.items) : undefined) ?? [device]);

  if (configuration === null) {
    const said = unsentSettings(
      t,
      device,
      all.data?.items.filter(other => other.spaceId === device.spaceId),
    );
    return said ? <p className={`${ui.cardDashed} ${ui.note}`}>{said}</p> : null;
  }

  if (device.type === 'plug') return <PlugPanel device={device} mayManage={mayManage} />;
  if (device.type === 'light') return <LightPanel device={device} mayManage={mayManage} />;
  if (!statesTargets(configuration)) return null;
  if (device.type !== 'fan') return <Climate device={device} stored={configuration} mayManage={mayManage} lamps={lamps} />;

  return (
    <>
      <FanPanel device={device} mayManage={mayManage} />
      {/* At a fixed speed an AIR fan follows no target, and none is offered. */}
      {fieldValue(device, 'fanMode') === 'fixed' ? null : <Climate device={device} stored={configuration} mayManage={mayManage} />}
    </>
  );
}
