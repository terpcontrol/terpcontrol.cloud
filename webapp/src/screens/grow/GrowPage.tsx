import { Globe } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import type { GrowListItem, Plant, Space } from '@fg2/shared-types/v1';
import { useGrow, useGrowChapters, useGrowPlants } from '@/api/grows';
import { noLongerThere } from '@/api/problem';
import { mediaUrl } from '@/api/session';
import { useSpaces } from '@/api/spaces';
import { ALL_GROWS, GROW, placePath, usePageOfGrow } from '@/app/places';
import { Term } from '@/ui/Help';
import { LoadFailed, RefreshFailed, Waiting } from '@/ui/PageState';
import { enough, growStanding, standsIn, useMayManage, useMayWith } from '@/ui/session-access';
import { AlsoHere } from '@/screens/space/AlsoHere';
import { stageLabel } from '@/ui/presets';
import { Tabs } from '@/ui/Tabs';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { calendarDay, useZone } from '@/ui/zone';
import { Diary } from './diary/Diary';
import { Feeding } from './Feeding';
import { GrowBar } from './GrowBar';
import { GrowMenu } from './GrowMenu';
import { GROW_TABS, growTabOf, growTabPath, type GrowTab } from './grow-tabs';
import { atChapter, useChosenChapter, useNamesChapter } from './phases/chapters';
import { PhaseStrip } from './phases/PhaseStrip';
import { splitWords } from './progress';
import { Pictures } from './pictures/Pictures';
import { lastPlaceOf, placeName } from './placement';
import { StartGrowSheet } from './new/WhatGrows';
import { Plants } from './Plants';
import { Report } from './Report';
import styles from './GrowPage.module.css';

/** A grow opened by its id: every grow of "Alle Grows" - a finished one, one of another place, somebody else's. */
export function GrowPage() {
  const { growId = '', tab: segment } = useParams();
  const tab = growTabOf(segment);
  if (tab === null) return <Navigate to={`/grows/${growId}`} replace />;

  return <GrowScreen growId={growId} tab={tab} />;
}

/**
 * A grow's page: its name, how far it has come and where it stands, then the
 * diary and its other tabs. The grow is one read and the tabs read their own;
 * a refresh that fails keeps what was known on the screen and says so.
 *
 * `current` is the grow drawn at the bar's own address, as the one running in
 * the chosen place; opened by its id, a running grow's page belongs to the
 * place it stands in. The page is the same under both: Grow is a root of the
 * bar, so nothing leads back from it, and "Alle Grows" stands beside its name.
 */
export function GrowScreen({ growId, tab, current = false }: { growId: string; tab: GrowTab; current?: boolean }) {
  const { t } = useTranslation();
  const now = useNow();
  const grow = useGrow(growId);
  usePageOfGrow(current ? undefined : grow.data);
  const plants = useGrowPlants(growId);
  const spaces = useSpaces();
  const mayWith = useMayWith();
  // The phases of the grow, which the diary and the pictures are entered by. Without them - on their way, or not to be
  // read - both are the whole grow's, unless the address names one: then the page waits to know its days.
  const chapters = useGrowChapters(growId);
  const chosen = useChosenChapter(chapters.data?.items ?? []);
  const namesChapter = useNamesChapter();
  // "Grow teilen" in a place's menu opens the grow on its share sheet, a rule resting with the phase on the phase's.
  const [params] = useSearchParams();

  // While the grow is on its way the page is already Grow, under its own heading.
  if (grow.isPending) {
    return (
      <NoGrow>
        <Waiting lines={2} />
        <Waiting lines={4} />
      </NoGrow>
    );
  }
  if (!grow.data) {
    return noLongerThere(grow.error) ? (
      <NoSuchGrow />
    ) : (
      <NoGrow>
        <LoadFailed read={grow} />
      </NoGrow>
    );
  }

  // A grow is written to through the place it stands in today, which is what
  // `access()` widens a membership over; the lifecycle moves are `manage` there
  // and putting the diary on the open web is the owner's alone.
  const youMay = mayWith(growStanding(grow.data));
  const mayManage = enough(youMay, 'manage');
  const mayOwn = enough(youMay, 'own');
  const base = current ? GROW : `/grows/${growId}`;
  const { chapter } = chosen;
  // The phase goes along between the two tabs it narrows; a tab about the whole grow drops it.
  const tabTo = (key: GrowTab) => atChapter(growTabPath(base, key), key === 'diary' || key === 'pictures' ? (chapter?.phaseId ?? null) : null);
  const byPhase = tab === 'diary' || tab === 'pictures';
  const waits = byPhase && namesChapter && chapters.isPending;
  const tabs = GROW_TABS.map(key => ({ key, label: t(`grow.tabs.${key}`), to: tabTo(key), end: key === 'diary' }));

  return (
    <section className={`${ui.stack3} ${styles.page}`} data-tab={tab}>
      <GrowHead grow={grow.data} plants={plants.data?.items ?? []} spaces={spaces.data?.items ?? []}>
        <NewGrow />
        <GrowMenu
          grow={grow.data}
          plants={plants.data?.items ?? []}
          spaces={spaces.data?.items ?? []}
          mayManage={mayManage}
          mayOwn={mayOwn}
          opening={params.get('share') === '1' ? 'share' : params.get('phase') === '1' ? 'phase' : null}
        />
      </GrowHead>
      <RefreshFailed failedAt={grow.isError ? grow.dataUpdatedAt : null} now={now} />
      <AlsoHere growId={growId} spaceId={grow.data.endedAt === null ? standsIn(grow.data) : null} />
      <Tabs items={tabs} label={t('grow.tabsLabel')} />
      {byPhase ? (
        <PhaseStrip
          chapters={chapters.data?.items ?? []}
          chosen={chosen}
          coverMediaId={grow.data.coverMediaId}
          films={chapters.data?.films ?? []}
          picture={mediaUrl}
        />
      ) : null}
      {waits ? <Waiting lines={4} /> : null}
      {tab === 'diary' && !waits ? <Diary grow={grow.data} now={now} picturesTo={tabTo('pictures')} chapter={chapter} /> : null}
      {tab === 'pictures' && !waits ? <Pictures grow={grow.data} now={now} chapter={chapter} /> : null}
      {tab === 'plants' ? <Plants grow={grow.data} plants={plants} spaces={spaces.data?.items ?? []} mayManage={mayManage} /> : null}
      {tab === 'feeding' ? <Feeding grow={grow.data} mayManage={mayManage} /> : null}
      {tab === 'report' ? (
        <Report
          grow={grow.data}
          spaces={spaces.data?.items ?? []}
          mayOwn={mayOwn}
          now={now}
          chapters={chapters.data?.items ?? []}
          films={chapters.data?.films ?? []}
          picturesTo={growTabPath(base, 'pictures')}
          diaryTo={growTabPath(base, 'diary')}
        />
      ) : null}
    </section>
  );
}

/** A grow is started from beside the way to every grow, as on the list of them - for whoever may start one. */
function NewGrow() {
  const { t } = useTranslation();
  const mayManage = useMayManage();
  const [starting, setStarting] = useState(false);

  if (!mayManage) return null;
  return (
    <>
      <button type="button" className={`${ui.pill} ${styles.pill} ${styles.newGrow}`} onClick={() => setStarting(true)}>
        + {t('grow.all.new')}
      </button>
      {starting ? <StartGrowSheet onClose={() => setStarting(false)} /> : null}
    </>
  );
}

/** Grow where no grow is drawn: the page's own heading with the way to every grow, over what it says instead. */
export function NoGrow({
  children,
  startsBelow = false,
}: {
  children: ReactNode;
  /** Whether the page itself offers to start a grow. */ startsBelow?: boolean;
}) {
  const { t } = useTranslation();

  return (
    <section className={`${ui.stack3} ${styles.page}`}>
      <header className={styles.head}>
        <div className={styles.title}>
          <div className={styles.actions}>
            <Link to={ALL_GROWS} className={`${ui.pill} ${styles.pill}`}>
              {t('grow.all.pill')}
            </Link>
            {startsBelow ? null : <NewGrow />}
          </div>
          <h1>{t('shell.tabs.grow')}</h1>
        </div>
      </header>
      {children}
    </section>
  );
}

/** An address that names no grow this account can open says so, with the two causes that can have. */
function NoSuchGrow() {
  const { t } = useTranslation();

  return (
    <NoGrow>
      <p className={ui.problem} role="alert">
        {t('shell.gone.grow')}
      </p>
      <p className={ui.note}>{t('shell.gone.why')}</p>
    </NoGrow>
  );
}

/**
 * The head of the page: what the grow is called, the day and the phase it is
 * in over the bar of how far it has come, and where it stands - with the way
 * to every grow and, as `children`, what can be done to this one.
 *
 * A grow that has ended says so here rather than drawing the shape of a
 * running one: how many days it ran and the date it ended, and where it last
 * stood said in the past tense - its placements are all closed, and "no fixed
 * place" would be wrong of a grow that spent its life in a tent.
 */
export function GrowHead({ grow, plants, spaces, children = null }: { grow: GrowListItem; plants: Plant[]; spaces: Space[]; children?: ReactNode }) {
  const { t } = useTranslation();
  const zone = useZone();
  const { summary } = grow;
  // The date is read where the account is: the day a grow ended on moves with the zone.
  const endedOn = grow.endedAt ? calendarDay(grow.endedAt, zone) : null;
  // A grow that has ended says how long it ran and when it ended; a running one its day and its phase, each explained where it is met.
  // A grow reopened after its last plant came down is in no stage, whichever its plants were cut in: that it is cut is
  // what is true of it, as Start says.
  const cut = !grow.endedAt && plants.length > 0 && plants.every(plant => plant.status !== 'active');
  const stage = cut ? t('start.allCut') : summary.stage ? stageLabel(t, summary.stage, summary.preset) : t('home.card.noPhase');
  // How long an ended grow ran, which is also what its bar says where it ended without a phase: "Noch keine Phase" waits for one.
  const ran = endedOn
    ? [summary.dayNumber !== null ? t('grow.days', { count: summary.dayNumber }) : null, t('grow.ended', { date: endedOn })]
        .filter(Boolean)
        .join(' · ')
    : null;
  const places = summary.locations.map(location => ({ spaceId: location.spaceId, name: placeName(t, spaces, location.spaceId) }));
  const stood = places.length > 0 ? null : lastPlaceOf(grow);
  // Plants gone their own way are said beside the stage most of the grow is in - those still standing by their
  // stage, and one that was cut as harvested: it is in no stage any more. A grow that has ended has none standing.
  const gone = new Set(plants.filter(plant => plant.status !== 'active').map(plant => plant.id));
  const harvested = plants.filter(plant => plant.status === 'harvested').length;
  const stages = summary.groups
    .map(group => ({ stage: group.stage, count: group.plantIds.filter(id => !gone.has(id)).length }))
    .filter(group => group.count > 0);
  // A split names its stage by the plants in it, "Blüte · 1 von 2 Pflanzen", where the whole grow's week would mislead.
  const split = endedOn ? null : splitWords(t, stage, summary.stage, stages);
  const standing = endedOn
    ? []
    : [
        ...(stages.length > 1 && !split ? stages.map(group => `${group.count} ${t(`home.stage.${group.stage}`)}`) : []),
        ...(harvested > 0 && harvested < plants.length ? [t('grow.harvestedCount', { count: harvested })] : []),
      ];
  const where = stood ? [{ spaceId: stood.spaceId, name: t('grow.stoodIn', { name: placeName(t, spaces, stood.spaceId) }) }] : places;
  return (
    <header className={styles.head}>
      <div className={styles.title}>
        {/* The grow's menu and the way to every grow are the app around the record, and stay off its paper. On a
            phone they are a row of their own over the name, which then has its line to itself. */}
        <div className={styles.actions} data-print="omit">
          <Link to={ALL_GROWS} className={`${ui.pill} ${styles.pill}`}>
            {t('grow.all.pill')}
          </Link>
          {children}
        </div>
        <h1>{grow.name}</h1>
        <p className={styles.facts}>
          <span>
            {ran ?? (
              <>
                {summary.dayNumber !== null ? (
                  <>
                    <Term topic="growDay">{t('home.card.dayN', { day: summary.dayNumber })}</Term>
                    {' · '}
                  </>
                ) : null}
                {split ?? stage}
                {!cut && !split && summary.stage && summary.stageWeek !== null ? (
                  <>
                    {', '}
                    <Term topic="growWeek">{t('grow.week', { week: summary.stageWeek })}</Term>
                  </>
                ) : null}
              </>
            )}
            {summary.isAuto && !endedOn && !cut ? (
              <>
                {' · '}
                <Term topic="autoTag">{t('home.card.auto')}</Term>
              </>
            ) : null}
            {standing.length > 0 ? ` · ${standing.join(', ')}` : ''}
            {grow.visibility === 'public' ? (
              <>
                {' · '}
                <Link to={`/g/${grow.slug}`} className={styles.public}>
                  <Globe size={12} strokeWidth={2} aria-hidden />
                  {t('sharing.publicChip')}
                </Link>
              </>
            ) : null}
            {grow.owner ? (
              <span className={styles.whose}>
                {' · '}
                <Term topic="guestGrow">{t('grow.all.sharedBy', { handle: grow.owner.handle })}</Term>
              </span>
            ) : null}
          </span>
          {where.length > 0 ? (
            <span className={styles.where}>
              {where.map((place, index) => (
                <span key={place.spaceId ?? 'none'}>
                  {index > 0 ? ', ' : ''}
                  {place.spaceId ? <Link to={placePath(place.spaceId)}>{place.name}</Link> : place.name}
                </span>
              ))}
            </span>
          ) : null}
        </p>
      </div>
      <GrowBar
        grow={{ growId: grow.id, stage: summary.stage, dayNumber: summary.dayNumber }}
        label={
          summary.stage ? t(endedOn ? 'grow.phaseBarEndedLabel' : 'grow.phaseBarLabel', { stage: t(`home.stage.${summary.stage}`) }) : (ran ?? stage)
        }
      />
    </header>
  );
}
