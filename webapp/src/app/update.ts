import { useEffect, useState } from 'react';
import { releaseHeld, sayReleaseWaits } from '@/ui/release-hold';

/** How often a reload that waits for an open form looks whether it is gone: long enough for one sheet to follow another. */
const HOLD_CHECK_MS = 1_000;

/** How long it waits in silence: a form saved in a moment needs no word, a sheet left open on a tablet does. */
const HOLD_SAID_MS = 10_000;

/**
 * A new release, taken up by the open page.
 *
 * The service worker of a new release activates at once and claims every open
 * window (`src/sw.ts`). The page still runs the code it loaded, against a
 * worker that now answers with the new release's files - so it reloads once,
 * as soon as it is handed to the new worker. A page that had no worker yet - the
 * very first visit - is handed one too, and has nothing old to throw away.
 *
 * While a form is open the reload waits (`ui/release-hold.ts`) and comes once it is saved or left: the app looks for a
 * release whenever it comes back to the front, which is just when a half-written form waits. After a while the page says
 * so, with a button that reloads at once (`ui/ReleaseWaits.tsx`).
 *
 * The browser looks for a new worker on a navigation, and an app that never
 * navigates - one left open on a tablet beside the tent, an installed app sent
 * to the background - would never look. So it also looks whenever the app is
 * brought back to the front.
 */
export const followReleases = (): void => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const worker = navigator.serviceWorker;

  // Kept here rather than read when the event fires: by then the new worker is already the controller. A page
  // first claimed on its first visit still reloads for the release after.
  let controlled = worker.controller !== null;
  let reloading = false;
  worker.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    if (!releaseHeld()) return window.location.reload();
    const said = window.setTimeout(sayReleaseWaits, HOLD_SAID_MS);
    const waiting = window.setInterval(() => {
      if (releaseHeld()) return;
      window.clearTimeout(said);
      window.clearInterval(waiting);
      window.location.reload();
    }, HOLD_CHECK_MS);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Offline, the look fails; the next time the app comes to the front it looks again.
    worker
      .getRegistration()
      .then(registration => registration?.update())
      .catch(() => undefined);
  });
};

/** How long an address the app does not know waits for a newer release before it is said to be nothing. */
export const RELEASE_WAIT_MS = 5_000;

const controlled = (): boolean => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null;

/**
 * True while the page looks for a newer release before it says an address is
 * nothing. A browser runs the release it has cached until the next one is in,
 * so an address that came with a newer release - `/connect`, which the API page
 * and the Garmin widget send people to - first met "Seite nicht gefunden" and
 * worked on a reload. If the worker finds a newer release, it installs and
 * claims the page, and `followReleases` reloads it onto the new code; if there
 * is none, if it fails, or after `RELEASE_WAIT_MS`, the answer is false and the
 * page says what it would have said. Without a worker it is false at once.
 */
export function useLookingForRelease(): boolean {
  const [looking, setLooking] = useState(controlled);

  useEffect(() => {
    if (!controlled()) return;
    let over = false;
    const stop = () => {
      if (over) return;
      over = true;
      setLooking(false);
    };
    const timer = window.setTimeout(stop, RELEASE_WAIT_MS);
    navigator.serviceWorker
      .getRegistration()
      .then(async registration => {
        if (!registration) return stop();
        await registration.update();
        const incoming = registration.installing ?? registration.waiting;
        if (!incoming) return stop();
        // Installed and activated, it claims the page and the page reloads; a release that fails to install is none.
        incoming.addEventListener('statechange', () => {
          if (incoming.state === 'redundant') stop();
        });
      })
      .catch(stop);
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, []);

  return looking;
}
