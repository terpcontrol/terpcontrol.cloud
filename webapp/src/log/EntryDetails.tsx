import { useQueryClient } from '@tanstack/react-query';
import { Minus, Plus } from 'lucide-react';
import { DateTime } from 'luxon';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  Entry,
  EntryCreate,
  EntryDose,
  EntryReading,
  EntryUpdate,
  EntryValuesDraft,
  FeedEntryValues,
  GrowListItem,
  GrowthStage,
  MeasurementDefinition,
  SchemeWeek,
} from '@fg2/shared-types/v1';
import { MAX_LITRES } from '@fg2/shared-types/v1-schemas/feeding.js';
import { serverNow } from '@/api/clock';
import { correctEntry, diaryChanged, startPhase, takeEntryBack, useRecentEntries, lineSender } from '@/api/entries';
import { api } from '@/api/client';
import { ApiError } from '@/api/problem';
import { useGrow, useGrowPlants } from '@/api/grows';
import { useHome } from '@/api/home';
import { growChanged } from '@/api/lifecycle';
import { THUMBNAIL_WIDTH, mediaUrl, useSession } from '@/api/session';
import type { Translate } from '@/i18n/i18n';
import { slotOf } from '@/screens/grow/measurements/definitions';
import { MeasureSheet } from '@/screens/grow/measurements/MeasureSheet';
import { StartGrowSheet } from '@/screens/grow/new/WhatGrows';
import { ClimatePick } from '@/screens/grow/ClimatePick';
import { assetTitle } from '@/screens/grow/scheme';
import {
  climateRequest,
  defaultPick,
  KEEP_CLIMATE,
  phaseTold,
  useGrowsBeside,
  usePlaceController,
  usePlaceTakeBack,
  type PhaseClimate,
} from '@/screens/grow/phase-climate';
import { standsInStage } from '@/screens/grow/phase-effect';
import { Facts } from '@/ui/Facts';
import { factsOf, unbroken } from '@/ui/fact-text';
import { Asking } from '@/ui/Asking';
import { looseFigure, typedFigure, unitShown } from '@/ui/figures';
import { Help, Term } from '@/ui/Help';
import { PictureStrip, PictureViewer } from '@/ui/PictureViewer';
import { refusalText } from '@/ui/refusal';
import { useHosts, useMayManage } from '@/ui/session-access';
import { Choice, Choices } from '@/ui/SheetParts';
import { STAGES } from '@/ui/stages';
import ui from '@/ui/ui.module.css';
import {
  dayAt,
  dosesOf,
  keptDoses,
  lastCan,
  litresOf,
  nextStage,
  readingsOf,
  schemeStand,
  schemeStep,
  stageOfPlants,
  startsAfter,
  stoppedAfter,
  useGrowBegins,
} from './defaults';
import { holdDraft, type Draft } from './draft';
import { about, lineLabel, occurredAt } from './lines';
import { useLog, type LogTarget, type TileKind } from './log-context';
import { Moment } from './Moment';
import { Sheet } from '@/ui/Sheet';
import styles from './Log.module.css';
import { byTheGrower } from '@/ui/grower-entry';

/**
 * The details behind a tile: the water, the doses that follow from it, the
 * readings taken while pouring, and the words.
 *
 * It is the same view for every kind that has any, because they differ in which
 * of those four they show and in nothing else. The doses are worked out with
 * the contract's own function and sent as they were drawn, with the week they
 * were read from: a page that has not heard of a flip or an edited grid yet
 * would otherwise show one dose and have the server write another.
 *
 * A line written here goes through the queue like a tap does - sheet closed,
 * toast up, Undo for five seconds. Correcting a line that already exists does
 * not: it waits for the server, because there is nothing to undo afterwards.
 *
 * When it happened stands in the sheet's corner from the start (`Moment`): a
 * line written down after the fact - this morning's watering, yesterday's
 * reading - is dated there, and what the sheet then draws follows that moment
 * rather than this one, down to which week of the scheme the doses come from.
 */

/** The grow's own name for a can of water, which the water row already is: it is not asked for twice. */
const WATER_KEY = 'water_l';

/** How many readings a kind shows fields for before the rest become chips. */
const FIELDS_SHOWN = 3;

const LITRE_STEP = 0.5;

interface DetailsProps {
  kind: TileKind;
  target: LogTarget;
  entry: Entry | null;
  /** When the line was said to have happened before its kind was chosen; null is now. */
  at: Date | null;
  /** The task a new line closes, where a task's "Eintragen" opened the view. */
  taskId?: string | null;
  /** Back to the tiles the kind was chosen on, where it was chosen there. */
  onBack?: (() => void) | null;
  onClose: () => void;
  /** What was typed into a line the server refused: the view opens on it again, and the toast says why. */
  draft?: Draft | null;
}

export function EntryDetails({ kind, target, entry, at, taskId, onBack, onClose, draft = null }: DetailsProps) {
  // Measuring has a sheet of its own: it is the one tile whose fields are the
  // grow's own definitions, and it is used with one hand in front of a plant.
  // Correcting a line that already exists stays here, where every kind is
  // corrected the same way - a keypad that rewrote a round of readings taken
  // across several plants would be a second way to say what the line already
  // says.
  if (kind === 'measurement' && !entry) return <MeasureSheet target={target} at={at} onBack={onBack} onClose={onClose} />;

  return <Details kind={kind} target={target} entry={entry} at={at} taskId={taskId} onBack={onBack} onClose={onClose} draft={draft} />;
}

function Details({ kind, target, entry, at: given, taskId, onBack, onClose, draft = null }: DetailsProps) {
  const { t, i18n } = useTranslation();
  const { log, tell } = useLog();
  const client = useQueryClient();
  const { user } = useSession();
  const hosts = useHosts();
  const { data: grow } = useGrow(target.growId);
  const { data: plants } = useGrowPlants(target.growId);
  const { data: recent } = useRecentEntries(target.growId, target.spaceId);

  const definitions = (grow?.measurements ?? []).filter(measurement => measurement.key !== WATER_KEY);
  // The same can the tile offers, so opening the details never changes the line a tap would have written.
  const last = kind === 'water' || kind === 'feed' ? lastCan(recent?.items ?? [], kind, target.plantIds) : null;
  const opensOn = last?.litres ?? null;

  // When the line says it happened, or null where nobody said: a new line left
  // alone is "now", which is the server's own default, and a correction that
  // did not touch its moment keeps the instant it already had.
  const [dated, setDated] = useState<Date | null>(given);
  const said = dated ?? (entry ? new Date(entry.occurredAt) : null);
  const at = said ?? serverNow().toJSDate();
  const [litres, setLitres] = useState<number | null>(draft ? draft.litres : entry ? litresOf(entry) : opensOn);
  // What stands in the field while it is typed in: "4," is not a figure yet and must not be put right under the finger.
  const [typedLitres, setTypedLitres] = useState<string | null>(null);
  // Refused with a word rather than dropped: what was typed is no number, no amount at all, or more water than a
  // tent takes at once. What is refused stays in the field as it was typed.
  const typedValue = typedLitres !== null && typedLitres.trim() !== '' ? typedFigure(typedLitres) : undefined;
  const refusedLitres =
    typedValue === null
      ? 'log.litresNoNumber'
      : typedValue !== undefined && typedValue <= 0
        ? 'log.litresBelow'
        : (litres ?? 0) > MAX_LITRES
          ? 'log.litresTooMuch'
          : null;
  // Which of the grow's plants the line is about - none is the whole of what it was written against. A correction can
  // change it: a training named with the wrong plant was kept as it was and could not be put right.
  const [plantIds, setPlantIds] = useState<string[]>(draft?.plantIds ?? target.plantIds);
  // A plant of the line deleted since is still what it recorded, and stays in it: the server takes it as recorded.
  const there = (plantId: string): boolean => !plants || plants.items.some(plant => plant.id === plantId);
  const gone = plantIds.filter(plantId => !there(plantId));
  const aimed = { ...target, plantIds };
  const begins = useGrowBegins(grow, aimed);
  // A field is a key for one plant or for the whole line: a round of readings across several plants is one line, and
  // its correction shows every reading of it where it was taken.
  const [readings, setReadings] = useState<Record<string, string>>(() => draft?.readings ?? typed(readingsOf(entry)));
  const [shown, setShown] = useState<string[]>(() => draft?.shown ?? firstFields(definitions, readingsOf(entry), target));
  // The grow's measurements arrive after the sheet: a new line, or a correction, opens on the first few of them as well.
  const [settled, setSettled] = useState(draft !== null || definitions.length > 0);
  if (!settled && definitions.length > 0) {
    setSettled(true);
    setShown(firstFields(definitions, readingsOf(entry), target));
  }
  const [text, setText] = useState(draft?.text ?? entry?.text ?? '');
  const [stage, setStage] = useState<GrowthStage | null>(draft?.stage ?? nextStage(grow, target.plantIds));
  /**
   * Whether the phase moves the tent's climate too: asked beside the stage, and
   * kept until the stage changes. Null until somebody picks, because what it
   * starts on depends on the device there (`defaultPick`).
   */
  const [picked, setClimate] = useState<PhaseClimate | null>(null);
  const placeController = usePlaceController(target.spaceId ?? target.standsIn);
  const beside = useGrowsBeside(target.spaceId ?? target.standsIn, target.growId);
  const takeBackFor = usePlaceTakeBack(target.spaceId ?? target.standsIn);
  const climate = picked ?? (stage ? defaultPick(stage, placeController, beside.length > 0) : KEEP_CLIMATE);
  const [saving, setSaving] = useState(false);
  /** The corner's pop-up stands open on a moment it refuses: nothing is saved under a moment nobody chose. */
  const [refusedMoment, setRefusedMoment] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  /** Which of the two writes went wrong, so the line under the button says the right thing - a refusal in its own words. */
  const [failed, setFailed] = useState<'save' | 'back' | null>(null);
  const [refusedWith, setRefusedWith] = useState<string | null>(null);
  const [askingBack, setAskingBack] = useState(false);
  /** The new-grow sheet takes this one's place once it is opened, rather than standing over it. */
  const [startingGrow, setStartingGrow] = useState(false);

  // What is typed here, for a refusal that opens the view on it again.
  const typedHere = useRef<Draft | null>(null);
  useEffect(() => {
    typedHere.current = {
      kind,
      target,
      entry,
      at: dated?.toISOString() ?? null,
      taskId: taskId ?? null,
      litres,
      readings,
      shown,
      text,
      plantIds,
      stage,
    };
  });
  useEffect(() => holdDraft(() => typedHere.current), []);

  // A feed that was recorded is corrected from what it recorded - the week its doses were read from and the doses -,
  // never from the week its date falls in now: the grid or the grow's start may have moved since.
  const recorded = entry?.values.kind === 'feed' ? entry.values : null;
  const stand = recorded || kind !== 'feed' ? null : schemeStand(grow, at, plantIds);
  const step = recorded ? null : schemeStep(grow, at, plantIds);
  const week = recorded ? recorded.schemeWeek : (step?.week ?? null);
  // What the line will say it is: the day it is dated to, not the day it is being written on.
  const filed = said ? { ...aimed, dayNumber: dayAt(grow, aimed, said) } : aimed;
  const showsWater = kind === 'water' || kind === 'feed';
  const showsReadings = kind === 'water' || kind === 'feed' || kind === 'measurement';
  const showsText = kind === 'note' || kind === 'training' || kind === 'photo';
  // A note is its words: one without any says nothing and is not written.
  const nothingSaid = kind === 'note' && text.trim() === '';
  const doses = recorded ? keptDoses(recorded, litres) : dosesOf(grow, litres, at, plantIds);
  // A reading that was typed and is no number is said to be none, by its name: left out silently it was a figure lost.
  const unread = showsReadings ? shown.find(slot => (readings[slot] ?? '').trim() !== '' && typedFigure(readings[slot]) === null) : undefined;
  const fieldName = (slot: string): string => {
    const [key, plantId] = slot.split('|');
    const name = definitions.find(one => one.key === key)?.name ?? key;
    // A reading of a plant deleted since is said as such: a bare "pH" stood beside "pH · Gorilla Glue 1".
    if (plantId && !there(plantId)) return `${name} · ${t('log.plantGone', { count: 1 })}`;
    // A reading of one plant on a line about more than that plant says whose it is.
    const plant = plantId && plantIds.join() !== plantId ? plants?.items.find(one => one.id === plantId) : undefined;
    return plant ? `${name} · ${plant.label}` : name;
  };
  const unreadName = unread === undefined ? null : fieldName(unread);
  const unshown = definitions.filter(definition => !shown.some(slot => slot.split('|')[0] === definition.key));
  // The sentence that refuses a figure describes its field and the Save it holds back, so a screen reader hears why.
  const refusal = useId();
  const refused = (showsWater && refusedLitres !== null) || unread !== undefined;
  const pictures = (entry?.mediaIds ?? []).flatMap(mediaId => mediaUrl(mediaId, THUMBNAIL_WIDTH.frame) ?? []);
  // A correction names the plants the line is about and lets them be put right; a reading names its own plant instead.
  const offered = (plants?.items ?? []).filter(plant => plant.status === 'active' || plantIds.includes(plant.id));
  const choosesPlants = entry !== null && kind !== 'measurement' && Boolean(target.growId) && offered.length > 0;

  const values = (): EntryValuesDraft => {
    const taken = readingsFrom(readings, shown);
    switch (kind) {
      case 'water':
        return { kind: 'water', litres, readings: taken };
      case 'feed':
        return recorded
          ? { kind: 'feed', litres, schemeWeek: recorded.schemeWeek, doses, readings: taken }
          : // What the page did not know yet - the grow has not arrived, or has no scheme - is left to the server.
            { kind: 'feed', litres, ...(stand ? { schemeWeek: stand.week, doses } : {}), readings: taken };
      case 'measurement':
        return { kind: 'measurement', readings: taken };
      case 'training':
        return { kind: 'training' };
      case 'visit':
        return { kind: 'visit' };
      case 'photo':
        return { kind: 'photo' };
      default:
        return { kind: 'note' };
    }
  };

  /** What the server refused is said in its words ("Diese Pflanze gibt es nicht mehr."); a fault, generally. */
  const refuse = (what: 'save' | 'back', error: unknown) => {
    setSaving(false);
    setFailed(what);
    setRefusedWith(error instanceof ApiError && error.problem.status < 500 ? refusalText(error) : null);
  };

  /**
   * A phase is not an entry: it is written as the grow's phase, and the diary line follows from it. It goes to the
   * plants the line names, as a split of them, and to the whole grow where it names none - or every plant still
   * standing, which is the whole grow too.
   */
  const standing = (plants?.items ?? []).filter(plant => plant.status === 'active' && plant.harvest === null);
  const wholeGrow = plantIds.length === 0 || (plants !== undefined && standing.every(plant => plantIds.includes(plant.id)));
  // Over the phase the whole grow stands in, a phase begins nothing: the targets alone are written, or nothing is.
  const stays = kind === 'phase' && !!grow && !!stage && wholeGrow && standsInStage(grow, stage, climate.preset);
  const savePhase = async () => {
    if (!target.growId || !stage) return;
    setSaving(true);
    setFailed(null);
    try {
      const growId = target.growId;
      // Read before the climate is written: over the phase the grow stands in it begins none to take back.
      const takeBack = climate.climate && stays ? await takeBackFor(stage).catch(() => null) : null;
      const phase = await startPhase(growId, {
        stage,
        ...climateRequest(climate, stage),
        ...(dated ? { startedAt: occurredAt(dated).occurredAt } : {}),
        ...(wholeGrow ? {} : { plantIds }),
      });
      growChanged(client);
      onClose();
      // The sheet is gone and nothing on the page need have moved: the toast says what was set (`phaseTold`).
      const withdraw = (phaseId: string) => api.delete(`/grows/${growId}/phases/${phaseId}`).then(() => growChanged(client));
      tell(phaseTold(t, { phase, before: grow?.phases ?? [], stage, pick: climate, name: target.label, withdraw, takeBack }));
    } catch (error) {
      refuse('save', error);
    }
  };

  const correct = async () => {
    if (!entry) return;
    setSaving(true);
    setFailed(null);
    try {
      // Words left empty are none, as the line had them.
      const body: EntryUpdate = {
        ...about(target),
        // Said whether or not it changed: a line set back to the whole grow sends no plant, which a missing field would not say.
        ...(choosesPlants ? { plantIds } : {}),
        ...occurredAt(dated),
        text: showsText ? (text.trim() === '' ? null : text) : entry.text,
        values: values(),
      };
      await correctEntry(entry.id, body);
      diaryChanged(client);
      onClose();
      // The sheet is gone and the line may be days up the page: the toast says it was taken.
      tell({ label: t('log.corrected'), undo: null });
    } catch (error) {
      refuse('save', error);
    }
  };

  /**
   * Taking the line out of the diary altogether, which is what a reading typed
   * against the wrong plant or a watering that never happened asks for. It is
   * asked about first: the toast's Undo is a slip caught in five seconds, this
   * is somebody deciding days later, and the two deserve different care.
   */
  const takeBack = async () => {
    if (!entry) return;
    setSaving(true);
    setFailed(null);
    try {
      await takeEntryBack(entry.id);
      diaryChanged(client);
      onClose();
      tell({ label: t('log.takenBack'), undo: null });
    } catch (error) {
      refuse('back', error);
    }
  };

  const save = () => {
    if (kind === 'phase') return void savePhase();
    if (entry) return void correct();

    // Dated when it was written, whether or not somebody said when: a line sent later, once the connection is
    // back, is still of this moment.
    const body: EntryCreate = {
      kind,
      ...about(aimed),
      ...occurredAt(dated ?? serverNow().toJSDate()),
      text: showsText && text ? text : undefined,
      values: values(),
      ...(taskId ? { taskId } : {}),
    };
    const send = lineSender();
    log({ label: lineLabel(t, kind, filed), details: { kind, target }, send: () => send(body) });
  };

  const add = (key: string) => setShown(current => [...current, slotOf(key, perPlantSlot(definitions, key, aimed))]);
  const stepBy = (by: number) => {
    setTypedLitres(null);
    setLitres(next(litres, by));
  };

  // Starting a grow answers the question this sheet could not: one sheet at a time, in place.
  if (startingGrow) return <StartGrowSheet spaceId={target.spaceId ?? target.standsIn} name={target.label} onClose={onClose} />;

  return (
    <Sheet
      // A line about stepping in is no longer written here, but one written before is still corrected here, under the name the diary gives it.
      title={kind === 'visit' ? t('home.entryKind.visit') : t(`log.tile.${kind}`)}
      corner={<Moment at={said} onChange={setDated} begins={begins} onRefused={setRefusedMoment} />}
      onBack={onBack}
      // Opened again on a refused line, it holds what is written nowhere.
      dirty={draft ? true : undefined}
      onClose={onClose}
      // Kept on the sheet's bottom edge, so it is in view with the keyboard up.
      actions={
        <button
          type="button"
          className={`${ui.button} ${ui.primary}`}
          onClick={save}
          disabled={saving || refusedMoment || nothingSaid || refused || (kind === 'phase' && (!stage || (stays && !climate.climate)))}
          aria-describedby={refused ? refusal : undefined}
        >
          {saveLabel(t, kind, entry, filed, step !== null)}
        </button>
      }
    >
      {/* Which grid the doses come from, and which week of it, sits with what the line is about: the corner is the moment's. */}
      <p className={styles.subject}>
        <Facts
          facts={[
            ...factsOf(lineLabel(t, kind, filed)),
            ...(kind === 'feed' ? factsOf(schemeLine(grow)) : []),
            kind === 'feed' && week !== null ? t('log.schemeWeek', { week }) : null,
          ]}
        />
        {kind === 'feed' && week !== null ? <Help topic="mixing" /> : null}
      </p>
      {/* A plant in flower whose phase was never entered is dosed for veg: said where the doses are read. */}
      {stand?.held ? (
        <p className={styles.lastTime}>
          <Term topic="feedFlip">{t(plantIds.length > 0 ? 'grow.scheme.heldPlantsWeekLine' : 'grow.scheme.heldWeekLine', { week: stand.week })}</Term>
        </p>
      ) : null}

      {choosesPlants ? (
        <div className={`${ui.wrap} ${styles.targets}`} role="group" aria-label={t('log.linePlants')}>
          {offered.map(plant => (
            <Choice
              key={plant.id}
              chosen={plantIds.includes(plant.id)}
              onChoose={() => setPlantIds(current => (current.includes(plant.id) ? current.filter(id => id !== plant.id) : [...current, plant.id]))}
            >
              {plant.label}
            </Choice>
          ))}
        </div>
      ) : null}
      {choosesPlants && gone.length > 0 ? <p className={ui.note}>{t('log.plantsGone', { count: gone.length })}</p> : null}

      {showsWater ? (
        <div className={`${ui.card} ${styles.waterRow}`}>
          <span className={styles.waterLabel}>{t('log.water')}</span>
          <button type="button" className={styles.step} onClick={() => stepBy(-LITRE_STEP)} aria-label={t('log.less')}>
            <Minus size={16} strokeWidth={2} aria-hidden />
          </button>
          <label className={`figure mono ${styles.waterFigure}`}>
            <input
              inputMode="decimal"
              aria-label={t('log.waterLitres')}
              aria-invalid={refusedLitres !== null || undefined}
              aria-describedby={refusedLitres ? refusal : undefined}
              value={typedLitres ?? (litres === null ? '' : looseFigure(litres))}
              placeholder="—"
              onChange={event => {
                setTypedLitres(event.target.value);
                const value = typedFigure(event.target.value);
                setLitres(value !== null && value > 0 ? value : null);
              }}
              onBlur={() => refusedLitres === null && setTypedLitres(null)}
            />
            {t('log.litres', { litres: '' }).trim()}
          </label>
          <button type="button" className={styles.step} onClick={() => stepBy(LITRE_STEP)} aria-label={t('log.more')}>
            <Plus size={16} strokeWidth={2} aria-hidden />
          </button>
        </div>
      ) : null}

      {showsWater && refusedLitres ? (
        <p id={refusal} className={ui.problem} role="alert">
          {unbroken(t(refusedLitres, { max: MAX_LITRES }))}
        </p>
      ) : null}

      {/* What the field opened on is the last can, and when that was says how far to trust it. */}
      {showsWater && !entry && last ? (
        <p className={styles.lastTime}>
          <Facts
            facts={factsOf(
              t('log.lastTime', {
                ago: DateTime.fromISO(last.at).toRelative({ base: serverNow(), locale: i18n.language }) ?? '',
                litres: looseFigure(last.litres),
              }),
            )}
          />
        </p>
      ) : null}

      {/* A grow fed by no scheme has no doses to list, and nothing is said in their place. */}
      {kind === 'feed' && (step || doses.length > 0) ? (
        <div className={`${ui.card} ${styles.doses}`}>
          {doseRows(t, grow, step, doses, recorded).map(row => (
            <div key={row.key} className={styles.dose} data-off={row.off}>
              <span className={styles.doseName}>{row.name}</span>
              <span className={`mono ${styles.doseRate}`}>{row.rate}</span>
              <span className={`figure mono ${styles.doseAmount}`}>{row.amount}</span>
            </div>
          ))}
        </div>
      ) : null}

      {showsReadings ? (
        <>
          <div className={styles.fields}>
            {shown.map(slot => {
              const definition = definitions.find(one => one.key === slot.split('|')[0]);
              return (
                <label key={slot} className={`${ui.card} ${styles.field}`}>
                  <span className={styles.fieldName}>{fieldName(slot)}</span>
                  <input
                    className={`figure ${styles.fieldInput}`}
                    inputMode="decimal"
                    aria-invalid={slot === unread || undefined}
                    aria-describedby={slot === unread && !refusedLitres ? refusal : undefined}
                    value={readings[slot] ?? ''}
                    placeholder="—"
                    onChange={event => setReadings(current => ({ ...current, [slot]: event.target.value }))}
                  />
                  {/* The unit stands beside the figure, filled or not, as the litres do: a placeholder went with the first digit. */}
                  {definition?.unit ? <span className={styles.fieldUnit}>{unitShown(definition.unit)}</span> : null}
                </label>
              );
            })}
          </div>
          {/* Left out silently, a figure typed into the wrong field was a reading lost: the first one that is no number is named. */}
          {unreadName !== null && !refusedLitres ? (
            <p id={refusal} className={ui.problem} role="alert">
              {t('log.readingNoNumber', { name: unreadName })}
            </p>
          ) : null}
          {unshown.length > 0 ? (
            <p className={styles.more}>
              <span className="label">{t('log.measurements')}</span>
              {unshown.map(definition => (
                <button key={definition.key} type="button" className={`${ui.chip} ${styles.addField}`} onClick={() => add(definition.key)}>
                  + {definition.name}
                </button>
              ))}
            </p>
          ) : null}
        </>
      ) : null}

      {/* The pictures a line carries are corrected nowhere, but they are what the line is about: shown, and opened. */}
      {pictures.length > 0 ? (
        <div className={ui.stack1}>
          <span className="label">{t('log.pictures')}</span>
          <PictureStrip pictures={pictures} onOpen={setViewing} />
        </div>
      ) : null}

      {showsText ? (
        <textarea
          className={`${ui.input} ${styles.text}`}
          rows={3}
          value={text}
          placeholder={t(kind === 'note' ? 'log.notePlaceholder' : kind === 'photo' ? 'log.noteOptional' : 'log.trainingPlaceholder')}
          onChange={event => setText(event.target.value)}
        />
      ) : null}

      {kind === 'phase' ? (
        <Stages
          grow={grow}
          current={stageOfPlants(grow, wholeGrow ? [] : plantIds)}
          stage={stage}
          onPick={next => {
            setStage(next);
            setClimate(null);
          }}
          spaceId={target.spaceId ?? target.standsIn}
          onStartGrow={() => setStartingGrow(true)}
        />
      ) : null}
      {/* The head names the plants a phase goes to; one that names none says it is the whole grow's, a split rejoined. */}
      {kind === 'phase' && grow && wholeGrow && standing.length > 1 ? (
        <p className={`${ui.note} ${styles.scope}`}>
          {t(wholeGrowNote(grow.summary.groups.length > 0, standing.length), { count: standing.length })}
        </p>
      ) : null}
      {kind === 'phase' && grow && stage ? (
        <div className={styles.climate}>
          <ClimatePick stage={stage} spaceId={target.spaceId ?? target.standsIn} growId={target.growId} value={climate} onChange={setClimate} />
          {/* A phase dated back starts back then in the diary; the devices can only be told now. */}
          {dated && climate.climate ? <p className={ui.note}>{t('log.moment.climateNow')}</p> : null}
          {stays ? (
            <p className={ui.note}>{t(climate.climate ? 'grow.lifecycle.phase.alreadyThereClimate' : 'grow.lifecycle.phase.alreadyThere')}</p>
          ) : null}
        </div>
      ) : null}

      {failed ? (
        <p className={ui.problem} role="alert">
          {refusedWith ?? t(failed === 'back' ? 'log.deleteFailed' : 'log.saveFailed')}
        </p>
      ) : null}

      {/* Only a line somebody wrote, in the app or at a device's display: what a
          device or the server recorded by itself is not theirs to take back, nor is
          what somebody else wrote into a guest's grow its host's, and the server refuses both. */}
      {entry && byTheGrower(entry) && !(grow && hosts(grow) && entry.authorId !== null && entry.authorId !== user?.id) ? (
        <div className={styles.takingBack}>
          {askingBack ? (
            <Asking
              note={t('log.takeBackAsk')}
              yes={t('log.takeBackYes')}
              danger
              busy={saving}
              onYes={() => void takeBack()}
              onCancel={() => setAskingBack(false)}
            />
          ) : (
            <button type="button" className={`${ui.button} ${ui.dangerInk}`} disabled={saving} onClick={() => setAskingBack(true)}>
              {t('log.takeBack')}
            </button>
          )}
        </div>
      ) : null}
      {viewing !== null ? <PictureViewer pictures={pictures} from={viewing} onClose={() => setViewing(null)} /> : null}
    </Sheet>
  );
}

/**
 * The six stages, with the one the plants the phase is for are in named and the
 * next one already picked - and, where there is no grow to give a phase to, the way to the one
 * thing that would make the question answerable.
 *
 * The screens that invite somebody here are the reason for that second half. A
 * place with nothing growing in it draws a "+ Grow" chip, and the chip opens
 * this tile: with only the sentence it is a door onto a wall, and the sentence
 * is true but useless, because what the person asked for was a grow and this
 * says they cannot have a phase. So the offer stands beside it whenever the
 * place really has nothing growing and the reader may start one - not for a
 * place that has a grow the line was simply not pointed at, where the way on is
 * the grow's own chip a thumb's width away.
 */
function Stages({
  grow,
  current,
  stage,
  onPick,
  spaceId,
  onStartGrow,
}: {
  grow: GrowListItem | undefined;
  /** The stage the plants the phase is for are in now. */
  current: GrowthStage | null;
  stage: GrowthStage | null;
  onPick: (stage: GrowthStage) => void;
  spaceId: string | null;
  onStartGrow: () => void;
}) {
  const { t } = useTranslation();
  const home = useHome();
  const mayManage = useMayManage(spaceId);
  const card = (home.data?.spaces ?? []).find(one => one.spaceId === spaceId) ?? null;
  const nothingGrowsThere = card !== null && card.grow === null;

  if (!grow)
    return (
      <div className={styles.noGrow}>
        <p className={ui.note}>{t('log.phaseNeedsGrow')}</p>
        {nothingGrowsThere && mayManage ? (
          <button type="button" className={ui.button} onClick={onStartGrow}>
            {t('log.startGrowHere', { name: card.name })}
          </button>
        ) : null}
      </div>
    );

  return (
    <Choices label={t('log.tile.phase')}>
      {STAGES.map(one => (
        <Choice key={one} chosen={one === stage} onChoose={() => onPick(one)}>
          {t(`home.stage.${one}`)}
          {one === current ? ` · ${t('log.now')}` : ''}
        </Choice>
      ))}
    </Choices>
  );
}

/** "Biobizz · Light·Mix": which grid the doses come from, in the words the grow stores it under. */
const schemeLine = (grow: GrowListItem | undefined): string => {
  const origin = grow?.scheme?.origin;
  if (!origin) return '';
  const name = origin.type === 'asset' ? assetTitle(origin.assetId) : origin.schemeId;

  // A medium the shipped grid names by its key ("light_mix") is already in the grid's title, and a key is never shown.
  const medium = grow?.scheme?.plantType;
  return [name, medium && !/^[a-z0-9_]+$/.test(medium) ? medium : null].filter(Boolean).join(' · ');
};

/** That a phase is the whole grow's, a split rejoining it: "beide Pflanzen" for two, "alle 3 Pflanzen" from three. */
const wholeGrowNote = (split: boolean, count: number): string =>
  count === 2 ? (split ? 'log.phaseRejoinsBoth' : 'log.phaseWholeGrowBoth') : split ? 'log.phaseRejoins' : 'log.phaseWholeGrow';

/** What the button says it will do. */
const saveLabel = (t: Translate, kind: TileKind, entry: Entry | null, target: LogTarget, planned: boolean): string => {
  if (entry) return t('grow.lifecycle.saveCorrection');
  if (kind === 'feed' && planned) return t('log.logAsPlanned');
  return target.dayNumber === null ? t('log.save') : t('log.saveDay', { day: target.dayNumber });
};

/** Never below one step: a watering of zero litres is not a watering, it is an unanswered question. */
const next = (litres: number | null, by: number): number => Math.max(LITRE_STEP, Math.round(((litres ?? 0) + by) / LITRE_STEP) * LITRE_STEP);

const typed = (readings: EntryReading[]): Record<string, string> =>
  Object.fromEntries(readings.map(reading => [slotOf(reading.key, reading.plantId), looseFigure(reading.value)]));

/** The plant a new field of a key is typed for: the one plant the line is about, where the grow measures that key per plant. */
const perPlantSlot = (definitions: MeasurementDefinition[], key: string, target: LogTarget): string | null =>
  (definitions.find(definition => definition.key === key)?.perPlant ?? false) ? (target.plantIds[0] ?? null) : null;

/**
 * The fields a kind opens with: every reading the line already says, and the first few the grow measures beside
 * them - the same fields whether a line holds one reading or none, so a correction is not a smaller sheet than a new
 * line for having one figure.
 */
const firstFields = (definitions: MeasurementDefinition[], readings: EntryReading[], target: LogTarget): string[] => [
  ...readings.map(reading => slotOf(reading.key, reading.plantId)),
  ...definitions
    .slice(0, FIELDS_SHOWN)
    .filter(definition => !readings.some(reading => reading.key === definition.key))
    .map(definition => slotOf(definition.key, perPlantSlot(definitions, definition.key, target))),
];

/** What was typed, as readings: a field left empty is not a reading of nothing, so it is left out. */
const readingsFrom = (typedIn: Record<string, string>, shown: string[]): EntryReading[] =>
  shown.flatMap(slot => {
    const value = typedFigure(typedIn[slot] ?? '');
    if (value === null) return [];
    const [key, plantId] = slot.split('|');

    return [{ key, value, plantId: plantId || null }];
  });

/**
 * The dose rows a feed shows: for a new line, the grid's week with each product's rate at the grow's strength and what
 * this can takes - a product the week leaves out says when it starts or stopped -; for a line that was recorded, the doses it recorded,
 * each at the rate it was given in.
 */
const doseRows = (
  t: Translate,
  grow: GrowListItem | undefined,
  step: SchemeWeek | null,
  doses: EntryDose[],
  recorded: FeedEntryValues | null,
): { key: string; name: string; rate: string; amount: string; off: boolean }[] => {
  const amountOf = (dose: EntryDose | undefined) => (dose ? `${looseFigure(dose.amount)} ${dose.unit}` : '—');
  if (recorded) {
    return doses.map(dose => {
      const given = recorded.doses.find(one => one.productKey === dose.productKey);
      const rate =
        given && recorded.litres ? `${looseFigure(Math.round((given.amount / recorded.litres) * 100) / 100)} ${unitShown(`${dose.unit}/l`)}` : '';
      return { key: dose.productKey, name: dose.name, rate, amount: amountOf(dose), off: false };
    });
  }

  return (step?.amounts ?? []).map(amount => {
    const from = amount.value === null ? startsAfter(grow, amount.productKey, step!.week) : null;
    const until = amount.value === null && from === null ? stoppedAfter(grow, amount.productKey) : null;
    const rate =
      amount.value !== null
        ? `${looseFigure(Math.round(amount.value * (grow?.scheme?.strength ?? 1) * 100) / 100)} ${unitShown(amount.unit)}`
        : from !== null
          ? t('log.startsIn', { week: from })
          : until === null || until >= step!.week
            ? ''
            : t('log.stopsAfter', { week: until });
    return {
      key: amount.productKey,
      name: amount.name,
      rate,
      amount: amountOf(doses.find(one => one.productKey === amount.productKey)),
      off: amount.value === null,
    };
  });
};
