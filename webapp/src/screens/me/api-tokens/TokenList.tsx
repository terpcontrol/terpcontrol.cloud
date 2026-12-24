import type { DateTime } from 'luxon';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiToken } from '@fg2/shared-types/v1';
import { useApiTokens, useRenameApiToken, useRevokeApiToken } from '@/api/api-tokens';
import { itemsOf } from '@/api/pages';
import { useLog } from '@/log/log-context';
import { spokenAgo } from '@/ui/age';
import { Asking } from '@/ui/Asking';
import { Facts } from '@/ui/Facts';
import { LoadFailed, Refused, Waiting } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { calendarDay, useZone } from '@/ui/zone';
import parts from '../parts.module.css';
import styles from './ApiTokens.module.css';

/** The longest name the server takes, trimmed. */
export const NAME_MAX = 60;

/**
 * The tokens of one kind, newest page first as the server hands them over: the
 * keys of programs on API-Tokens, the ones of AI assistants on their own page.
 */
export function TokenList({ assistants, label, none }: { assistants: 'only' | 'none'; label: string; none: ReactNode }) {
  const { t } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const tokens = useApiTokens(assistants);

  if (tokens.isPending) return <Waiting lines={2} />;
  if (!tokens.data) return <LoadFailed read={tokens} />;

  const rows = itemsOf(tokens.data);
  if (rows.length === 0) return none;

  return (
    <section className={`${ui.card} ${ui.stack3} ${styles.tokens}`}>
      <ul className={styles.list} aria-label={label}>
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
 * the client it was handed to - of an assistant instead whether it may change
 * things, since the page it is on says who holds it -, when it was made and when it was last used.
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
              token.client === 'mcp' ? t(`me.assistants.access.${token.access}`) : t(`me.apiTokens.client.${token.client}`),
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
          note={t(token.client === 'mcp' ? 'me.assistants.revokeAsk' : 'me.apiTokens.revokeAsk', { name: token.name })}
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
