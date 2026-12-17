import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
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
import { cardsOf, type NewsCard, shortBuild } from './news-rules';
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
            cardsOf(news.data.items).map(card => <Card key={card.id} card={card} />)
          )}
        </>
      )}
    </MePage>
  );
}

/**
 * A card says whom its notes are for: an app release, every device, the device types the notes name - and only
 * where notes from before they named any say nothing, the reader's devices that took them.
 */
function Card({ card: item }: { card: NewsCard }) {
  const { t } = useTranslation();
  const zone = useZone();
  const devices = useDevicesShape(item.kind === 'firmware' && item.for === null).data?.items;
  const what =
    item.kind === 'app'
      ? t('news.app')
      : item.for === 'all'
        ? t('news.allDevices')
        : item.for
          ? item.for.map(type => t(`devices.type.${type}`)).join(', ')
          : item.deviceIds
              .map(id => devices?.find(one => one.id === id))
              .map(device => (device ? deviceName(device, t) : t('news.device')))
              .join(', ');

  return (
    <article id={item.id} className={`${ui.card} ${ui.stack2} ${styles.item}`}>
      {item.ids.slice(1).map(id => (
        <span key={id} id={id} className={styles.anchor} />
      ))}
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
