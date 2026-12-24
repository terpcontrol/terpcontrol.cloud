import { CameraOff, Clock, Hourglass } from 'lucide-react';
import type { DateTime } from 'luxon';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';
import type { SharedCurves, SharedResolution } from '@fg2/shared-types/v1';
import { sharedAddress, useEarlierWeeks, useSharedLink, type Picture } from '@/api/public';
import { growTabOf } from '@/screens/grow/grow-tabs';
import { ageLabel } from '@/ui/age';
import { unbroken } from '@/ui/fact-text';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { calendarDay } from '@/ui/zone';
import { SharedTimeline } from '../timeline/Timeline';
import { Diary } from './Diary';
import { PublicShell, PublicUnread } from './PublicShell';
import { SharedSpace } from './SharedSpace';
import { linkBounds, windowIsCurrent } from './window';
import styles from './Public.module.css';

/**
 * `/shared/{token}`: a diary or a tent, read through a key somebody was handed;
 * a tent with its Timeline, and a diary for a stretch of days with the curves
 * of where it stood then.
 *
 * The token is the reader's whole proof and the server never hands back the
 * link behind it - not who made it, not how often it has been opened - so this
 * screen knows exactly what it shows: a window, whether pictures are part of
 * it, and the thing itself. What the reader is inside is said plainly at the
 * top, because a diary that stops three weeks short is otherwise a diary that
 * looks abandoned.
 */
export function SharedRoute() {
  const { token = '', tab: segment } = useParams();
  const tab = growTabOf(segment);
  const address = sharedAddress(token);
  const base = `/shared/${encodeURIComponent(token)}`;
  const now = useNow();
  const link = useSharedLink(token);
  // A link onto a tent has no weeks to page through, so there is no cursor to
  // follow and nothing is ever asked for.
  const diary = link.data?.subject.type === 'grow' ? link.data.subject.grow : null;
  const earlier = useEarlierWeeks(address, diary?.weeksCursor ?? null);

  if (!link.data) return <PublicUnread read={link} lines={4} titleKey="publicPage.deadLink.title" bodyKey="publicPage.deadLink.body" />;

  const { subject } = link.data;
  // Only a diary has tabs, and only the ones it has.
  if (tab === null || (subject.type !== 'grow' && tab !== 'diary')) return <Navigate to={base} replace />;
  const banner = <WindowBanner resolution={link.data} now={now} />;
  const { picture } = address;

  // An older server answers no curves.
  const curves = subject.type === 'grow' ? (subject.curves ?? []) : [];

  return subject.type === 'grow' ? (
    <PublicShell title={subject.grow.name} wide>
      <Diary
        page={subject.grow}
        address={address}
        base={base}
        tab={tab}
        now={now}
        banner={banner}
        earlier={earlier}
        curves={curves.length > 0 ? <LinkCurves token={token} curves={curves} picture={picture} /> : null}
      />
    </PublicShell>
  ) : (
    <PublicShell title={subject.space.name}>
      <SharedSpace space={subject.space} token={token} picture={picture} now={now} banner={banner} range={link.data.range} />
    </PublicShell>
  );
}

/**
 * The curves of the places a diary stood in during the stretch the link carries, as a link onto a place shows its
 * own: Verlauf read through the link and held inside the grow's stay in each place within that stretch, which is
 * what was showing where the link was made.
 */
function LinkCurves({ token, curves, picture }: { token: string; curves: SharedCurves[]; picture: Picture }) {
  const { t } = useTranslation();

  return curves.map(place => (
    <section key={place.spaceId} className={ui.stack2}>
      <SharedTimeline
        spaceId={place.spaceId}
        shared={{ token, picture }}
        title={<h2>{t('publicPage.timelineOf', { name: place.name })}</h2>}
        bounds={linkBounds(place.range)}
      />
    </section>
  ));
}

/**
 * The window, in words. An open end is clamped to the instant the server
 * answered, so it is also how current the page is: where that instant is no
 * longer now, the banner dims with the rest of the page and says how old what
 * is under it is.
 */
function WindowBanner({ resolution, now }: { resolution: SharedResolution; now: DateTime }) {
  const { t } = useTranslation();
  const { startsAt, endsAt } = resolution.range;
  const current = windowIsCurrent(endsAt, now);
  const day = (at: string) => calendarDay(at, null);
  // A grow that has ended is read to its end, not "bis jetzt": nothing more comes.
  const ended = resolution.subject.type === 'grow' && resolution.subject.grow.endedAt !== null;

  const window =
    startsAt === null
      ? endsAt === null || current
        ? t(ended ? 'publicPage.window.whole' : 'publicPage.window.all')
        : t('publicPage.window.until', { to: day(endsAt) })
      : endsAt === null || current
        ? t(ended ? 'publicPage.window.sinceToEnd' : 'publicPage.window.since', { from: day(startsAt) })
        : t('publicPage.window.between', { from: day(startsAt), to: day(endsAt) });

  return (
    <aside className={styles.banner} data-age={current ? undefined : 'stale'}>
      <p className={styles.bannerLine}>
        <Clock size={13} strokeWidth={1.75} aria-hidden />
        {window}
        {endsAt !== null && !current ? ` · ${unbroken(t('publicPage.asOf', { age: ageLabel(endsAt, now) }))}` : ''}
      </p>
      {resolution.includeCameras ? null : (
        <p className={styles.bannerLine}>
          <CameraOff size={13} strokeWidth={1.75} aria-hidden />
          {t('publicPage.noCameras')}
        </p>
      )}
      {resolution.expiresAt ? (
        <p className={styles.bannerLine}>
          <Hourglass size={13} strokeWidth={1.75} aria-hidden />
          {t('publicPage.expires', { date: day(resolution.expiresAt) })}
        </p>
      ) : null}
    </aside>
  );
}
