import { useTranslation } from 'react-i18next';
import type { ChangeNote } from '@fg2/shared-types/v1';
import { notesInOrder, wordsIn } from './builds';
import styles from './ChangeNotes.module.css';

/**
 * Change notes as growers read them, one tight row each: what kind of change
 * it is in a narrow column, the words beside it. What matters comes first and
 * is marked, what has to be done once stands on a line of its own. A note
 * reads in the app's language, and in English where it has no translation.
 * `lost` draws them as what goes away.
 */
export function ChangeNotes({ notes, lost = false }: { notes: readonly ChangeNote[]; lost?: boolean }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;

  return (
    <ul className={styles.notes} data-lost={lost || undefined}>
      {notesInOrder(notes).map(note => {
        const { text, action } = wordsIn(note, language);
        return (
          <li key={note.id} className={styles.note} data-important={note.important || undefined}>
            <span className={styles.kind}>{note.important ? t('news.important') : t(`news.type.${note.type}`)}</span>
            <span className={styles.words}>
              <span lang={text.lang}>{text.words}</span>
              {action ? (
                <span className={styles.action}>
                  {`${t('news.action')}: `}
                  <span lang={action.lang}>{action.words}</span>
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
