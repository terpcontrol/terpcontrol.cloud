import { Leaf, Play } from 'lucide-react';
import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChapterFilm, GrowChapter } from '@fg2/shared-types/v1';
import { THUMBNAIL_WIDTH } from '@/api/session';
import { FilmViewer } from '@/ui/FilmViewer';
import { Photo } from '@/ui/Photo';
import ui from '@/ui/ui.module.css';
import { chapterDays, chapterName, filmsOf, filmsOfGrow, type ChosenChapter, type Film } from './chapters';
import styles from './PhaseStrip.module.css';

interface PhaseStripProps {
  chapters: readonly GrowChapter[];
  chosen: ChosenChapter;
  /** False for a reader whose window holds only a part of the grow: the first card is then everything they were sent. */
  wholeGrow?: boolean;
  /** The grow's own picture and films, which its first card stands under. */
  coverMediaId: string | null;
  films: readonly ChapterFilm[];
  picture: (mediaId: string, width?: number) => string | null;
}

/**
 * The phases of a grow in the order it lived them, each a picture, its days
 * and its film. Choosing one narrows the diary and the pictures under it to its
 * days, so the first weeks of a long grow are one tap away instead of a dozen
 * presses of "earlier weeks"; the first card is the way back to all of it.
 *
 * A grow in its only phase with nothing filmed has nothing to choose between,
 * and draws no strip.
 */
export function PhaseStrip({ chapters, chosen, wholeGrow = true, coverMediaId, films, picture }: PhaseStripProps) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState<Film[] | null>(null);
  const whole = filmsOfGrow(t, chapters, films);
  const thumbnail = (mediaId: string | null) => (mediaId === null ? null : picture(mediaId, THUMBNAIL_WIDTH.still));
  const row = useRef<HTMLUListElement>(null);
  const chosenId = chosen.chapter?.phaseId ?? null;

  // A page opened on a phase shows which one it is, also where that card lies past the edge; the page itself stays put.
  useEffect(() => {
    const card = row.current?.querySelector<HTMLElement>('[data-chosen="true"]');
    if (!row.current || !card) return;
    const [left, right] = [card.offsetLeft, card.offsetLeft + card.offsetWidth];
    if (left < row.current.scrollLeft || right > row.current.scrollLeft + row.current.clientWidth)
      row.current.scrollLeft = left - card.offsetWidth / 2;
  }, [chosenId]);

  // A card reached with the keyboard is seen whole and clear of the veil: a browser leaves one alone that shows in part.
  const showFocused = ({ target }: FocusEvent<HTMLElement>) => {
    if (target.matches(':focus-visible')) target.closest('li')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  // The veil over the cards at the edge, while there are more beyond it.
  const [goesOn, setGoesOn] = useState(false);
  useEffect(() => {
    const strip = row.current;
    if (!strip) return;
    const look = () => setGoesOn(strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4);
    look();
    strip.addEventListener('scroll', look, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener('scroll', look);
      observer?.disconnect();
    };
  }, [chapters]);

  // Where no camera watched and nobody took a photo the cards are words, rather than a row of empty frames.
  const pictured = coverMediaId !== null || chapters.some(chapter => chapter.coverMediaId !== null);

  if (chapters.length < 2 && whole.length === 0) return null;

  return (
    <>
      <ul
        ref={row}
        className={`${ui.scrollRow} ${styles.strip}`}
        data-goes-on={goesOn}
        aria-label={t('grow.phases.label')}
        data-print="omit"
        onFocus={showFocused}
      >
        <PhaseCard
          name={t(wholeGrow ? 'grow.phases.whole' : 'grow.phases.everything')}
          days={null}
          pictured={pictured}
          cover={thumbnail(coverMediaId ?? chapters.findLast(chapter => chapter.coverMediaId !== null)?.coverMediaId ?? null)}
          chosen={chosenId === null}
          onChoose={() => chosen.choose(null)}
          onPlay={whole.length > 0 ? () => setPlaying(whole) : null}
        />
        {chapters.map(chapter => {
          const name = chapterName(t, chapter);
          return (
            <PhaseCard
              key={chapter.phaseId}
              name={name}
              days={chapterDays(t, chapter)}
              pictured={pictured}
              cover={thumbnail(chapter.coverMediaId)}
              chosen={chosenId === chapter.phaseId}
              onChoose={() => chosen.choose(chapter.phaseId)}
              onPlay={chapter.films.length > 0 ? () => setPlaying(filmsOf(t, name, chapter.films)) : null}
            />
          );
        })}
      </ul>
      {playing ? <FilmViewer films={playing.map(film => ({ ...film, src: picture(film.mediaId) }))} onClose={() => setPlaying(null)} /> : null}
    </>
  );
}

function PhaseCard({
  name,
  days,
  pictured,
  cover,
  chosen,
  onChoose,
  onPlay,
}: {
  name: string;
  days: string | null;
  pictured: boolean;
  cover: string | null;
  chosen: boolean;
  onChoose: () => void;
  onPlay: (() => void) | null;
}) {
  return (
    <li className={styles.card} data-chosen={chosen}>
      <button type="button" className={styles.choose} aria-pressed={chosen} onClick={onChoose}>
        {pictured ? <Photo src={cover} alt="" className={styles.cover} fallback={<Leaf size={22} strokeWidth={1.5} aria-hidden />} /> : null}
        <span className={styles.words}>
          <span className={styles.name}>{name}</span> {days ? <span className={styles.days}>{days}</span> : null}
        </span>
      </button>
      {onPlay ? <PlayButton of={name} onPlay={onPlay} className={styles.play} /> : null}
    </li>
  );
}

/** "▶ Film", which a screen reader hears with what it is a film of. */
export function PlayButton({ of, onPlay, className }: { of: string; onPlay: () => void; className?: string }) {
  const { t } = useTranslation();

  return (
    <button type="button" className={className} onClick={onPlay} aria-label={t('grow.phases.playOf', { name: of })}>
      <Play size={13} strokeWidth={2} fill="currentColor" aria-hidden />
      {t('grow.phases.film')}
    </button>
  );
}
