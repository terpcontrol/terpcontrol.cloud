import { useTranslation } from 'react-i18next';
import type { Device } from '@fg2/shared-types/v1';
import { co2PlugOf, FAN_MODES } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { useCo2Fan, useDevices } from '@/api/devices';
import { fieldValue } from '@/ui/advanced/field-values';
import { deviceTitle } from '@/ui/naming';
import { Refused } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { useSettings, type Settings } from '../climate/saved';
import { ChoiceSetting, NumberSetting, SettingsBlock } from './Settings';
import { fanSettings, fanSpeeds } from './said-settings';
import { pendingOf } from './setting-words';
import climate from '../climate/Climate.module.css';
import styles from './Own.module.css';

/**
 * An AIR fan's own control: what its speed follows and how fast it may run.
 * At a fixed speed it reads no target; following a reading, the temperature
 * and the humidity it is held to stand under it as a controller's targets do.
 * It tells day from night by its light sensor: its night is when the lamp it
 * hangs under is off.
 */
export function FanPanel({ device, mayManage }: { device: Device; mayManage: boolean }) {
  const { t } = useTranslation();
  const settings = useSettings(device);
  const unit = t('targets.unit.percent');
  const options = FAN_MODES.map(one => ({ value: one, label: t(`fanSettings.mode.${one}`) }));
  const speed = (name: string): number => {
    const value = fieldValue(device, name);
    return typeof value === 'number' ? value : 100;
  };
  const tooLow = (most: number, least: number) => (most < least ? t('fanSettings.mostBelowLeast') : null);
  const invalid: Readonly<Record<string, (value: number) => string | null>> = {
    mostDay: value => tooLow(value, speed('least')),
    mostNight: value => tooLow(value, speed('least')),
    least: value => tooLow(Math.min(speed('mostDay'), speed('mostNight')), value),
  };

  return (
    <SettingsBlock title={t('fanSettings.title')} error={settings.error} pending={pendingOf(device, settings, fanSettings(t, device))}>
      <ChoiceSetting
        device={device}
        settings={settings}
        mayManage={mayManage}
        name="fanMode"
        label={t('fanSettings.mode.label')}
        help="fanMode"
        options={options}
      />
      {fanSpeeds(device).map((name, index) => (
        <NumberSetting
          key={name}
          device={device}
          settings={settings}
          mayManage={mayManage}
          name={name}
          label={t(`fanSettings.aria.${name}`)}
          help={index === 0 ? 'fanSpeeds' : undefined}
          unit={unit}
          step={5}
          invalid={invalid[name]}
        />
      ))}
      <Slowed fan={device} settings={settings} mayManage={mayManage} />
    </SettingsBlock>
  );
}

/**
 * A fan a Plantalytix Socket slows down while it doses CO2 says so, with the
 * way to end it - which is a change to the socket, where the coupling is kept.
 */
function Slowed({ fan, settings, mayManage }: { fan: Device; settings: Settings; mayManage: boolean }) {
  const { t } = useTranslation();
  const devices = useDevices();
  const plugId = co2PlugOf(fan.configuration);
  const couple = useCo2Fan(plugId ?? '');
  if (!plugId) return null;

  const plug = devices.data?.items.find(one => one.id === plugId) ?? null;
  const slowedTo = (fan.configuration?.co2inject as { speed?: unknown } | undefined)?.speed;
  const speed = typeof slowedTo === 'number' ? slowedTo : 100;
  const uncouple = async () => {
    try {
      await couple.mutateAsync({ fanId: null, speed: 100 });
      settings.say(
        t('fanSettings.uncoupled'),
        { undo: () => couple.mutateAsync({ fanId: fan.id, speed }), undone: t('log.asBefore', { what: t('fanSettings.title') }) },
        undefined,
        undefined,
        true,
      );
    } catch {
      // Said under the button, from the write that was refused.
    }
  };

  return (
    <>
      <p className={climate.note}>
        {t('fanSettings.slowed', { plug: plug ? deviceTitle(plug, t, devices.data?.items) : t('devices.type.plug'), speed })}
      </p>
      {mayManage && plug ? (
        <button type="button" className={`${ui.button} ${styles.act}`} disabled={couple.isPending} onClick={() => void uncouple()}>
          {t('fanSettings.uncouple')}
        </button>
      ) : null}
      <Refused error={couple.error} />
    </>
  );
}
