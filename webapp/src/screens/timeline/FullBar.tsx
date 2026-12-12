import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Minimize2 } from 'lucide-react';
import styles from './Timeline.module.css';

/**
 * The one row over Verlauf in full screen: the window and the cursor's instant - the cursor's card is not drawn
 * there, and every panel's head reads the cursor's figures -, the zoom, and the way out.
 */
export function FullBar({ window, stamp, zoom, onClose }: { window: string; stamp: string; zoom: ReactNode; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={styles.fullBar}>
      <p className={styles.window}>
        {window}
        <small>
          {t('timeline.cursor')} · {stamp}
        </small>
      </p>
      <div className={styles.fullZoom} role="group" aria-label={t('timeline.zoomLabel')}>
        {zoom}
      </div>
      <button
        type="button"
        className={styles.navButton}
        aria-label={t('timeline.fullscreen.close')}
        title={t('timeline.fullscreen.close')}
        onClick={onClose}
      >
        <Minimize2 size={20} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}
