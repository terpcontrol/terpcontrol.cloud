import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useAuthorizeClient } from '@/api/api-tokens';
import { session, useSession } from '@/api/session';
import { Logo } from '@/ui/Logo';
import { Refused } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
// A front door like the sign-in page's and the error page's: one card in the middle, with the logo the bar would have carried.
import frame from '@/app/RouteError.module.css';
import { leaveFor } from './leave';
import { requestOf } from './request';
import styles from './Connect.module.css';

/**
 * Where a program asks for a key to this account: the API page or the Garmin
 * widget start the sign-in flow on the server, which sends the browser here
 * with the request in the query - and through sign-in first, where nobody is
 * signed in, with the query kept.
 *
 * The page says who asks, where the browser goes back to, and what the
 * program gets: a token of its own, which opens what a session opens except
 * the account's security, and which is revoked under Ich › API-Tokens. Either
 * answer goes to the server, which names the address to go on to - the
 * client's, with the code or the refusal - and the page hands the browser
 * over. A request that names no client this app knows has nobody to ask
 * about, and the demo has no account a token could belong to.
 */
export function Connect() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { user } = useSession();
  const asked = requestOf(params);
  const authorize = useAuthorizeClient();
  // Answered, the browser is on its way to the client: nothing more is asked on this page.
  const busy = authorize.isPending || authorize.isSuccess;

  // A page that hands out a key to the account is not answered inside another site's frame, where a click on
  // "Allow" could be lured out of somebody (clickjacking). The worker serves the page, so no header would reach it.
  if (!asked || window.top !== window.self) {
    return (
      <Frame title={t('connect.broken.title')}>
        <p className={ui.problem} role="alert">
          {t('connect.broken.why')}
        </p>
        <div className={frame.actions}>
          <Link to="/" className={ui.button}>
            {t('connect.toStart')}
          </Link>
        </div>
      </Frame>
    );
  }

  const answer = (allow: boolean) => authorize.mutate({ ...asked.body, allow }, { onSuccess: ({ redirectTo }) => leaveFor(redirectTo) });

  return (
    <Frame title={t('connect.title')}>
      <p className={styles.asks}>{t(`connect.asks.${asked.body.clientId}`)}</p>
      <p className={styles.said}>
        {asked.host === null ? (
          t('connect.backToApp')
        ) : (
          <>
            {t('connect.back')} <strong className={styles.host}>{asked.host}</strong>
          </>
        )}
      </p>
      {user?.isDemo ? (
        <>
          <p className={ui.problem} role="alert">
            {t('connect.demo')}
          </p>
          <div className={frame.actions}>
            <button type="button" className={`${ui.button} ${ui.primary}`} onClick={() => void session.logOut()}>
              {t('connect.signIn')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className={styles.said}>{t('connect.token')}</p>
          <p className={styles.said}>{t('connect.opens')}</p>
          <Refused error={authorize.error} />
          <div className={frame.actions}>
            <button type="button" className={`${ui.button} ${ui.primary}`} disabled={busy} onClick={() => answer(true)}>
              {t('connect.allow')}
            </button>
            <button type="button" className={ui.button} disabled={busy} onClick={() => answer(false)}>
              {t('connect.cancel')}
            </button>
          </div>
        </>
      )}
    </Frame>
  );
}

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={frame.screen}>
      <div className={frame.wordmark} aria-hidden>
        <Logo />
      </div>
      <h1 className={frame.title}>{title}</h1>
      {children}
    </section>
  );
}
