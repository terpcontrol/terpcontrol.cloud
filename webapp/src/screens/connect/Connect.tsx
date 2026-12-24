import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useAskingClient, useAuthorizeClient } from '@/api/api-tokens';
import { ApiError } from '@/api/problem';
import { session, useSession } from '@/api/session';
import { Logo } from '@/ui/Logo';
import { LoadFailed, Refused, Waiting } from '@/ui/PageState';
import { Choice, Choices } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
// A front door like the sign-in page's and the error page's: one card in the middle, with the logo the bar would have carried.
import frame from '@/app/RouteError.module.css';
import { leaveFor } from './leave';
import { requestOf } from './request';
import styles from './Connect.module.css';

/**
 * Where a program asks for a key to this account: the API page, the Garmin
 * widget or an AI assistant start the sign-in flow on the server, which sends the browser here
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
 *
 * An AI assistant registered itself, so its name is only what it says it is:
 * the page says that, with the address the answer goes to, which is what the
 * server holds it to. And it is asked for one thing more - whether it may
 * change anything or only look - because it acts by itself, on a heater and
 * a lamp, where the others do what somebody has just tapped.
 */
export function Connect() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { user } = useSession();
  const asked = requestOf(params);
  const authorize = useAuthorizeClient();
  const assistant = asked !== null && asked.known === null;
  const asking = useAskingClient(assistant && user?.isDemo !== true ? asked.body.clientId : null);
  const [mayChange, setMayChange] = useState(asked?.asksToChange ?? true);
  // Answered, the browser is on its way to the client: nothing more is asked on this page.
  const busy = authorize.isPending || authorize.isSuccess;

  // A page that hands out a key to the account is not answered inside another site's frame, where a click on
  // "Allow" could be lured out of somebody (clickjacking). The worker serves the page, so no header would reach it.
  // An assistant the server does not know is no failure to try again: the link is stale or was tampered with.
  if (!asked || window.top !== window.self || (asking.error instanceof ApiError && asking.error.status === 404)) {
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

  // An address that opens an app leaves the browser on this page, which would go on asking what has been answered.
  if (authorize.data && !/^https?:/i.test(authorize.data.redirectTo)) {
    return <Done address={authorize.data.redirectTo} />;
  }

  const answer = (allow: boolean) =>
    authorize.mutate(
      { ...asked.body, ...(assistant ? { access: mayChange ? ('write' as const) : ('read' as const) } : {}), allow },
      { onSuccess: ({ redirectTo }) => leaveFor(redirectTo) },
    );

  // Nobody is asked about a program whose name is not known yet.
  if (assistant && user?.isDemo !== true && !asking.data) {
    return <Frame title={t('connect.title')}>{asking.isPending ? <Waiting lines={3} /> : <LoadFailed read={asking} />}</Frame>;
  }

  return (
    <Frame title={t('connect.title')}>
      <p className={styles.asks}>
        {asked.known !== null
          ? t(`connect.asks.${asked.known}`)
          : asking.data
            ? t('connect.asks.assistant', { name: asking.data.name })
            : t('connect.asks.someAssistant')}
      </p>
      <p className={styles.said}>
        {asked.host === null ? (
          t(assistant ? 'connect.backToProgram' : 'connect.backToApp')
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
          {assistant ? (
            <>
              <p className={styles.said}>{t('connect.claimed')}</p>
              <Choices label={t('connect.access.label')}>
                <Choice chosen={mayChange} disabled={busy} onChoose={() => setMayChange(true)}>
                  {t('connect.access.write')}
                </Choice>
                <Choice chosen={!mayChange} disabled={busy} onChoose={() => setMayChange(false)}>
                  {t('connect.access.read')}
                </Choice>
              </Choices>
              <p className={styles.said}>{t(mayChange ? 'connect.access.writeSays' : 'connect.access.readSays')}</p>
              <p className={styles.said}>{t('connect.assistantEnds')}</p>
            </>
          ) : (
            <>
              <p className={styles.said}>{t('connect.token')}</p>
              <p className={styles.said}>{t('connect.opens')}</p>
            </>
          )}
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

function Done({ address }: { address: string }) {
  const { t } = useTranslation();
  const said = useRef<HTMLParagraphElement>(null);
  // The button that was pressed is gone, and the focus with it: this is what is read next.
  useEffect(() => said.current?.focus(), []);

  return (
    <Frame title={t('connect.done.title')}>
      <p ref={said} tabIndex={-1} className={styles.said}>
        {t('connect.done.why')}
      </p>
      <div className={frame.actions}>
        <a href={address} className={ui.button}>
          {t('connect.done.open')}
        </a>
      </div>
    </Frame>
  );
}
