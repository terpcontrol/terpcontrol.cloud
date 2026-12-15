/**
 * Which navigations the service worker leaves to the network instead of
 * answering with the app's shell.
 *
 * The worker answers every navigation on the app's origin with `index.html`,
 * so a page the API serves itself - the API docs, an export download - never
 * reaches the browser once the app has been opened there: the app renders
 * instead, and a fresh browser sees the page (2026-12-15, the API docs under
 * the hosted cloud's `/api`). Where the API lives on the app's own origin
 * under a path of its own, everything below that path is the API's. `/v1/`
 * stays the API's on any origin: it is no route of the app's.
 */
export const apiNavigations = (apiUrl: string | undefined, appOrigin: string): RegExp[] => {
  const denylist = [/\/v1\//];
  let api: URL;
  try {
    api = new URL(apiUrl ?? '');
  } catch {
    return denylist;
  }
  const path = api.pathname.replace(/\/+$/, '');
  if (api.origin === appOrigin && path) {
    denylist.push(new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|$)`, 'i'));
  }
  return denylist;
};
