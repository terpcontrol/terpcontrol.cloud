import { DateTime } from 'luxon';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { Entry, GrowListItem, GrowSeries, MeasurementDefinition, Plant } from '@fg2/shared-types/v1';
import { usePageOfGrow } from '@/app/places';
import { useGrow, useGrowPlants, useMeasurementSeries, usePlantEntries, useRemovePlant } from '@/api/grows';
import { useHarvests } from '@/api/lifecycle';
import { noLongerThere } from '@/api/problem';
import { mediaUrl, THUMBNAIL_WIDTH, useSession } from '@/api/session';
import { useSpaces } from '@/api/spaces';
import type { Translate } from '@/i18n/i18n';
import { useCorrecting } from '@/log/corrections';
import { useLog } from '@/log/log-context';
import { Asking } from '@/ui/Asking';
import { authorOf, growDayOf, headlineOf, KIND_ICON } from '@/ui/entries';
import { LoadFailed, NoLongerHere, NothingHere, Refused, RefreshFailed, Waiting } from '@/ui/PageState';
import { enough, growStanding, useHosts, useMayWith } from '@/ui/session-access';
import { Menu } from '@/ui/Menu';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { zoned, NARROW_DAY, useZone } from '@/ui/zone';
import { BackLink } from '@/ui/BackLink';
import { namesOf, weightsOf } from '../harvest';
import { HarvestSheet } from '../HarvestSheet';
import { HarvestWeights } from '../HarvestWeights';
import { withUnit } from '../measurements/definitions';
import { MoveSheet } from '../MoveSheet';
import { SplitSheet } from '../SplitSheet';
import { PlantChart } from './PlantChart';
import { RenameSheet } from './RenameSheet';
import { looseFigure } from '@/ui/figures';
import styles from './Plant.module.css';

/** How many lines of its own a plant shows before the rest are left to the timeline. */
const LINES = 12;

/**
 * One plant of a grow: what it is, where it stands in the grow's day count,
 * what has been measured on it, and what was written about it alone.
 *
 * It is deliberately a small page. A plant is not a second grow - its climate,
 * its feeding and its phase are the grow's - so what is here is only what is
 * true of this plant and of no other: its own readings against its siblings',
 * its own pictures, and the lines that name it.
 */
export function PlantPage() {
  const { growId = '', plantId = '' } = useParams();
  const { t } = useTranslation();
  const now = useNow();
  const grow = useGrow(growId);
  usePageOfGrow(grow.data);
  const plants = useGrowPlants(growId);
  // Asked once the plant is known to be the grow's: a deleted plant's address leads to Pflanzen and asks nothing.
  const entries = usePlantEntries(plantId, plants.data?.items.some(one => one.id === plantId) === true);
  const perPlant = (grow.data?.measurements ?? []).filter(definition => definition.perPlant);
  const series = useMeasurementSeries(
    growId,
    'grow',
    perPlant.map(definition => definition.key),
  );
  const spaces = useSpaces();
  const mayWith = useMayWith();
  const hosts = useHosts();
  const [sheet, setSheet] = useState<PlantSheet | null>(null);
  const [removing, setRemoving] = useState(false);
  const more = useRef<HTMLDivElement>(null);
  const remove = useRemovePlant();
  // Asked of a plant that came down, which is what has a harvest's line to be weighed on.
  const harvests = useHarvests(growId, plants.data?.items.some(one => one.id === plantId && one.harvest !== null) === true);
  const navigate = useNavigate();
  const { tell } = useLog();

  if (grow.isPending || plants.isPending) {
    return (
      <section className={`${ui.stack4} ${ui.page} ${styles.page}`}>
        <Waiting lines={2} />
        <Waiting lines={3} />
      </section>
    );
  }
  if (!grow.data || !plants.data) {
    return noLongerThere(grow.error) || noLongerThere(plants.error) ? (
      <NoLongerHere what="grow" />
    ) : (
      <LoadFailed
        retry={() => {
          void grow.refetch();
          void plants.refetch();
        }}
      />
    );
  }

  const all = plants.data.items;
  const plant = all.find(one => one.id === plantId);
  // A plant that is gone - deleted here, taken back with its toast's undo, or never of this grow - leaves its grow's
  // Pflanzen open in its place, with that page's own title and way back, rather than a sentence with neither.
  if (!plant) return <Navigate to={`/grows/${growId}/plants`} replace />;

  // Moving, splitting, harvesting and renaming a plant are the grow's own
  // moves, which are `manage` where the grow stands today.
  const youMay = mayWith(growStanding(grow.data));
  const mayManage = enough(youMay, 'manage');
  const lines = entries.data?.items ?? [];
  const photos = lines.filter(entry => entry.mediaIds.length > 0);
  // A plant harvested alone takes its harvest's line out of the diary with it; one cut with others leaves theirs as typed.
  const cutWith = all
    .filter(one => one.id !== plant.id && lines.some(entry => entry.values.kind === 'harvest' && entry.plantIds.includes(one.id)))
    .map(one => one.label);
  // The line of the harvest it came down in carries its weights, the yield every page states; a plant no line names its own.
  const harvestLine = harvests.data?.items.find(entry => entry.plantIds.includes(plant.id)) ?? null;
  const weighed = harvestLine
    ? weightsOf(harvestLine)
    : { wetWeightG: plant.harvest?.wetWeightG ?? null, dryWeightG: plant.harvest?.dryWeightG ?? null };
  const removeAsk =
    plant.harvest === null
      ? t('grow.plant.removeAsk', { name: plant.label })
      : cutWith.length > 0
        ? t('grow.plant.removeAskShared', { name: plant.label, others: cutWith.join(', ') })
        : t('grow.plant.removeAskHarvested', { name: plant.label });

  return (
    <section className={`${ui.stack4} ${ui.page} ${styles.page}`}>
      <header className={styles.head}>
        <BackLink to={`/grows/${growId}/plants`} label={t('grow.plant.back')} className={styles.back} />
        <div className={styles.titles}>
          <h1>{plant.label}</h1>
          <p className={styles.subtitle}>{subtitle(t, grow.data, plant)}</p>
        </div>
        <span className={styles.corner}>
          {grow.data.name}
          {' · '}
          {t('grow.plant.ofCount', { index: all.indexOf(plant) + 1, count: all.length })}
        </span>
        {mayManage ? (
          <div className={styles.more} ref={more}>
            <Menu label={t('grow.plant.menuLabel', { name: plant.label })} words={t('grow.menu.more')}>
              <button type="button" onClick={() => setSheet('move')}>
                {t('grow.plant.move')}
              </button>
              {/* Splitting every plant out of a grow splits nothing - the sheet refuses it, so it is not offered. */}
              {all.length > 1 ? (
                <button type="button" onClick={() => setSheet('split')}>
                  {t('grow.plant.split')}
                </button>
              ) : null}
              <button type="button" onClick={() => setSheet('rename')}>
                {t('grow.plant.rename')}
              </button>
              {hosts(grow.data) ? null : (
                <button type="button" onClick={() => setRemoving(true)}>
                  {t('grow.plant.remove')}
                </button>
              )}
            </Menu>
          </div>
        ) : null}
      </header>

      <RefreshFailed failedAt={grow.isError ? grow.dataUpdatedAt : null} now={now} />

      {/* A read that failed is not an absence: the figures and the chart below
          are missing because nothing could be read, which is a different thing
          from this plant never having been measured. */}
      {series.isError ? (
        <p className={ui.problem} role="status">
          {t('grow.plant.readingsUnread')}
        </p>
      ) : null}

      <Hero plant={plant} photos={photos} grow={grow.data} />

      <Figures grow={grow.data} plant={plant} entries={lines} definitions={perPlant} series={series.data} />

      {perPlant.map(definition => {
        const drawn = series.data?.measurements.find(one => one.key === definition.key);
        if (!drawn || !drawn.points.some(point => point.plantId === plant.id)) return null;

        return (
          <PlantChart
            key={definition.key}
            definition={definition}
            series={drawn}
            plantId={plant.id}
            label={plant.label}
            others={all.filter(one => one.id !== plant.id)}
            from={new Date(series.data!.startsAt).getTime()}
            to={new Date(series.data!.endsAt).getTime()}
          />
        );
      })}

      {perPlant.length > 0 && series.isSuccess && !hasReadings(series.data, plant.id) ? (
        <p className={ui.note}>{t('grow.plant.nothingMeasured')}</p>
      ) : null}

      <header className={styles.sectionHead}>
        {/* The one heading of its own lines, with how many there are. */}
        <span className="label">{lines.length > 0 ? t('grow.plant.ownEntriesCount', { count: lines.length }) : t('grow.plant.ownEntries')}</span>
        <span className={styles.aside}>{t('grow.plant.growEntriesToo')}</span>
      </header>

      {entries.isPending ? (
        <Waiting lines={3} />
      ) : lines.length === 0 ? (
        <NothingHere>{t('grow.plant.noEntries')}</NothingHere>
      ) : (
        <ul className={styles.lines} aria-label={t('grow.plant.ownEntries')}>
          {lines.slice(0, LINES).map(entry => (
            <Line key={entry.id} entry={entry} grow={grow.data!} plant={plant} plants={all} />
          ))}
        </ul>
      )}

      {/* What comes next for this plant stands under its record as the one button of the page: the cut while it stands,
          the weights once it is down. Everything done to it now and then is behind the ⋯ beside its name. */}
      {mayManage && (standing(plant) || (plant.harvest !== null && harvests.isSuccess)) ? (
        <div className={ui.wrap} role="group" aria-label={t('grow.plant.actionsLabel')}>
          {standing(plant) ? (
            <button type="button" className={ui.button} onClick={() => setSheet('harvest')}>
              {t('grow.plant.harvest')}
            </button>
          ) : null}
          {/* A harvest's weights come later, the dry one days after the cut: added and corrected where the help says. */}
          {plant.harvest !== null && harvests.isSuccess ? (
            <button type="button" className={ui.button} onClick={() => setSheet('weigh')}>
              {t(Object.values(weighed).includes(null) ? 'grow.plant.weigh' : 'grow.plant.reweigh')}
            </button>
          ) : null}
        </div>
      ) : null}
      {/* A plant put in by mistake is taken out again. No one call brings it back - the phases and places that named
          it forget it - so it is asked first and answered without a way back. */}
      {removing ? (
        <Asking
          note={removeAsk}
          yes={t('grow.plant.removeYes')}
          danger
          busy={remove.isPending}
          onYes={() =>
            remove.mutate(plant.id, {
              onSuccess: () => {
                tell({ label: t('grow.plant.told.removed', { name: plant.label }), undo: null });
                void navigate(`/grows/${growId}/plants`, { replace: true });
              },
            })
          }
          // The question goes, and what asked it is behind the menu: the focus returns to the ⋯ it was opened from.
          onCancel={() => {
            setRemoving(false);
            more.current?.querySelector('button')?.focus();
          }}
        >
          <Refused error={remove.error} />
        </Asking>
      ) : null}

      {/* The grow's own sheets, opened on this plant. What they do and what
          they refuse is theirs; all this page says is which plant it is about. */}
      {sheet === 'move' ? (
        <MoveSheet grow={grow.data} plants={all} spaces={spaces.data?.items ?? []} preselect={[plant.id]} onClose={() => setSheet(null)} />
      ) : null}
      {sheet === 'split' ? (
        <SplitSheet grow={grow.data} plants={all} spaces={spaces.data?.items ?? []} preselect={[plant.id]} onClose={() => setSheet(null)} />
      ) : null}
      {sheet === 'harvest' ? <HarvestSheet grow={grow.data} plants={all} preselect={[plant.id]} onClose={() => setSheet(null)} /> : null}
      {sheet === 'weigh' ? <HarvestWeights about={harvestLine ? { line: harvestLine } : { plant }} onClose={() => setSheet(null)} /> : null}
      {sheet === 'rename' ? (
        <RenameSheet growId={growId} plant={plant} others={all.filter(one => one.id !== plant.id)} onClose={() => setSheet(null)} />
      ) : null}
    </section>
  );
}

/** What the plant's own actions row can open. */
type PlantSheet = 'move' | 'split' | 'harvest' | 'weigh' | 'rename';

/** Still in the ground, which is what the harvest sheet means by a plant it can cut. */
const standing = (plant: Plant): boolean => plant.status === 'active' && plant.harvest === null;

/** The strain, the stage this plant is in - its own where a split gave it one - and what has become of it. */
const subtitle = (t: Translate, grow: GrowListItem, plant: Plant): string => {
  const stage = grow.summary.groups.find(group => group.plantIds.includes(plant.id))?.stage ?? grow.summary.stage;

  return [plant.strain, stage ? t(`home.stage.${stage}`) : '', plant.status === 'active' ? '' : t(`grow.plantStatus.${plant.status}`)]
    .filter(Boolean)
    .join(' · ');
};

/** The newest picture of this plant, with how many there are of it altogether. */
function Hero({ plant, photos, grow }: { plant: Plant; photos: Entry[]; grow: GrowListItem }) {
  const { t } = useTranslation();
  const newest = photos[0];
  const mediaId = newest?.mediaIds[0];
  const src = mediaId ? mediaUrl(mediaId, THUMBNAIL_WIDTH.frame) : null;

  if (!newest || !src) return <NothingHere>{t('grow.plant.noPhotos')}</NothingHere>;

  return (
    <figure className={styles.hero}>
      <img src={src} alt={t('grow.plant.photoAlt', { label: plant.label, day: growDayOf(grow, newest.occurredAt) ?? '—' })} loading="lazy" />
      <figcaption className={`${ui.photoCaption} ${styles.heroChip}`}>
        {t('grow.plant.photos', { count: photos.reduce((sum, line) => sum + line.mediaIds.length, 0) })}
      </figcaption>
    </figure>
  );
}

interface FiguresProps {
  grow: GrowListItem;
  plant: Plant;
  entries: Entry[];
  definitions: MeasurementDefinition[];
  series: GrowSeries | undefined;
}

/**
 * The figures the page opens on: where its first measurement stands and how
 * far it has moved, the last thing done to it, and how far into the grow it
 * is. How much was written about it alone is said by the heading of its lines.
 */
function Figures({ grow, plant, entries, definitions, series }: FiguresProps) {
  const { t } = useTranslation();
  const definition = definitions.find(one => series?.measurements.some(drawn => drawn.key === one.key && drawn.points.some(byPlant(plant))));
  const points = series?.measurements.find(one => one.key === definition?.key)?.points.filter(byPlant(plant)) ?? [];
  const newest = points[points.length - 1];
  const before = points[points.length - 2];
  const training = entries.find(entry => entry.kind === 'training');
  const trainedOn = training ? growDayOf(grow, training.occurredAt) : null;

  // A plant with nothing measured, never trained, of a grow without a day count has no figure: no empty strip either.
  if (!(newest && definition) && trainedOn === null && grow.summary.dayNumber === null) return null;

  return (
    <dl className={ui.strip}>
      {newest && definition ? (
        <Figure
          value={looseFigure(newest.value)}
          label={[definition.name, definition.unit, movement(t, newest, before)].filter(Boolean).join(' · ')}
        />
      ) : null}
      {training && trainedOn !== null ? <Figure value={t('grow.dayShort', { day: trainedOn })} label={t('grow.plant.lastTraining')} /> : null}
      {grow.summary.dayNumber !== null ? (
        <Figure value={t('grow.plant.day', { day: grow.summary.dayNumber })} label={t('grow.plant.withTheGrow')} />
      ) : null}
    </dl>
  );
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <dt className={`figure ${ui.stripValue} ${styles.figureValue}`}>{value}</dt>
      <dd className="caption">{label}</dd>
    </div>
  );
}

interface LineProps {
  entry: Entry;
  grow: GrowListItem;
  plant: Plant;
  /** The grow's plants, which name the others a harvest came down with. */
  plants: Plant[];
}

/**
 * One line about this plant: the day of the grow it happened on, what it was,
 * and who wrote it.
 *
 * A line somebody wrote opens the sheet it was written in, because a figure
 * read off a tape wrongly is read wrongly on this row and nowhere else - and
 * the diary that carries a reading has to be able to carry the correction too.
 * What a device or the server recorded is not ours to rewrite, so those lines
 * stay what they are.
 *
 * Whose line it is decides who may open it: one's own is `log` and anybody
 * else's is `manage`, which is the rule the server writes down in one place and
 * this row has to agree with - otherwise a member taps somebody else's reading,
 * fills the sheet in and is refused on save.
 *
 * A harvest cut with other plants weighs them all together, as the scale did: its line names the others beside the
 * total ("mit Haze 4"), which read alone on this page was this plant's yield.
 */
function Line({ entry, grow, plant, plants }: LineProps) {
  const { t, i18n } = useTranslation();
  const zone = useZone();
  const { user } = useSession();
  const correcting = useCorrecting();
  const Icon = KIND_ICON[entry.kind];
  const day = growDayOf(grow, entry.occurredAt);
  const readings = 'readings' in entry.values ? entry.values.readings : [];
  const cutWith = entry.values.kind === 'harvest' ? namesOf({ plantIds: entry.plantIds.filter(id => id !== plant.id) }, plants) : '';
  // The plant's own label rather than the grow's: a line drawn here is about
  // this plant, and the toast that acknowledges the correction says so.
  const open = correcting(entry, { label: plant.label, dayNumber: day, ...growStanding(grow) });

  const body = (
    <>
      <span className={`mono ${styles.lineDay}`}>
        {day === null ? zoned(entry.occurredAt, zone).toFormat(NARROW_DAY) : t('grow.dayShort', { day })}
      </span>
      <span className={styles.lineKind} aria-label={t(`home.entryKind.${entry.kind}`)}>
        <Icon size={13} strokeWidth={1.75} aria-hidden />
      </span>
      <span className={styles.lineText}>
        {headlineOf(t, i18n, entry)}
        {cutWith ? ` · ${t('grow.plant.cutWith', { others: cutWith })}` : null}
        {readings.map(reading => {
          const definition = grow.measurements.find(one => one.key === reading.key);

          return (
            <span key={`${reading.key}-${reading.plantId ?? ''}`} className={styles.lineReading}>
              {' · '}
              {definition?.name ?? reading.key} {withUnit(reading.value, definition?.unit ?? '')}
            </span>
          );
        })}
      </span>
      {entry.source === 'human' ? <span className={styles.lineAuthor}>{authorOf(t, entry, [], user?.id)}</span> : null}
    </>
  );

  if (open === undefined) return <li className={styles.line}>{body}</li>;

  return (
    <li>
      <button type="button" className={`${styles.line} ${styles.lineOpen}`} onClick={open}>
        {body}
        <span className={ui.visuallyHidden}>{`, ${t('grow.correctLine')}`}</span>
      </button>
    </li>
  );
}

const byPlant = (plant: Plant) => (point: { plantId: string | null }) => point.plantId === plant.id;

const hasReadings = (series: GrowSeries | undefined, plantId: string): boolean =>
  (series?.measurements ?? []).some(one => one.points.some(point => point.plantId === plantId));

/** How far the newest reading has moved since the one before it, and over how long. */
const movement = (t: Translate, newest: { value: number; measuredAt: string }, before: { value: number; measuredAt: string } | undefined): string => {
  if (!before) return '';
  const change = newest.value - before.value;
  const days = Math.max(1, Math.round(DateTime.fromISO(newest.measuredAt).diff(DateTime.fromISO(before.measuredAt), 'days').days));

  return t('grow.plant.sinceLast', { change: `${change > 0 ? '+' : ''}${looseFigure(change)}`, days });
};
