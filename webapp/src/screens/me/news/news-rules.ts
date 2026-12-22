import type { ChangeNote, NewsItem } from '@fg2/shared-types/v1';
import { notesInOrder } from '@/ui/builds';
import { zoned } from '@/ui/zone';

/**
 * Where What's new begins for somebody who never opened it: the changes since the first of December 2026,
 * written down after the fact, are news to every account that was there for them.
 */
export const NEWS_SINCE = '2026-12-01T00:00:00.000+01:00';

/**
 * How many changes are unread on What's new - notes, not releases: what went live after the reader last
 * opened it, or - never opened - since `NEWS_SINCE`, or after the account was made where that was later, so a new
 * account is not greeted with every release before it. A note published again with new words is one change.
 */
export const unreadOf = (items: readonly Pick<NewsItem, 'at' | 'notes'>[], seenAt: string | null | undefined, accountSince: string): number => {
  const since = seenAt ? Date.parse(seenAt) : Math.max(Date.parse(accountSince), Date.parse(NEWS_SINCE));
  return new Set(items.filter(item => Date.parse(item.at) > since).flatMap(item => item.notes.map(note => note.id))).size;
};

/** The changes of one day, as the page lists them. */
export interface NewsDay {
  /** The day's first moment in the reader's zone, as an ISO date. */
  day: string;
  notes: ChangeNote[];
}

/**
 * The releases as the page tells them: by the day they went live in the reader's zone, newest first - several
 * releases of a day are one list -, each change once with its newest words, important ones first.
 */
export const daysOf = (items: readonly NewsItem[], zone: string | null): NewsDay[] => {
  const days = new Map<string, ChangeNote[]>();
  const told = new Set<string>();
  for (const item of [...items].sort((a, b) => b.at.localeCompare(a.at))) {
    const day = zoned(item.at, zone).toISODate()!;
    const fresh = item.notes.filter(note => !told.has(note.id));
    for (const note of fresh) told.add(note.id);
    if (fresh.length > 0) days.set(day, [...(days.get(day) ?? []), ...fresh]);
  }
  return [...days.entries()].map(([day, notes]) => ({ day, notes: notesInOrder(notes) }));
};

/** How many changes the page shows before it asks: a day is never cut in two, and the newest day is always whole. */
export const SHOWN_FIRST = 8;

/** The days shown before "earlier" is asked for: as many as hold `SHOWN_FIRST` changes, at least one. */
export const firstDays = (days: readonly NewsDay[]): number => {
  let notes = 0;
  let count = 0;
  for (const day of days) {
    if (count > 0 && notes + day.notes.length > SHOWN_FIRST) break;
    notes += day.notes.length;
    count += 1;
  }
  return count;
};
