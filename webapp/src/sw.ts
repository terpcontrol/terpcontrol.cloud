/// <reference lib="webworker" />
import { createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { StaleWhileRevalidate } from 'workbox-strategies';
import { apiNavigations } from './app/api-navigations';
import { handOver, pathOf, payloadOf } from './screens/notifications/push-route';

/**
 * The service worker: what is kept for offline, and what a push says when it
 * arrives.
 *
 * The caching half is what the plugin used to generate on its own - the shell
 * and both catalogues precached, the rest of `/assets/` (icons, pictures,
 * feeding schemes) kept once it is looked at. It is written out here because a generated worker has no ear for a push: the
 * browser hands a push to the worker and to nothing else, so a worker without
 * these two handlers is a subscription that shows nobody anything.
 *
 * A new release takes over at once: the worker does not wait for every window
 * of the app to close, and claims the open ones. Waiting is what a generated
 * worker is spared by the plugin and a hand-written one is not - without these
 * two lines an installed app or a tab left open kept the old release until
 * somebody emptied the browser's cache. The page reloads itself when it
 * notices (`src/app/update.ts`).
 */

declare const self: ServiceWorkerGlobalScope;

self.addEventListener('install', () => void self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

precacheAndRoute(self.__WB_MANIFEST);
// The API can live under the app's own origin: its own pages and a download of an export are navigations to it.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('index.html'), {
    denylist: apiNavigations(import.meta.env.VITE_API_URL as string | undefined, self.location.origin),
  }),
);
registerRoute(({ url }) => url.pathname.startsWith('/assets/'), new StaleWhileRevalidate({ cacheName: 'assets' }));

self.addEventListener('push', event => {
  const payload = payloadOf(event.data);

  event.waitUntil(
    self.registration.showNotification(payload.title ?? 'Terp Control', {
      body: payload.body,
      icon: '/assets/icons/icon-192.png',
      // One notification per thing: a repeat of the same alarm replaces the last one rather than stacking.
      tag: payload.subject?.id ?? undefined,
      data: { url: pathOf(payload) },
    }),
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = (event.notification.data as { url?: string } | undefined)?.url ?? '/';
  const url = new URL(path, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
      const open = clients.find(client => client.url.startsWith(self.location.origin));
      if (open) {
        await open.focus();
        // Loaded anew, the page would throw away what is typed into it.
        if (!(await handOver(open, path))) await open.navigate(url);
        return;
      }
      await self.clients.openWindow(url);
    }),
  );
});
