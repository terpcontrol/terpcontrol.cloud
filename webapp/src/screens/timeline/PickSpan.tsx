import { stageSpansOf } from '@fg2/shared-types/v1-schemas/grow-days.js';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useGrow } from '@/api/grows';
import { stageLabel } from '@/ui/presets';
import { Rows } from '@/ui/Rows';
import { Sheet } from '@/ui/Sheet';
import ui from '@/ui/ui.module.css';
import { zonedAt } from '@/ui/zone';
import { chosen, offeredFor, phaseChosen, picked, type Chip, type PickProblem, type Span, type View } from './view';
import styles from './Timeline.module.css';

/** How a date-and-time field speaks an instant. */
const FIELD = "yyyy-MM-dd'T'HH:mm";

/**
 * "Zeitraum wählen": the widths up to now the header has no chip for and every phase of the grow, a tap each, and any
 * stretch from a start to an end, each a day and a time on the reader's clock. The fields open on the window on
 * screen; an end still to come makes a window that follows now.
 */
export function PickSpan({
  shown,
  lit,
  fixed,
  growId,
  zone,
  now,
  go,
  onClose,
}: {
  shown: Span | null;
  /** The named stretch the window on screen is. */
  lit: Chip | null;
  /** The two ends the view names, which a phase that is over is. */
  fixed: Span | null;
  /** The grow whose stretches can be shown, where there is one. */
  growId: string | null;
  zone: string | null;
  now: number;
  go: (over: Partial<View>) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [from, setFrom] = useState(() => zonedAt(shown?.from ?? now - 24 * 3600_000, zone).toFormat(FIELD));
  const [to, setTo] = useState(() => zonedAt(Math.min(shown?.to ?? now, now), zone).toFormat(FIELD));
  const [opened] = useState(() => [from, to].join());
  const [problem, setProblem] = useState<PickProblem | null>(null);
  const latest = zonedAt(now, zone).toFormat(FIELD);
  const grow = useGrow(growId).data;
  const phases = grow ? stageSpansOf(grow, new Date(grow.endedAt ?? now), grow.summary.zone) : [];
  const names = phases.map(span => stageLabel(t, span.stage, span.phase.preset));

  const apply = () => {
    // Fields left as they opened leave the window as it was, seconds and all.
    if ([from, to].join() === opened) return onClose();
    const made = picked(from, to, zone, now);
    if ('problem' in made) return setProblem(made.problem);
    go(made.over);
    onClose();
  };

  return (
    <Sheet
      title={t('timeline.pick.title')}
      onClose={onClose}
      actions={
        <button type="button" className={`${ui.button} ${ui.primary}`} onClick={apply}>
          {t('timeline.pick.apply')}
        </button>
      }
    >
      <div className={ui.stack3} data-no-draft>
        <fieldset className={styles.upToNow}>
          <legend>{t('timeline.pick.upToNow')}</legend>
          {offeredFor(growId !== null).map(width => (
            <button
              key={width}
              type="button"
              className={styles.range}
              aria-pressed={width === lit}
              onClick={() => (go(chosen(width, growId)), onClose())}
            >
              {t(`timeline.range.${width}`)}
            </button>
          ))}
        </fieldset>
        {growId !== null && phases.length > 0 ? (
          <fieldset className={styles.upToNow}>
            <legend>{t('timeline.pick.phase')}</legend>
            {phases.map((span, index) => {
              const twice = names.indexOf(names[index]) !== names.lastIndexOf(names[index]);
              const name = twice ? `${names[index]} · ${t('timeline.dayRange', { from: span.dayFrom, to: span.dayTo })}` : names[index];
              const pressed =
                span.endsAt === null
                  ? lit === 'phase'
                  : fixed !== null && Math.abs(fixed.from - span.startsAt.getTime()) < 1000 && Math.abs(fixed.to - span.endsAt.getTime()) < 1000;
              return (
                <button
                  key={span.phase.id}
                  type="button"
                  className={styles.range}
                  aria-pressed={pressed}
                  onClick={() => (go(phaseChosen(span, growId)), onClose())}
                >
                  {span.endsAt === null ? t('timeline.pick.phaseNow', { stage: name }) : name}
                </button>
              );
            })}
          </fieldset>
        ) : null}
        <Rows>
          <label className={styles.pickRow}>
            <span>{t('timeline.pick.from')}</span>
            <input type="datetime-local" value={from} max={latest} onChange={event => (setFrom(event.target.value), setProblem(null))} />
          </label>
          <label className={styles.pickRow}>
            <span>{t('timeline.pick.to')}</span>
            <input type="datetime-local" value={to} onChange={event => (setTo(event.target.value), setProblem(null))} />
          </label>
        </Rows>
        {problem ? (
          <p className={ui.problem} role="alert">
            {t(`timeline.pick.${problem}`)}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
