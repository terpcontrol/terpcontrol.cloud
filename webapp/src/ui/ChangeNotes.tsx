import { useTranslation } from 'react-i18next';
import type { ChangeNote } from '@fg2/shared-types/v1';
import { notesInOrder } from './builds';
import styles from './ChangeNotes.module.css';

/**
 * Change notes as growers read them, one tight row each: what kind of change
 * it is in a narrow column, the words beside it. What matters comes first and
 * is marked, what has to be done once stands on a line of its own. The notes
 * are written in English for every language and shown as they came; only the
 * words around them are the app's. `lost` draws them as what goes away.
 */
export function ChangeNotes({ notes, lost = false }: { notes: readonly ChangeNote[]; lost?: boolean }) {
  const { t } = useTranslation();

  return (
    <ul className={styles.notes} data-lost={lost || undefined}>
      {notesInOrder(notes).map(note => (
        <li key={note.id} className={styles.note} data-important={note.important || undefined}>
          <span className={styles.kind}>{note.important ? t('news.important') : t(`news.type.${note.type}`)}</span>
          <span className={styles.words}>
            <span lang="en">{note.text}</span>
            {note.action ? (
              <span className={styles.action}>
                {`${t('news.action')}: `}
                <span lang="en">{note.action}</span>
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
