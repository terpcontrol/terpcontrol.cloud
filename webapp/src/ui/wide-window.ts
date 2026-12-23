import { useEffect, useState } from 'react';

/**
 * Whether the window has room for the fleet screens.
 *
 * It is the breakpoint the desktop rail appears at: below it Ich still leads
 * here, and what an administrator gets is the sentence saying so rather than
 * a table folded into a column it cannot be read in.
 *
 * A browser without `matchMedia` - a test's - is answered yes, so a screen
 * under test is the screen and not its refusal.
 */
export const ADMIN_MIN_WIDTH = 900;

/** Whether the window is at least `minWidth` wide - the rail's breakpoint unless a screen asks about its own. */
export const useWideWindow = (minWidth = ADMIN_MIN_WIDTH): boolean => {
  const [wide, setWide] = useState(() => typeof window.matchMedia !== 'function' || window.matchMedia(`(min-width: ${minWidth}px)`).matches);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(`(min-width: ${minWidth}px)`);
    const onChange = () => setWide(query.matches);
    query.addEventListener('change', onChange);
    onChange();
    return () => query.removeEventListener('change', onChange);
  }, [minWidth]);

  return wide;
};
