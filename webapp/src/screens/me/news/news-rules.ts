import type { ChangeNote, NewsItem } from '@fg2/shared-types/v1';

/**
 * Where What's new begins for somebody who never opened it: the changes since the first of December 2026,
 * written down after the fact, are news to every account that was there for them.
 */
export const NEWS_SINCE = '2026-12-01T00:00:00.000+01:00';

/**
 * How many changes are unread on What's new - notes, not releases: what went live after the reader last
 * opened it, or - never opened - since `NEWS_SINCE`, or after the account was made where that was later, so a new
 * account is not greeted with every release before it. A change is counted once, however many devices took the
 * build that brought it: three controllers on one build are not three times as much news.
 */
export const unreadOf = (items: readonly Pick<NewsItem, 'at' | 'notes'>[], seenAt: string | null | undefined, accountSince: string): number => {
  const since = seenAt ? Date.parse(seenAt) : Math.max(Date.parse(accountSince), Date.parse(NEWS_SINCE));
  return new Set(items.filter(item => Date.parse(item.at) > since).flatMap(item => item.notes.map(note => note.id))).size;
};

/** Important notes first, otherwise in the order they came. */
export const notesInOrder = (notes: readonly ChangeNote[]): ChangeNote[] => [
  ...notes.filter(note => note.important),
  ...notes.filter(note => !note.important),
];

/**
 * A build as a log line names it: the commit it was made from, where its
 * version starts with one ("00da26d-knob-read-by-interrupt"), else the version
 * cut to a word.
 */
export const shortBuild = (version: string): string => {
  const sha = /^[0-9a-f]{7,12}(?=-|$)/.exec(version);
  if (sha) return sha[0];
  return version.length > 14 ? `${version.slice(0, 13)}…` : version;
};
