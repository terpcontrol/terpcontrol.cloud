import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { serverNow } from '@/api/clock';
import { dayOf, momentOn } from './days';
import type { HelpTopic } from './explain';
import { Help } from './Help';
import { Refused } from './PageState';
import ui from './ui.module.css';
import { useZone } from './zone';
import styles from './SheetParts.module.css';

/**
 * The parts sheets are built from: a row of things to pick one of, the day it
 * happened, a label over a block, the handle typed to confirm, and the foot of
 * a sheet that sends a command.
 *
 * They are here rather than on a screen because a phase, a move, a harvest and
 * a climate preset all ask the same two questions - which one, and when - and
 * a second row of chips that behaved differently would be a second answer to
 * what "chosen" looks like.
 */

/** A row of chips, one of which is the answer. Wraps, because a row of plants is as long as the grow is. */
export function Choices({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={`${ui.wrap} ${styles.choices}`} role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function Choice({ chosen, onChoose, disabled, children }: { chosen: boolean; onChoose: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className={ui.chip} data-chosen={chosen} aria-pressed={chosen} disabled={disabled} onClick={onChoose}>
      {children}
    </button>
  );
}

/**
 * When it happened. Dated rather than timed, and never later than today: these
 * sheets record what has already been done, and a phase entered for next
 * Tuesday would run the day counter into the future. Which day is today is the
 * server's answer, because it is the server that will refuse an instant in its
 * own future.
 *
 * Which day that is, is the account's answer: a grow day is a day where the
 * tent stands, so a reader whose browser has already turned over picks from
 * their own tomorrow and dates a phase a day before the one they meant. The
 * zone is read here rather than handed down, because six sheets draw this one
 * field and two answers to "which day is it" is exactly what that would buy.
 *
 * `until` is an earlier last day, for a record that stops before today: a grow
 * that has ended takes nothing dated after the day it ended, so the field does
 * not offer those days either. `since` is the first one, for something that
 * cannot have happened before - a move out of a place the plants had not come
 * to yet. It is a moment rather than a day, and the server holds the record to
 * the moment: that very day picked at an earlier hour is taken as that moment.
 */
export function WhenField({
  label,
  at,
  onChange,
  since,
  until,
}: {
  label: string;
  at: Date;
  onChange: (at: Date) => void;
  since?: Date | null;
  until?: Date | null;
}) {
  const zone = useZone();
  const today = serverNow().toJSDate();
  const last = until && until < today ? until : today;
  const pick = (day: string) => {
    const picked = momentOn(day, at, zone);
    onChange(since && picked < since && day === dayOf(since, zone) ? since : picked);
  };

  return (
    <label className={`${ui.card} ${styles.when}`}>
      <span className={styles.whenLabel}>{label}</span>
      <input
        className={styles.whenInput}
        type="date"
        min={since ? dayOf(since, zone) : undefined}
        max={dayOf(last, zone)}
        value={dayOf(at, zone)}
        onChange={event => event.target.value && pick(event.target.value)}
      />
    </label>
  );
}

/**
 * A labelled block inside a sheet, so that a long sheet reads as the few
 * questions it is.
 *
 * The aside is a count or a sentence of advice beside the label, in the
 * text's own digits: one width belongs to figures in a column.
 *
 * A block whose children are the rows of one list - the day's targets, the
 * night's - says `grouped`, and they are drawn as the app's one group: a card
 * with a rule between the rows, rather than rows loose on the page.
 *
 * A block whose question needs more than its label names the `help` that
 * explains it, and the (i) stands beside the label.
 */
export function Block({
  label,
  aside,
  grouped,
  help,
  children,
}: {
  label: string;
  aside?: ReactNode;
  grouped?: boolean;
  help?: HelpTopic;
  children: ReactNode;
}) {
  return (
    <section className={ui.stack2}>
      <header className={ui.headRow}>
        <span className="label">
          {label}
          {help ? <Help topic={help} /> : null}
        </span>
        {aside ? <span className={styles.blockAside}>{aside}</span> : null}
      </header>
      {grouped ? <div className={ui.group}>{children}</div> : children}
    </section>
  );
}

/**
 * The handle typed out by hand before something that cannot be taken back, in
 * a field that is told not to capitalise or correct it; `matchesHandle` says
 * whether it is the one asked for. The label names the handle and prints it
 * as it is written.
 */
export function HandleField({
  className,
  label,
  value,
  onChange,
}: {
  className?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className={className}>
      <span className={`label ${styles.asWritten}`}>{label}</span>
      <input
        className={ui.input}
        data-no-draft
        value={value}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

/**
 * What a sheet says once its question is answered - "Wartung läuft bis 14:20",
 * "Gesendet" - in place of the question. It takes the focus as it is drawn: the
 * button that was pressed is gone, and a live region drawn with its text is
 * mostly not read, so this is the one way the answer is heard every time.
 */
export function Answered({ children, className }: { children: ReactNode; className?: string }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => line.current?.focus({ preventScroll: true }), []);

  return (
    <p className={className} ref={line} tabIndex={-1}>
      {children}
    </p>
  );
}

/**
 * The foot of a sheet that sends something and reads the answer: Done once it
 * is answered; until then the refusal, if there was one, the sheet's own
 * button and Cancel. `onDone` is for a sheet that lets go of more on the way
 * out after the answer than on a cancel.
 */
export function SheetAnswer({
  done,
  error,
  onClose,
  onDone = onClose,
  children,
}: {
  done: boolean;
  error: unknown;
  onClose: () => void;
  onDone?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  if (done)
    return (
      <button type="button" className={`${ui.button} ${ui.primary}`} onClick={onDone}>
        {t('maintenance.done')}
      </button>
    );

  return (
    <>
      <Refused error={error} />
      {children}
      <button type="button" className={ui.button} onClick={onClose}>
        {t('maintenance.cancel')}
      </button>
    </>
  );
}
