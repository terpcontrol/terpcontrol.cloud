import { Check, Power, Sprout, SunMoon, Thermometer, Wind, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Device } from '@fg2/shared-types/v1';
import { workModeOf, workModesOf, type WorkMode } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import type { Translate } from '@/i18n/i18n';
import { ControlOffSheet } from '@/screens/devices/ControlSwitch';
import { useSwitchOn } from '@/screens/devices/switch-on';
import { Announce } from '@/ui/Announce';
import { Help } from '@/ui/Help';
import { deviceName } from '@/ui/naming';
import { Refused } from '@/ui/PageState';
import { Sheet } from '@/ui/Sheet';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { useZone } from '@/ui/zone';
import { savedWords } from './climate/figures';
import { useSettings } from './climate/saved';
import { SwitchSetting } from './devices/Settings';
import styles from './ModeCard.module.css';
import control from './Control.module.css';

/**
 * Betriebsart, first over a fridge's or a controller's climate: what the device
 * does now - off, standard, greenhouse, germination, drying - and behind
 * "Wechseln" every mode its hardware has, each with what it does. Off was a row
 * of the device's page and the other modes a page behind Steuerung, and growers
 * did not find off at all (Chris, 2026-12-16, choosing this card among three
 * drawn designs).
 *
 * A tile does what its mode needs. Standard and greenhouse are written on the
 * tap and answered by the toast. Off asks first, as it always has: it stops
 * every output and pauses a running plan. Germination and drying follow the
 * stage (ADR 0007), so their tiles open the climate preset on that stage, and a
 * spell that runs is ended there too; meanwhile off is the only other choice.
 */

const ICONS: Readonly<Record<WorkMode | 'off', LucideIcon>> = {
  off: Power,
  standard: SunMoon,
  greenhouse: Thermometer,
  germination: Sprout,
  drying: Wind,
};

type Spell = 'germination' | 'drying';
const isSpell = (mode: WorkMode | 'off'): mode is Spell => mode === 'germination' || mode === 'drying';
const kindOf = (device: Device) => (device.type === 'fridge' || device.type === 'controller' ? device.type : 'other');

/** What a mode does, said for the hardware: a fridge's compressor cools in the greenhouse mode, a controller's sockets. */
const noteOf = (t: Translate, device: Device, mode: WorkMode | 'off'): string =>
  mode === 'off'
    ? t(`climateControl.offLine.${kindOf(device)}`)
    : mode === 'greenhouse' && device.type === 'controller'
      ? t('operatingMode.greenhouseNoteController')
      : t(`operatingMode.${mode}Note`);

export function ModeCard({
  device,
  mayManage,
  storedAt = null,
  onPreset,
}: {
  device: Device;
  mayManage: boolean;
  /** Switched off while it was not heard: when that was stored. It goes on regulating until it hears. */
  storedAt?: string | null;
  /** Opens the climate preset on a spell to start, or on ending the one that runs. */
  onPreset: (spell: Spell, end: boolean) => void;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const on = useSwitchOn(device);
  const [open, setOpen] = useState<'modes' | 'off' | null>(null);
  const running = device.control?.running !== false;
  const mode: WorkMode | 'off' = running && device.control ? workModeOf(device.control) : 'off';
  const Icon = ICONS[mode];
  const energySaving = mode === 'standard' && device.type === 'fridge' && device.control?.energySaving === true;
  const name = mode === 'off' ? t('operatingMode.off') : t(`operatingMode.${mode}`);
  const note = storedAt
    ? t('control.pending.off', { saved: savedWords(t, storedAt, now, zone), device: deviceName(device, t) })
    : mode === 'off'
      ? mayManage
        ? `${noteOf(t, device, mode)} ${t('climateControl.offBack')}`
        : t('climateControl.offLineRead')
      : noteOf(t, device, mode);

  return (
    <section className={`${ui.card} ${styles.card}`} data-mode={mode} aria-label={t('operatingMode.label')}>
      <span className={styles.badge} data-mode={mode} aria-hidden>
        <Icon size={24} strokeWidth={1.75} />
      </span>
      <div className={styles.text}>
        <span className={styles.label}>
          {t('operatingMode.label')}
          <Help topic={mode === 'off' ? 'climateControl' : 'advanced.operatingMode'} />
        </span>
        <span className={styles.name}>{energySaving ? `${name} · ${t('energySaving.label')}` : name}</span>
        <span className={styles.note} role={storedAt ? 'status' : undefined}>
          {note}
        </span>
        <Refused error={on.error} />
      </div>
      {mayManage ? (
        mode === 'off' ? (
          <button type="button" className={`${ui.button} ${storedAt ? '' : ui.primary}`} disabled={on.pending} onClick={() => void on.switchOn()}>
            <Power size={16} strokeWidth={1.75} aria-hidden />
            {t(on.pending ? 'climateControl.switching' : 'climateControl.onAction')}
          </button>
        ) : (
          <button type="button" className={ui.button} aria-label={`${t('operatingMode.change')}, ${name}`} onClick={() => setOpen('modes')}>
            {t('operatingMode.change')}
          </button>
        )
      ) : null}
      <Announce text={on.pending && t('climateControl.switching')} />
      {open === 'modes' && mode !== 'off' ? (
        <ModeSheet
          device={device}
          mode={mode}
          onOff={() => setOpen('off')}
          onPreset={(spell, end) => {
            setOpen(null);
            onPreset(spell, end);
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open === 'off' ? <ControlOffSheet device={device} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

/** Every mode of the hardware as a tile, what each does under its name, and the current one marked. */
function ModeSheet({
  device,
  mode,
  onOff,
  onPreset,
  onClose,
}: {
  device: Device;
  mode: WorkMode;
  onOff: () => void;
  onPreset: (spell: Spell, end: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const settings = useSettings(device);
  const modes: (WorkMode | 'off')[] = ['off', ...workModesOf(device.type)];
  const spell = isSpell(mode) ? mode : null;
  const label = t('operatingMode.label');

  const choose = async (next: WorkMode | 'off') => {
    if (next === mode) return;
    if (next === 'off') return onOff();
    if (isSpell(next)) return onPreset(next, false);
    if (await settings.write({ mode: next }, held => `${label} ${t(`operatingMode.${held.mode}`)}`)) onClose();
  };

  return (
    <Sheet title={label} aside={<Help topic="advanced.operatingMode" />} onClose={onClose}>
      <div className={ui.stack3}>
        <div className={styles.tiles} role="radiogroup" aria-label={label}>
          {modes.map(one => {
            const TileIcon = ICONS[one];
            // While a spell runs only off leaves it here: the standard and greenhouse modes come back when it ends.
            const held = spell !== null && one !== 'off' && one !== spell;
            return (
              <button
                key={one}
                type="button"
                role="radio"
                aria-checked={one === mode}
                className={styles.tile}
                data-on={one === mode || undefined}
                disabled={held || settings.busy}
                onClick={() => void choose(one)}
              >
                <span className={styles.badge} data-mode={one} aria-hidden>
                  <TileIcon size={22} strokeWidth={1.75} />
                </span>
                <span className={styles.tileText}>
                  <span className={styles.tileName}>{one === 'off' ? t('operatingMode.off') : t(`operatingMode.${one}`)}</span>
                  <span>{noteOf(t, device, one)}</span>
                  {isSpell(one) && one !== mode ? <span className={styles.via}>{t('operatingMode.viaPreset')}</span> : null}
                </span>
                {one === mode ? <Check size={20} className={styles.check} aria-hidden /> : null}
              </button>
            );
          })}
        </div>
        {spell ? (
          <div className={styles.spell}>
            <p>{t('operatingMode.spellHolds', { mode: t(`operatingMode.${spell}`) })}</p>
            <button type="button" className={ui.button} onClick={() => onPreset(spell, true)}>
              {t(`control.preset.end.${spell}`)}
            </button>
          </div>
        ) : null}
        {/* Energy saving belongs to a day and night of the standard mode. */}
        {device.type === 'fridge' && mode === 'standard' ? (
          <SwitchSetting device={device} settings={settings} mayManage name="energySaving" label={t('energySaving.label')} help="energySaving" />
        ) : null}
        <Refused error={settings.error} />
      </div>
    </Sheet>
  );
}

/**
 * Control switched off on a device that has no work modes to pick among, said
 * where its climate would stand and on the page of a device that leads a
 * place: a sentence that lists what stands still, and the one tap that
 * switches it on. Switched off while the device was not heard (`storedAt`),
 * off is a setting it has not been handed like any other: the sentence says
 * since when it is stored and that the device goes on regulating.
 */
export function ControlOff({ device, mayManage, storedAt = null }: { device: Device; mayManage: boolean; storedAt?: string | null }) {
  const { t } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const on = useSwitchOn(device);

  return (
    <div className={control.state} data-tone="warn" role={storedAt ? 'status' : undefined}>
      <p>
        {storedAt ? (
          t('control.pending.off', { saved: savedWords(t, storedAt, now, zone), device: deviceName(device, t) })
        ) : (
          <>
            <strong>{t('control.state.off')}.</strong>{' '}
            {mayManage ? `${t(`climateControl.offLine.${kindOf(device)}`)} ${t('climateControl.offBack')}` : t('climateControl.offLineRead')}
          </>
        )}
        <Help topic="climateControl" />
      </p>
      {mayManage ? (
        <button type="button" className={`${ui.button} ${storedAt ? '' : ui.primary}`} disabled={on.pending} onClick={() => void on.switchOn()}>
          <Power size={16} strokeWidth={1.75} aria-hidden />
          {t(on.pending ? 'climateControl.switching' : 'climateControl.onAction')}
        </button>
      ) : null}
      <Refused error={on.error} />
      <Announce text={on.pending && t('climateControl.switching')} />
    </div>
  );
}
