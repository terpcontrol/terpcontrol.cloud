import { KeyRound } from 'lucide-react';
import { type DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiToken, ApiTokenCreated } from '@fg2/shared-types/v1';
import { API_DOCS_URL, useApiTokens, useCreateApiToken, useRenameApiToken, useRevokeApiToken } from '@/api/api-tokens';
import { itemsOf } from '@/api/pages';
import { useLog } from '@/log/log-context';
import { spokenAgo } from '@/ui/age';
import { Asking } from '@/ui/Asking';
import { CopyButton } from '@/ui/CopyButton';
import { Facts } from '@/ui/Facts';
import { Help } from '@/ui/Help';
import { LoadFailed, NothingHere, Refused, Waiting } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { calendarDay, useZone } from '@/ui/zone';
import { MePage, Row } from '../parts';
import parts from '../parts.module.css';
import styles from './ApiTokens.module.css';

/** The longest name the server takes, trimmed. */
const NAME_MAX = 60;

/**
 * Ich › API-Tokens: the keys this account has handed to programs, and a new
 * one. A token opens the account as a session does, except what keeps the
 * account itself, and it never runs out - so the list says of each who got it
 * and when it was last used, which is how a key nobody needs any more is
 * found and revoked.
 *
 * The secret is the server's answer to the one request that made it and is
 * stored nowhere, here included: it stands under the row that made it until
 * it is put away, and nothing brings it back. That is said beside it, before
 * anybody has the chance to lose it.
 */
export function ApiTokens() {
  const { t } = useTranslation();

  return (
    <MePage title={t('me.apiTokens.title')} demo={t('me.apiTokens.demo')}>
      <p className={`${ui.note} ${styles.intro}`}>
        {t('me.apiTokens.intro')} <DocsLink />
      </p>
      <span className="label">
        {t('me.apiTokens.list')}
        <Help topic="apiTokens" />
      </span>
      <Tokens />
      <NewToken />
    </MePage>
  );
}

/** The API's own page, where a token is tried out; it is another site, so it opens beside the app. */
function DocsLink() {
  const { t } = useTranslation();

  return (
    <a href={API_DOCS_URL} target="_blank" rel="noreferrer" className={styles.docs}>
      {t('me.apiTokens.docs')}
    </a>
  );
}

function Tokens() {
  const { t } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const tokens = useApiTokens();

  if (tokens.isPending) return <Waiting lines={2} />;
  if (!tokens.data) return <LoadFailed read={tokens} />;

  const rows = itemsOf(tokens.data);
  if (rows.length === 0) return <NothingHere icon={KeyRound}>{t('me.apiTokens.none')}</NothingHere>;

  return (
    <section className={`${ui.card} ${ui.stack3} ${styles.tokens}`}>
      <ul className={styles.list} aria-label={t('me.apiTokens.list')}>
        {rows.map(token => (
          <TokenRow key={token.id} token={token} now={now} zone={zone} />
        ))}
      </ul>
      {tokens.hasNextPage ? (
        <button type="button" className={ui.chip} disabled={tokens.isFetchingNextPage} onClick={() => void tokens.fetchNextPage()}>
          {t('me.account.sessions.more')}
        </button>
      ) : null}
    </section>
  );
}

/**
 * One token: its name, then what tells it apart - the start of its secret,
 * the client it was handed to, when it was made and when it was last used.
 * The name is changed in place and answered with the way back; revoking asks
 * first, in the row, because the program holding the key stops working and
 * nothing starts it again.
 */
function TokenRow({ token, now, zone }: { token: ApiToken; now: DateTime; zone: string | null }) {
  const { t } = useTranslation();
  const { tell } = useLog();
  const rename = useRenameApiToken();
  const revoke = useRevokeApiToken();
  const [doing, setDoing] = useState<'rename' | 'revoke' | null>(null);
  const [typed, setTyped] = useState(token.name);
  const wanted = typed.trim();
  const said = (name: string) => t('me.saved.setting', { what: t('me.apiTokens.name'), value: name });

  const close = () => {
    setDoing(null);
    setTyped(token.name);
    rename.reset();
    revoke.reset();
  };

  return (
    <li className={styles.token}>
      <div className={styles.head}>
        <div className={ui.textColumn}>
          <span className={styles.name}>{token.name}</span>
          <Facts
            className={styles.meta}
            facts={[
              `${token.hint}…`,
              t(`me.apiTokens.client.${token.client}`),
              t('me.apiTokens.created', { date: calendarDay(token.createdAt, zone) }),
              token.lastUsedAt ? t('me.apiTokens.lastUsed', { ago: spokenAgo(token.lastUsedAt, now) }) : t('me.apiTokens.neverUsed'),
            ]}
          />
        </div>
        {doing === null ? (
          <div className={styles.controls}>
            <button
              type="button"
              className={ui.chip}
              aria-label={t('me.apiTokens.renameOne', { name: token.name })}
              onClick={() => {
                // From the name it has now: a rename taken back from its toast left the field on the undone one.
                setTyped(token.name);
                setDoing('rename');
              }}
            >
              {t('me.apiTokens.rename')}
            </button>
            <button
              type="button"
              className={ui.chip}
              aria-label={t('me.apiTokens.revokeOne', { name: token.name })}
              onClick={() => setDoing('revoke')}
            >
              {t('me.apiTokens.revoke')}
            </button>
          </div>
        ) : null}
      </div>

      {doing === 'rename' ? (
        <form
          className={ui.stack3}
          onSubmit={event => {
            event.preventDefault();
            if (wanted === '' || wanted === token.name || rename.isPending) return;
            rename.mutate(
              { id: token.id, name: wanted },
              {
                onSuccess: () => {
                  setDoing(null);
                  tell({ label: said(wanted), undo: () => rename.mutateAsync({ id: token.id, name: token.name }), undone: said(token.name) });
                },
              },
            );
          }}
        >
          <label className={parts.field}>
            <span className="label">{t('me.apiTokens.name')}</span>
            <input className={ui.input} maxLength={NAME_MAX} autoComplete="off" value={typed} onChange={event => setTyped(event.target.value)} />
          </label>
          <div className={ui.wrap}>
            <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={wanted === '' || wanted === token.name || rename.isPending}>
              {rename.isPending ? t('me.account.password.saving') : t('me.account.password.save')}
            </button>
            <button type="button" className={ui.button} onClick={close}>
              {t('me.account.password.cancel')}
            </button>
          </div>
          <Refused error={rename.error} />
        </form>
      ) : null}

      {doing === 'revoke' ? (
        <Asking
          note={t('me.apiTokens.revokeAsk', { name: token.name })}
          yes={t('me.apiTokens.revoke')}
          danger
          busy={revoke.isPending}
          onYes={() => revoke.mutate(token.id, { onSuccess: () => tell({ label: t('me.apiTokens.revoked', { name: token.name }), undo: null }) })}
          onCancel={close}
        >
          <Refused error={revoke.error} />
        </Asking>
      ) : null}
    </li>
  );
}

/**
 * A token made by hand, for a script. The name is all that is asked; the
 * answer is the secret, which replaces the form and stays until it is put away.
 */
function NewToken() {
  const { t } = useTranslation();
  const create = useCreateApiToken();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [made, setMade] = useState<ApiTokenCreated | null>(null);
  const name = typed.trim();

  const close = () => {
    setOpen(false);
    setTyped('');
    create.reset();
  };

  return (
    <Row
      title={t('me.apiTokens.new.title')}
      line={t('me.apiTokens.new.line')}
      below={
        made ? (
          <Secret made={made} onDone={() => setMade(null)} />
        ) : open ? (
          <form
            className={ui.stack3}
            onSubmit={event => {
              event.preventDefault();
              if (name === '' || create.isPending) return;
              create.mutate(name, {
                onSuccess: created => {
                  close();
                  setMade(created);
                },
              });
            }}
          >
            <label className={parts.field}>
              <span className="label">{t('me.apiTokens.name')}</span>
              <input
                className={ui.input}
                maxLength={NAME_MAX}
                autoComplete="off"
                placeholder={t('me.apiTokens.new.placeholder')}
                value={typed}
                onChange={event => setTyped(event.target.value)}
              />
            </label>
            <div className={ui.wrap}>
              <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={name === '' || create.isPending}>
                {create.isPending ? t('me.apiTokens.new.creating') : t('me.apiTokens.new.create')}
              </button>
              <button type="button" className={ui.button} onClick={close}>
                {t('me.account.password.cancel')}
              </button>
            </div>
            <Refused error={create.error} />
          </form>
        ) : null
      }
    >
      {open || made ? null : (
        <button type="button" className={ui.chip} onClick={() => setOpen(true)}>
          {t('me.apiTokens.new.create')}
        </button>
      )}
    </Row>
  );
}

/** The secret, this once: in full and selectable beside its copy, what to do with it, and the way to put it away. */
function Secret({ made, onDone }: { made: ApiTokenCreated; onDone: () => void }) {
  const { t } = useTranslation();
  const said = useRef<HTMLParagraphElement>(null);

  // It replaces the form that was being used, so it is what is read next.
  useEffect(() => said.current?.focus({ preventScroll: true }), []);

  return (
    <div className={ui.stack3}>
      <p className={styles.caution} ref={said} tabIndex={-1}>
        {t('me.apiTokens.secret.once', { name: made.name })}
      </p>
      <div className={styles.secretRow}>
        <code className={styles.secret}>{made.token}</code>
        <CopyButton value={made.token} label={t('me.apiTokens.secret.copy')} />
      </div>
      <p className={ui.note}>
        {t('me.apiTokens.secret.use')} <code className={styles.header}>Authorization: Bearer &lt;token&gt;</code>
      </p>
      <p className={ui.note}>
        <DocsLink />
      </p>
      <div className={ui.wrap}>
        <button type="button" className={ui.button} onClick={onDone}>
          {t('me.apiTokens.secret.done')}
        </button>
      </div>
    </div>
  );
}
