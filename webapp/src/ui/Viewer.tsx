import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useHeldPage } from './held-page';
import { useModalFocus } from './modal-focus';
import { useSecondTapDropped } from './second-tap';
import { useBackCloses } from './sheet-back';
import styles from './Viewer.module.css';

interface ViewerProps {
  /** What is on screen: said over it, and what the dialog is called. */
  caption: string;
  count: number;
  shown: number;
  onShow: (index: number) => void;
  /** What the two arrows are called. */
  previous: string;
  next: string;
  onClose: () => void;
  /** What is on screen, in a frame of `styles.frame`, and what stands under it. */
  children: ReactNode;
}

/**
 * Pictures or films one at a time, over the page they were opened on. Like a
 * sheet it holds that page still, and Escape, the backdrop, the cross and the
 * browser's Back put it away: on a phone Back is how anything opened is closed.
 *
 * The arrow keys step as well as the buttons, except on a film that has the
 * focus, which they wind. A button at either end stays where it is and does
 * nothing: disabled, it would drop the focus out of the dialog.
 */
export function Viewer({ caption, count, shown, onShow, previous, next, onClose, children }: ViewerProps) {
  const { t } = useTranslation();
  const panel = useModalFocus<HTMLDivElement>(onClose);
  useBackCloses(onClose, true);
  useHeldPage();
  useSecondTapDropped();
  // As a sheet does (`Sheet.tsx`): closed on the press, the viewer was gone before the finger was lifted, and the tap
  // opened whatever stood under it.
  const pressedBackdrop = useRef(false);
  const [first, last] = [shown === 0, shown >= count - 1];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.target instanceof HTMLVideoElement) return;
      event.preventDefault();
      if (event.key === 'ArrowLeft' ? !first : !last) onShow(event.key === 'ArrowLeft' ? shown - 1 : shown + 1);
    };
    document.addEventListener('keydown', onKey);

    return () => document.removeEventListener('keydown', onKey);
  }, [first, last, shown, onShow]);

  return (
    <div
      className={styles.scrim}
      onPointerDown={event => (pressedBackdrop.current = event.target === event.currentTarget)}
      onClick={event => pressedBackdrop.current && event.target === event.currentTarget && onClose()}
    >
      <div className={styles.viewer} ref={panel} role="dialog" aria-modal="true" aria-label={caption} tabIndex={-1}>
        <header className={styles.header}>
          <span className={styles.counter}>{caption}</span>
          <button type="button" className={styles.close} onClick={onClose} aria-label={t('log.close')}>
            <X size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </header>
        {children}
        {count > 1 ? (
          <footer className={styles.steps}>
            <button type="button" className={styles.step} aria-disabled={first} onClick={() => first || onShow(shown - 1)} aria-label={previous}>
              <ChevronLeft size={20} strokeWidth={1.75} aria-hidden />
            </button>
            <button type="button" className={styles.step} aria-disabled={last} onClick={() => last || onShow(shown + 1)} aria-label={next}>
              <ChevronRight size={20} strokeWidth={1.75} aria-hidden />
            </button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
