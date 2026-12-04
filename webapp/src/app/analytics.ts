import { matchRoutes, type RouteObject } from 'react-router';
import type { SessionUser } from '@fg2/shared-types/v1';

/**
 * Page views and visitors counted by an install's own Umami, when its build names one (`UMAMI_SCRIPT_URL` and
 * `UMAMI_WEBSITE_ID`); without both nothing is loaded and nothing leaves the browser.
 *
 * Umami's tracker follows the app's navigation by itself. What it would send as it stands is the address, and the
 * app's addresses carry what no statistics may hold: the tokens of a recovery or an activation mail, of a share
 * link and an invitation, and the ids of devices, grows and places. So every address is written as the route it
 * matched before it goes - `/devices/:deviceId/charts`, `/shared/:token` - which also counts one screen as one page
 * rather than as one page per device. Of the query only the campaign parameters stay, by which a link from the
 * website says where it was put; any other referrer is cut to its origin.
 *
 * Who is counted is said as a kind and nothing more - demo, user or admin - so the demo's visitors and the real
 * accounts can be told apart; the account itself is never named.
 */

const CAMPAIGN = /^utm_(source|medium|campaign|term|content)$/;

/** Route parameters whose value is a fixed word of the app - a tab, a sub-page - rather than an id or a secret. */
const WORDS = new Set(['page', 'tab']);

/** The route `pathname` matched, its ids and secrets replaced by their names; `null` for an address nothing matches. */
export const routeOf = (routes: RouteObject[], pathname: string): string | null => {
  const matches = matchRoutes(routes, pathname);
  if (!matches) return null;
  const segments: string[] = [];
  for (const { route, params } of matches) {
    if (!route.path) continue;
    for (const segment of route.path.split('/')) {
      if (!segment) continue;
      if (segment === '*') {
        segments.push('*');
        continue;
      }
      if (!segment.startsWith(':')) {
        segments.push(segment);
        continue;
      }
      const optional = segment.endsWith('?');
      const name = segment.slice(1, optional ? -1 : undefined);
      const value = params[name];
      if (value === undefined) continue;
      segments.push(WORDS.has(name) ? value : `:${name}`);
    }
  }
  return `/${segments.join('/')}`;
};

/** An address of this app as Umami may have it: the route, and of the query only the campaign parameters. */
export const countedUrl = (routes: RouteObject[], href: string, origin: string): string => {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return '/';
  }
  const route = routeOf(routes, url.pathname) ?? '/*';
  const campaign = new URLSearchParams();
  url.searchParams.forEach((value, key) => {
    if (CAMPAIGN.test(key)) campaign.append(key, value);
  });
  const query = campaign.toString();
  return query ? `${route}?${query}` : route;
};

/** A referrer as Umami may have it: one of the app's own addresses as its route, any other page as its origin. */
export const countedReferrer = (routes: RouteObject[], referrer: string | undefined, origin: string): string | undefined => {
  if (!referrer) return referrer;
  if (referrer.startsWith('/')) return countedUrl(routes, referrer, origin);
  try {
    const url = new URL(referrer);
    return url.origin === origin ? countedUrl(routes, referrer, origin) : url.origin;
  } catch {
    return undefined;
  }
};

/** What Umami sends: page views and events, the visitor's kind, a script error. Only the fields rewritten here are named. */
interface UmamiPayload {
  url?: string;
  referrer?: string;
  title?: string;
  [key: string]: unknown;
}

interface Umami {
  identify: (data: Record<string, string>) => void;
}

declare global {
  interface Window {
    umami?: Umami;
    umamiConfig?: { beforeSend?: (type: string, payload: UmamiPayload) => UmamiPayload };
  }
}

/** The kind of visitor a session is counted as. */
export const visitorKind = (user: SessionUser | null): string => (user === null ? 'guest' : user.isDemo ? 'demo' : user.isAdmin ? 'admin' : 'user');

export interface AnalyticsOptions {
  scriptUrl: string;
  websiteId: string;
  routes: RouteObject[];
  /** The session's user now, and how to hear of the next one. */
  user: () => SessionUser | null;
  subscribe: (listener: () => void) => () => void;
}

/** Loads the tracker, once; does nothing where the build names no Umami. */
export const startAnalytics = ({ scriptUrl, websiteId, routes, user, subscribe }: AnalyticsOptions): void => {
  if (!scriptUrl.trim() || !websiteId.trim() || document.querySelector('script[data-website-id]')) return;
  const origin = window.location.origin;

  window.umamiConfig = {
    beforeSend: (_type, payload) => ({
      ...payload,
      ...(payload.url === undefined ? {} : { url: countedUrl(routes, payload.url, origin) }),
      ...(payload.referrer === undefined ? {} : { referrer: countedReferrer(routes, payload.referrer, origin) }),
      // Pages put the name of a grow or a profile into the window's title; the route says which page it was.
      ...(payload.title === undefined ? {} : { title: 'Terp Control' }),
    }),
  };

  let told: string | null = null;
  const tell = () => {
    const kind = visitorKind(user());
    if (kind === told || !window.umami) return;
    told = kind;
    window.umami.identify({ visitor: kind });
  };

  const script = document.createElement('script');
  script.src = scriptUrl.trim();
  script.defer = true;
  script.dataset.websiteId = websiteId.trim();
  // A browser that asks not to be tracked is not.
  script.dataset.doNotTrack = 'true';
  script.addEventListener('load', tell);
  document.head.appendChild(script);
  subscribe(tell);
};
