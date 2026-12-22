import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import type { GrowSeriesPoint, MeasurementDefinition, Plant } from '@fg2/shared-types/v1';
import { usePageOfGrow } from '@/app/places';
import { useGrow, useGrowPlants, useMeasurementSeries, useUpdateGrow } from '@/api/grows';
import { noLongerThere } from '@/api/problem';
import { Chart } from '@/charts/Chart';
import { plotOption } from '@/charts/series';
import type { ChartPalette } from '@/charts/tokens';
import { measurementCurve } from '@/screens/timeline/model';
import { HOUR_MS } from '@/ui/days';
import { LoadFailed, NoLongerHere, NothingHere, RefreshFailed, Refused, Waiting } from '@/ui/PageState';
import { enough, growStanding, standsIn, useMayWith } from '@/ui/session-access';
import { Switch } from '@/ui/Switch';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { DAY_IN_YEAR, useZone, zonedAt } from '@/ui/zone';
import { BackLink } from '@/ui/BackLink';
import { bandOf, fromTemplate, nameTaken, readingCounts, ruleOf, TEMPLATES, toldOf } from './definitions';
import { useAnswered } from '../told';
import { MeasurementSheet } from './MeasurementSheet';
import styles from './Measurements.module.css';

/**
 * What this grow measures beyond the climate: the definitions it holds, and
 * the handful of templates that make a new one a single tap.
 *
 * A definition is not a setting. Every reading ever written points at its key,
 * so the list is edited under three rules the server states and this screen
 * keeps in plain sight: a key is a key only once, a measurement that has been
 * written under is not deleted here, and per plant or per grow is chosen once.
 * The screen learns which of them have been written under from the same series
 * read its curves are drawn from, so it can say why a delete is not on offer
 * rather than offering one and being refused.
 *
 * Each measurement switched on has its curve here, over the whole grow: what
 * was measured by hand belongs to the grow, whether or not it stands in a
 * place with a Verlauf of its own.
 */
export function Measurements() {
  const { growId = '' } = useParams();
  const { t } = useTranslation();
  const now = useNow();
  const grow = useGrow(growId);
  usePageOfGrow(grow.data);
  const definitions = grow.data?.measurements ?? [];
  const plants = useGrowPlants(growId).data?.items;
  const series = useMeasurementSeries(
    growId,
    'grow',
    definitions.map(definition => definition.key),
  );
  const update = useUpdateGrow(growId);
  const answer = useAnswered(update, `measurements-${growId}`);
  // What a grow measures is part of the grow, so changing it is `manage` where
  // the grow stands rather than anything about the session.
  const mayWith = useMayWith();
  const [editing, setEditing] = useState<MeasurementDefinition | null>(null);
  const [adding, setAdding] = useState(false);

  if (grow.isPending) {
    return (
      <section className={`${ui.stack4} ${ui.page} ${styles.page}`}>
        <Waiting lines={2} />
        <Waiting lines={3} />
      </section>
    );
  }
  if (!grow.data) return noLongerThere(grow.error) ? <NoLongerHere what="grow" /> : <LoadFailed retry={() => void grow.refetch()} />;

  const mayManage = enough(mayWith(growStanding(grow.data)), 'manage');

  // Null until the series has answered: what has been measured is what settles
  // a definition, and the screen says nothing about it before it knows.
  const counted = series.isSuccess ? readingCounts(series.data.measurements) : null;
  const readingsUnder = (key: string): number | null => (counted === null ? null : (counted.get(key) ?? 0));
  // The switch is its own answer; a measurement added by one tap says so, and the list as it stood is one write away.
  const flip = (definition: MeasurementDefinition) =>
    update.mutate({ measurements: definitions.map(one => (one.key === definition.key ? { ...one, chart: !one.chart } : one)) });
  const add = (definition: MeasurementDefinition) =>
    answer({ measurements: [...definitions, definition] }, toldOf(t, definition.name, true), {
      to: { measurements: definitions },
      undone: toldOf(t, definition.name, false),
    });
  // The grow from its first day to its last, or to the hour now.
  const stretch = {
    from: Date.parse(grow.data.startedAt),
    to: grow.data.endedAt ? Date.parse(grow.data.endedAt) : Math.ceil(now.toMillis() / HOUR_MS) * HOUR_MS,
    ended: grow.data.endedAt !== null,
  };

  return (
    <section className={`${ui.stack4} ${ui.page} ${styles.page}`}>
      <header className={ui.row2}>
        <BackLink to={`/grows/${growId}`} label={t('grow.measurements.back')} />
        <h1>{t('grow.measurements.title')}</h1>
        <span className={styles.growName}>{grow.data.name}</span>
      </header>

      <RefreshFailed failedAt={grow.isError ? grow.dataUpdatedAt : null} now={now} />

      {/* Without the readings the screen cannot say which definitions are
          settled, so it says that rather than quietly dropping the delete and
          the sentence that would explain its absence. */}
      {series.isError ? (
        <p className={ui.problem} role="status">
          {t('grow.measurements.readingsUnread')}
        </p>
      ) : null}

      <header className={styles.sectionHead}>
        <span className="label">{t('grow.measurements.yours')}</span>
        <span className={styles.aside}>{t('grow.measurements.chartHint')}</span>
      </header>

      {definitions.length === 0 ? (
        <NothingHere>{t('grow.measurements.none')}</NothingHere>
      ) : (
        <ul className={ui.group} aria-label={t('grow.measurements.yours')}>
          {definitions.map(definition => (
            <Card
              key={definition.key}
              definition={definition}
              mayManage={mayManage}
              onEdit={() => setEditing(definition)}
              onFlip={() => flip(definition)}
              points={definition.chart ? (series.data?.measurements.find(one => one.key === definition.key)?.points ?? []) : []}
              plants={plants}
              stretch={stretch}
            />
          ))}
        </ul>
      )}

      <Refused error={update.error} />

      {mayManage ? (
        <>
          <header className={styles.sectionHead}>
            <span className="label">{t('grow.measurements.templates')}</span>
            <span className={styles.aside}>{t('grow.measurements.tapToAdd')}</span>
          </header>
          <div className={`${ui.wrap} ${styles.templates}`} role="group" aria-label={t('grow.measurements.templates')}>
            {TEMPLATES.map(template => {
              const name = t(`grow.measurements.template.${template.key}`);
              // One made by hand under the template's name is that measurement, whatever its key.
              const here = definitions.some(definition => definition.key === template.key) || nameTaken(definitions, name);
              return (
                <button
                  key={template.key}
                  type="button"
                  className={ui.chip}
                  disabled={here || update.isPending}
                  title={here ? t('grow.measurements.alreadyHere') : undefined}
                  onClick={() => add(fromTemplate(t, template))}
                >
                  {name}
                  {template.unit ? <span className={styles.chipUnit}>{template.unit}</span> : null}
                </button>
              );
            })}
            <button type="button" className={ui.chip} disabled={update.isPending} onClick={() => setAdding(true)}>
              + {t('grow.measurements.ownChip')}
            </button>
          </div>
        </>
      ) : null}

      {/* A curve on Verlauf is promised only to a grow that stands in a place, which is what Verlauf is of. */}
      <p className={ui.note}>{t(standsIn(grow.data) === null ? 'grow.measurements.noteNoPlace' : 'grow.measurements.note')}</p>

      {editing || adding ? (
        <MeasurementSheet
          grow={grow.data}
          definition={editing}
          readings={editing ? readingsUnder(editing.key) : 0}
          onClose={() => {
            setEditing(null);
            setAdding(false);
          }}
        />
      ) : null}
    </section>
  );
}

interface CardProps {
  definition: MeasurementDefinition;
  mayManage: boolean;
  onEdit: () => void;
  onFlip: () => void;
  /** What was written under it, where its curve is switched on, and the stretch of the grow it is drawn over. */
  points: readonly GrowSeriesPoint[];
  /** The grow's plants, which name whose a reading is; undefined while they are not read. */
  plants: readonly Plant[] | undefined;
  stretch: { from: number; to: number; ended: boolean };
}

/**
 * One measurement: what it is called and in what unit, what it is about, what
 * it is aimed at - and the switch that is its chart flag, which is the one
 * thing about a definition that is changed often enough to be worth a tap of
 * its own.
 */
function Card({ definition, mayManage, onEdit, onFlip, points, plants, stretch }: CardProps) {
  const { t } = useTranslation();
  const band = bandOf(t, definition);
  const facts = [
    t(definition.perPlant ? 'grow.measurements.perPlant' : 'grow.measurements.perGrow'),
    band === null ? '' : t('grow.measurements.target', { band }),
    ruleOf(t, definition.key),
  ].filter(Boolean);

  return (
    <li className={`${ui.card} ${styles.card}`}>
      <button
        type="button"
        className={styles.cardMain}
        aria-label={t('grow.measurements.edit', { name: definition.name })}
        disabled={!mayManage}
        onClick={onEdit}
      >
        <span className={styles.name}>
          {definition.name}
          {definition.unit ? <span className={styles.unit}> · {definition.unit}</span> : null}
        </span>
        <span className={styles.facts}>{facts.join(' · ')}</span>
      </button>
      {/* Held rather than hidden for a session that may only look: which
          measurements a grow draws is part of reading it. */}
      <Switch label={t('grow.measurements.onTheChart', { name: definition.name })} on={definition.chart} disabled={!mayManage} onChange={onFlip} />
      {points.length > 0 ? <Curve definition={definition} points={points} plants={plants} stretch={stretch} /> : null}
    </li>
  );
}

/**
 * One measurement over the grow, small: the readings as the dots they are,
 * the band aimed at behind them - the drawing Verlauf makes of it, a line for
 * each plant - and under it what it ran between and what was read last, of
 * each plant where the grow has more than one. Of many plants it says how many:
 * their lines are not told apart, and whose is whose stands on the plant's page.
 */
function Curve({ definition, points, plants, stretch }: Pick<CardProps, 'definition' | 'points' | 'plants' | 'stretch'>) {
  const { t } = useTranslation();
  const zone = useZone();
  const { curve, bands, lines } = useMemo(
    () => measurementCurve(definition, points, stretch.from, stretch.to),
    [definition, points, stretch.from, stretch.to],
  );
  const option = useMemo(
    () => (palette: ChartPalette) => plotOption(palette, { ...stretch, nights: [], bands, alarms: [], lines, inset: 4 }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stretch is its two ends
    [lines, bands, stretch.from, stretch.to],
  );
  if (curve.low === null || curve.high === null) return null;
  const written = (value: number) => `${curve.written(value)}${curve.unit ? `\u00a0${curve.unit}` : ''}`;
  const within = points.filter(point => Date.parse(point.measuredAt) >= stretch.from && Date.parse(point.measuredAt) <= stretch.to);
  const newest = newestOf(within, plants);
  // A grow of one plant has nothing to tell apart, and before the grow's plants are known nobody is called deleted.
  const told = plants !== undefined && (newest.length > 1 || (newest[0]?.plantId && !(newest[0].plant && plants.length === 1)));
  const nameOf = (one: (typeof newest)[number]) =>
    one.plantId === null ? t('grow.measurements.measure.wholeGrow') : (one.plant?.label ?? t('log.plantGone', { count: 1 }));
  const last = newest
    .map(one => (told ? t('grow.measurements.curve.ofPlant', { plant: nameOf(one), value: written(one.value) }) : written(one.value)))
    .join(' · ');
  const span = { low: curve.written(curve.low), high: curve.written(curve.high) };

  return (
    <figure className={styles.curve}>
      <div className={styles.plot}>
        <Chart
          option={option}
          height={64}
          ariaLabel={t('grow.measurements.curve.alt', {
            name: definition.name,
            count: curve.points.length,
            ...span,
            unit: curve.unit,
          })}
        />
        {/* The two ends of its scale beside it, and under it the days it runs between: a shape with no figure is not a chart. */}
        <span className={styles.scale} aria-hidden>
          <span>{curve.corner(curve.line.scale.high)}</span>
          <span>{curve.corner(curve.line.scale.low)}</span>
        </span>
      </div>
      <p className={styles.axis} aria-hidden>
        <span>{zonedAt(stretch.from, zone).toFormat(DAY_IN_YEAR)}</span>
        <span>{stretch.ended ? zonedAt(stretch.to, zone).toFormat(DAY_IN_YEAR) : t('grow.diary.today')}</span>
      </p>
      <figcaption>
        {curve.points.length === 1
          ? t('grow.measurements.curve.one', { last })
          : lines.some(line => line.faint)
            ? t('grow.measurements.curve.spanMany', { ...span, count: newest.filter(one => one.plantId !== null).length })
            : t('grow.measurements.curve.span', { ...span, last })}
      </figcaption>
    </figure>
  );
}

/** The newest reading of each plant, in the order the grow lists them, then those of plants deleted since, then the grow's own. */
const newestOf = (points: readonly GrowSeriesPoint[], plants: readonly Plant[] = []): (GrowSeriesPoint & { plant: Plant | undefined })[] => {
  const newest = new Map<string | null, GrowSeriesPoint>();
  for (const point of points) {
    const known = newest.get(point.plantId);
    if (!known || Date.parse(known.measuredAt) <= Date.parse(point.measuredAt)) newest.set(point.plantId, point);
  }
  const rank = (one: { plantId: string | null; plant: Plant | undefined }) =>
    one.plant ? plants.indexOf(one.plant) : plants.length + (one.plantId === null ? 1 : 0);

  return [...newest.values()]
    .map(point => ({ ...point, plant: plants.find(plant => plant.id === point.plantId) }))
    .sort((one, other) => rank(one) - rank(other));
};
