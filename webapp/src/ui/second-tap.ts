import { useEffect } from 'react';

/** How long after a tap one at the same spot is still its double, and not yet an answer to what the first one did. */
const DOUBLE_TAP_MS = 400;

/** How long the second one is waited for: a busy page hands it on late, with the moment the finger came down on it. */
const WAITED_FOR_MS = 5000;

/** How far apart the two may land: a finger's width. */
const SAME_SPOT_PX = 30;

/**
 * The second tap of a double tap is meant for what the first one closed. The page under a sheet moves into its place
 * at once, so the tap that doubled "Speichern" opened whatever stood under it - an empty Eintrag. While the component
 * is drawn its last tap is kept; once it is gone, one more at that very spot is let go of. A tap anywhere else - the
 * toast's "Widerrufen" - is never held back, nor is a key, which presses no spot (`detail` 0).
 */
export const useSecondTapDropped = (): void => {
  useEffect(() => {
    let first: { x: number; y: number; at: number } | null = null;
    const keep = (event: MouseEvent) => {
      if (event.detail > 0) first = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    };
    window.addEventListener('click', keep, true);

    return () => {
      window.removeEventListener('click', keep, true);
      if (!first) return;
      const { x, y, at } = first;
      const drop = (event: MouseEvent) => {
        if (event.detail === 0 || event.timeStamp - at > DOUBLE_TAP_MS || Math.hypot(event.clientX - x, event.clientY - y) > SAME_SPOT_PX) return;
        event.preventDefault();
        event.stopPropagation();
      };
      window.addEventListener('click', drop, true);
      setTimeout(() => window.removeEventListener('click', drop, true), WAITED_FOR_MS);
    };
  }, []);
};
