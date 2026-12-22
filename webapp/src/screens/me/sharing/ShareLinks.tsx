import { Link2 } from 'lucide-react';
import type { DateTime } from 'luxon';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import type { GrowListItem, ShareLink, Space } from '@fg2/shared-types/v1';
import { useMe } from '@/api/account';
import { useCameras } from '@/api/cameras';
import { useEveryGrow } from '@/api/grows';
import { useSession } from '@/api/session';
import { useDeleteShareLink, useRevokeShareLink, useShareLinks } from '@/api/sharing';
import { useEverySpace } from '@/api/spaces';
import type { Translate } from '@/i18n/i18n';
import { useLog } from '@/log/log-context';
import { Asking } from '@/ui/Asking';
import { Sheet } from '@/ui/Sheet';
import { CopyButton } from '@/ui/CopyButton';
import { LoadFailed, NothingHere, RefreshFailed, Refused, Waiting } from '@/ui/PageState';
import { useMayManage } from '@/ui/session-access';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { useZone } from '@/ui/zone';
import { LinkAddress } from '@/screens/space/members/InviteTerms';
import { ChangeLink } from './LinkEditor';
import { dayLabel, isDead, linkAddress, opensOf, picturesPossible } from './links';
import { NewLinkSheet } from './NewLinkSheet';
import { MePage } from '../parts';
import { SectionHead } from './SectionHead';
import styles from './sharing.module.css';

/**
 * Me › Share links: every address this account has handed out, and what each
 * one lets through.
 *
 * A card says two things about a link: what it is about and what of it opens,
 * in words, and then exactly what it grants - for how long, whether the cameras
 * are part of it, and how often it has been opened. What the privacy settings
 * strip is the account's, alike for every link, and said once under the list. Every figure on that line is the server's: a link that has
 * run out says the day it ran out rather than how long ago that was, and the
 * only question asked of this browser's clock is which of the two labels a
 * card sorts under.
 *
 * A link that has stopped keeps its card, dimmed, because it is still a fact
 * about what was sent out; what it no longer gets is the Copy beside it.
 */
export function ShareLinks() {
  const { t } = useTranslation();
  const { user } = useSession();

  return (
    <MePage title={t('me.shareLinks.title')} demo={t('me.shareLinks.demo')} grows>
      <Links userId={user?.id ?? null} />
    </MePage>
  );
}

/**
 * What a link points at, as far as this account can name it.
 *
 * The three states are kept apart because two of them used to be one. A subject
 * the lists have not reached is not a subject that has been deleted, and this
 * is the screen whose whole job is telling somebody what they have sent out: a
 * live key titled "no longer here" is a key nobody revokes, while it goes on
 * handing the tent out. So `gone` is said only after both lists have been read
 * to their last page and the subject was in neither; until then the card says
 * that the name is still coming, or that it could not be read, and the grant
 * line states nothing about a grow whose visibility nobody has answered.
 */
type Subject = { known: 'named'; name: string; isPublic: boolean | null; stood?: boolean } | { known: 'unread'; word: string } | { known: 'gone' };

function Links({ userId }: { userId: string | null }) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const zone = useZone();
  const links = useShareLinks();
  const grows = useEveryGrow();
  const spaces = useEverySpace();
  const cameras = useCameras();
  const me = useMe();
  const mayManage = useMayManage();
  // A place's edit page asks for a link onto that place (`?place=`): the sheet opens on it, first among the choices.
  const [params, setParams] = useSearchParams();
  const asked = params.get('place');
  const [drafting, setDrafting] = useState(asked !== null);
  const draftDone = () => {
    setDrafting(false);
    if (asked !== null) setParams({}, { replace: true });
  };
  const [openId, setOpenId] = useState<string | null>(null);

  if (links.isPending) return <Waiting lines={4} />;
  if (!links.data) return <LoadFailed read={links} />;

  /** The word for a list that has not been read: it is loading, or it failed, or the cursor outran the cap - never that what it holds is not there. */
  const unread = (list: { isPending: boolean }): Subject => ({ known: 'unread', word: list.isPending ? t('home.waiting') : t('shell.loadFailed') });

  const subjectOf = (link: ShareLink): Subject => {
    if (link.subject.type === 'grow') {
      if (!grows.data) return unread(grows);
      const grow = grows.data.items.find(row => row.id === link.subject.id);
      if (grow) {
        return { known: 'named', name: grow.name, isPublic: grow.visibility === 'public', stood: grow.placements.some(one => one.spaceId !== null) };
      }

      return grows.data.complete ? { known: 'gone' } : { known: 'unread', word: t('shell.loadFailed') };
    }

    if (!spaces.data) return unread(spaces);
    const space = spaces.data.items.find(row => row.id === link.subject.id);
    if (space) return { known: 'named', name: space.name, isPublic: null };

    return spaces.data.complete ? { known: 'gone' } : { known: 'unread', word: t('shell.loadFailed') };
  };

  const active = links.data.items.filter(link => !isDead(link, now));
  const dead = links.data.items.filter(link => isDead(link, now));
  const opened = links.data.items.find(link => link.id === openId) ?? null;
  const own = <T extends GrowListItem | Space>(rows: T[] | undefined): T[] => (rows ?? []).filter(row => row.ownerId === userId);
  /**
   * Whether there is anything of this account's own to hand out. Only once
   * both lists have answered: a list still on its way is not an account with
   * nothing in it, and a link is made onto what somebody owns, so a tent
   * somebody else let them into is not a subject either.
   */
  const nothingToShare = Boolean(grows.data && spaces.data && own(grows.data.items).length + own(spaces.data.items).length === 0);

  const describe = (link: ShareLink) => {
    const subject = subjectOf(link);
    // Whether it carries pictures is said only where it could: until the cameras are read, as it was made.
    const pictures = !cameras.data || picturesPossible(cameras.data.items, link.subject);
    return {
      title: titleOf(t, link, subject),
      parts: isDead(link, now) ? deadParts(t, link, now, i18n.language, zone) : grantParts(t, link, subject, pictures, now, i18n.language, zone),
    };
  };
  // A place's link shows plants and harvests only of a grow standing there: without one, there is nothing to hide.
  const showsAGrow = (link: ShareLink) =>
    link.subject.type === 'grow' ||
    !grows.data ||
    grows.data.items.some(grow => grow.endedAt === null && grow.placements.some(one => one.spaceId === link.subject.id && one.endedAt === null));

  return (
    <>
      <RefreshFailed failedAt={links.isError ? links.dataUpdatedAt : null} now={now} />

      <SectionHead label={t('me.shareLinks.active')} count={active.length} />
      {/* "Noch keine Links vergeben" stood above the link just revoked: none is handed out only where none ever was. */}
      {active.length === 0 ? (
        <NothingHere icon={Link2}>{t(dead.length > 0 ? 'me.shareLinks.noneActive' : 'me.shareLinks.none')}</NothingHere>
      ) : (
        <ul className={ui.group} aria-label={t('me.shareLinks.active')}>
          {active.map(link => (
            <LinkCard key={link.id} link={link} {...describe(link)} onOpen={() => setOpenId(link.id)} />
          ))}
        </ul>
      )}

      {dead.length > 0 ? (
        <>
          <SectionHead label={t('me.shareLinks.dead')} count={dead.length} />
          <ul className={ui.group} aria-label={t('me.shareLinks.dead')}>
            {dead.map(link => (
              <LinkCard key={link.id} link={link} dead {...describe(link)} onOpen={() => setOpenId(link.id)} />
            ))}
          </ul>
        </>
      ) : null}

      {active.some(showsAGrow) ? <Hidden me={me} /> : null}
      <p className={`${ui.note} ${styles.closing}`}>{t('me.shareLinks.closing')}</p>

      {/* A picker built from half a list offers half the tents, so the sheet
          waits for both lists rather than opening onto what happened to
          arrive - and where both have arrived empty there is nothing to hand
          out at all. An account in that state was given the card, four
          choices and a refusal at the last step; it is now told why there is
          no card, once both lists have actually answered. Two accounts in five
          of the restored database own neither a tent nor a grow. */}
      {nothingToShare ? (
        <NothingHere>{t('me.shareLinks.noSubjects')}</NothingHere>
      ) : (
        <button
          type="button"
          className={`${ui.wide} ${styles.new}`}
          aria-label={t('me.shareLinks.new')}
          disabled={!mayManage || !grows.data || !spaces.data}
          onClick={() => setDrafting(true)}
        >
          <NewWords words={t('me.shareLinks.new')} />
        </button>
      )}

      {drafting && grows.data && spaces.data ? (
        <NewLinkSheet
          grows={own(grows.data.items)}
          spaces={own(spaces.data.items)}
          chosen={asked ? { type: 'space', id: asked } : null}
          first={asked ? 'space' : 'grow'}
          onClose={draftDone}
        />
      ) : null}
      {opened ? (
        <LinkSheet
          link={opened}
          {...describe(opened)}
          name={nameOf(t, subjectOf(opened))}
          dead={isDead(opened, now)}
          pictures={!cameras.data || picturesPossible(cameras.data.items, opened.subject)}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </>
  );
}

/** What every shared view leaves out of a grow, by the account's own setting, and the way to it - or that the setting could not be read. */
function Hidden({ me }: { me: ReturnType<typeof useMe> }) {
  const { t } = useTranslation();
  if (!me.data) return me.isPending ? null : <p className={`${ui.note} ${styles.closing}`}>{t('me.shareLinks.hidden.unread')}</p>;

  const { hideWeights, hideCounts } = me.data.privacy;
  return (
    <p className={`${ui.note} ${styles.closing}`}>
      {t(`me.shareLinks.hidden.${hideWeights ? (hideCounts ? 'both' : 'weights') : hideCounts ? 'counts' : 'none'}`)}{' '}
      <Link to="/me/privacy" className={styles.privacy}>
        {t('me.privacy.title')}
        {'\u00a0›'}
      </Link>
    </p>
  );
}

/** One piece of the mono line; the one that is a warning is coloured as one. */
interface Part {
  text: string;
  warn?: boolean;
}

function Line({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((part, index) => (
        <span key={index} className={part.warn ? styles.warn : undefined}>
          {index > 0 ? ' · ' : ''}
          {part.text}
        </span>
      ))}
    </>
  );
}

function LinkCard({ link, title, parts, dead, onOpen }: { link: ShareLink; title: string; parts: Part[]; dead?: boolean; onOpen: () => void }) {
  const { t } = useTranslation();

  return (
    <li className={`${ui.card} ${ui.row3} ${styles.card}`} data-dead={dead ? '' : undefined}>
      <button type="button" className={styles.cardText} onClick={onOpen}>
        <span className={styles.cardTitle}>{title}</span>
        <span className={styles.cardLine}>
          <Line parts={parts} />
        </span>
      </button>
      {dead ? null : (
        <div className={styles.cardControl}>
          <CopyButton value={linkAddress(link)} label={t('sharing.copyLink')} />
        </div>
      )}
    </li>
  );
}

/**
 * The link's own sheet: its address in full, and what can still be done to it. A
 * live link is changed as in its grow's share sheet, or revoked, which keeps its card and dates it -
 * asked first, since nothing starts it again (Chris, 2026-11-14), by the bare
 * question: what revoking does stands in the paragraph above it -, and answered
 * with a toast; a link that has already stopped is forgotten, which takes the
 * card away. The address of a dead one is not shown, because it leads nowhere
 * and an address on a screen is an address somebody copies.
 */
function LinkSheet({
  link,
  title,
  name,
  parts,
  dead,
  pictures,
  onClose,
}: {
  link: ShareLink;
  title: string;
  /** What the link is onto, as the toast names it. */
  name: string;
  parts: Part[];
  dead: boolean;
  /** Whether a camera's pictures could be part of it. */
  pictures: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { tell } = useLog();
  const revoke = useRevokeShareLink();
  const remove = useDeleteShareLink();
  const end = dead ? remove : revoke;
  const [asking, setAsking] = useState(false);
  const [changing, setChanging] = useState(false);
  const address = linkAddress(link);
  const ended = () =>
    end.mutate(link.id, {
      onSuccess: () => {
        onClose();
        tell({ label: t(dead ? 'me.shareLinks.forgotten' : 'me.shareLinks.revokedNow', { name }), undo: null });
      },
    });

  return (
    <Sheet
      title={title}
      onClose={onClose}
      actions={
        changing ? undefined : asking ? (
          <Asking
            note={t('me.shareLinks.revokeAsk')}
            yes={t('sharing.revoke')}
            danger
            busy={end.isPending}
            onYes={ended}
            onCancel={() => setAsking(false)}
          />
        ) : (
          <div className={styles.actions}>
            <button type="button" className={`${ui.button} ${ui.danger}`} disabled={end.isPending} onClick={dead ? ended : () => setAsking(true)}>
              {t(dead ? 'sharing.forget' : 'sharing.revoke')}
            </button>
            {/* A public page is what the grow itself is set to; a view's days, pictures and end are the link's own. */}
            {dead || link.kind === 'public_page' ? null : (
              <button type="button" className={ui.button} onClick={() => setChanging(true)}>
                {t('sharing.change')}
              </button>
            )}
            <button type="button" className={ui.button} onClick={onClose}>
              {t('sharing.cancel')}
            </button>
          </div>
        )
      }
    >
      <div className={styles.sheetBody}>
        {dead ? null : (
          <div>
            <span className="label">{t('me.shareLinks.address')}</span>
            <div className={styles.addressRow}>
              <LinkAddress address={address} className={styles.address} />
              <CopyButton value={address} label={t('sharing.copyLink')} />
            </div>
          </div>
        )}
        <p className={styles.cardLine}>
          <Line parts={parts} />
        </p>
        {changing ? (
          <ChangeLink
            link={link}
            cameras={pictures}
            camerasNote={link.subject.type === 'space' ? 'sharing.camerasNotePlace' : 'sharing.camerasNote'}
            onDone={() => setChanging(false)}
          />
        ) : (
          <p className={styles.sentence}>{t(dead ? 'me.shareLinks.forgetNote' : 'me.shareLinks.revokeNote')}</p>
        )}
        <Refused error={end.error} />
      </div>
    </Sheet>
  );
}

/** What a link is onto, as a sentence names it. */
const nameOf = (t: Translate, subject: Subject): string =>
  subject.known === 'named' ? subject.name : subject.known === 'gone' ? t('me.shareLinks.gone') : subject.word;

/**
 * "Tent 1 · place", "Spring run · diary": what it is about and what of it opens. A link onto a grow over days that end
 * carries the curves of where it stood beside its diary (`SharedRoute`). How long it lasts is the line's.
 */
const titleOf = (t: Translate, link: ShareLink, subject: Subject): string => {
  const curves = link.range.endsAt !== null && subject.known === 'named' && subject.stood;
  const what = link.kind === 'public_page' ? 'public_page' : link.subject.type === 'space' ? 'space' : curves ? 'growCurves' : 'grow';
  return [nameOf(t, subject), t(`me.shareLinks.kind.${what}`)].join(' · ');
};

/** The link's window, in the words the grow's share sheet uses, where it has one. */
const windowOf = (t: Translate, link: ShareLink, now: DateTime, locale: string, zone: string | null): string | null => {
  const { startsAt, endsAt } = link.range;
  if (startsAt === null && endsAt === null) return null;
  if (startsAt === null) return t('sharing.window.until', { to: dayLabel(endsAt!, now, locale, zone) });
  if (endsAt === null) return t('sharing.window.since', { from: dayLabel(startsAt, now, locale, zone) });
  return t('sharing.window.between', { from: dayLabel(startsAt, now, locale, zone), to: dayLabel(endsAt, now, locale, zone) });
};

/**
 * What a live link grants. A public-page link onto a grow that has since gone
 * private is the one case said in the warning colour: making the grow private
 * is what takes such a link back, so the card says the link no longer opens
 * rather than calling it permanent - it is not revoked and would work again if
 * the grow were published again, which is exactly what the words have to carry.
 *
 * Both of those sentences are about a grow whose visibility somebody answered.
 * Where the grow has not been named, neither is said: the title already carries
 * that its name is still coming, and "the grow's permanent link" would promise
 * that a link opens something nobody has looked up yet.
 */
const grantParts = (
  t: Translate,
  link: ShareLink,
  subject: Subject,
  pictures: boolean,
  now: DateTime,
  locale: string,
  zone: string | null,
): Part[] => {
  const parts: Part[] = [];

  if (link.kind === 'public_page') {
    if (subject.known === 'named') {
      parts.push(subject.isPublic === false ? { text: t('me.shareLinks.growPrivate'), warn: true } : { text: t('me.shareLinks.permanentLink') });
    }
  }

  const window = windowOf(t, link, now, locale, zone);
  if (window) parts.push({ text: window });
  if (link.kind === 'view') {
    parts.push({
      text: link.expiresAt ? t('me.shareLinks.expires', { date: dayLabel(link.expiresAt, now, locale, zone) }) : t('me.shareLinks.permanent'),
    });
  }

  if (pictures) parts.push({ text: t(link.includeCameras ? 'me.shareLinks.camsOn' : 'me.shareLinks.camsOff') });

  return [...parts, ...opensOf(t, link, now).map(text => ({ text }))];
};

/** Which of the two ends a dead link met, on which day, and whether anybody read it while it lived. */
const deadParts = (t: Translate, link: ShareLink, now: DateTime, locale: string, zone: string | null): Part[] => [
  {
    text: link.revokedAt
      ? t('me.shareLinks.revoked', { date: dayLabel(link.revokedAt, now, locale, zone) })
      : t('me.shareLinks.expired', { date: dayLabel(link.expiresAt!, now, locale, zone) }),
  },
  ...opensOf(t, link, now).map(text => ({ text })),
];

/**
 * The words of the button that starts a link, in two weights: what it does, and under it what a link can be of. One
 * sentence of the catalogue, cut at its first dot between words, and the button is named by the whole of it.
 */
function NewWords({ words }: { words: string }) {
  const [does, ...of] = words.split(' · ');
  if (of.length === 0) return <>{words}</>;
  return (
    <>
      <span>{does}</span>
      <span className={styles.newOf}>{of.join(' · ')}</span>
    </>
  );
}
