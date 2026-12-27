import { Leaf } from 'lucide-react';
import type { DateTime } from 'luxon';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type {
  ChapterFilm,
  Entry,
  GrowChapter,
  GrowListItem,
  GrowReport,
  GrowReportPhase,
  Person,
  Plant,
  ReadingName,
  Space,
} from '@fg2/shared-types/v1';
import { useExport } from '@/api/exports';
import { useGrowPlants, useGrowReport } from '@/api/grows';
import { THUMBNAIL_WIDTH, mediaUrl } from '@/api/session';
import { useCorrecting } from '@/log/corrections';
import { durationFigure } from '@/ui/age';
import { dayNightFigure, decimalFigure, looseFigure } from '@/ui/figures';
import { growDayOf } from '@/ui/entries';
import { ExportButtons, ExportLines } from '@/ui/Export';
import { Facts } from '@/ui/Facts';
import { FilmViewer } from '@/ui/FilmViewer';
import { Term } from '@/ui/Help';
import { Lines } from '@/ui/Lines';
import { LoadFailed, RefreshFailed, Waiting } from '@/ui/PageState';
import { useShape } from '@/app/shell/shape';
import { growStanding } from '@/ui/session-access';
import ui from '@/ui/ui.module.css';
import { stageLabel } from '@/ui/presets';
import { useNow } from '@/ui/useNow';
import { DAY_IN_YEAR, useZone, zoned } from '@/ui/zone';
import { harvestWord, writtenLine } from './diary/days';
import { DiaryLine } from './diary/DiaryLine';
import { atChapter, chapterDays, filmsOf, filmsOfGrow, type Film } from './phases/chapters';
import { PlayButton } from './phases/PhaseStrip';
import { placeName } from './placement';
import styles from './Report.module.css';

/**
 * The Report tab: the grow as chapters, one per phase, newest first. Each
 * chapter is its cover, its day range, how the tent was kept during it and
 * what was done to the plants, with its film and the way to its days in the
 * diary - the same story the public page tells. Over them stands the grow as a
 * whole, where there is a film of it.
 *
 * It is also where the whole grow is taken away. A grower who wants everything
 * wants it as the record rather than as a screen, and the record of a grow is
 * what this tab already is, so the zip is offered at the end of it.
 */
export function Report({
  grow,
  spaces,
  mayOwn,
  now,
  chapters,
  films,
  picturesTo,
  diaryTo,
}: {
  grow: GrowListItem;
  spaces: Space[];
  mayOwn: boolean;
  now: DateTime;
  /** The phases of the grow and the films of it as a whole, as the row over its diary has them. */
  chapters: readonly GrowChapter[];
  films: readonly ChapterFilm[];
  /** The grow's pictures, which the count of them leads to. */
  picturesTo: string;
  /** The grow's diary, which each chapter leads into at its own days. */
  diaryTo: string;
}) {
  const { t } = useTranslation();
  const zone = useZone();
  const correcting = useCorrecting();
  const report = useGrowReport(grow.id);
  const plants = useGrowPlants(grow.id);

  if (report.isPending) return <Waiting lines={4} />;
  if (!report.data) return <LoadFailed retry={() => void report.refetch()} />;

  const count = plants.data?.items.length ?? null;

  return (
    <ReportView
      report={report.data}
      plants={plants.data?.items ?? []}
      whole={{ chapters, films, coverMediaId: grow.coverMediaId }}
      picturesTo={picturesTo}
      diaryTo={diaryTo}
      picture={mediaUrl}
      zone={zone}
      measurements={grow.measurements}
      byline
      failed={<RefreshFailed failedAt={report.isError ? report.dataUpdatedAt : null} now={now} />}
      nameOf={chapter => {
        // A phase only some of the plants entered is a chapter of its own, named by how many of them: "Blüte · 1 von 2 Pflanzen".
        const split = grow.phases.find(phase => phase.id === chapter.phaseId)?.plantIds ?? null;
        const stage = stageLabel(t, chapter.stage, chapter.preset);
        return split && count ? t('grow.splitOf', { stage, part: split.length, count }) : stage;
      }}
      whereOf={chapter => (chapter.spaceIds ?? []).map(id => placeName(t, spaces, id)).join(', ')}
      dayOf={at => growDayOf(grow, at)}
      correct={(entry, dayNumber) => correcting(entry, { label: grow.name, dayNumber, ...growStanding(grow) })}
    >
      <Export growId={grow.id} mayOwn={mayOwn} owner={grow.owner} />
    </ReportView>
  );
}

/** What the grow as a whole is seen by. */
interface WholeGrow {
  chapters: readonly GrowChapter[];
  films: readonly ChapterFilm[];
  coverMediaId: string | null;
  /** False for a reader whose window holds only a part of the grow, as on `PhaseStrip`. */
  wholeGrow?: boolean;
}

interface ReportViewProps {
  report: GrowReport;
  /** The grow's plants by name, which a harvest of some of them is told by. */
  plants: readonly Pick<Plant, 'id' | 'label'>[];
  whole: WholeGrow;
  picturesTo: string;
  diaryTo: string;
  picture: (mediaId: string, width?: number) => string | null;
  zone: string | null;
  measurements: ReadingName[];
  byline: boolean;
  failed?: ReactNode;
  nameOf: (chapter: GrowReportPhase) => string;
  /** Where the plants stood during a chapter; nothing where the reader is not told. */
  whereOf: (chapter: GrowReportPhase) => string | null;
  /** The day of the grow an instant falls on, where the reader knows the calendar it is counted on. */
  dayOf: (at: string) => number | null;
  /** The sheet that corrects a line, where the reader has one. */
  correct: (entry: Entry, dayNumber: number | null) => (() => void) | undefined;
  children?: ReactNode;
}

/** The report as a page, whoever reads it: the counts, the harvest and the chapters. */
export function ReportView(props: ReportViewProps) {
  const { report, plants, picturesTo, failed = null, children = null } = props;
  const { t } = useTranslation();
  const { totals, harvest } = report;

  return (
    <div className={styles.report}>
      {failed}

      <dl className={`${ui.strip} ${ui.stripEven} ${styles.totals}`}>
        {/* Each label counts its own figure: "1 day", not "1 days". */}
        <Total value={report.dayCount} label={t('grow.report.days', { count: report.dayCount })} />
        <Total value={totals.entryCount} label={t('grow.report.entries', { count: totals.entryCount })} />
        <Total value={totals.waterCount} label={t('grow.report.waters', { count: totals.waterCount })} />
        <Total value={totals.feedCount} label={t('grow.report.feeds', { count: totals.feedCount })} />
        <Total
          value={totals.photoCount}
          label={t('grow.report.photos', { count: totals.photoCount })}
          to={totals.photoCount > 0 ? picturesTo : undefined}
        />
      </dl>

      {harvest ? (
        <p className={styles.harvest}>
          {harvestWord(t, harvest, plants)}
          {harvest.wetWeightG !== null ? ` · ${t('grow.report.wet', { grams: looseFigure(harvest.wetWeightG) })}` : ''}
          {harvest.dryWeightG !== null ? ` · ${t('grow.report.dry', { grams: looseFigure(harvest.dryWeightG) })}` : ''}
        </p>
      ) : null}

      {/* A grow that ended without a phase has none coming: said as how long it ran, which its chapters would have told. */}
      {report.phases.length === 0 ? (
        <p className={styles.empty}>{report.endedAt ? t('grow.report.noPhaseEnded', { count: report.dayCount }) : t('grow.report.noPhase')}</p>
      ) : null}

      <Whole {...props} />

      {report.phases.map(chapter => (
        <Chapter key={chapter.phaseId} chapter={chapter} {...props} />
      ))}

      {children}
    </div>
  );
}

/**
 * The grow as a file: its diary, its CSVs, its photos and its cameras' pictures in one zip.
 *
 * The demo is offered nothing, because a demo session owns none of this and the route
 * refuses it - a button that would be refused is not a button. Somebody else's grow says who can export it.
 */
function Export({ growId, mayOwn, owner }: { growId: string; mayOwn: boolean; owner: Person | null }) {
  const { steering, cameras } = useShape();
  const { t } = useTranslation();
  const zip = useExport(growId, mayOwn);

  if (!mayOwn) {
    return owner ? (
      <p className={ui.note} data-print="omit">
        {t('grow.report.export.ownerOnly', { handle: owner.handle })}
      </p>
    ) : null;
  }

  return (
    <section className={`${ui.card} ${styles.export}`} data-print="omit">
      <div className={styles.exportText}>
        <span className="label">{t('grow.report.export.title')}</span>
        {/* The climate is in it only where a device measured one. */}
        <p className={ui.note}>
          {t(steering ? 'grow.report.export.note' : 'grow.report.export.noteNoClimate')}
          {cameras > 0 ? ` ${t('grow.report.export.cameras')}` : null}
        </p>
        <ExportLines of={zip} />
      </div>

      <div className={styles.exportButtons}>
        <ExportButtons of={zip} ask={t('grow.report.export.ask')} look={ui.button} />
      </div>
    </section>
  );
}

/** One figure of the grow; the photos open the pictures they count. */
function Total({ value, label, to }: { value: number; label: string; to?: string }) {
  return (
    <div>
      <dd className={`figure ${ui.stripValue} ${styles.totalValue}`}>
        {to ? (
          <Link to={to} replace className={styles.totalOpen}>
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
      <dt className="caption">{label}</dt>
    </div>
  );
}

/** The grow as a whole over its chapters, with its film; nothing where no camera filmed it or its one chapter says the same. */
function Whole({ report, whole, picture, diaryTo }: ReportViewProps) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState<Film[] | null>(null);
  // The only chapter plays its film itself.
  const films = whole.films.length > 0 || whole.chapters.length > 1 ? filmsOfGrow(t, whole.chapters, whole.films) : [];
  if (films.length === 0 && !playing) return null;

  const name = t(whole.wholeGrow === false ? 'grow.phases.everything' : 'grow.phases.whole');
  const coverMediaId = whole.coverMediaId ?? whole.chapters.findLast(chapter => chapter.coverMediaId !== null)?.coverMediaId ?? null;
  const cover = coverMediaId ? picture(coverMediaId, THUMBNAIL_WIDTH.cover * 2) : null;

  return (
    <article className={`${styles.chapter} ${styles.whole}`} data-print="omit">
      <span className={styles.cover}>
        {cover ? <img className={ui.cover} src={cover} alt="" loading="lazy" /> : <Leaf size={22} strokeWidth={1.5} aria-hidden />}
      </span>
      <div className={styles.chapterText}>
        <h2 className={styles.chapterTitle}>{name}</h2>
        <Facts className={styles.chapterMeta} facts={[t('grow.days', { count: report.dayCount })]} />
      </div>
      <div className={styles.chapterWays}>
        <PlayButton of={name} onPlay={() => setPlaying(films)} className={ui.button} />
        <Link to={diaryTo} className={ui.button} aria-label={t('grow.phases.openDiaryOf', { name })}>
          {t('grow.phases.openDiary')}
        </Link>
      </div>
      {playing ? <FilmViewer films={playing.map(film => ({ ...film, src: picture(film.mediaId) }))} onClose={() => setPlaying(null)} /> : null}
    </article>
  );
}

function Chapter({
  chapter,
  report: { people },
  picture,
  diaryTo,
  zone,
  measurements,
  byline,
  nameOf,
  whereOf,
  dayOf,
  correct,
}: ReportViewProps & { chapter: GrowReportPhase }) {
  const { t } = useTranslation();
  const now = useNow();
  // The films as they were asked for: a refresh that knows fewer of them must not pull the one playing away.
  const [playing, setPlaying] = useState<Film[] | null>(null);
  const cover = chapter.coverMediaId ? picture(chapter.coverMediaId, THUMBNAIL_WIDTH.cover * 2) : null;
  const name = nameOf(chapter);
  const temperature = chapter.climate.find(row => row.metric === 'temperature');
  const humidity = chapter.climate.find(row => row.metric === 'humidity');

  return (
    <article className={styles.chapter}>
      <span className={styles.cover}>
        {cover ? <img className={ui.cover} src={cover} alt="" loading="lazy" /> : <Leaf size={22} strokeWidth={1.5} aria-hidden />}
      </span>
      <div className={styles.chapterText}>
        <h2 className={styles.chapterTitle}>{name}</h2>
        <Facts className={styles.chapterMeta} facts={[chapterDays(t, chapter), t('grow.days', { count: chapter.dayCount }), whereOf(chapter)]} />
        {/* The same three figures a day card of this grow carries, in the same
            order - the temperatures, the humidity and the hours of light - and
            then how much of the chapter sat inside its own band. The light was
            the one the report left out, though the server had measured it for
            the day and night split this line is already drawn from. */}
        {temperature ? (
          <Facts
            className={styles.chapterMeta}
            facts={[
              `${dayNightFigure(temperature, 1)} °C`,
              humidity?.averageValue !== null && humidity !== undefined ? `${decimalFigure(humidity.averageValue, 0)} %` : null,
              chapter.lightHours !== null ? durationFigure(decimalFigure(chapter.lightHours, 0), 'h') : null,
              // Every chapter's share carries its help alike: the first alone underlined read as the one figure that had any.
              chapter.inBandPercent === null ? null : <Term topic="band">{t('space.inBand', { percent: Math.round(chapter.inBandPercent) })}</Term>,
            ]}
          />
        ) : null}
        <Facts
          className={styles.chapterMeta}
          facts={[t('grow.report.waterCount', { count: chapter.waterCount }), t('grow.report.feedCount', { count: chapter.feedCount })]}
        />
      </div>
      {/* What the chapter was like to look at: its film, and its days. */}
      <div className={styles.chapterWays} data-print="omit">
        {chapter.films?.length > 0 ? <PlayButton of={name} onPlay={() => setPlaying(filmsOf(t, name, chapter.films))} className={ui.button} /> : null}
        <Link to={atChapter(diaryTo, chapter.phaseId)} className={ui.button} aria-label={t('grow.phases.openDiaryOf', { name })}>
          {t('grow.phases.openDiary')}
        </Link>
      </div>
      {playing ? <FilmViewer films={playing.map(film => ({ ...film, src: picture(film.mediaId) }))} onClose={() => setPlaying(null)} /> : null}
      {/* Under the cover and the story, across the card: a line of training has the card's width to be read in. */}
      {chapter.training.length > 0 ? (
        <div className={styles.training}>
          <Lines>
            {chapter.training.map(entry => {
              const day = dayOf(entry.occurredAt);
              return (
                <DiaryLine
                  key={entry.id}
                  line={writtenLine(entry)}
                  stamp={[day === null ? null : t('home.card.dayN', { day }), zoned(entry.occurredAt, zone).toFormat(DAY_IN_YEAR)]
                    .filter(Boolean)
                    .join(' · ')}
                  zone={zone}
                  now={now}
                  people={people}
                  measurements={measurements}
                  byline={byline}
                  onOpen={correct(entry, day)}
                />
              );
            })}
          </Lines>
        </div>
      ) : null}
    </article>
  );
}
