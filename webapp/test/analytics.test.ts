import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '@fg2/shared-types/v1';
import { countedReferrer, countedUrl, routeOf, startAnalytics, visitorKind } from '@/app/analytics';
import { router } from '@/app/routes';

/**
 * What the install's Umami is told: the route an address matched, never the ids and tokens in it, and of the query
 * only where a link from the website was put.
 */

const routes = router.routes;
const ORIGIN = 'https://app.example';

describe('routeOf', () => {
  it.each([
    ['/', '/'],
    ['/devices/abc123/charts', '/devices/:deviceId/charts'],
    ['/devices/abc123', '/devices/:deviceId'],
    ['/devices/abc123/sockets/2', '/devices/:deviceId/sockets/:socket'],
    ['/grows/g1/plants/p1', '/grows/:growId/plants/:plantId'],
    ['/grows/new', '/grows/new'],
    ['/control/devices', '/control/devices'],
    ['/recover/secret-token', '/recover/:token'],
    ['/activate/secret-code', '/activate/:code'],
    ['/shared/secret-token', '/shared/:token'],
    ['/join/secret-code', '/join/:code'],
    ['/@somebody', '/:handle'],
    ['/demo', '/demo'],
    ['/admin/devices/abc123', '/admin/devices/:deviceId'],
  ])('%s is counted as %s', (path, route) => {
    expect(routeOf(routes, path)).toBe(route);
  });
});

describe('countedUrl', () => {
  it('keeps the campaign parameters and drops the rest of the query and the hash', () => {
    expect(countedUrl(routes, `${ORIGIN}/demo?utm_source=website&utm_content=nav&share=secret#x`, ORIGIN)).toBe(
      '/demo?utm_source=website&utm_content=nav',
    );
  });

  it('writes an id deep in an address as its name', () => {
    expect(countedUrl(routes, `${ORIGIN}/cameras/cam-1/pictures?at=1`, ORIGIN)).toBe('/cameras/:cameraId/pictures');
  });
});

describe('countedReferrer', () => {
  it('cuts another site to its origin', () => {
    expect(countedReferrer(routes, 'https://www.example.org/some/page?q=1', ORIGIN)).toBe('https://www.example.org');
  });

  it("writes one of the app's own addresses as its route", () => {
    expect(countedReferrer(routes, '/shared/secret-token', ORIGIN)).toBe('/shared/:token');
    expect(countedReferrer(routes, `${ORIGIN}/devices/d1`, ORIGIN)).toBe('/devices/:deviceId');
  });

  it('leaves no referrer as none', () => {
    expect(countedReferrer(routes, '', ORIGIN)).toBe('');
    expect(countedReferrer(routes, undefined, ORIGIN)).toBeUndefined();
  });
});

describe('visitorKind', () => {
  const user = (over: Partial<SessionUser>): SessionUser => ({ id: 'u', handle: 'h', isAdmin: false, isDemo: false, ...over });

  it('names the kind and never the account', () => {
    expect(visitorKind(null)).toBe('guest');
    expect(visitorKind(user({ isDemo: true }))).toBe('demo');
    expect(visitorKind(user({ isAdmin: true }))).toBe('admin');
    expect(visitorKind(user({}))).toBe('user');
  });
});

describe('startAnalytics', () => {
  afterEach(() => {
    document.head.querySelectorAll('script[data-website-id]').forEach(script => script.remove());
    delete window.umamiConfig;
    delete window.umami;
  });

  const start = (scriptUrl: string, websiteId: string) =>
    startAnalytics({ scriptUrl, websiteId, routes, user: () => null, subscribe: () => () => undefined });

  it('loads nothing without both settings', () => {
    start('', 'site');
    start('https://stats.example/script.js', '');
    expect(document.querySelector('script[data-website-id]')).toBeNull();
    expect(window.umamiConfig).toBeUndefined();
  });

  it('loads the tracker once, honouring do-not-track, and rewrites what it sends', () => {
    start('https://stats.example/script.js', 'site');
    start('https://stats.example/script.js', 'site');
    const scripts = document.querySelectorAll<HTMLScriptElement>('script[data-website-id]');
    expect(scripts).toHaveLength(1);
    expect(scripts[0].dataset.websiteId).toBe('site');
    expect(scripts[0].dataset.doNotTrack).toBe('true');

    const sent = window.umamiConfig?.beforeSend?.('event', {
      website: 'site',
      url: `${window.location.origin}/recover/secret?utm_source=website`,
      referrer: 'https://www.example.org/a/b',
      title: 'Terp Control · My grow',
    });
    expect(sent).toEqual({
      website: 'site',
      url: '/recover/:token?utm_source=website',
      referrer: 'https://www.example.org',
      title: 'Terp Control',
    });
  });

  it('tells Umami the kind of visitor once it is loaded, and again when it changes', () => {
    let user: SessionUser | null = null;
    let listener = () => undefined as void;
    startAnalytics({
      scriptUrl: 'https://stats.example/script.js',
      websiteId: 'site',
      routes,
      user: () => user,
      subscribe: next => {
        listener = next;
        return () => undefined;
      },
    });
    const identify = vi.fn();
    window.umami = { identify };
    document.querySelector('script[data-website-id]')?.dispatchEvent(new Event('load'));
    user = { id: 'u', handle: 'demo', isAdmin: false, isDemo: true };
    listener();
    listener();
    expect(identify.mock.calls).toEqual([[{ visitor: 'guest' }], [{ visitor: 'demo' }]]);
  });
});
