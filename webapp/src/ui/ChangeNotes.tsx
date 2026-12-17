import { useTranslation } from 'react-i18next';
import type { ChangeNote } from '@fg2/shared-types/v1';
import { notesInOrder } from '@/screens/me/news/news-rules';
import ui from './ui.module.css';
import styles from './ChangeNotes.module.css';

/**
 * Change notes as growers read them: what matters first and marked, what has to
 * be done once on a line of its own. The notes are written in English for every
 * language and shown as they came; only the words around them are the app's.
 */
export function ChangeNotes({ notes }: { notes: readonly ChangeNote[] }) {
  const { t } = useTranslation();

  return (
    <ul className={styles.notes}>
      {notesInOrder(notes).map(note => (
        <li key={note.id} className={note.important ? `${styles.note} ${styles.important}` : styles.note}>
          {note.important ? <span className={ui.visuallyHidden}>{`${t('news.important')}: `}</span> : null}
          <span lang="en">{note.text}</span>
          {note.action ? (
            <span className={styles.action} lang="en">
              {note.action}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
