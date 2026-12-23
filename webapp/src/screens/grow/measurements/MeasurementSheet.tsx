import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GrowListItem, MeasurementDefinition } from '@fg2/shared-types/v1';
import { invertsTarget, refusedMeasurement, takesName } from '@fg2/shared-types/v1-schemas/measurement-rules.js';
import { useUpdateGrow } from '@/api/grows';
import { Asking } from '@/ui/Asking';
import { Sheet } from '@/ui/Sheet';
import { looseFigure, typedFigure } from '@/ui/figures';
import { Refused } from '@/ui/PageState';
import { Block, Choice, Choices } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
import { useAnswered } from '../told';
import { keyFor, nameTaken, toldOf } from './definitions';
import styles from './Measurements.module.css';

interface MeasurementSheetProps {
  grow: GrowListItem;
  /** The definition being changed, or null for one being made. */
  definition: MeasurementDefinition | null;
  /**
   * How many readings stand under it, which is what settles its scope and keeps
   * it from being deleted - or null while that is not known yet, which is
   * treated as settled: offering to delete something and finding out afterwards
   * that it could not be is worse than waiting a moment for the answer.
   */
  readings: number | null;
  onClose: () => void;
}

interface Draft {
  name: string;
  unit: string;
  perPlant: boolean;
  from: string;
  to: string;
}

/**
 * Making a measurement, and changing one.
 *
 * It is one sheet for both because they are the same four questions, and
 * because what separates them is not a question at all: the key. A key is what
 * every reading already written points at, so it is made once from the name and
 * never touched again - renaming "Height" to "Stem height" leaves every reading
 * where it was.
 *
 * Two of the four are settled by what has already been measured. The scope is
 * held once a reading exists, because flipping it would make readings already
 * written say something they never said, and the delete is not offered at all,
 * because readings left without a name are worse than a list with one row too
 * many. Both say so where the control would have been, rather than letting the
 * server refuse a tap that looked possible.
 */
export function MeasurementSheet({ grow, definition, readings, onClose }: MeasurementSheetProps) {
  const { t } = useTranslation();
  const update = useUpdateGrow(grow.id);
  const write = useAnswered(update, `measurements-${grow.id}`);
  const [draft, setDraft] = useState<Draft>(() => draftOf(definition));
  const [askingDelete, setAskingDelete] = useState(false);

  const change = (over: Partial<Draft>) => setDraft(current => ({ ...current, ...over }));
  const settled = readings === null || readings > 0;
  const complete = draft.name.trim().length > 0;
  const written: MeasurementDefinition = {
    key: definition?.key ?? keyFor(draft.name),
    name: draft.name.trim(),
    unit: draft.unit.trim(),
    // The scope of a measurement that has been written under is the one it
    // already had, whatever the held control shows.
    perPlant: settled && definition ? definition.perPlant : draft.perPlant,
    targetMin: endOf(draft.from, definition?.targetMin ?? null),
    targetMax: endOf(draft.to, definition?.targetMax ?? null),
    chart: definition?.chart ?? true,
  };
  // As the server judges: what is stored already is no reason to hold back a change beside it.
  // A new one is told by its name alone: its key is made from it, and would pass for the other's own.
  const taken = complete && (definition ? takesName(written, grow.measurements, definition) : nameTaken(grow.measurements, written.name));
  const inverted = invertsTarget(written, definition ?? undefined);
  const unread = (['from', 'to'] as const).find(field => draft[field].trim() !== '' && typedFigure(draft[field]) === null) ?? null;
  const badTarget = unread
    ? t('log.readingNoNumber', { name: t(`grow.measurements.sheet.${unread}`) })
    : inverted
      ? t('grow.measurements.sheet.targetInverted')
      : null;
  const [takenId, targetId] = [useId(), useId()];
  const describes = (field: 'from' | 'to') =>
    badTarget !== null && (unread === null || unread === field) ? { 'aria-invalid': true, 'aria-describedby': targetId } : {};
  // The list as it stood is one write away - unless that would bring back what the server refuses now.
  const backFrom = (measurements: MeasurementDefinition[], undone: string) =>
    refusedMeasurement(grow.measurements, measurements) ? null : { to: { measurements: grow.measurements }, undone };

  const save = () => {
    const measurements = definition ? grow.measurements.map(one => (one.key === definition.key ? written : one)) : [...grow.measurements, written];

    const name = definition?.name ?? written.name;
    const [label, undone] = definition
      ? [t('grow.measurements.told.saved', { name: written.name }), t('grow.measurements.told.back', { name })]
      : [toldOf(t, name, true), toldOf(t, name, false)];
    write({ measurements }, label, backFrom(measurements, undone), onClose);
  };

  const remove = () => {
    const [measurements, name] = [grow.measurements.filter(one => one.key !== definition?.key), definition?.name ?? ''];
    write({ measurements }, toldOf(t, name, false), backFrom(measurements, toldOf(t, name, true)), onClose);
  };

  return (
    <Sheet
      title={definition ? t('grow.measurements.sheet.editTitle', { name: definition.name }) : t('grow.measurements.sheet.newTitle')}
      onClose={onClose}
    >
      <div className={ui.stack4}>
        <Block label={t('grow.measurements.sheet.name')}>
          <input
            className={ui.input}
            value={draft.name}
            placeholder={t('grow.measurements.sheet.namePlaceholder')}
            aria-label={t('grow.measurements.sheet.name')}
            aria-invalid={taken || undefined}
            aria-describedby={taken ? takenId : undefined}
            autoComplete="off"
            onChange={event => change({ name: event.target.value })}
          />
          {taken ? (
            <p id={takenId} className={ui.problem} role="alert">
              {t('grow.measurements.sheet.nameTaken', { name: draft.name.trim() })}
            </p>
          ) : null}
          <input
            className={ui.input}
            value={draft.unit}
            placeholder={t('grow.measurements.sheet.unitPlaceholder')}
            aria-label={t('grow.measurements.sheet.unit')}
            autoComplete="off"
            onChange={event => change({ unit: event.target.value })}
          />
        </Block>

        <Block label={t('grow.measurements.sheet.scope')} aside={settled ? t('grow.measurements.sheet.scopeSettled') : undefined}>
          <Choices label={t('grow.measurements.sheet.scope')}>
            <Choice chosen={!draft.perPlant} disabled={settled} onChoose={() => change({ perPlant: false })}>
              {t('grow.measurements.perGrow')}
            </Choice>
            <Choice chosen={draft.perPlant} disabled={settled} onChoose={() => change({ perPlant: true })}>
              {t('grow.measurements.perPlant')}
            </Choice>
          </Choices>
        </Block>

        <Block label={t('grow.measurements.sheet.targetLabel')}>
          <div className={styles.band}>
            <label className={`${ui.card} ${styles.bandField}`}>
              <span className={styles.bandLabel}>{t('grow.measurements.sheet.from')}</span>
              <input
                className={`figure ${styles.bandInput}`}
                inputMode="decimal"
                value={draft.from}
                {...describes('from')}
                onChange={event => change({ from: event.target.value })}
              />
            </label>
            <label className={`${ui.card} ${styles.bandField}`}>
              <span className={styles.bandLabel}>{t('grow.measurements.sheet.to')}</span>
              <input
                className={`figure ${styles.bandInput}`}
                inputMode="decimal"
                value={draft.to}
                {...describes('to')}
                onChange={event => change({ to: event.target.value })}
              />
            </label>
          </div>
          {badTarget ? (
            <p id={targetId} className={ui.problem} role="alert">
              {badTarget}
            </p>
          ) : null}
          <p className={ui.note}>{t('grow.measurements.sheet.targetNote')}</p>
        </Block>

        <Refused error={update.error} />

        <button
          type="button"
          className={`${ui.button} ${ui.primary} ${styles.submit}`}
          disabled={update.isPending || !complete || taken || badTarget !== null}
          aria-describedby={[taken && takenId, badTarget && targetId].filter(Boolean).join(' ') || undefined}
          onClick={save}
        >
          {update.isPending ? t('grow.measurements.sheet.saving') : t('grow.measurements.sheet.save')}
        </button>

        {definition ? (
          <div className={styles.asking}>
            {readings === null ? null : readings > 0 ? (
              <p className={ui.note}>
                {/* Offering to take it off the chart is no offer at all where it is
                    already off it, so the sentence says the other half instead. */}
                {t(definition.chart ? 'grow.measurements.sheet.keptForReadings' : 'grow.measurements.sheet.keptForReadingsOffChart', {
                  count: readings,
                })}
              </p>
            ) : askingDelete ? (
              <Asking
                note={t('grow.measurements.sheet.deleteAsk')}
                yes={t('grow.measurements.sheet.deleteYes')}
                danger
                busy={update.isPending}
                onYes={remove}
                onCancel={() => setAskingDelete(false)}
              />
            ) : (
              <button type="button" className={`${ui.button} ${ui.dangerInk}`} disabled={update.isPending} onClick={() => setAskingDelete(true)}>
                {t('grow.measurements.sheet.delete')}
              </button>
            )}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

const draftOf = (definition: MeasurementDefinition | null): Draft => ({
  name: definition?.name ?? '',
  unit: definition?.unit ?? '',
  perPlant: definition?.perPlant ?? false,
  from: end(definition?.targetMin ?? null),
  to: end(definition?.targetMax ?? null),
});

/**
 * An end as this reader writes it, so a German field opens on "5,8" - the
 * figure the list above it shows - rather than on "5.8". `typedFigure` reads either.
 */
const end = (value: number | null): string => (value === null ? '' : looseFigure(value));

/** An end as it was typed - and as it was stored where nothing was, since the field shows it rounded. */
const endOf = (typed: string, stored: number | null): number | null => (typed === end(stored) ? stored : typedFigure(typed));
