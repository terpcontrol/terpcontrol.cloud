import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUpdateMe } from '@/api/account';
import { serverNow } from '@/api/clock';
import { useNews } from '@/api/news';
import { useSession } from '@/api/session';
import { instantOf } from '@/ui/age';
import { ChangeNotes } from '@/ui/ChangeNotes';
import { LoadFailed, NothingHere, Waiting } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { DAY, useZone } from '@/ui/zone';
import { MePage } from '../parts';
import { daysOf, firstDays } from './news-rules';
import styles from './News.module.css';

/**
 * Ich › Neuigkeiten: what changed in the app over the last months, one short
 * list per day. What a firmware update brought is read where the update is -
 * on its line in the diary and when a version is chosen -, not here. Opening
 * the page is reading it: what was unread is marked seen, and the notice above
 * Start goes with it.
 */
export function News() {
  const { t } = useTranslation();
  const { user } = useSession();
  const zone = useZone();
  const news = useNews();
  const { mutate: updateMe } = useUpdateMe();
  const [all, setAll] = useState(false);
  const loaded = news.data !== undefined;
  const account = user !== null && !user.isDemo;

  useEffect(() => {
    if (loaded && account) updateMe({ preferences: { newsSeenAt: instantOf(serverNow()) } });
  }, [loaded, account, updateMe]);

  if (news.isPending) {
    return (
      <MePage title={t('news.title')}>
        <Waiting lines={4} />
      </MePage>
    );
  }
  const days = news.data ? daysOf(news.data.items, zone) : [];
  const first = firstDays(days);

  return (
    <MePage title={t('news.title')}>
      {!news.data ? (
        <LoadFailed read={news} />
      ) : days.length === 0 ? (
        <NothingHere>{t('news.empty')}</NothingHere>
      ) : (
        <>
          <div className={`${ui.card} ${styles.days}`}>
            {(all ? days : days.slice(0, first)).map(({ day, notes }) => (
              <section key={day} className={styles.day} aria-labelledby={`news-${day}`}>
                <h2 id={`news-${day}`} className={styles.when}>
                  {DateTime.fromISO(day, { zone: zone ?? undefined }).toFormat(DAY)}
                </h2>
                <ChangeNotes notes={notes} />
              </section>
            ))}
          </div>
          {!all && first < days.length ? (
            <button type="button" className={`${ui.button} ${styles.earlier}`} onClick={() => setAll(true)}>
              {t('news.earlier')}
            </button>
          ) : null}
        </>
      )}
    </MePage>
  );
}
