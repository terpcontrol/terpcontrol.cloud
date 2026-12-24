import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Device, DeviceFirmware, FirmwareChannel } from '@fg2/shared-types/v1';
import { RELEASE_CHANNELS } from '@fg2/shared-types/v1-schemas/firmware-channels.js';
import { useUpdateDevice } from '@/api/devices';
import { FirmwareChanges, FirmwareChangesSheet } from '@/ui/FirmwareChanges';
import { useLog } from '@/log/log-context';
import { LeaveGuard } from '@/screens/grow/scheme/LeaveGuard';
import { ageLabel } from '@/ui/age';
import { Unsaved } from '@/ui/Asking';
import { Named } from '@/ui/Help';
import { Refused } from '@/ui/PageState';
import { Switch } from '@/ui/Switch';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { UpdateButton } from './DeviceActions';
import { buildName, useFirmware } from './firmware-builds';
import { PinSheet } from './FirmwarePin';
import styles from './DevicePage.module.css';

/**
 * A device's firmware, on its own page: what it runs, what it owes or is
 * offered, and where its updates come from.
 *
 * The build is named by when it was made (`buildDay`). One switch says whether
 * the device updates itself: on, it follows a release channel chosen beside
 * it; off (the channel `manual`), it stays on its build until one is installed
 * here, which asks first, because the device restarts with it.
 *
 * Switch and channel are a draft until they are saved: following a channel
 * installs its build within seconds, an older one included, so the card first
 * says what that changes. For the same reason a save has no way back in its
 * toast - that would install yet another build, unseen.
 */
export function FirmwareCard({ device, offline, mayManage }: { device: Device; offline: boolean; mayManage: boolean }) {
  const { t } = useTranslation();
  const now = useNow();
  const { tell } = useLog();
  const firmware = useFirmware(device);
  const update = useUpdateDevice(device.id);
  const channelId = useId();
  const saved = device.firmware.channel;
  const [draft, setDraft] = useState<FirmwareChannel | null>(null);
  const channel = draft ?? saved;
  const changed = channel !== saved;
  const toggle = useRef<HTMLButtonElement>(null);
  const auto = channel !== 'manual';
  const maySet = mayManage;

  const runs = firmware.running ? (
    t('devices.panel.firmwareFrom', { day: firmware.madeOn(firmware.running) })
  ) : firmware.isPending ? (
    t('home.waiting')
  ) : firmware.isError ? (
    // A read that failed is not a build nobody knows, so it does not say the same.
    <>
      {t('devices.buildUnread')}{' '}
      <button type="button" className={ui.chip} onClick={firmware.refetch}>
        {t('home.retry')}
      </button>
    </>
  ) : (
    t('devices.panel.firmwareUnknown')
  );

  // What is on its way or waiting, one line: an update told and not back yet, one that did not take, or a newer build.
  // A device never heard reports no build and installs none, whatever its rollout names.
  const next =
    firmware.owedId && device.state.lastSeenAt
      ? device.state.updateFailedAt
        ? t('devices.panel.updateFailed', { ago: t('devices.ago', { age: ageLabel(device.state.updateFailedAt, now) }) })
        : t('devices.panel.updateOwed')
      : firmware.offered
        ? t('device.firmware.there', { day: firmware.madeOn(firmware.offered) })
        : firmware.coming
          ? t('device.firmware.coming', { day: firmware.madeOn(firmware.coming) })
          : null;

  // A choice made while a save is on its way waits for its answer.
  const choose = (to: FirmwareChannel) => {
    if (update.isPending) return;
    update.reset();
    setDraft(to);
  };
  // The answers go with the draft, so the focus one of them holds goes back to the setting they were about.
  const settle = (answer: HTMLElement) => {
    if (document.activeElement === answer) toggle.current?.focus({ preventScroll: true });
    setDraft(null);
  };
  // The channel alone: the build it is to run stays the server's, which the rollout may have moved since this page last read it.
  const save = async (answer: HTMLElement) => {
    if (update.isPending) return;
    try {
      await update.mutateAsync({ firmware: { channel } });
      settle(answer);
      tell({ label: t(`device.firmware.told.${channel}`), undo: null, from: `firmware-${device.id}` });
    } catch {
      // Said under the controls, from the write that refused.
    }
  };

  return (
    <section className={`${ui.card} ${styles.card}`} aria-labelledby={`${channelId}-title`}>
      <h2 className={styles.cardTitle} id={`${channelId}-title`}>
        {t('devices.panel.firmware')}
      </h2>
      <div className={styles.firmwareRuns}>
        <span className={styles.firmwareText}>
          {runs}
          {next ? <span className={styles.rowLine}>{next}</span> : null}
        </span>
        <UpdateButton device={device} offline={offline} label={t('device.firmware.updateNow')} />
      </div>

      {maySet ? (
        <>
          <div className={styles.setting}>
            <span className={styles.settingName}>
              <Named label={t('autoUpdate.label')} topic="firmwareChannel" />
            </span>
            <Switch
              ref={toggle}
              label={t('autoUpdate.label')}
              on={auto}
              onChange={on => choose(!on ? 'manual' : saved === 'manual' ? 'stable' : saved)}
            />
          </div>
          {auto ? (
            <label className={styles.setting} htmlFor={channelId}>
              <span className={styles.settingName}>
                <Named label={t('updateChannel.label')} topic="advanced.updateChannel" />
              </span>
              <select
                id={channelId}
                className={`${ui.input} ${styles.select}`}
                value={channel}
                onChange={event => choose(event.target.value as FirmwareChannel)}
              >
                {RELEASE_CHANNELS.map(one => (
                  <option key={one} value={one}>
                    {t(`updateChannel.${one}`)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {changed ? (
            <LeaveGuard dirty asking={held => <Unsaved onDiscard={held.proceed} onStay={held.stay} />}>
              <ChannelDraft
                device={device}
                firmware={firmware}
                channel={channel}
                busy={update.isPending}
                error={update.error}
                onSave={answer => void save(answer)}
                onDiscard={answer => {
                  update.reset();
                  settle(answer);
                }}
              />
            </LeaveGuard>
          ) : null}
          {!auto && !changed && device.classId !== null ? <VersionPick device={device} offline={offline} firmware={firmware} /> : null}
        </>
      ) : (
        <p className={ui.note}>{t(`devices.panel.channel.${device.firmware.channel}`)}</p>
      )}
    </section>
  );
}

/**
 * What saving the chosen channel does to the device's firmware, and the save:
 * the channel's current build against the one the device runs. Leaving the
 * channels installs nothing, but does not call back a build already asked for.
 */
function ChannelDraft({
  device,
  firmware,
  channel,
  busy,
  error,
  onSave,
  onDiscard,
}: {
  device: Device;
  firmware: ReturnType<typeof useFirmware>;
  channel: FirmwareChannel;
  busy: boolean;
  error: unknown;
  /** Both are handed the button that was used. */
  onSave: (answer: HTMLElement) => void;
  onDiscard: (answer: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  // The build whose own notes were asked for, by its name in the changes.
  const [shown, setShown] = useState<string | null>(null);
  const head = firmware.headOf(channel);
  const installs = head !== null && head.id !== device.state.firmwareId;
  // Following a channel can only be judged by its builds; leaving them all needs none.
  const unread = channel !== 'manual' && !head && (firmware.isPending || firmware.isError);

  return (
    <>
      <div className={styles.pickChanges}>
        {unread ? (
          <p className={ui.note}>
            {firmware.isPending ? (
              t('home.waiting')
            ) : (
              <>
                {t('firmware.changes.unread')}{' '}
                <button type="button" className={ui.chip} onClick={firmware.refetch}>
                  {t('home.retry')}
                </button>
              </>
            )}
          </p>
        ) : installs ? (
          <>
            <FirmwareChanges deviceId={device.id} firmwareId={head.id} runningId={device.state.firmwareId} onBuild={setShown} />
            <p className={`${ui.note} ${styles.draftNote}`}>{t('device.firmware.draft.installs')}</p>
          </>
        ) : (
          <p className={ui.note}>
            {t(
              channel !== 'manual'
                ? 'device.firmware.draft.same'
                : firmware.owedId
                  ? 'device.firmware.draft.staysAfter'
                  : 'device.firmware.draft.stays',
            )}
          </p>
        )}
      </div>
      <Refused error={error} />
      <div className={ui.wrap}>
        <button
          type="button"
          className={`${ui.button} ${ui.primary}`}
          disabled={unread}
          aria-disabled={busy || undefined}
          onClick={event => onSave(event.currentTarget)}
        >
          {t('device.firmware.draft.save')}
        </button>
        <button
          type="button"
          className={ui.button}
          aria-disabled={busy || undefined}
          onClick={event => (busy ? undefined : onDiscard(event.currentTarget))}
        >
          {t('asking.discard')}
        </button>
      </div>
      {shown ? <FirmwareChangesSheet deviceId={device.id} firmwareId={shown} range={{ since: 'own' }} onClose={() => setShown(null)} /> : null}
    </>
  );
}

/**
 * The build a device whose updates are off is put on by hand, picked from what
 * its list offers. Installing is an update like any other: it waits for a
 * device that is not heard.
 */
function VersionPick({ device, offline, firmware }: { device: Device; offline: boolean; firmware: ReturnType<typeof useFirmware> }) {
  const { t } = useTranslation();
  // The build it runs stands chosen when updates are switched off: that is where the device stays until somebody picks another.
  const [picked, setPicked] = useState(device.state.firmwareId ?? '');
  const [asking, setAsking] = useState(false);
  // The build whose own notes were asked for, by its name in the changes below.
  const [shown, setShown] = useState<string | null>(null);
  const builds = [...firmware.builds].sort((one, other) => other.createdAt.localeCompare(one.createdAt));
  // A running build the list does not carry - past its first page, or one the cloud does not hold - is still named, so the choice shows it.
  const unlisted =
    device.state.firmwareId && !firmware.isPending && !builds.some(one => one.id === device.state.firmwareId) ? device.state.firmwareId : null;
  const build = builds.find(one => one.id === picked) ?? null;
  const label = (one: DeviceFirmware) =>
    [
      buildName(one),
      firmware.madeOn(one),
      one.id === device.state.firmwareId ? t('firmwarePin.running') : null,
      one.channels.length > 0
        ? t('firmwarePin.current', { channels: one.channels.map(channel => t(`updateChannel.${channel}`)).join(', ') })
        : one.wasStable
          ? t('firmwarePin.wasStable')
          : null,
    ]
      .filter(Boolean)
      .join(' · ');

  // A class without a single build has nothing to pick from, and says so without a list to open.
  if (!firmware.isPending && !firmware.isError && builds.length === 0) return <p className={ui.note}>{t('firmwarePin.none')}</p>;

  return (
    <>
      <div className={styles.setting} data-wraps>
        <span className={styles.settingName}>
          <Named label={t('firmwarePin.label')} topic="advanced.firmwarePin" />
        </span>
        <span className={styles.pick}>
          <select
            className={`${ui.input} ${styles.select}`}
            aria-label={t('firmwarePin.label')}
            value={picked}
            disabled={builds.length === 0}
            onChange={event => setPicked(event.target.value)}
          >
            <option value="">{t(firmware.isPending ? 'home.waiting' : builds.length === 0 ? 'firmwarePin.none' : 'firmwarePin.pick')}</option>
            {unlisted ? <option value={unlisted}>{[unlisted.slice(0, 8), t('firmwarePin.running')].join(' · ')}</option> : null}
            {builds.map(one => (
              <option key={one.id} value={one.id}>
                {label(one)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={ui.button}
            disabled={!build || build.id === device.state.firmwareId}
            aria-disabled={offline || undefined}
            onClick={() => (offline ? undefined : setAsking(true))}
          >
            {t('firmwarePin.install')}
          </button>
        </span>
      </div>
      {firmware.isError ? <p className={ui.note}>{t('devices.buildUnread')}</p> : null}
      {/* What the chosen build changes against the one the device runs: what you get, or - going back - what you lose. */}
      {build && build.id !== device.state.firmwareId ? (
        <div className={styles.pickChanges}>
          <FirmwareChanges deviceId={device.id} firmwareId={build.id} runningId={device.state.firmwareId} onBuild={setShown} />
        </div>
      ) : null}
      {shown ? <FirmwareChangesSheet deviceId={device.id} firmwareId={shown} range={{ since: 'own' }} onClose={() => setShown(null)} /> : null}
      {asking && build ? <PinSheet device={device} build={build} onClose={() => setAsking(false)} /> : null}
    </>
  );
}
