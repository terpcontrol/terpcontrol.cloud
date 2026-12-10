import { Download, Leaf } from 'lucide-react';
import type { DateTime } from 'luxon';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { GrowListItem, GrowReportPhase, Space } from '@fg2/shared-types/v1';
import { exportFilename, useAskExport, useDownloadExport } from '@/api/exports';
import { useGrowPlants, useGrowReport } from '@/api/grows';
import { isBuilding, useMedia } from '@/api/media';
import { THUMBNAIL_WIDTH, mediaUrl } from '@/api/session';
import { useCorrecting } from '@/log/corrections';
import { durationFigure } from '@/ui/age';
import { dayNightFigure, decimalFigure, fileSize, looseFigure } from '@/ui/figures';
import { growDayOf } from '@/ui/entries';
import { Facts } from '@/ui/Facts';
import { Term } from '@/ui/Help';
import { Lines } from '@/ui/Lines';
import { LoadFailed, RefreshFailed, Refused, Waiting } from '@/ui/PageState';
import { useShape } from '@/app/shell/shape';
import { growStanding } from '@/ui/session-access';
import ui from '@/ui/ui.module.css';
import { stageLabel } from '@/ui/presets';
import { useNow } from '@/ui/useNow';
import { DAY_IN_YEAR, useZone, zoned } from '@/ui/zone';
import { harvestWord, writtenLine } from './diary/days';
import { DiaryLine } from './diary/DiaryLine';
import { placeName } from './placement';
import styles from './Report.module.css';

/**
 * The Report tab: the grow as chapters, one per phase, newest first. Each
 * chapter is its cover, its day range, how the tent was kept during it and
 * what was done to the plants - the same story the public page will tell.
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
  picturesTo,
}: {
  grow: GrowListItem;
  spaces: Space[];
  mayOwn: boolean;
  now: DateTime;
  /** The grow's pictures, which the count of them leads to. */
  picturesTo: string;
}) {
  const { t } = useTranslation();
  const report = useGrowReport(grow.id);
  const plants = useGrowPlants(grow.id);

  if (report.isPending) return <Waiting lines={4} />;
  if (!report.data) return <LoadFailed retry={() => void report.refetch()} />;

  const { totals, harvest } = report.data;

  return (
    <div className={styles.report}>
      <RefreshFailed failedAt={report.isError ? report.dataUpdatedAt : null} now={now} />

      <dl className={`${ui.strip} ${ui.stripEven} ${styles.totals}`}>
        {/* Each label counts its own figure: "1 day", not "1 days". */}
        <Total value={report.data.dayCount} label={t('grow.report.days', { count: report.data.dayCount })} />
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
          {harvestWord(t, harvest, plants.data?.items ?? [])}
          {harvest.wetWeightG !== null ? ` · ${t('grow.report.wet', { grams: looseFigure(harvest.wetWeightG) })}` : ''}
          {harvest.dryWeightG !== null ? ` · ${t('grow.report.dry', { grams: looseFigure(harvest.dryWeightG) })}` : ''}
        </p>
      ) : null}

      {/* A grow that ended without a phase has none coming: said as how long it ran, which its chapters would have told. */}
      {report.data.phases.length === 0 ? (
        <p className={styles.empty}>{grow.endedAt ? t('grow.report.noPhaseEnded', { count: report.data.dayCount }) : t('grow.report.noPhase')}</p>
      ) : null}

      {report.data.phases.map(chapter => (
        <Chapter
          key={chapter.phaseId}
          chapter={chapter}
          grow={grow}
          plantCount={plants.data?.items.length ?? null}
          people={report.data.people}
          spaces={spaces}
        />
      ))}

      <Export growId={grow.id} mayOwn={mayOwn} />
    </div>
  );
}

/**
 * The grow as a file: its diary, its CSVs, its photos and its cameras' pictures in one zip.
 *
 * The zip is built in the background, so this is a button and then a job: the
 * row it is asked for is polled until it is ready or has failed, and a failure
 * says what went wrong rather than sitting at "building" for ever. The demo is
 * offered nothing, because a demo session owns none of this and the route
 * refuses it - a button that would be refused is not a button.
 */
function Export({ growId, mayOwn }: { growId: string; mayOwn: boolean }) {
  const { steering, cameras } = useShape();
  const { t } = useTranslation();
  const ask = useAskExport(growId);
  const [mediaId, setMediaId] = useState<string | null>(null);
  const job = useMedia(mediaId);
  const download = useDownloadExport();

  if (!mayOwn) return null;

  const row = job.data;
  const status = row?.exportJob?.status ?? null;
  const ready = row && status === 'ready' ? row : null;

  return (
    <section className={`${ui.card} ${styles.export}`} data-print="omit">
      <div className={styles.exportText}>
        <span className="label">{t('grow.report.export.title')}</span>
        {/* The climate is in it only where a device measured one. */}
        <p className={ui.note}>
          {t(steering ? 'grow.report.export.note' : 'grow.report.export.noteNoClimate')}
          {cameras > 0 ? ` ${t('grow.report.export.cameras')}` : null}
        </p>
        {status === 'queued' || status === 'rendering' ? (
          <p className={styles.exportStatus} role="status">
            {t(`grow.report.export.${status}`)}
          </p>
        ) : null}
        {status === 'failed' ? (
          <p className={ui.problem} role="alert">
            {row?.exportJob?.error || t('grow.report.export.failedPlain')}
          </p>
        ) : null}
        <Refused error={ask.error} />
        <Refused error={download.error} />
      </div>

      {/*
        A button rather than a link: an export is served to a session, not to
        the long-lived token a picture's URL carries, and nothing sets a header
        on a navigation - so the bytes are fetched and handed to a download.
      */}
      {ready ? (
        <button
          type="button"
          className={`${ui.button} ${ui.primary}`}
          disabled={download.isPending}
          onClick={() => download.mutate({ mediaId: ready.id, filename: exportFilename(ready) })}
        >
          <Download size={14} strokeWidth={1.75} aria-hidden />
          {t('grow.report.export.download', { size: fileSize(ready.bytes) })}
        </button>
      ) : (
        <button
          type="button"
          className={ui.button}
          disabled={ask.isPending || isBuilding(row)}
          onClick={() => ask.mutate(undefined, { onSuccess: accepted => setMediaId(accepted.media.id) })}
        >
          {status === 'failed' ? t('grow.report.export.again') : t('grow.report.export.ask')}
        </button>
      )}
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

function Chapter({
  chapter,
  grow,
  plantCount,
  people,
  spaces,
}: {
  chapter: GrowReportPhase;
  grow: GrowListItem;
  /** How many plants the grow has, which a split's chapter says its own of. */
  plantCount: number | null;
  people: { id: string; handle: string }[];
  spaces: Space[];
}) {
  const { t } = useTranslation();
  const zone = useZone();
  const now = useNow();
  const correcting = useCorrecting();
  const cover = chapter.coverMediaId ? mediaUrl(chapter.coverMediaId, THUMBNAIL_WIDTH.cover * 2) : null;
  const temperature = chapter.climate.find(row => row.metric === 'temperature');
  const humidity = chapter.climate.find(row => row.metric === 'humidity');
  const where = (chapter.spaceIds ?? []).map(id => placeName(t, spaces, id)).join(', ');
  const stage = stageLabel(t, chapter.stage, chapter.preset);
  // A phase only some of the plants entered is a chapter of its own, named by how many of them: "Blüte · 1 von 2 Pflanzen".
  const split = grow.phases.find(phase => phase.id === chapter.phaseId)?.plantIds ?? null;

  return (
    <article className={styles.chapter}>
      <span className={styles.cover}>
        {cover ? <img className={ui.cover} src={cover} alt="" loading="lazy" /> : <Leaf size={22} strokeWidth={1.5} aria-hidden />}
      </span>
      <div className={styles.chapterText}>
        <h2 className={styles.chapterTitle}>{split && plantCount ? t('grow.splitOf', { stage, part: split.length, count: plantCount }) : stage}</h2>
        <Facts
          className={styles.chapterMeta}
          facts={[
            chapter.dayTo === null
              ? t('grow.report.dayFromToToday', { from: chapter.dayFrom })
              : t('grow.dayRange', { from: chapter.dayFrom, to: chapter.dayTo }),
            t('grow.days', { count: chapter.dayCount }),
            where,
          ]}
        />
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
      {/* Under the cover and the story, across the card: a line of training has the card's width to be read in. */}
      {chapter.training.length > 0 ? (
        <div className={styles.training}>
          <Lines>
            {chapter.training.map(entry => {
              const day = growDayOf(grow, entry.occurredAt);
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
                  measurements={grow.measurements}
                  byline
                  onOpen={correcting(entry, { label: grow.name, dayNumber: day, ...growStanding(grow) })}
                />
              );
            })}
          </Lines>
        </div>
      ) : null}
    </article>
  );
}
