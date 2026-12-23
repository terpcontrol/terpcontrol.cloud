import { useQueryClient } from '@tanstack/react-query';
import { Delete } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { EntryCreate, EntryReading, MeasurementDefinition, Plant } from '@fg2/shared-types/v1';
import { diaryChanged, useRecentEntries, lineSender } from '@/api/entries';
import { useGrow, useGrowPlants } from '@/api/grows';
import type { Translate } from '@/i18n/i18n';
import { dayAt, useGrowBegins } from '@/log/defaults';
import { about, lineLabel, occurredAt } from '@/log/lines';
import { useLog, type LogTarget } from '@/log/log-context';
import { Moment } from '@/log/Moment';
import { Sheet } from '@/ui/Sheet';
import { spokenAgo } from '@/ui/age';
import { Facts } from '@/ui/Facts';
import { factsOf } from '@/ui/fact-text';
import { serverNow } from '@/api/clock';
import { decimalMark, looseFigure, typedFigure } from '@/ui/figures';
import { Refused } from '@/ui/PageState';
import { Choice, Choices } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { bandOf, lastReadings, slotOf, withUnit } from './definitions';
import styles from './Measure.module.css';

/** The keypad, in the order a hand expects it, with the rubout in the corner. */
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'];

interface MeasureSheetProps {
  target: LogTarget;
  /** When the round was said to have happened before the sheet was opened; null is now. */
  at?: Date | null;
  /** Back to the tiles the sheet was chosen on, where it was. */
  onBack?: (() => void) | null;
  onClose: () => void;
}

/**
 * Taking a reading: which plant, which measurement, and the figure.
 *
 * It is a keypad rather than a field because of where it is used - one hand, in
 * a tent, with the other hand holding the tape or the pen. Everything above the
 * keys is there so that the figure can be checked without leaving: what was
 * measured last time and how long ago, how far this one has moved, the band
 * aimed at, and what another plant was.
 *
 * What is typed for the plants and the whole grow is one line: readings carry
 * their own plant, so the round of measuring that a person does in one go
 * stands in the diary as the one thing it was. "Save and next plant" writes
 * that line and stays open on the next plant, because a round of measuring is
 * one plant after another and closing between them would be the whole cost of
 * the round. The moment in the corner dates every line of the round alike.
 */
export function MeasureSheet({ target, at: given = null, onBack, onClose }: MeasureSheetProps) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const client = useQueryClient();
  const { log } = useLog();
  const { data: grow } = useGrow(target.growId);
  const { data: plants } = useGrowPlants(target.growId);
  const { data: recent } = useRecentEntries(target.growId, target.spaceId);

  const definitions = grow?.measurements ?? [];
  const standing = (plants?.items ?? []).filter(plant => plant.status === 'active');
  const last = lastReadings(recent?.items ?? []);

  // Which plant the figures are about, and which measurement is being typed.
  // A sheet opened on one plant is already about that plant; one opened on the
  // grow starts at the first plant standing in it, because that is where a
  // round of measuring starts - where anything is measured per plant at all.
  // A grow that measures only the room is measured as the grow: a temperature
  // typed against "Zkittlez 1" read as that plant's.
  const [chosenPlant, setChosenPlant] = useState<string | null | undefined>(target.plantIds[0]);
  const [key, setKey] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const refusal = useId();
  /** When the round was taken, or null for now. */
  const [at, setAt] = useState<Date | null>(given);
  const begins = useGrowBegins(grow, target);
  const [refusedMoment, setRefusedMoment] = useState(false);

  const perPlant = definitions.some(one => one.perPlant);
  const plantId = chosenPlant === undefined ? (perPlant ? (standing[0]?.id ?? null) : null) : chosenPlant;
  // Standing in front of the whole grow, only what is measured of the grow can
  // be written: a height belongs to a plant, and one typed against nothing
  // would be a number with nobody to read it back for.
  const offered = plantId === null ? definitions.filter(one => !one.perPlant) : definitions;
  const definition = offered.find(one => one.key === key) ?? offered[0] ?? null;
  // A per-grow measurement is about the grow even while a plant is chosen: it
  // is the same number whichever plant is being looked at.
  const slot = definition ? slotOf(definition.key, definition.perPlant ? plantId : null) : '';
  const draft = typed[slot] ?? '';

  const press = useCallback(
    (pressed: string) =>
      setTyped(current => {
        const before = current[slot] ?? '';
        if (pressed === '.' && before.includes('.')) return current;

        return { ...current, [slot]: before + pressed };
      }),
    [slot],
  );

  const rub = useCallback(() => setTyped(current => ({ ...current, [slot]: (current[slot] ?? '').slice(0, -1) })), [slot]);

  // Where there is a keyboard in front of the sheet, it presses the same keys.
  // The keypad stays the control the board draws - it is what a thumb in a tent
  // has - but a figure is the one thing a desk types faster than it taps, and
  // dead physical keys are not a decision anybody made. The comma is the dot,
  // because that is where a German keyboard puts the decimal point. Nothing
  // else is taken: Escape, Tab and Enter stay the sheet's own.
  useEffect(() => {
    const typing = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) return;
      const pressed = event.key === ',' ? '.' : event.key;
      if (/^[0-9.]$/.test(pressed)) press(pressed);
      else if (event.key === 'Backspace') rub();
      else return;
      event.preventDefault();
    };

    document.addEventListener('keydown', typing);

    return () => document.removeEventListener('keydown', typing);
  }, [press, rub]);

  const readings = readingsOf(typed, definitions);
  // Left out silently, a figure that is none was a reading lost.
  const unread = definitions.find(one =>
    Object.entries(typed).some(([slot, text]) => slot.split('|')[0] === one.key && text !== '' && typedFigure(text) === null),
  );
  const waits = saving || readings.length === 0 || unread !== undefined || refusedMoment;
  // Dated when it was written, so a line that only gets through later is still of this moment.
  const body = (): EntryCreate => ({
    kind: 'measurement',
    ...about(target),
    ...occurredAt(at ?? serverNow().toJSDate()),
    values: { kind: 'measurement', readings },
  });
  // The grow day the line is filed under is the one it is dated to.
  const filed = at ? { ...target, dayNumber: dayAt(grow, target, at) } : target;

  /** The line goes through the queue, so the sheet closes and the toast offers Undo, as every logged line does. */
  const save = () => {
    const written = body();
    const send = lineSender();
    log({ label: lineLabel(t, 'measurement', filed), details: { kind: 'measurement', target }, send: () => send(written) });
  };

  /**
   * The same line, written while the sheet stays open. It waits for the server
   * rather than acknowledging: the next plant is typed over what was just
   * written, so a line that never landed has to be said here and now.
   */
  const trying = useRef<{ said: string; send: () => Promise<unknown> } | null>(null);
  const saveAndNext = async () => {
    setSaving(true);
    setFailure(null);
    try {
      // Tried again unchanged it is the same line, in case only the answer was lost; put right first, it is another.
      const said = JSON.stringify([target, at, readings]);
      if (trying.current?.said !== said) {
        const [written, send] = [body(), lineSender()];
        trying.current = { said, send: () => send(written) };
      }
      await trying.current.send();
      trying.current = null;
      diaryChanged(client);
      setTyped({});
      setChosenPlant(nextPlant(standing, plantId));
    } catch (error) {
      setFailure(error);
    } finally {
      setSaving(false);
    }
  };

  if (definitions.length === 0) return <NothingToMeasure target={target} onBack={onBack} onClose={onClose} />;

  // A round is plant after plant of something measured per plant; a reading of the room has no next plant.
  const roundOfPlants = plantId !== null && standing.length > 1 && definition?.perPlant === true;

  return (
    <Sheet
      title={t('grow.measurements.measure.title')}
      corner={<Moment at={at} onChange={setAt} begins={begins} onRefused={setRefusedMoment} />}
      onBack={onBack}
      dirty={Object.values(typed).some(Boolean)}
      onClose={onClose}
    >
      <div className={`${ui.stack3} ${styles.chips}`}>
        {standing.length > 0 && perPlant ? (
          <Choices label={t('grow.measurements.measure.whichPlant')}>
            {standing.map(plant => (
              <Choice key={plant.id} chosen={plant.id === plantId} onChoose={() => setChosenPlant(plant.id)}>
                {plant.label}
              </Choice>
            ))}
            <Choice chosen={plantId === null} onChoose={() => setChosenPlant(null)}>
              {t('grow.measurements.measure.wholeGrow')}
            </Choice>
          </Choices>
        ) : null}

        <Choices label={t('grow.measurements.measure.whatLabel')}>
          {offered.map(one => {
            const typedHere = typed[slotOf(one.key, one.perPlant ? plantId : null)];
            const shown = typedHere ? writtenDraft(typedHere) : figureOf(last.get(slotOf(one.key, one.perPlant ? plantId : null)));
            return (
              <Choice key={one.key} chosen={one.key === definition?.key} onChoose={() => setKey(one.key)}>
                {one.name}
                {shown ? <span className={styles.chipValue}> · {shown}</span> : null}
              </Choice>
            );
          })}
          {target.growId ? (
            <Link className={`${ui.chip} ${styles.newOne}`} to={`/grows/${target.growId}/measurements`} onClick={onClose}>
              {t('grow.measurements.measure.newOne')}
            </Link>
          ) : null}
        </Choices>
      </div>

      {definition ? (
        <>
          {/* The name labels the field; the figure carries none of its own,
              because a label on it is read instead of the number it is on. */}
          <div className={`${ui.card} ${styles.field}`} role="group" aria-label={fieldLabel(t, definition)}>
            <span className={styles.fieldName}>
              {definition.name}
              {definition.unit ? <span className={styles.fieldUnit}> · {definition.unit}</span> : null}
            </span>
            <span className={`figure ${styles.fieldValue}`} role="status">
              {draft ? writtenDraft(draft) : '—'}
            </span>
          </div>

          <p className={styles.hint}>
            <Facts facts={factsOf(hintOf(t, definition, last, plantId, standing, draft, now))} />
          </p>

          <div className={styles.keypad} role="group" aria-label={t('grow.measurements.measure.keypad')}>
            {KEYS.map(digit => (
              <button key={digit} type="button" className={`${ui.button} ${styles.digit}`} onClick={() => press(digit)}>
                {/* The mark the reader's language writes: a German keypad carries a comma. */}
                {digit === '.' ? decimalMark(i18n.language) : digit}
              </button>
            ))}
            <button type="button" className={`${ui.button} ${styles.digit}`} aria-label={t('grow.measurements.measure.backspace')} onClick={rub}>
              <Delete size={18} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        </>
      ) : null}

      <Refused error={failure} />
      {unread ? (
        <p id={refusal} className={ui.problem} role="alert">
          {t('log.readingNoNumber', { name: unread.name })}
        </p>
      ) : null}

      <div className={styles.actions}>
        {roundOfPlants ? (
          <button type="button" className={ui.button} disabled={waits} aria-describedby={unread && refusal} onClick={() => void saveAndNext()}>
            {saving ? t('grow.measurements.measure.saving') : t('grow.measurements.measure.saveAndNext')}
          </button>
        ) : null}
        <button
          type="button"
          className={`${ui.button} ${ui.primary} ${styles.save}`}
          disabled={waits}
          aria-describedby={unread && refusal}
          onClick={save}
        >
          {t('grow.measurements.measure.save')}
        </button>
      </div>
    </Sheet>
  );
}

/**
 * The sheet with nothing to type in, which is two different emptinesses.
 *
 * A grow that measures nothing yet is one tap from measuring something. A place
 * with no grow in it has nothing a reading could belong to at all, so it says
 * that rather than a sentence about a grow, and offers the thing that would
 * actually help: starting one.
 */
function NothingToMeasure({ target, onBack, onClose }: MeasureSheetProps) {
  const { t } = useTranslation();
  const away = target.growId
    ? { to: `/grows/${target.growId}/measurements`, label: t('grow.measurements.measure.setUp') }
    : { to: `/grows/new?space=${target.spaceId}`, label: t('grow.measurements.measure.startGrow') };

  return (
    <Sheet title={t('grow.measurements.measure.title')} onBack={onBack} onClose={onClose}>
      <p className={ui.note}>{t(target.growId ? 'grow.measurements.measure.nothingYet' : 'grow.measurements.measure.noGrow')}</p>
      {target.growId || target.spaceId ? (
        <Link className={`${ui.button} ${styles.away}`} to={away.to} onClick={onClose}>
          {away.label}
        </Link>
      ) : null}
    </Sheet>
  );
}

/**
 * What everything typed comes to. A field left empty is not a reading of
 * nothing, so it is left out, and the plant a reading belongs to is the one its
 * slot was typed under - which is how one line carries a round of measuring
 * across several plants.
 */
const readingsOf = (typed: Record<string, string>, definitions: MeasurementDefinition[]): EntryReading[] =>
  Object.entries(typed).flatMap(([slot, text]) => {
    const [key, plantId] = slot.split('|');
    const value = typedFigure(text);
    if (value === null || !definitions.some(one => one.key === key)) return [];

    return [{ key, value, plantId: plantId || null }];
  });

const figureOf = (reading: { value: number } | undefined): string => (reading ? looseFigure(reading.value) : '');

/** What is being typed, with the mark the reader's language writes - the key said ",", so the figure does too. */
const writtenDraft = (draft: string): string => draft.replace('.', decimalMark());

/** What the field is called, so the figure in it can be read as the figure it is. */
const fieldLabel = (t: Translate, definition: MeasurementDefinition): string =>
  definition.unit ? t('grow.measurements.measure.value', { name: definition.name, unit: definition.unit }) : definition.name;

/** Somewhere a keystroke already means something, which the keypad must not take away. */
const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement);

/** The plant after this one, wrapping round, so a round of measuring never ends in a dead end. */
const nextPlant = (plants: Plant[], plantId: string | null): string | null => {
  if (plants.length === 0) return null;
  const at = plants.findIndex(plant => plant.id === plantId);

  return plants[(at + 1) % plants.length]?.id ?? null;
};

/**
 * The line under the figure: what this measurement was last time, how long ago,
 * how far the figure being typed has moved from it, the band aimed at, and -
 * for something measured per plant - what another plant was, which is the
 * comparison a grower makes while standing in front of them.
 */
const hintOf = (
  t: Translate,
  definition: MeasurementDefinition,
  last: Map<string, { value: number; at: string }>,
  plantId: string | null,
  plants: Plant[],
  draft: string,
  now: ReturnType<typeof useNow>,
): string => {
  const mine = last.get(slotOf(definition.key, definition.perPlant ? plantId : null));
  const typed = typedFigure(draft);
  const moved = mine && typed !== null ? typed - mine.value : null;
  const band = bandOf(t, definition);

  const other = definition.perPlant
    ? plants
        .filter(plant => plant.id !== plantId)
        .map(plant => ({ plant, reading: last.get(slotOf(definition.key, plant.id)) }))
        .find(one => one.reading !== undefined)
    : undefined;

  return [
    mine ? t('grow.measurements.measure.last', { value: withUnit(mine.value, definition.unit) }) : t('grow.measurements.measure.never'),
    // In words: "vor 1 Tag" says a day where "vor 1 T" asks to be worked out.
    mine ? spokenAgo(mine.at, now) : '',
    moved === null || moved === 0 ? '' : `${moved > 0 ? '+' : ''}${looseFigure(moved)}`,
    t('grow.measurements.target', { band: band ?? t('grow.measurements.noTarget') }),
    other?.reading ? t('grow.measurements.measure.otherPlant', { plant: other.plant.label, value: looseFigure(other.reading.value) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
};
