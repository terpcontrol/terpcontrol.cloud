import { useEffect } from 'react';
import { typedIn } from './typed';

/**
 * What a new release waits for before it reloads the page (`app/update.ts`): an open sheet, a line the diary has not
 * got yet, a page that is one form (`useHoldsRelease`) - and any field anywhere that something was typed into, which
 * no screen has to say.
 */
let holding = 0;

export const useHoldsRelease = (holds = true): void => {
  useEffect(() => {
    if (!holds) return;
    holding += 1;
    return () => {
      holding -= 1;
    };
  }, [holds]);
};

export const releaseHeld = (): boolean => holding > 0 || typedIn(document);

/** Whether a new release has waited long enough for a form to say so (`ReleaseWaits.tsx`). */
let waits = false;
const heard = new Set<() => void>();

export const releaseWaits = (): boolean => waits;

export const onReleaseWaits = (hear: () => void): (() => void) => {
  heard.add(hear);
  return () => void heard.delete(hear);
};

export const sayReleaseWaits = (now = true): void => {
  waits = now;
  heard.forEach(hear => hear());
};
