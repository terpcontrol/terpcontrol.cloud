import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { useConfirmEmail } from '@/api/account';
import { ApiError } from '@/api/problem';
import { refusalText } from '@/ui/refusal';
import ui from '@/ui/ui.module.css';
import { BackToSignIn, CodeField, Door, Problem } from './Door';
import styles from './SignIn.module.css';

/**
 * Where the mail to a new login address leads, built like the activation: the
 * field arrives filled from the link, and the code is spent only on the tap,
 * so that a mail program previewing the link does not move the address before
 * its owner saw it. The mail is often read on another device than the one that
 * asked, so the page needs no session; the server answers with nothing, and the
 * page sends the person to sign in with the new address.
 */
export function ConfirmEmail() {
  const { code = '' } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const confirm = useConfirmEmail();
  const [typed, setTyped] = useState(code);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async () => {
    setProblem(null);
    try {
      await confirm.mutateAsync(typed.trim());
      await navigate('/sign-in', { replace: true, state: { emailConfirmed: true } });
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? t('confirmEmail.unknown') : refusalText(error));
    }
  };

  return (
    <Door title={t('confirmEmail.title')} onSubmit={() => void submit()}>
      <p className={styles.lead}>{t(code ? 'confirmEmail.fromLink' : 'confirmEmail.intro')}</p>
      <CodeField value={typed} disabled={confirm.isPending} onChange={setTyped} label="confirmEmail.code" />
      <Problem>{problem}</Problem>
      <button className={`${ui.button} ${ui.primary} ${styles.submit}`} type="submit" disabled={confirm.isPending || typed.trim() === ''}>
        {t('confirmEmail.submit')}
      </button>
      <BackToSignIn />
    </Door>
  );
}
