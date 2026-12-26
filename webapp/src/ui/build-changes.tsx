import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { EntryFirmware } from '@fg2/shared-types/v1';
import type { ChangesSince } from '@/api/news';
import { useSession } from '@/api/session';
import { shortBuild } from './builds';
import { FirmwareChangesSheet } from './FirmwareChanges';
import styles from './build-changes.module.css';

/**
 * What a device's line says about its build, as facts of the line: the build,
 * and on a finished update "What changed" against the build the device ran
 * before. With `links` the build opens its own change notes - only for
 * somebody signed in: a share link's reader is not answered a device's builds.
 * `sheet` is what a tap opened, drawn beside the facts.
 */
export const useBuildChanges = (
  deviceId: string | null,
  firmware: EntryFirmware | null,
  links: boolean,
): { facts: ReactNode[]; sheet: ReactNode } => {
  const { t } = useTranslation();
  const { user } = useSession();
  const [asked, setAsked] = useState<ChangesSince | null>(null);
  if (!firmware) return { facts: [], sheet: null };

  const name = t('news.build', { build: shortBuild(firmware.version) });
  if (!links || !user || !deviceId) {
    return {
      facts: [
        <span key="build" className={styles.build} title={firmware.version}>
          {name}
        </span>,
      ],
      sheet: null,
    };
  }

  return {
    facts: [
      <button key="build" type="button" className={styles.link} title={firmware.version} onClick={() => setAsked({ since: 'own' })}>
        {name}
      </button>,
      firmware.previousId ? (
        <button key="changed" type="button" className={styles.changed} onClick={() => setAsked({ since: 'previous', previous: firmware.previousId })}>
          {t('news.whatChanged')}
        </button>
      ) : null,
    ],
    sheet: asked ? (
      <FirmwareChangesSheet key={asked.since} deviceId={deviceId} firmwareId={firmware.id} range={asked} onClose={() => setAsked(null)} />
    ) : null,
  };
};
