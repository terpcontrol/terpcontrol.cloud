import { act, fireEvent, screen, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ChapterFilm, GrowChapter } from '@fg2/shared-types/v1';
import { useChosenChapter } from '@/screens/grow/phases/chapters';
import { PhaseStrip } from '@/screens/grow/phases/PhaseStrip';
import { drawAt } from './harness';
import { translate } from './translations';

/** The phases of a grow as the way into its diary and its pictures, for whoever reads it. */

const film = (mediaId: string, dayFrom: number, dayTo: number) => ({ mediaId, dayFrom, dayTo, lengthSeconds: 20 });
const chapter = (over: Partial<GrowChapter>): GrowChapter => ({
  phaseId: 'veg',
  stage: 'vegetative',
  preset: null,
  dayFrom: 1,
  dayTo: 20,
  split: null,
  coverMediaId: null,
  films: [],
  ...over,
});
const VEG = chapter({ films: [film('film-1', 1, 7), film('film-2', 8, 14)] });
const FLOWER = chapter({ phaseId: 'flower', stage: 'flowering', dayFrom: 21, dayTo: null, films: [film('film-2', 8, 14), film('film-3', 22, 28)] });
const SPLIT = chapter({ phaseId: 'split', stage: 'drying', dayFrom: 30, dayTo: null, split: { plantCount: 2 }, films: [film('film-split', 30, 36)] });

function Strip({ chapters, films = [], wholeGrow }: { chapters: GrowChapter[]; films?: ChapterFilm[]; wholeGrow?: boolean }) {
  const chosen = useChosenChapter(chapters);
  return (
    <>
      <PhaseStrip chapters={chapters} chosen={chosen} wholeGrow={wholeGrow} coverMediaId={null} films={films} picture={id => `/media/${id}`} />
      <output>{useLocation().search}</output>
    </>
  );
}

const playing = () => {
  const dialog = screen.getByRole('dialog');
  return [dialog.getAttribute('aria-label'), dialog.querySelector('video')!.getAttribute('src')];
};

beforeAll(async () => {
  await translate();
});

describe('the phases of a grow', () => {
  it('stand in the order it lived them after the whole of it, a split with how many plants it is of', () => {
    drawAt(<Strip chapters={[VEG, FLOWER, SPLIT]} />);

    const cards = within(screen.getByRole('list', { name: 'Phases of the grow' })).getAllByRole('listitem');
    expect(cards.map(card => card.querySelector('button')!.textContent.trim())).toEqual([
      'Whole grow',
      'Veg Day 1 to 20',
      'Flower Day 21 to today',
      'Drying · 2 plants Day 30 to today',
    ]);
  });

  it('say of a split that it is some of the plants where the owner hides how many', () => {
    drawAt(<Strip chapters={[VEG, { ...VEG, phaseId: 'part', split: { plantCount: null } }]} />);
    expect(screen.getAllByRole('button', { name: /^Veg/ }).map(card => card.textContent.trim())).toEqual([
      'Veg Day 1 to 20',
      'Veg · some plants Day 1 to 20',
    ]);
  });

  it('say of a film that does not load that it cannot be played, and lead on to the next', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Veg' }));
    fireEvent.error(screen.getByRole('dialog').querySelector('video')!);
    expect(screen.getByRole('alert').textContent).toBe('This film cannot be played');

    fireEvent.click(screen.getByRole('button', { name: 'Next film' }));
    expect(playing()[1]).toBe('/media/film-2');
  });

  it('are chosen in the address, which keeps what else it says but the day it named', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />, { at: '/grow/pictures?show=photos&day=30' });

    fireEvent.click(screen.getByRole('button', { name: /^Veg/ }));
    expect(screen.getByRole('status')).toHaveTextContent('?show=photos&chapter=veg');
    expect(screen.getByRole('button', { name: /^Veg/ })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Whole grow' }));
    expect(screen.getByRole('status')).toHaveTextContent('?show=photos');
    expect(screen.getByRole('button', { name: 'Whole grow' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('are the whole grow where the address names one it has not', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />, { at: '/grow?chapter=gone' });
    expect(screen.getByRole('button', { name: 'Whole grow' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('play their films one after another, and stop at the last', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Veg' }));

    expect(playing()).toEqual(['Veg · Day 1 to 7 · 1/2', '/media/film-1']);
    expect(screen.getByRole('button', { name: 'Previous film' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.ended(screen.getByRole('dialog').querySelector('video')!);
    expect(playing()).toEqual(['Veg · Day 8 to 14 · 2/2', '/media/film-2']);
    fireEvent.ended(screen.getByRole('dialog').querySelector('video')!);
    expect(playing()).toEqual(['Veg · Day 8 to 14 · 2/2', '/media/film-2']);
    expect(screen.getByRole('button', { name: 'Next film' })).toHaveAttribute('aria-disabled', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('are stepped through from the keyboard, whose focus stays in the dialog at either end', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Veg' }));

    const next = screen.getByRole('button', { name: 'Next film' });
    next.focus();
    fireEvent.click(next);
    expect(playing()[1]).toBe('/media/film-2');
    expect(next).toHaveFocus();
    fireEvent.click(next);
    expect(playing()[1]).toBe('/media/film-2');

    // A film that has the focus is wound by the same keys.
    fireEvent.keyDown(screen.getByRole('dialog').querySelector('video')!, { key: 'ArrowLeft' });
    expect(playing()[1]).toBe('/media/film-2');
    fireEvent.keyDown(next, { key: 'ArrowLeft' });
    expect(playing()[1]).toBe('/media/film-1');
  });

  it('close their film on a tap beside it, once the finger is lifted, and not on one that began on the film', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Veg' }));
    const dialog = screen.getByRole('dialog');
    const backdrop = dialog.parentElement!;

    fireEvent.pointerDown(dialog);
    fireEvent.click(backdrop);
    expect(dialog).toBeInTheDocument();

    // Closed on the press, the rest of the tap would open the film under it.
    fireEvent.pointerDown(backdrop);
    expect(dialog).toBeInTheDocument();
    fireEvent.click(backdrop);
    expect(dialog).not.toBeInTheDocument();
  });

  it('close their film on the browser´s Back and stay on the page', async () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} />, { at: '/grow?chapter=veg' });
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Veg' }));

    await act(async () => {
      window.history.back();
      await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Veg/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('are no whole grow to a reader who was sent a part of it', () => {
    drawAt(<Strip chapters={[VEG, FLOWER]} wholeGrow={false} />);
    expect(screen.getByRole('button', { name: 'Everything' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Whole grow' })).not.toBeInTheDocument();
  });

  it('play the whole grow as the films made of it, else as its phases´ films, each once and a split´s not', () => {
    const { unmount } = drawAt(<Strip chapters={[VEG, FLOWER, SPLIT]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Whole grow' }));
    expect(playing()).toEqual(['Veg · Day 1 to 7 · 1/3', '/media/film-1']);
    unmount();

    drawAt(<Strip chapters={[VEG, FLOWER]} films={[film('film-all', 1, 40)]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play film: Whole grow' }));
    expect(playing()).toEqual(['Whole grow · Day 1 to 40', '/media/film-all']);
  });

  it('are words alone where the grow has no picture at all, and frames once one phase has one', () => {
    const { container, unmount } = drawAt(<Strip chapters={[VEG, FLOWER]} />);
    expect(container.querySelectorAll('[data-empty]')).toHaveLength(0);
    unmount();

    const drawn = drawAt(<Strip chapters={[{ ...VEG, coverMediaId: 'still-1' }, FLOWER]} />);
    expect(drawn.container.querySelectorAll('[data-empty]')).toHaveLength(3);
    expect(drawn.container.querySelectorAll('img')).toHaveLength(2);
  });

  it('are no row of their own where there is one phase and nothing to play', () => {
    drawAt(<Strip chapters={[chapter({})]} />);
    expect(screen.queryByRole('list', { name: 'Phases of the grow' })).not.toBeInTheDocument();
  });
});
