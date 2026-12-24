import { useId, type ReactNode, type Ref } from 'react';
import type { HelpTopic } from './explain';
import { Help } from './Help';
import ui from './ui.module.css';
import styles from './Switch.module.css';

/** The app's one switch: the same control on a socket, a setting, a channel and a cell of a grid. */
export function Switch({
  label,
  on,
  disabled,
  describedBy,
  ref,
  onChange,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  /** The id of what the switch does in the position it is in, said after its name and state. */
  describedBy?: string;
  ref?: Ref<HTMLButtonElement>;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={ui.switch}
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <span className={ui.knob} aria-hidden />
    </button>
  );
}

/**
 * A switch with what it means beside it: the label, the help that says why,
 * and a line on what the switch does in the position it is in.
 */
export function SwitchRow({
  label,
  note,
  help,
  on,
  disabled,
  onChange,
}: {
  label: string;
  note?: ReactNode;
  help?: HelpTopic;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  const noteId = useId();

  return (
    <div className={styles.row}>
      <span className={styles.text}>
        <span className={styles.label}>
          {label}
          {help ? <Help topic={help} /> : null}
        </span>
        {note ? (
          <span className={ui.note} id={noteId}>
            {note}
          </span>
        ) : null}
      </span>
      <Switch label={label} on={on} disabled={disabled} describedBy={note ? noteId : undefined} onChange={onChange} />
    </div>
  );
}
