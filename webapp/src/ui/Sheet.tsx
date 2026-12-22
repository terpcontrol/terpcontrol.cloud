import { ChevronLeft, X } from 'lucide-react';
import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Unsaved } from '@/ui/Asking';
import { useHeldPage } from '@/ui/held-page';
import { useModalFocus } from '@/ui/modal-focus';
import { useHoldsRelease } from '@/ui/release-hold';
import { useBackCloses } from '@/ui/sheet-back';
import { typedIn } from '@/ui/typed';
import styles from './Sheet.module.css';

/**
 * The modal every screen asks its questions in: a sheet over the screen you
 * were on, so that a question asked or an entry logged never costs you the page
 * you were reading.
 *
 * On a phone it comes up from the bottom edge, within a thumb's reach, and its
 * handle pulls it away again; from the desktop breakpoint it is the same panel
 * in the middle of the window. Escape, the backdrop and the browser's Back
 * close it (`sheet-back.ts`), and the focus goes back where it came from. The page behind it does not scroll meanwhile
 * (`held-page.ts`).
 *
 * While it is open the focus stays inside it: it is a modal, so Tab off either
 * end comes round to the other, and nothing behind the scrim can be reached by
 * keyboard while it cannot be reached by pointer. The focus is placed once, on
 * opening, and never again - a screen that re-renders on a clock would
 * otherwise take the cursor out of the field being typed in every few seconds.
 *
 * Something typed is not thrown away by a slip: put away by the cross, the backdrop, the handle, Escape, Back or the way
 * back to its tiles, a sheet that was typed in asks first, in its foot (Chris, 2026-12-22). It reads that off its own
 * fields (`typed.ts`), so a sheet does nothing for it; `onClose` called by the sheet's own buttons - saved, "Abbrechen" -
 * asks nothing.
 *
 * The panel never grows past the window, so what does not fit scrolls. Only
 * the questions scroll, though: the title stays where it was read and a sheet
 * that hands its actions over keeps them on the bottom edge, because a sheet
 * long enough to scroll is exactly the one whose Save would otherwise sit
 * below the fold with nothing on screen to say it was there.
 */
/** How far down the handle has to be pulled before letting go puts the sheet away. */
const PULL_AWAY = 80;

export function Sheet({
  title,
  note,
  aside,
  corner,
  children,
  actions,
  onBack,
  noEntry = false,
  dirty,
  onClose,
}: {
  title: string;
  /** A line under the title that says what the sheet's answer is for. */
  note?: string;
  /** The line the board puts opposite the title, such as the grid a feed is dosed from. */
  aside?: ReactNode;
  /** A control in the top corner, beside the close: the moment a diary line is dated to. */
  corner?: ReactNode;
  children: ReactNode;
  /** What the sheet is for, kept on the bottom edge while the questions above it scroll. */
  actions?: ReactNode;
  /** The way back to what this sheet was chosen from, where it was: the tiles a diary line's detail was picked on. */
  onBack?: (() => void) | null;
  /**
   * True where Back is not the sheet's to take: it is an address of its own, which Back leaves, or it is the
   * question a navigation held back asks, which stands on the step the router is taking back.
   */
  noEntry?: boolean;
  /**
   * Whether the sheet holds something unsaved, said only where its fields do not: pictures picked, a keypad, a draft
   * compared as a whole. Left out, the fields say it.
   */
  dirty?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const scrim = useRef<HTMLDivElement>(null);
  /** What was asked for while something unsaved stood here, done once it may be thrown away. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => ((dirty ?? (scrim.current !== null && typedIn(scrim.current))) ? setLeaving(() => go) : go());
  const close = () => leave(onClose);
  const panel = useModalFocus<HTMLDivElement>(close);
  useBackCloses(close, !noEntry);
  useHeldPage();
  useHoldsRelease();
  // A tap on the backdrop closes on its release, once the browser has taken the
  // focus off the sheet: closed on the press, the focus handed back to what
  // opened the sheet was lost to the page again. A press that began inside the
  // sheet - a text selection let go outside it - closes nothing.
  const pressedBackdrop = useRef(false);
  const pulledFrom = useRef<number | null>(null);

  // The handle's parent is the sheet, which follows the pull and springs back where it is let go too early.
  const follow = (handle: HTMLElement, by: number) => handle.parentElement?.style.setProperty('transform', by > 0 ? `translateY(${by}px)` : '');
  const pull = (event: PointerEvent<HTMLElement>) => {
    if (pulledFrom.current !== null) follow(event.currentTarget, event.clientY - pulledFrom.current);
  };
  const release = (event: PointerEvent<HTMLElement>) => {
    if (pulledFrom.current === null) return;
    const pulled = event.clientY - pulledFrom.current;
    pulledFrom.current = null;
    follow(event.currentTarget, 0);
    if (pulled > PULL_AWAY) close();
  };

  return (
    <div
      className={styles.scrim}
      ref={scrim}
      data-scrim
      onPointerDown={event => (pressedBackdrop.current = event.target === event.currentTarget)}
      onClick={event => pressedBackdrop.current && event.target === event.currentTarget && close()}
    >
      <div className={styles.sheet} ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <span
          className={styles.handle}
          aria-hidden
          onPointerDown={event => {
            pulledFrom.current = event.clientY;
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={pull}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <span className={styles.grabber} />
        </span>
        <header className={styles.header}>
          {onBack ? (
            <button type="button" className={styles.back} onClick={() => leave(onBack)} aria-label={t('log.back')}>
              <ChevronLeft size={20} strokeWidth={1.75} aria-hidden />
            </button>
          ) : null}
          <h2 className={styles.title}>
            {title}
            {note ? <span className={styles.note}>{note}</span> : null}
          </h2>
          {aside ? <span className={styles.aside}>{aside}</span> : null}
          {corner}
          <button type="button" className={styles.close} onClick={close} aria-label={t('log.close')}>
            <X size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </header>
        <div className={styles.body}>{children}</div>
        {/* Where a toast stands while the window has no room for it beside the sheet (`log/Toasts.tsx`). */}
        <div className={styles.toasts} data-toasts />
        {leaving ? (
          <footer className={styles.actions}>
            <Unsaved onDiscard={() => (setLeaving(null), leaving())} onStay={() => setLeaving(null)} />
          </footer>
        ) : actions ? (
          <footer className={styles.actions}>{actions}</footer>
        ) : null}
      </div>
    </div>
  );
}
