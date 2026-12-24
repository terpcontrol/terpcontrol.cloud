import { useRead, useReadPages } from './read';
import type {
  GrowDiaryWeek,
  GrowPicturesPage,
  GrowReport,
  PublicGrowPage,
  PublicUserPage,
  PublicWeekPage,
  SharedResolution,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { v1 } from './config';
import { EARLIER_WEEKS, rangeKey, weeksAsked, type DayRange } from './grows';
import { itemsOf } from './pages';

/**
 * What can be read with no account at all: a diary at its own address, the
 * person who keeps it, and whatever a link somebody was handed leads to.
 *
 * They go through the same fetch wrapper as every other read, which attaches a
 * bearer token only when a session happens to have one - a stranger's request
 * carries nothing, and the owner's carries their session without changing a
 * word of the answer, because what may be seen is decided from the address.
 *
 * Nothing here refetches on a beat. A public page is read from top to bottom
 * once; the weeks of the diary behind it cost the server a time-series read each, and
 * a reader who wants it again reloads it.
 */

/**
 * How a page addresses a picture. Every picture on a public page goes through
 * one of these two, so a component that draws a thumbnail never knows which of
 * the two addresses it is on.
 */
export type Picture = (mediaId: string, width?: number) => string;

export const usePublicGrow = (slug: string) =>
  useRead({
    queryKey: ['public', 'grow', slug],
    queryFn: ({ signal }) => api.get<PublicGrowPage>(`/public/grows/${encodeURIComponent(slug)}`, undefined, signal),
  });

export const usePublicUser = (handle: string) =>
  useRead({
    queryKey: ['public', 'user', handle],
    queryFn: ({ signal }) => api.get<PublicUserPage>(`/public/users/${encodeURIComponent(handle)}`, undefined, signal),
  });

/** What a diary draws under its own weeks: the earlier ones, the way to ask for more, and whether more are on their way. */
export interface EarlierWeeks {
  weeks: GrowDiaryWeek[];
  /** Null once there is nothing earlier to ask for, which is what takes the control off the page. */
  more: (() => void) | null;
  pending: boolean;
}

/**
 * The weeks of a diary from before the ones its page carried, a page at a time.
 *
 * A long grow's page opens on its newest weeks and says with a cursor that
 * there are earlier ones; this is what the control under them follows. Nothing
 * is asked for until somebody asks - the query is disabled and `fetchNextPage`
 * is the whole of it - so a reader who stops at the newest week costs the
 * server one page of week reads, which is what the cursor is there for.
 *
 * Where the next page begins is worked out here rather than read from
 * `hasNextPage`: before anything has been fetched there are no pages to derive
 * it from, and the cursor the diary itself carried is what says whether there
 * is anything earlier at all.
 */
export const useEarlierWeeks = (address: PublicAddress, from: string | null): EarlierWeeks => {
  const query = useReadPages({
    queryKey: [...address.key, 'weeks', from],
    queryFn: ({ pageParam, signal }) => api.get<PublicWeekPage>(`${address.path}/weeks`, { cursor: pageParam, limit: EARLIER_WEEKS }, signal),
    initialPageParam: from,
    getNextPageParam: last => last.nextCursor,
    enabled: false,
  });

  const pages = query.data?.pages ?? [];
  const next = pages.length === 0 ? from : pages[pages.length - 1].nextCursor;

  return {
    weeks: itemsOf(query.data),
    more: next === null ? null : () => void query.fetchNextPage(),
    pending: query.isFetching,
  };
};

/** The weeks of one phase of the diary, which the page itself does not carry: read when a reader enters it. */
export const usePublicChapterWeeks = (address: PublicAddress, days: DayRange) =>
  useReadPages({
    queryKey: [...address.key, 'weeks', ...rangeKey(days)],
    queryFn: ({ pageParam, signal }) => api.get<PublicWeekPage>(`${address.path}/weeks`, weeksAsked(pageParam, days), signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

/** The pictures of the diary, as `useGrowPictures` reads the grower's own. */
export const usePublicPictures = (address: PublicAddress, days: DayRange) =>
  useReadPages({
    queryKey: [...address.key, 'pictures', ...rangeKey(days)],
    queryFn: ({ pageParam, signal }) => api.get<GrowPicturesPage>(`${address.path}/pictures`, weeksAsked(pageParam, days), signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

export const usePublicReport = (address: PublicAddress) =>
  useRead({
    queryKey: [...address.key, 'report'],
    queryFn: ({ signal }) => api.get<GrowReport>(`${address.path}/report`, undefined, signal),
  });

/**
 * A link, resolved. A token that was revoked, has expired or never existed is
 * the same 404 in all three cases, on purpose, so the screen behind this can
 * say only that the address leads nowhere.
 */
export const useSharedLink = (token: string) =>
  useRead({
    queryKey: ['shared', token],
    queryFn: ({ signal }) => api.get<SharedResolution>(`/shared/${encodeURIComponent(token)}`, undefined, signal),
  });

const withWidth = (url: string, width: number | undefined, separator: string): string => (width ? `${url}${separator}width=${width}` : url);

/**
 * A picture of a public grow. There is no token of any kind: which pictures are
 * part of that diary is the route's own decision, and the grow's address is the
 * whole of the request.
 */
export const publicPicture =
  (slug: string): Picture =>
  (mediaId, width) =>
    withWidth(v1(`/public/grows/${encodeURIComponent(slug)}/media/${encodeURIComponent(mediaId)}`), width, '?');

/**
 * A picture read through a link. The token rides in the query string for the
 * same reason the media token always has: an `<img>` cannot carry a header, and
 * the token is the reader's only proof.
 */
export const sharedPicture =
  (token: string): Picture =>
  (mediaId, width) =>
    withWidth(`${v1(`/media/${encodeURIComponent(mediaId)}/content`)}?share=${encodeURIComponent(token)}`, width, '&');

/**
 * Where a diary is read from outside: at its own address or through a link.
 * The tabs of both are the same reads under two paths, so a page is handed
 * this and never knows which of the two it is.
 */
export interface PublicAddress {
  key: readonly unknown[];
  path: string;
  picture: Picture;
}

export const publicAddress = (slug: string): PublicAddress => ({
  key: ['public', 'grow', slug],
  path: `/public/grows/${encodeURIComponent(slug)}`,
  picture: publicPicture(slug),
});

export const sharedAddress = (token: string): PublicAddress => ({
  key: ['shared', token],
  path: `/shared/${encodeURIComponent(token)}`,
  picture: sharedPicture(token),
});

/** The widths the public page asks its pictures for: twice what they are drawn at, for a phone's screen. */
export const PUBLIC_WIDTH = { avatar: 96, dayTile: 200, card: 480, cover: 1200 } as const;
