import { ChevronRight, Leaf, NotebookPen } from 'lucide-react';
import { DateTime } from 'luxon';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate } from 'react-router';
import type { GrowChapter, GrowDiaryWeek, GrowHarvest, PublicAuthor, PublicGrowPage } from '@fg2/shared-types/v1';
import { itemsOf } from '@/api/pages';
import {
  PUBLIC_WIDTH,
  usePublicChapterWeeks,
  usePublicPictures,
  usePublicReport,
  type EarlierWeeks,
  type Picture,
  type PublicAddress,
} from '@/api/public';
import { initials } from '@/ui/handle';
import ui from '@/ui/ui.module.css';
import { DiaryView } from '@/screens/grow/diary/Diary';
import { harvestWord, pictureCaption, picturesOfDay, type DiaryReader, type GrowPicture } from '@/screens/grow/diary/days';
import { GROW_TABS, growTabPath, type GrowTab } from '@/screens/grow/grow-tabs';
import { atChapter, chapterName, daysOfChapter, useChosenChapter } from '@/screens/grow/phases/chapters';
import { PhaseStrip } from '@/screens/grow/phases/PhaseStrip';
import { PicturesView } from '@/screens/grow/pictures/Pictures';
import { PlantRows } from '@/screens/grow/Plants';
import { insteadOfPhase } from '@/screens/grow/progress';
import { ReportView } from '@/screens/grow/Report';
import { SchemeView } from '@/screens/grow/scheme/SchemeView';
import { LoadFailed, NothingHere, RefreshFailed, Waiting } from '@/ui/PageState';
import { Photo } from '@/ui/Photo';
import { PictureViewer } from '@/ui/PictureViewer';
import { Tabs } from '@/ui/Tabs';
import { calendarDay, DAY } from '@/ui/zone';
import { stageLabel } from '@/ui/presets';
import { useStartsAtTop } from '@/ui/starts-at-top';
import { looseFigure } from '@/ui/figures';
import styles from './Public.module.css';
import { windowIsCurrent } from './window';

interface DiaryProps {
  page: PublicGrowPage;
  /** Where the page was read from, which its other tabs are read from too. */
  address: PublicAddress;
  now: DateTime;
  tab?: GrowTab;
  /** The page's own address in the app, which its tabs hang under. */
  base: string;
  /** Said above everything: the window a link puts its reader inside, where there is one. */
  banner?: ReactNode;
  /** Put beside the author, which is where a reader's one decision about the diary belongs. */
  aside?: ReactNode;
  /** The curves a link for a stretch of days carries, drawn over its days. */
  curves?: ReactNode;
  /**
   * The weeks from before the ones the page carried, and the way to ask for
   * more of them. A diary longer than a page is otherwise a diary whose first
   * months nothing on the screen leads to.
   */
  earlier?: EarlierWeeks;
}

/** The tabs this diary has for a reader from outside: a list its owner hides, or a scheme it is not fed by, is no tab. */
const tabsOf = (page: PublicGrowPage): GrowTab[] =>
  GROW_TABS.filter(tab => (tab === 'plants' ? (page.plantList ?? []).length > 0 : tab === 'feeding' ? page.scheme !== null : true));

/**
 * A grow as somebody who is not in it reads it: the cover, who it is by, what
 * is growing and how far along it is, and under that the same tabs the
 * grower's own page has - its diary, its pictures, its plants, its feeding and
 * its report, entered by the same phases and drawn by the same views. What is
 * missing is what changes something.
 *
 * It draws the answers and nothing else. Everything a reader may see has been
 * clamped to their window and stripped by the owner's privacy before it got
 * here, which is what lets the same component serve a diary's own address and
 * a link onto it.
 */
export function Diary({ page, address, now, tab = 'diary', base, banner, aside, curves, earlier }: DiaryProps) {
  const { t } = useTranslation();
  const { picture } = address;
  useStartsAtTop();
  // A server from before the phases says none, for the moments of an update.
  const chapters = page.chapters ?? [];
  const chosen = useChosenChapter(chapters);
  const { chapter } = chosen;
  // The grow's cover, else its newest picture the reader may see; a diary with neither opens on its name, not on an empty frame.
  const newest = page.weeks.flatMap(week => week.days).flatMap(picturesOfDay)[0]?.mediaId ?? null;
  const coverId = page.coverMediaId ?? newest;
  const tabs = tabsOf(page);
  if (!tabs.includes(tab)) return <Navigate to={base} replace />;

  // The phase goes along between the two tabs it narrows, as on the grower's own page.
  const byPhase = (key: GrowTab) => key === 'diary' || key === 'pictures';
  const tabTo = (key: GrowTab) => atChapter(growTabPath(base, key), byPhase(key) ? (chapter?.phaseId ?? null) : null);
  const current = windowIsCurrent(page.range.endsAt, now);
  // The newest day is today where the grow runs and the reader's window has not closed.
  const running = page.endedAt === null && current && (chapter === null || chapter.dayTo === null);
  const show = (pictures: GrowPicture[], opened: GrowPicture, close: () => void) => (
    <PictureViewer
      pictures={pictures.map(one => picture(one.mediaId, PUBLIC_WIDTH.cover))}
      captions={pictures.map(one => pictureCaption(t, one, null))}
      from={Math.max(
        0,
        pictures.findIndex(one => one.mediaId === opened.mediaId),
      )}
      onClose={close}
    />
  );
  // A link for a stretch of days leads to those, and calls them no whole grow. One that ends after the grow did has its end.
  const { startsAt } = page.range;
  const wholeGrow = (current || page.endedAt !== null) && (startsAt === null || DateTime.fromISO(startsAt) <= DateTime.fromISO(page.startedAt));
  const reading = { page, address, now, running, chapter, picturesTo: tabTo('pictures'), show };

  return (
    <article className={styles.diary}>
      {banner}

      <header className={styles.head} data-covered={coverId !== null}>
        {coverId ? (
          <Photo
            src={picture(coverId, PUBLIC_WIDTH.cover)}
            alt={t('publicPage.coverAlt', { name: page.name })}
            className={styles.cover}
            fallback={
              // A cover the reader's window does not reach gives way to the newest picture that it does.
              newest && newest !== coverId ? (
                <img className={ui.cover} src={picture(newest, PUBLIC_WIDTH.cover)} alt={t('publicPage.coverAlt', { name: page.name })} />
              ) : (
                <Leaf size={36} strokeWidth={1.25} aria-hidden />
              )
            }
          />
        ) : null}

        <div className={`${ui.stack2} ${styles.headText}`}>
          <div className={ui.rowTop}>
            <div className={styles.titles}>
              <h1 className={styles.title}>{page.name}</h1>
              <Author author={page.author} picture={picture} aside={aside} />
            </div>
            {page.dayNumber !== null ? (
              // Read in its order, "Tag 14": the word over the figure.
              <div className={styles.day}>
                {/* A grow that is over stopped counting on the day it ended, and
                    the figure beside this word is frozen there - so "day" reads
                    as a count still running on a diary the line underneath
                    already dates to last August. The end is the reader's own:
                    a link whose window closed before the grow did is inside a
                    diary that had not ended, exactly as the days on this page
                    are. */}
                <span className="label">{t(page.endedAt ? 'grow.finalDay' : 'home.card.day')}</span>
                <span className={`figure ${styles.dayFigure}`}>{page.dayNumber}</span>
              </div>
            ) : null}
          </div>

          {page.description ? <p className={styles.description}>{page.description}</p> : null}
          <Facts page={page} />
          {page.harvest ? <Harvest harvest={page.harvest} plants={page.plants} /> : null}
        </div>
      </header>

      <Tabs
        label={t('grow.tabsLabel')}
        items={tabs.map(key => ({ key, label: t(`grow.tabs.${key}`), to: tabTo(key), end: key === 'diary' }))}
      />

      {byPhase(tab) ? (
        <PhaseStrip chapters={chapters} chosen={chosen} wholeGrow={wholeGrow} coverMediaId={page.coverMediaId} films={page.films ?? []} picture={picture} />
      ) : null}

      {tab === 'diary' && chapter === null ? curves : null}
      {tab === 'diary' && chapter === null ? (
        <WeeksView {...reading} weeks={[...page.weeks, ...(earlier?.weeks ?? [])]} more={earlier?.more ? { load: earlier.more, pending: earlier.pending } : null} />
      ) : null}
      {tab === 'diary' && chapter !== null ? <ChapterWeeks key={chapter.phaseId} {...reading} /> : null}
      {tab === 'pictures' ? <PublicPictures key={chapter?.phaseId ?? 'whole'} {...reading} /> : null}
      {tab === 'plants' ? (
        <PlantRows
          rows={(page.plantList ?? []).map(({ stage, ...plant }) => ({ plant, stage, place: null, to: null }))}
          ended={page.endedAt !== null}
        />
      ) : null}
      {tab === 'feeding' ? <SchemeView scheme={page.scheme} week={current ? page.schemeWeek : null} autoflower={page.type === 'autoflower'} /> : null}
      {tab === 'report' ? <PublicReport page={page} address={address} base={base} wholeGrow={wholeGrow} /> : null}
    </article>
  );
}

interface Reading {
  page: PublicGrowPage;
  address: PublicAddress;
  now: DateTime;
  running: boolean;
  chapter: GrowChapter | null;
  picturesTo: string;
  show: (pictures: GrowPicture[], opened: GrowPicture, close: () => void) => ReactNode;
}

type More = { load: () => void; pending: boolean } | null;

/** The days, for a reader who is handed them and their pictures, and no way into the account behind them. */
function WeeksView({ page, address, now, running, chapter, picturesTo, show, weeks, more, failed }: Reading & { weeks: GrowDiaryWeek[]; more: More; failed?: ReactNode }) {
  const { t } = useTranslation();
  if (weeks.length === 0 && more === null) return <NothingHere icon={NotebookPen}>{t(chapter ? 'grow.phases.nothing' : 'publicPage.nothingInWindow')}</NothingHere>;

  const reader: DiaryReader = {
    zone: null,
    readingNames: page.readingNames,
    picture: address.picture,
    cameras: [],
    byline: false,
    // By name whatever the counts switch says: a line about some of them says which.
    plants: page.plants,
    thumbnails: true,
    correct: () => undefined,
    curveOf: () => null,
    curvesOf: () => null,
  };

  return <DiaryView weeks={weeks} reader={reader} chapter={chapter} picturesTo={picturesTo} failed={failed} show={show} days={{ now, running, more }} />;
}

function ChapterWeeks(reading: Reading) {
  const read = usePublicChapterWeeks(reading.address, daysOfChapter(reading.chapter));

  if (read.isPending) return <Waiting lines={4} />;
  if (!read.data) return <LoadFailed retry={() => void read.refetch()} />;

  return (
    <WeeksView
      {...reading}
      failed={<RefreshFailed failedAt={read.isError ? read.dataUpdatedAt : null} now={reading.now} />}
      weeks={itemsOf(read.data)}
      more={read.hasNextPage ? { load: () => void read.fetchNextPage(), pending: read.isFetchingNextPage } : null}
    />
  );
}

function PublicPictures({ address, now, running, chapter, show }: Reading) {
  const read = usePublicPictures(address, daysOfChapter(chapter));

  if (read.isPending) return <Waiting lines={4} />;
  if (!read.data) return <LoadFailed retry={() => void read.refetch()} />;

  return (
    <PicturesView
      weeks={itemsOf(read.data)}
      chapter={chapter}
      picture={address.picture}
      userId={null}
      running={running}
      watched={false}
      failed={<RefreshFailed failedAt={read.isError ? read.dataUpdatedAt : null} now={now} />}
      more={read.hasNextPage ? { load: () => void read.fetchNextPage(), pending: read.isFetchingNextPage, failed: read.isFetchNextPageError } : null}
      show={show}
    />
  );
}

function PublicReport({ page, address, base, wholeGrow }: { page: PublicGrowPage; address: PublicAddress; base: string; wholeGrow: boolean }) {
  const { t } = useTranslation();
  const report = usePublicReport(address);

  if (report.isPending) return <Waiting lines={4} />;
  if (!report.data) return <LoadFailed retry={() => void report.refetch()} />;

  return (
    <ReportView
      report={report.data}
      plants={page.plants}
      whole={{ chapters: page.chapters ?? [], films: page.films ?? [], coverMediaId: page.coverMediaId, wholeGrow }}
      picturesTo={growTabPath(base, 'pictures')}
      diaryTo={base}
      picture={address.picture}
      zone={null}
      measurements={page.readingNames}
      byline={false}
      nameOf={({ phaseId, stage, preset }) =>
        chapterName(t, page.chapters?.find(chapter => chapter.phaseId === phaseId) ?? { stage, preset, split: null })
      }
      whereOf={() => null}
      // The calendar the days are counted on is the grower's, whose zone a reader from outside is not told.
      dayOf={() => null}
      correct={() => undefined}
    />
  );
}

/**
 * Who the diary is by. The handle is the only name anybody here ever has; the
 * line of text and the picture are the profile, which is a separate thing its
 * owner decides to publish - so a handle with neither leads nowhere and is not
 * made a link.
 */
function Author({ author, picture, aside }: { author: PublicAuthor; picture: Picture; aside?: ReactNode }) {
  const published = author.bio !== null || author.avatarMediaId !== null;
  const avatar = author.avatarMediaId ? picture(author.avatarMediaId, PUBLIC_WIDTH.avatar) : null;

  const name = (
    <>
      <Photo src={avatar} alt="" className={styles.avatar} fallback={initials(author.handle)} />
      <span className={styles.handle}>@{author.handle}</span>
    </>
  );

  return (
    <>
      <div className={styles.author}>
        {published ? (
          <Link to={`/@${author.handle}`} className={styles.authorLink}>
            {name}
            <ChevronRight size={14} strokeWidth={2} aria-hidden />
          </Link>
        ) : (
          <span className={styles.authorLink}>{name}</span>
        )}
        {aside}
      </div>
      {author.bio ? <p className={styles.bio}>{author.bio}</p> : null}
    </>
  );
}

/** "Flowering · late flower · week 5 · Amnesia, Gelato · 3 plants · from 15 Aug" - what the diary is, in one line. */
function Facts({ page }: { page: PublicGrowPage }) {
  const { t } = useTranslation();
  const from = DateTime.fromISO(page.startedAt);
  const until = page.endedAt ? DateTime.fromISO(page.endedAt) : null;
  const stage = page.stage ? stageLabel(t, page.stage, page.preset) : null;
  // A running grow that is split or all cut is said as its owner's page says it, and the week of one stage with neither.
  const instead = page.endedAt ? null : insteadOfPhase(t, page, stage ?? '');

  const parts = [
    // A grow that ended without a phase is said by how long it ran: "Noch keine Phase" waits for one.
    instead ??
      stage ??
      (page.endedAt
        ? page.dayNumber !== null
          ? t('grow.days', { count: page.dayNumber })
          : null
        : t('home.card.noPhase')),
    // The week of the stage the word before it names, which is what the owner's
    // own header says. Glued to a stage name, the week of the whole grow
    // told a reader that a grow had been curing for thirty-two weeks when it
    // had been curing for twelve.
    page.stageWeek !== null && !instead ? t('grow.week', { week: page.stageWeek }) : null,
    page.strains.length > 0 ? page.strains.join(', ') : null,
    page.plantCount ? t('home.card.plants', { count: page.plantCount }) : null,
    t(`publicPage.type.${page.type}`),
    until
      ? t('publicPage.ran', { from: from.toFormat(DAY), to: until.toFormat(DAY) })
      : t('publicPage.since', { from: from.toFormat(DAY) }),
  ].filter((part): part is string => Boolean(part));

  return <p className={styles.facts}>{parts.join(' · ')}</p>;
}

/**
 * The harvest, where there is one. A weight the owner chose to keep to
 * themselves is not here at all rather than dashed out, which is why a null
 * weight simply drops its half of the line.
 */
function Harvest({ harvest, plants }: { harvest: GrowHarvest; plants: PublicGrowPage['plants'] }) {
  const { t } = useTranslation();
  const weights = [
    harvest.wetWeightG !== null ? t('grow.report.wet', { grams: looseFigure(harvest.wetWeightG) }) : null,
    harvest.dryWeightG !== null ? t('grow.report.dry', { grams: looseFigure(harvest.dryWeightG) }) : null,
  ].filter((part): part is string => part !== null);

  return (
    <p className={styles.harvest}>
      {harvestWord(t, harvest, plants)}
      {harvest.harvestedAt ? ` · ${calendarDay(harvest.harvestedAt, null)}` : ''}
      {weights.length > 0 ? ` · ${weights.join(' · ')}` : ''}
    </p>
  );
}
