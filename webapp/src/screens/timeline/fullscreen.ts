import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { keepStanding, useBackCloses } from '@/ui/sheet-back';

/** `lock` is Chrome's on Android and missing from the DOM's types: iOS has none, and a desktop refuses it. */
type Turning = ScreenOrientation & { lock?: (to: 'landscape') => Promise<void> };
const turning = (): Turning | undefined => (window.screen as Screen | undefined)?.orientation as Turning | undefined;

/**
 * Verlauf over the whole screen: the app's bars and the browser's out of sight, and turned on its side where the
 * browser lets a page do that. The view is not an address - it needs a tap to enter the browser's full screen - so a
 * reload or a link opens the page; it stands on a history entry like a sheet, and Back closes it.
 *
 * What the full screen zoomed to stays when it closes: every zoom is a replace of the address, which drops the entry's
 * mark, so the mark is put back, and Back - which returns to the address from before - is answered with the last one.
 */
export function useFullscreen(): { full: boolean; open: () => void; close: () => void } {
  const [full, setFull] = useState(false);
  const navigate = useNavigate();
  const left = useRef<{ search: string; scroll: number } | null>(null);

  // Twice is as once: Back on Android leaves the browser's full screen and may step back as well.
  const close = useCallback(() => {
    setFull(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    try {
      turning()?.unlock();
    } catch {
      // A browser that never locked it says so; there is nothing to undo.
    }
  }, []);

  const open = () => {
    left.current = { search: window.location.search, scroll: window.scrollY };
    setFull(true);
    // Asked in the tap itself, which the browser requires; a browser without either keeps the page's own full view.
    const root = document.documentElement;
    if (typeof root.requestFullscreen !== 'function') return;
    root
      .requestFullscreen({ navigationUI: 'hide' })
      .then(() => turning()?.lock?.('landscape'))
      .catch(() => {});
  };

  useBackCloses(close, full);

  useEffect(() => {
    if (!full) return;
    keepStanding();
    if (left.current) left.current.search = window.location.search;
  });

  // The browser's full screen ended by its own means - Escape, its own button, a swipe - ends the view with it.
  useEffect(() => {
    if (!full) return;
    const ended = () => {
      if (!document.fullscreenElement) close();
    };
    document.addEventListener('fullscreenchange', ended);
    return () => document.removeEventListener('fullscreenchange', ended);
  }, [full, close]);

  useLayoutEffect(() => {
    if (full || !left.current) return;
    const { search, scroll } = left.current;
    left.current = null;
    if (window.location.search !== search) void navigate({ search }, { replace: true });
    if (scroll > 0) window.scrollTo(0, scroll);
  }, [full, navigate]);

  return { full, open, close };
}
