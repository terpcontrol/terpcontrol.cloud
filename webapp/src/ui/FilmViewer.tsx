import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useModalFocus } from './modal-focus';
import styles from './PictureViewer.module.css';

/**
 * Films one after another, over the page they were asked for on: a phase is
 * told by the films of its weeks, and played as if it were one - the next
 * begins where the last ends, and the arrows step between them. Silent, so
 * they start on the tap that opened them.
 */
export function FilmViewer({ films, onClose }: { films: { src: string | null; caption: string }[]; onClose: () => void }) {
  const { t } = useTranslation();
  const panel = useModalFocus<HTMLDivElement>(onClose);
  const [shown, setShown] = useState(0);
  const [failed, setFailed] = useState<number | null>(null);
  const film = films[shown];
  const last = shown >= films.length - 1;
  const caption = films.length > 1 ? `${film.caption} · ${shown + 1}/${films.length}` : film.caption;

  return (
    <div className={styles.scrim} onPointerDown={event => event.target === event.currentTarget && onClose()}>
      <div className={styles.viewer} ref={panel} role="dialog" aria-modal="true" aria-label={caption} tabIndex={-1}>
        <header className={styles.header}>
          <span className={styles.counter}>{caption}</span>
          <button type="button" className={styles.close} onClick={onClose} aria-label={t('log.close')}>
            <X size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </header>
        <span className={styles.frame}>
          {film.src === null || failed === shown ? (
            <p className={styles.failed} role="alert">
              {t('grow.phases.filmFailed')}
            </p>
          ) : (
            <video
              src={film.src}
              controls
              autoPlay
              muted
              playsInline
              onEnded={() => (last ? undefined : setShown(shown + 1))}
              onError={() => setFailed(shown)}
            />
          )}
        </span>
        {films.length > 1 ? (
          <footer className={styles.steps}>
            <button
              type="button"
              className={styles.step}
              disabled={shown === 0}
              onClick={() => setShown(shown - 1)}
              aria-label={t('grow.phases.previousFilm')}
            >
              <ChevronLeft size={20} strokeWidth={1.75} aria-hidden />
            </button>
            <button type="button" className={styles.step} disabled={last} onClick={() => setShown(shown + 1)} aria-label={t('grow.phases.nextFilm')}>
              <ChevronRight size={20} strokeWidth={1.75} aria-hidden />
            </button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
