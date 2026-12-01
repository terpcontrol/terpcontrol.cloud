import { useLayoutEffect } from 'react';

/**
 * Holds the page still behind every open sheet, and lets it go as the last one
 * closes: `data-held` on `<html>`, which global.css answers with
 * `overflow: hidden`.
 *
 * The sheets are counted rather than looked for. A rule that found the
 * backdrop itself (`html:has([data-scrim])`) left the page unable to scroll in
 * Safari after a sheet was closed, as though the rule still held (#210): an
 * attribute on `<html>` that is set and taken away again is a change no
 * browser misses. The layout effect holds the page before the sheet is first
 * painted, as the rule did.
 */
const HELD = 'data-held';

let open = 0;

export function useHeldPage() {
  useLayoutEffect(() => {
    open += 1;
    document.documentElement.setAttribute(HELD, '');
    return () => {
      open -= 1;
      if (open === 0) document.documentElement.removeAttribute(HELD);
    };
  }, []);
}
