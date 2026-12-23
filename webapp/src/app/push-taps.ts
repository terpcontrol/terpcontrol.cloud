import { leaveSheet } from '@/ui/leave-sheet';
import { tappedPath } from '@/screens/notifications/push-route';

/**
 * A tapped push opens its page in the app that is already open. The worker asks (`handOver`), the page answers that it
 * goes there itself and lets its router do it: nothing is loaded anew, and an open sheet asks before what was typed goes.
 */
export const followPushTaps = (navigate: (path: string) => unknown): void => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', event => {
    const path = tappedPath(event.data);
    if (path === null) return;
    event.ports[0]?.postMessage(true);
    leaveSheet(() => void navigate(path));
  });
};
