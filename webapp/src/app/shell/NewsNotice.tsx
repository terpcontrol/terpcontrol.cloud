import { Megaphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUpdateMe } from '@/api/account';
import { serverNow } from '@/api/clock';
import { useUnreadNews } from '@/screens/me/news/unread';
import { instantOf } from '@/ui/age';
import ui from '@/ui/ui.module.css';
import styles from './LayoutNotice.module.css';

/**
 * Above Start, once a release or an update brought something this account has
 * not read: how many changes, the way to them on Ich › Neuigkeiten, and a way to
 * put it away. Either marks them read, so it says each release once. Not in the
 * bell: the bell is what waits for somebody.
 */
export function NewsNotice() {
  const { t } = useTranslation();
  const unread = useUnreadNews();
  const { mutate: updateMe } = useUpdateMe();
  const seen = () => updateMe({ preferences: { newsSeenAt: instantOf(serverNow()) } });

  if (unread === 0) return null;

  return (
    <section className={styles.notice} role="status" aria-label={t('news.title')}>
      <Megaphone size={16} strokeWidth={2} aria-hidden className={styles.icon} />
      <div className={`${ui.stack2} ${styles.text}`}>
        <p>{t('news.notice', { count: unread })}</p>
        <p className={styles.actions}>
          <Link to="/me/news" className={ui.button}>
            {t('news.open')}
          </Link>
          <button type="button" className={ui.headLink} onClick={seen}>
            {t('news.dismiss')}
          </button>
        </p>
      </div>
    </section>
  );
}
