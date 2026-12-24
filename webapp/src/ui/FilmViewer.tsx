import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Viewer } from './Viewer';
import styles from './Viewer.module.css';

/**
 * Films one after another, over the page they were asked for on: a phase is
 * told by the films of its weeks, and played as if it were one - the next
 * begins where the last ends, and the arrows step between them. Silent, so
 * they start on the tap that opened them.
 */
export function FilmViewer({ films, onClose }: { films: { src: string | null; caption: string }[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(0);
  const [failed, setFailed] = useState<number | null>(null);
  const film = films[shown];

  return (
    <Viewer
      caption={films.length > 1 ? `${film.caption} · ${shown + 1}/${films.length}` : film.caption}
      count={films.length}
      shown={shown}
      onShow={setShown}
      previous={t('grow.phases.previousFilm')}
      next={t('grow.phases.nextFilm')}
      onClose={onClose}
    >
      <span className={styles.frame}>
        {film.src === null || failed === shown ? (
          <p className={styles.failed} role="alert">
            {t('grow.phases.filmFailed')}
          </p>
        ) : (
          <video
            src={film.src}
            controls
            // Said, so that the dialog's round of the Tab key counts it.
            tabIndex={0}
            autoPlay
            muted
            playsInline
            onEnded={() => (shown < films.length - 1 ? setShown(shown + 1) : undefined)}
            onError={() => setFailed(shown)}
          />
        )}
      </span>
    </Viewer>
  );
}
