import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import type { NewsItem } from '@fg2/shared-types/v1';
import { useUpdateMe } from '@/api/account';
import { serverNow } from '@/api/clock';
import { useDevicesShape } from '@/api/devices';
import { useNews } from '@/api/news';
import { useSession } from '@/api/session';
import { instantOf } from '@/ui/age';
import { ChangeNotes } from '@/ui/ChangeNotes';
import { deviceName } from '@/ui/naming';
import { LoadFailed, NothingHere, Waiting } from '@/ui/PageState';
import ui from '@/ui/ui.module.css';
import { DAY, useZone, zoned } from '@/ui/zone';
import { MePage } from '../parts';
import { shortBuild } from './news-rules';
import styles from './News.module.css';

/**
 * Ich › Neuigkeiten: what changed for this account over the last months - the
 * app's releases and the firmware updates its devices installed, each with the
 * change notes growers read. Opening it is reading it: what was unread is
 * marked seen, and the notice above Start goes with it.
 */
export function News() {
  const { t } = useTranslation();
  const { user } = useSession();
  const news = useNews();
  const { hash } = useLocation();
  const { mutate: updateMe } = useUpdateMe();
  const loaded = news.data !== undefined;
  const account = user !== null && !user.isDemo;
  // An update's line links here for every update; What's new lists those that brought notes, in the last 90 days.
  const asked = hash ? decodeURIComponent(hash.slice(1)) : null;
  const missing = asked !== null && news.data !== undefined && !news.data.items.some(item => item.id === asked);

  useEffect(() => {
    if (loaded && account) updateMe({ preferences: { newsSeenAt: instantOf(serverNow()) } });
  }, [loaded, account, updateMe]);

  // An update's line leads to its item: scrolled to once the items are there.
  useEffect(() => {
    if (loaded && hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView?.();
  }, [loaded, hash]);

  return (
    <MePage title={t('news.title')}>
      {news.isPending ? (
        <Waiting lines={4} />
      ) : !news.data ? (
        <LoadFailed read={news} />
      ) : (
        <>
          {missing ? <NothingHere>{t('news.noNotes')}</NothingHere> : null}
          {news.data.items.length === 0 ? (
            missing ? null : (
              <NothingHere>{t('news.empty')}</NothingHere>
            )
          ) : (
            news.data.items.map(item => <Item key={item.id} item={item} />)
          )}
        </>
      )}
    </MePage>
  );
}

function Item({ item }: { item: NewsItem }) {
  const { t } = useTranslation();
  const zone = useZone();
  const device = useDevicesShape(item.deviceId !== null).data?.items.find(one => one.id === item.deviceId);
  const what = item.kind === 'app' ? t('news.app') : device ? deviceName(device, t) : t('news.device');

  return (
    <article id={item.id} className={`${ui.card} ${ui.stack2} ${styles.item}`}>
      <div className={styles.head}>
        <h2 className={styles.what}>{what}</h2>
        <span className={styles.when}>{zoned(item.at, zone).toFormat(DAY)}</span>
      </div>
      {item.kind === 'firmware' && item.toVersion ? (
        <span className={styles.builds} title={[item.fromVersion, item.toVersion].filter(Boolean).join(' → ')}>
          {item.fromVersion
            ? t('news.fromTo', { from: shortBuild(item.fromVersion), to: shortBuild(item.toVersion) })
            : t('news.to', { to: shortBuild(item.toVersion) })}
        </span>
      ) : null}
      <ChangeNotes notes={item.notes} />
    </article>
  );
}
