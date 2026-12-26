import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Fold } from '../Fold';
import styles from './Advanced.module.css';

/**
 * "Erweitert": what almost nobody changes, folded under its label wherever a
 * form has such a part. What stands in it is drawn only while it is open, so
 * a field nobody sees is never the one a save trips over; `open` is for a form
 * whose folded part already holds something.
 */
export function AdvancedFold({ open = false, children }: { open?: boolean; children: ReactNode }) {
  const { t } = useTranslation();

  return (
    <Fold title={t('advanced.title')} open={open}>
      <div className={styles.items}>{children}</div>
    </Fold>
  );
}
