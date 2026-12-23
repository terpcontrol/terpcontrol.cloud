import { Clock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAccountMe, useUpdateMe } from '@/api/account';
import { serverNow } from '@/api/clock';
import { followAccount } from '@/i18n/i18n';
import { useMayManage } from '@/ui/session-access';
import ui from '@/ui/ui.module.css';
import { browserZone } from '@/ui/zone';
import styles from './LayoutNotice.module.css';

const A_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * An account that has never picked its zone takes the zone of the device it is
 * signed in on - once, and says so. Every account starts on UTC, and every clock
 * and quiet hour is read in the account's zone, so the signed-in device is the
 * best evidence of where its owner is. A zone somebody chose, UTC included, is
 * never overridden, and the line names the zone left behind and how to go back.
 * An account made in the last day is told nothing: it has read no clock yet.
 */
export function ZoneAdoption() {
  const { t, i18n } = useTranslation();
  const me = useAccountMe();
  const mayManage = useMayManage();
  const update = useUpdateMe();
  const asked = useRef(false);
  const told = useRef<string | null>(null);
  const [adopted, setAdopted] = useState<{ from: string; zone: string } | null>(null);

  const account = me.data ?? null;
  const here = browserZone();
  const language = i18n.resolvedLanguage ?? null;
  const { mutateAsync } = update;

  useEffect(() => {
    const kept = account?.preferences;
    if (!kept) return;

    const picked = kept.timezoneChosen === true;
    const zone = here && mayManage && !picked && !asked.current && kept.timezone !== here ? here : null;
    // The account keeps the language chosen in a browser, without a word: what the server writes itself - the day
    // counter burnt into a film - is read in it, and a browser nobody chose one in follows it. An account no browser
    // was signed in to yet - its zone still unpicked - knows none and is told this browser's, as it takes its zone.
    const unlike = language !== null && kept.locale !== language && told.current !== language;
    const tells = unlike && !(picked && followAccount(kept.locale)) && mayManage;
    if (!zone && !tells) return;

    if (zone) asked.current = true;
    if (tells) told.current = language;
    // One write for both, awaited as a promise: of two on one mutation only the last calls back.
    void mutateAsync({
      preferences: { ...(zone ? { timezone: zone, timezoneChosen: true } : {}), ...(tells ? { locale: language } : {}) },
    }).then(
      () => {
        if (zone && serverNow().toMillis() - Date.parse(account.createdAt) > A_DAY_MS) setAdopted({ from: kept.timezone, zone });
      },
      () => undefined,
    );
  }, [account, mayManage, here, language, mutateAsync]);

  if (!adopted) return null;

  return (
    <section className={styles.notice} role="status">
      <Clock size={16} strokeWidth={2} aria-hidden className={styles.icon} />
      <div className={`${ui.stack2} ${styles.text}`}>
        <p>{t('shell.zoneAdopted', adopted)}</p>
        <p className={styles.actions}>
          <Link to="/me/account" className={ui.button}>
            {t('shell.zoneAdoptedChange')}
          </Link>
          <button type="button" className={ui.headLink} onClick={() => setAdopted(null)}>
            {t('shell.zoneAdoptedDismiss')}
          </button>
        </p>
      </div>
    </section>
  );
}
