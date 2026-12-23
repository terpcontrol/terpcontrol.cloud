import type { DateTime } from 'luxon';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Entry, Person, Plant, ReadingName } from '@fg2/shared-types/v1';
import { useSession } from '@/api/session';
import { entryDetail } from '@/i18n/device-message';
import type { Translate } from '@/i18n/i18n';
import { sinceLabel } from './age';
import type { ChangesSince } from '@/api/news';
import { shortBuild } from './builds';
import { amountOf, authorOf, doneByOf, headlineOf, ownReading } from './entries';
import { factsOf, unbroken } from './fact-text';
import { Facts } from './Facts';
import { FirmwareChangesSheet } from './FirmwareChanges';
import { DATED_CLOCK, zoned } from './zone';
import { looseFigure } from './figures';
import ui from './ui.module.css';
import styles from './EntryWords.module.css';
import { atTheDevice } from './grower-entry';

/**
 * What a line of a diary says: who did what and how much of it, how often a
 * machine repeated it, the readings and what the machine went on to explain.
 * Every list of lines draws these words in a row of its own (`Line`,
 * `ui/Lines.tsx`), so a line reads the same wherever it is met, led by the
 * kind of line it is for whoever cannot see the list.
 */
export function EntryWords({
  entry,
  people,
  measurements = [],
  now,
  byline = true,
  zone,
  repeats = null,
  brief = false,
  pictures = false,
  plants = [],
  grow = null,
  device = null,
  deviceType = null,
  moment = instant => sinceOf(instant, now, zone),
  buildLinks = false,
}: {
  entry: Entry;
  people: Person[];
  /** The grow's own measurements, which is where a reading's name and unit are; without them a reading shows its key. */
  measurements?: readonly ReadingName[];
  /** The moment the list is read at, which says whether a folded run began today. */
  now?: DateTime;
  /**
   * Whether a line says who wrote it. A public diary has one author, named once
   * at the top of the page, and the people an answer names are not part of what
   * a stranger is given - so there its lines carry no name rather than a guess.
   */
  byline?: boolean;
  /** The zone the line's hours are said in; null is the browser's, which is what a reader from outside gets. */
  zone: string | null;
  /**
   * Identical machine lines before this one that a list folded into it (see
   * `foldRepeats`): how many there were in all, and when the first was written.
   */
  repeats?: { count: number; since: string; until?: string } | null;
  /**
   * The line without what the machine went on to explain, for a summary of the
   * last few things that happened rather than their record. An alarm keeps its
   * detail, which is the rule and the reading and the whole of what it says.
   */
  brief?: boolean;
  /** Whether the line counts the pictures it carries, "· 2 Bilder", one fact like the rest: where the list gives no way to them. */
  pictures?: boolean;
  /** The plants of the grow the line belongs to, where the surface is answered them: a line about some of them names those. */
  plants?: readonly Pick<Plant, 'id' | 'growId' | 'label'>[];
  /** The grow the line is of, named where the list holds lines of two grows side by side. */
  grow?: string | null;
  /** The device a device's own line is of, named where its place holds another. */
  device?: string | null;
  /** What kind of device an alarm's line is about, which an output is called by. */
  deviceType?: string | null;
  /** How the list says a moment, where it has a form of its own: a folded run's other end is said in it. */
  moment?: (instant: string) => string;
  /**
   * Whether the build a device's line names opens that build's change notes, and a finished update's line what the
   * update brought. Only where the line is no link or button of its own, and only for somebody signed in: a share
   * link's reader is not answered a device's builds.
   */
  buildLinks?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useSession();
  // The changes a tap on the line asked for: one build's own, or what the update brought.
  const [changes, setChanges] = useState<ChangesSince | null>(null);
  const build = buildLinks && user && entry.deviceId ? entry.firmware : null;
  const readings = 'readings' in entry.values ? entry.values.readings : [];
  const detail = entryDetail(i18n, entry, { zone, at: entry.occurredAt, type: deviceType });
  const byYou = entry.authorId === user?.id;
  const doneBy = byline && entry.source === 'human' ? doneByOf(t, i18n, entry, byYou) : null;
  // A line entered at a device's display is named by where it was entered, "Am Gerät: Gegossen".
  const named = byline && ((entry.source === 'human' && (doneBy !== null || !byYou)) || atTheDevice(entry));
  const amount = amountOf(t, entry);
  const about = plantsOf(t, entry, plants);
  const ofGrow = plants.filter(plant => plant.growId === entry.growId).length;
  const known = ofGrow > 0;
  // A grow of one plant has nothing to tell apart, and its readings name none.
  const several = ofGrow > 1;
  // The line as facts side by side: who did what, how much of it, how often, each reading. No line of it ends on
  // the dot between two, and no figure leaves its unit or its label.
  const facts: ReactNode[] = [
    // A device, the plan or an alarm is named by its mark; a person by name -
    // as the subject of what they did ("Du hast gegossen", "lea hat
    // gegossen"), or ahead of their own words as a speaker is ("lea: Untere
    // Blätter ausgelichtet"). Somebody's own words need no name: "du Untere
    // Blätter ausgelichtet" read as a sentence nobody would write.
    <span key="said">
      {named ? (
        <>
          <span className={styles.author}>{byYou ? t('home.author.youLead') : authorOf(t, entry, people, user?.id)}</span>
          {doneBy === null ? ': ' : ' '}
        </>
      ) : null}
      {/* A person writes in lines, so the breaks they typed are kept rather than collapsed into one run-on sentence. */}
      <span className={styles.headline}>{doneBy ?? headlineOf(t, i18n, entry)}</span>
    </span>,
    device,
    grow,
    about,
    ...(amount ? factsOf(amount) : []).map(part => <span key={part}>{unbroken(part)}</span>),
    repeats && repeats.count > 1 ? (
      <span key="repeats">
        {/* A list that runs forwards stands a folded line at its first and says until when it went on. */}
        {repeats.until
          ? t('home.entryRepeatsUntil', { count: repeats.count, until: moment(repeats.until) })
          : t('home.entryRepeats', { count: repeats.count, since: moment(repeats.since) })}
      </span>
    ) : null,
    ...readings.map(reading => {
      const definition = measurements.find(one => one.key === reading.key) ?? ownReading(t, reading.key);
      const name = definition?.name ?? reading.key;
      // A unit that only repeats the name is not said again: "pH 6,1", never "pH 6,1 pH".
      const unit = definition?.unit && definition.unit.trim().toLowerCase() !== name.trim().toLowerCase() ? ` ${definition.unit}` : '';
      const said = `${name} ${unbroken(`${looseFigure(reading.value)}${unit}`)}`;
      // A reading of one plant on a line about more than that plant says whose it is, as the correction sheet does -
      // "pH 6,1 · Haze 1" - and one of a plant deleted since says so, where the grow's plants are known: two bare
      // figures stood side by side, of nobody.
      const plant = reading.plantId === null ? undefined : plants.find(one => one.id === reading.plantId);
      const gone = reading.plantId !== null && known && plant === undefined;
      const whose =
        entry.plantIds.join() === reading.plantId ? null : gone ? t('log.plantGone', { count: 1 }) : plant && several ? plant.label : null;
      return (
        <span key={`${reading.key}-${reading.plantId ?? ''}`} className={styles.readings}>
          {whose ? <Facts facts={[said, whose]} /> : said}
        </span>
      );
    }),
    entry.editedBy ? (
      <span key="edited">
        {entry.editedBy === user?.id
          ? t('home.entryEditedByYou')
          : t('home.entryEditedBy', { name: people.find(person => person.id === entry.editedBy)?.handle ?? t('home.author.someone') })}
      </span>
    ) : null,
    pictures && entry.mediaIds.length > 0 ? t('start.latest.pictures', { count: entry.mediaIds.length }) : null,
    // The build a device wrote the line under, quiet: what support asks first when a line looks wrong.
    entry.source === 'device' && entry.firmware ? (
      build ? (
        <button key="build" type="button" className={styles.buildLink} title={entry.firmware.version} onClick={() => setChanges({ since: 'own' })}>
          {t('news.build', { build: shortBuild(entry.firmware.version) })}
        </button>
      ) : (
        <span key="build" className={styles.build} title={entry.firmware.version}>
          {t('news.build', { build: shortBuild(entry.firmware.version) })}
        </span>
      )
    ) : null,
    build?.previousId ? (
      <button key="changed" type="button" className={styles.changed} onClick={() => setChanges({ since: 'stable', previous: build.previousId })}>
        {t('news.whatChanged')}
      </button>
    ) : null,
  ];

  return (
    <>
      {/* What kind of line it is, as words: no mark is drawn for it, and a screen reader is told all the same. */}
      <span className={ui.visuallyHidden}>{`${t(`home.entryKind.${entry.kind}`)}: `}</span>
      <Facts facts={facts} />
      {/* What the machine's line said, under the kind of thing it was: the
          reading an alarm tripped on, the settings a save changed, the reason
          a device rebooted. */}
      {detail === null || (brief && entry.kind !== 'alarm') ? null : <small className={styles.detail}>{detail}</small>}
      {changes && build && entry.deviceId ? (
        <FirmwareChangesSheet key={changes.since} deviceId={entry.deviceId} firmwareId={build.id} range={changes} onClose={() => setChanges(null)} />
      ) : null}
    </>
  );
}

/**
 * Which plants a line is about, where it is about some of its grow's and not
 * all: "B2", "A1, C3". A grow of one plant has nothing to tell apart, and a
 * line about every plant is a line about the grow. A plant deleted since is
 * said as such - without it a line about that one plant read as one about the
 * whole grow - where the grow's plants are known.
 */
const plantsOf = (
  t: Translate,
  entry: Pick<Entry, 'growId' | 'plantIds'>,
  plants: readonly Pick<Plant, 'id' | 'growId' | 'label'>[],
): string | null => {
  const ofGrow = plants.filter(plant => plant.growId === entry.growId);
  const named = ofGrow.filter(plant => entry.plantIds.includes(plant.id));
  const gone = ofGrow.length > 0 ? entry.plantIds.length - named.length : 0;
  if (gone === 0 && (named.length === 0 || named.length === ofGrow.length)) return null;

  return [...named.map(plant => plant.label), ...(gone > 0 ? [t('log.plantGone', { count: gone })] : [])].join(', ');
};

/** When the first of a folded run was written: the hour where that was today, the date as well where it was not. */
const sinceOf = (since: string, now: DateTime | undefined, zone: string | null): string =>
  now ? sinceLabel(since, now, zone) : zoned(since, zone).toFormat(DATED_CLOCK);
