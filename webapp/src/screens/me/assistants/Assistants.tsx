import { Bot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ASSISTANT_URL } from '@/api/api-tokens';
import { CopyButton } from '@/ui/CopyButton';
import { Help } from '@/ui/Help';
import { NothingHere } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { TokenList } from '../api-tokens/TokenList';
import tokens from '../api-tokens/ApiTokens.module.css';
import { MePage, Row } from '../parts';

/**
 * Ich › KI-Assistenten: the address an assistant such as Claude or ChatGPT is
 * given to work with this account, and the ones that were let in. Signing in
 * starts in the assistant and comes back to the consent page (`/connect`), so
 * there is nothing to make here - only the address to copy, and the list to
 * see who may do what and to end it.
 *
 * That what an assistant reads goes to whoever runs it is said before the
 * address: it is the one thing about this no screen of ours can take back.
 */
export function Assistants() {
  const { t } = useTranslation();

  return (
    <MePage title={t('me.assistants.title')} demo={t('me.assistants.demo')}>
      <p className={`${ui.note} ${tokens.intro}`}>{t('me.assistants.intro')}</p>
      <Row
        title={t('me.assistants.connect.title')}
        line={t('me.assistants.connect.line')}
        help="assistants"
        below={
          <div className={ui.stack3}>
            <div className={tokens.secretRow}>
              <code className={tokens.secret}>{ASSISTANT_URL}</code>
              <CopyButton value={ASSISTANT_URL} label={t('me.assistants.connect.copy')} />
            </div>
            <p className={ui.note}>{t('me.assistants.connect.example')}</p>
            <p className={ui.note}>{t('me.assistants.connect.provider')}</p>
          </div>
        }
      />
      <span className="label">
        {t('me.assistants.list')}
        <Help topic="assistantAccess" />
      </span>
      <TokenList assistants="only" label={t('me.assistants.list')} none={<NothingHere icon={Bot}>{t('me.assistants.none')}</NothingHere>} />
    </MePage>
  );
}
