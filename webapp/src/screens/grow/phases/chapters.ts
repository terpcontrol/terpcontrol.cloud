import { useSearchParams } from 'react-router';
import type { ChapterFilm, GrowChapter } from '@fg2/shared-types/v1';
import type { DayRange } from '@/api/grows';
import type { Translate } from '@/i18n/i18n';
import { stageLabel } from '@/ui/presets';

/**
 * The phases of a grow as the way into its diary and its pictures: which one
 * is chosen, what each is called and what of it can be played. Whoever reads
 * the grow - a member, a stranger, the holder of a link - is answered the
 * chapters their window reaches into, so nothing here asks who that is.
 */

/** Which phase a page shows, by its id: part of the address, so a reload, a link and the way back keep it. */
const CHAPTER = 'chapter';

/** The address of a tab opened on one phase. */
export const atChapter = (path: string, phaseId: string | null): string =>
  phaseId === null ? path : `${path}?${CHAPTER}=${encodeURIComponent(phaseId)}`;

export interface ChosenChapter {
  /** The phase the address names, where the grow has it; null is the whole grow. */
  chapter: GrowChapter | null;
  choose: (phaseId: string | null) => void;
}

export function useChosenChapter(chapters: readonly GrowChapter[]): ChosenChapter {
  const [params, setParams] = useSearchParams();
  const asked = params.get(CHAPTER);

  return {
    chapter: chapters.find(chapter => chapter.phaseId === asked) ?? null,
    choose: phaseId =>
      setParams(
        before => {
          const next = new URLSearchParams(before);
          if (phaseId === null) next.delete(CHAPTER);
          else next.set(CHAPTER, phaseId);
          // A day a link named is of the grow as a whole, and would pull the page away from the phase just chosen.
          next.delete('day');
          return next;
        },
        { replace: true },
      ),
  };
}

export const useNamesChapter = (): boolean => useSearchParams()[0].has(CHAPTER);

export const daysOfChapter = (chapter: GrowChapter | null): DayRange =>
  chapter === null ? {} : { dayFrom: chapter.dayFrom, ...(chapter.dayTo === null ? {} : { dayTo: chapter.dayTo }) };

/** "Blüte", and of a phase only some of the plants entered how many: "Blüte · 2 Pflanzen", or that it was some where the number is hidden. */
export const chapterName = (t: Translate, chapter: Pick<GrowChapter, 'stage' | 'preset' | 'split'>): string =>
  [
    stageLabel(t, chapter.stage, chapter.preset),
    chapter.split ? (chapter.split.plantCount ? t('home.card.plants', { count: chapter.split.plantCount }) : t('grow.phases.somePlants')) : null,
  ]
    .filter(Boolean)
    .join(' · ');

export const chapterDays = (t: Translate, chapter: Pick<GrowChapter, 'dayFrom' | 'dayTo'>): string =>
  chapter.dayTo === null
    ? t('grow.report.dayFromToToday', { from: chapter.dayFrom })
    : chapter.dayTo === chapter.dayFrom
      ? t('home.card.dayN', { day: chapter.dayFrom })
      : t('grow.dayRange', { from: chapter.dayFrom, to: chapter.dayTo });

/** One film to play, and what is said over it. */
export interface Film {
  mediaId: string;
  caption: string;
}

export const filmsOf = (t: Translate, name: string, films: readonly ChapterFilm[]): Film[] =>
  films.map(film => ({
    mediaId: film.mediaId,
    caption: `${name} · ${film.dayFrom === film.dayTo ? t('home.card.dayN', { day: film.dayFrom }) : t('grow.diary.days', { from: film.dayFrom, to: film.dayTo })}`,
  }));

/**
 * The whole grow as films: the one made of it, else those of its phases one
 * after another - each once, as a week two short phases share is in both.
 */
export const filmsOfGrow = (t: Translate, chapters: readonly GrowChapter[], filmMediaId: string | null): Film[] => {
  if (filmMediaId) return [{ mediaId: filmMediaId, caption: t('grow.phases.whole') }];

  return chapters
    .filter(chapter => chapter.split === null)
    .flatMap(chapter => filmsOf(t, chapterName(t, chapter), chapter.films))
    .filter((film, index, all) => all.findIndex(one => one.mediaId === film.mediaId) === index);
};
