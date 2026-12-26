import { useTranslation } from 'react-i18next';
import type { Device, Entry } from '@fg2/shared-types/v1';
import { useFirmwareInstalls } from '@/api/entries';
import { itemsOf } from '@/api/pages';
import { entryDetail } from '@/i18n/device-message';
import { sinceLabel } from '@/ui/age';
import { useBuildChanges } from '@/ui/build-changes';
import { Facts } from '@/ui/Facts';
import { Fold } from '@/ui/Fold';
import { Line, Lines } from '@/ui/Lines';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { useZone } from '@/ui/zone';

/**
 * The versions the device has installed, folded until somebody asks: the
 * diary's lines of finished updates, newest first, each with what it changed.
 */
export function FirmwareInstalls({ device }: { device: Device }) {
  const { t } = useTranslation();

  return (
    <Fold title={t('firmware.installs.title')}>
      <Installs device={device} />
    </Fold>
  );
}

function Installs({ device }: { device: Device }) {
  const { t } = useTranslation();
  const installs = useFirmwareInstalls(device.id, device.state.firmwareId);
  const entries = itemsOf(installs.data);

  if (installs.isPending) return <p className={ui.note}>{t('home.waiting')}</p>;
  if (!installs.data) {
    return (
      <p className={ui.note}>
        {t('firmware.installs.unread')}{' '}
        <button type="button" className={ui.chip} onClick={() => void installs.refetch()}>
          {t('home.retry')}
        </button>
      </p>
    );
  }
  if (entries.length === 0) return <p className={ui.note}>{t('firmware.installs.none')}</p>;

  return (
    <>
      <Lines>
        {entries.map(entry => (
          <Install key={entry.id} entry={entry} />
        ))}
      </Lines>
      {installs.hasNextPage ? (
        <button
          type="button"
          className={ui.button}
          aria-disabled={installs.isFetchingNextPage || undefined}
          onClick={() => (installs.isFetchingNextPage ? undefined : void installs.fetchNextPage())}
        >
          {t(installs.isFetchingNextPage ? 'home.waiting' : 'firmware.installs.earlier')}
        </button>
      ) : null}
    </>
  );
}

function Install({ entry }: { entry: Entry }) {
  const { i18n } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const { facts, sheet } = useBuildChanges(entry.deviceId, entry.firmware, true);

  return (
    <Line stamp={sinceLabel(entry.occurredAt, now, zone)}>
      {/* A line from before lines named their build says the two in its own words. */}
      <Facts facts={facts.length > 0 ? facts : [entryDetail(i18n, entry)]} />
      {sheet}
    </Line>
  );
}
