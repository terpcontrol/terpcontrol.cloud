import { KeyRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiTokenCreated } from '@fg2/shared-types/v1';
import { API_DOCS_URL, useCreateApiToken } from '@/api/api-tokens';
import { CopyButton } from '@/ui/CopyButton';
import { Help } from '@/ui/Help';
import { NothingHere, Refused } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { MePage, Row } from '../parts';
import parts from '../parts.module.css';
import { NAME_MAX, TokenList } from './TokenList';
import styles from './ApiTokens.module.css';

/**
 * Ich › API-Tokens: the keys this account has handed to programs, and a new
 * one. A token opens the account as a session does, except what keeps the
 * account itself, and it never runs out - so the list says of each who got it
 * and when it was last used, which is how a key nobody needs any more is
 * found and revoked. An AI assistant's token is on the page of its own
 * (`me/assistants`), where the address it was given stands.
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
      <TokenList assistants="none" label={t('me.apiTokens.list')} none={<NothingHere icon={KeyRound}>{t('me.apiTokens.none')}</NothingHere>} />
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
