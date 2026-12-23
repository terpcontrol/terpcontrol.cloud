import { Bell, MessageSquareText, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useFeedback } from '@/app/feedback';
import { Logo } from '@/ui/Logo';
import { useBell } from './bell';
import { PlaceChoice } from './PlaceChoice';
import styles from './TopBar.module.css';

/**
 * The phone's header: the logo's mark, the chosen place on the pages that are
 * about it, the feedback button where the install loads a feedback widget, the bell and the way to Ich. The bell
 * carries a dot while something is open and nothing at all while nothing is, so it reads as quiet rather than as a
 * zero; the link says the count, for anybody who cannot see the dot.
 */
export function TopBar({ wide = false }: { wide?: boolean }) {
  const { t } = useTranslation();
  const bell = useBell();
  const feedback = useFeedback();

  return (
    <header className={styles.bar} data-wide={wide || undefined} data-print="omit">
      <Link to="/" className={styles.wordmark}>
        <Logo />
      </Link>
      <PlaceChoice />
      {feedback ? (
        <button type="button" className={styles.action} onClick={feedback} aria-label={t('shell.feedbackHint')} title={t('shell.feedbackHint')}>
          <MessageSquareText size={22} strokeWidth={2} aria-hidden />
        </button>
      ) : null}
      <Link to="/alerts" className={styles.action} aria-label={bell ? t(bell.key, { count: bell.count }) : t('shell.alerts')}>
        <Bell size={22} strokeWidth={2} aria-hidden />
        {bell ? <span className={styles.dot} data-kind={bell.kind} aria-hidden /> : null}
      </Link>
      <Link to="/me" className={styles.action} aria-label={t('shell.account')}>
        <UserRound size={22} strokeWidth={2} aria-hidden />
      </Link>
    </header>
  );
}
