import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { onReleaseWaits, releaseWaits } from './release-hold';
import styles from './ReleaseWaits.module.css';
import ui from './ui.module.css';

/**
 * Said where a new release has been waiting for a form for a while (`app/update.ts`): on the page, and in an open sheet,
 * which nothing behind it can be reached from. The button says what it costs, so it asks nothing.
 */
export function ReleaseWaits() {
  const { t } = useTranslation();
  if (!useSyncExternalStore(onReleaseWaits, releaseWaits)) return null;

  return (
    <div className={`${ui.wrap} ${styles.waits}`} role="status">
      <span className={ui.note}>{t('shell.release.ready')}</span>
      <button type="button" className={ui.chip} onClick={() => window.location.reload()}>
        {t('shell.release.reload')}
      </button>
    </div>
  );
}
