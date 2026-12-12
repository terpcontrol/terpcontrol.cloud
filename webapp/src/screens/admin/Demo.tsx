import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAdminUsers, useUpdateUser } from '@/api/admin';
import { itemsOf, useFollowCursor } from '@/api/pages';
import { useSession } from '@/api/session';
import { Asking } from '@/ui/Asking';
import { Refused } from '@/ui/PageState';
import { AdminHead, AdminNotLoaded, Label } from './parts';
import ui from '@/ui/ui.module.css';
import styles from './Admin.module.css';

/**
 * Which account the demo shows, and the one tap that makes it the account
 * signed in with. Any other is made the demo on its row under Benutzer.
 *
 * Everything the account owns is then open to anybody, so it is asked first.
 */
export function Demo() {
  const { t } = useTranslation();
  const { user } = useSession();
  const people = useAdminUsers();
  const change = useUpdateUser();
  const [asking, setAsking] = useState<'make' | 'end' | null>(null);

  useFollowCursor(people);

  const header = <AdminHead title={t('admin.demo.title')} readAt={people.dataUpdatedAt} />;

  if (!people.data) return <AdminNotLoaded head={header} lines={2} read={people.isPending ? undefined : people} />;

  const demo = itemsOf(people.data).find(account => account.isDemo);
  // "There is none" is only known once the whole list is here, and that may not be reached.
  const known = demo !== undefined || !people.hasNextPage;
  if (!known && people.isFetchingNextPage) return <AdminNotLoaded head={header} lines={2} />;

  const ask = (what: typeof asking) => {
    change.reset();
    setAsking(what);
  };
  const put = (userId: string, isDemo: boolean) => change.mutate({ userId, body: { isDemo } }, { onSuccess: () => setAsking(null) });

  return (
    <section className={ui.stack4}>
      {header}

      <section className={styles.card}>
        <Label text={demo ? t('admin.demo.is', { handle: demo.handle }) : t(known ? 'admin.demo.none' : 'admin.demo.unknown')} help="demoAccount" />

        {asking === 'make' && user ? (
          <Asking
            note={[
              t('admin.demo.makes', { handle: user.handle }),
              demo ? t('admin.demo.replaces', { handle: demo.handle }) : known ? null : t('admin.demo.onlyOne'),
            ]
              .filter(Boolean)
              .join(' ')}
            yes={t('admin.demo.make')}
            busy={change.isPending}
            onYes={() => put(user.id, true)}
            onCancel={() => setAsking(null)}
          />
        ) : asking === 'end' && demo ? (
          <Asking
            note={t('admin.demo.ends')}
            yes={t('admin.demo.end')}
            busy={change.isPending}
            onYes={() => put(demo.id, false)}
            onCancel={() => setAsking(null)}
          />
        ) : (
          <div className={ui.wrapRow}>
            {user && demo?.id !== user.id ? (
              <button type="button" className={`${ui.button} ${ui.primary}`} onClick={() => ask('make')}>
                {t('admin.demo.make')}
              </button>
            ) : null}
            {demo ? (
              <button type="button" className={ui.button} onClick={() => ask('end')}>
                {t('admin.demo.end')}
              </button>
            ) : null}
          </div>
        )}
        <Refused error={change.error} />
        <p className={`${ui.note} ${styles.consequence}`}>{t('admin.demo.others')}</p>
      </section>
    </section>
  );
}
