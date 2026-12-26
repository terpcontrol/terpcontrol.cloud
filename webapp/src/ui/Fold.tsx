import { useState, type ReactNode } from 'react';
import styles from './Fold.module.css';

/**
 * A part of a card folded under its label. What stands in it is drawn - and
 * read - only while it is open; `open` is how it stands at first.
 */
export function Fold({ title, open: atFirst = false, children }: { title: string; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(atFirst);

  return (
    <details className={styles.fold} open={open}>
      <summary
        className="label"
        onClick={event => {
          event.preventDefault();
          setOpen(!open);
        }}
      >
        {title}
      </summary>
      {open ? children : null}
    </details>
  );
}
