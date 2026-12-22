import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation } from 'react-router';
import { useAccountMe } from '@/api/account';
import { session, useSession } from '@/api/session';
import { TermsGate } from '@/screens/TermsGate';
import { Logo } from '@/ui/Logo';
import ui from '@/ui/ui.module.css';
// The page below stands exactly where the error page does - in place of the
// whole shell, with no bar above it - so it is laid out by the same stylesheet
// rather than by a copy of it.
import styles from './RouteError.module.css';

/**
 * Nothing is decided until the stored refresh token has been tried, or a reload
 * would bounce a signed-in person to the sign-in page for a frame.
 *
 * Trying it has three outcomes rather than two. The session is live, and the
 * screens are drawn. The server said the session is gone, and the sign-in page
 * is where that leads. Or nothing could be asked at all, because the API was
 * restarting or the phone was in a lift - and that is not a sign-out and is not
 * drawn as one: the tokens are still stored and still good, so the page says so
 * and offers to ask again, which after a deploy or a tunnel is all that is
 * needed. The door to the form stays open beside it for whoever would rather
 * type a password than wait.
 *
 * Where that door leads back to is the whole address and not the path alone.
 * What a deep link is about lives in its query - the grow a chart is drawn of,
 * the rule an alert's "Edit rule" chip marks, the tent a grow is to be started
 * in - so carrying the path by itself lands the round trip on the right screen
 * with its subject stripped off, and a link somebody was sent opens on an empty
 * version of what they were sent.
 *
 * What is drawn behind it belongs to one account. Opening the demo from the
 * home replaces the session without passing the sign-in page, so the shell is
 * keyed by the account and drawn anew for the next one: nothing that was read
 * or begun for the last - a query, a line still waiting in the Log sheet - is
 * left on screen or sent with the next one's token.
 *
 * An account the install's terms of use are new to - they were published or
 * changed after it accepted any - sees nothing behind the gate until it has
 * accepted them. The shell is not held back for `/me` to answer: the server
 * names the terms to accept, and the gate closes the moment it does. A demo
 * session has no account and is never asked.
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const { user, restored, unreachable, ended } = useSession();
  const location = useLocation();
  const from = `${location.pathname}${location.search}${location.hash}`;
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    void session.restore();
  }, []);

  const askAgain = () => {
    setAsking(true);
    void session.restore().finally(() => setAsking(false));
  };

  // While an attempt is running the page stays as it is. The store publishes the
  // stored account before it knows whether the session is live, and rendering
  // the shell on that would send every screen behind it to an API that has just
  // refused to answer.
  if (asking || (restored && !user && unreachable)) return <CannotReach asking={asking} onAskAgain={askAgain} from={from} />;
  if (!restored) return <Restoring />;
  if (!user) return <Navigate to="/sign-in" replace state={{ from, ended }} />;
  return (
    <Fragment key={user.id}>
      <UnlessTermsAreNew>{children}</UnlessTermsAreNew>
    </Fragment>
  );
}

function UnlessTermsAreNew({ children }: { children: ReactNode }) {
  const terms = useAccountMe().data?.termsToAccept;

  return terms ? <TermsGate url={terms} /> : children;
}

/** The stored sign-in is being checked. A server that answers at once is told nothing of; past a second the page says what it waits for. */
function Restoring() {
  const { t } = useTranslation();

  return (
    <section className={`${styles.screen} ${styles.late}`}>
      <div className={styles.wordmark} aria-hidden>
        <Logo />
      </div>
      <p className={ui.note} role="status">
        {t('shell.restoring')}
      </p>
    </section>
  );
}

/** What is said instead of the screens when the session could not be checked: that it is kept, and what to do. */
function CannotReach({ asking, onAskAgain, from }: { asking: boolean; onAskAgain: () => void; from: string }) {
  const { t } = useTranslation();

  return (
    <section className={styles.screen}>
      <div className={styles.wordmark} aria-hidden>
        <Logo />
      </div>
      <h1 className={styles.title}>{t('shell.cannotReach.title')}</h1>
      <p className={ui.note} role="alert">
        {t('shell.cannotReach.why')}
      </p>
      <div className={styles.actions}>
        <button type="button" className={ui.button} onClick={onAskAgain} disabled={asking}>
          {t(asking ? 'home.retrying' : 'home.retry')}
        </button>
        <Link to="/sign-in" replace state={{ from }} className={ui.button}>
          {t('shell.cannotReach.signIn')}
        </Link>
      </div>
    </section>
  );
}
