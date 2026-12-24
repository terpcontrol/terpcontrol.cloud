import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ui from '@/ui/ui.module.css';
import styles from './Scheme.module.css';

/** Where the grid came from, and whether it is still what that chart says. */
export function BasedOn({
  name,
  edited,
  version,
  onOpen,
  openLabel,
}: {
  name: string;
  edited: boolean;
  version: string | null;
  /** Null for a session that may only look: there is nothing behind the card it could do. */
  onOpen: (() => void) | null;
  openLabel: string;
}) {
  const { t } = useTranslation();
  const inside = (
    <>
      <span>
        {t('grow.scheme.basedOn')} <span className={styles.basedOnName}>{name}</span>
      </span>
      <span className={styles.basedOnAside}>
        {edited ? `${t('grow.edited')} · ` : ''}
        {version ?? ''}
        {onOpen ? <ChevronRight size={14} strokeWidth={1.75} aria-hidden /> : null}
      </span>
    </>
  );

  return onOpen ? (
    <button type="button" className={`${ui.card} ${styles.basedOn}`} onClick={onOpen}>
      {inside}
      <span className={ui.visuallyHidden}>{`, ${openLabel}`}</span>
    </button>
  ) : (
    <section className={`${ui.card} ${styles.basedOn}`}>{inside}</section>
  );
}
