import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * A page opened anew starts at its top: nothing else puts it there, and one
 * opened from a row far down the page before it stood as far down itself. A
 * page come back to is put where it was left by whoever keeps that
 * (`useKeptScroll`, `ui/kept.ts`), so only a step forward is answered here.
 */
export const useStartsAtTop = () => {
  const { key } = useLocation();
  const opened = useNavigationType() === 'PUSH';

  useLayoutEffect(() => {
    if (opened && window.scrollY > 0) window.scrollTo(0, 0);
  }, [key, opened]);
};
