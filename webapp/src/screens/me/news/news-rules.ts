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

/** The device types firmware is built for: a note for every one of them is a note for all devices. */
export const DEVICE_TYPES = ['fridge', 'controller', 'plug', 'fan', 'light'] as const;

/** One card of What's new: an app release, or what one firmware change brought to however many devices took it. */
export interface NewsCard {
  /** The first item's id; `ids` are all of them, so an update's line finds its card. */
  id: string;
  ids: string[];
  kind: NewsItem['kind'];
  at: string;
  notes: ChangeNote[];
  deviceIds: string[];
  /** The builds, where one device took them; several devices took several builds. */
  fromVersion: string | null;
  toVersion: string | null;
  /** Whom the notes are for: every device type, some, or - notes from before they said - not known. */
  for: 'all' | string[] | null;
}

/**
 * The items as cards: devices that took the same notes are one card, at the newest of them, so a change for all
 * devices is told once rather than under each device that installed it.
 */
export const cardsOf = (items: readonly NewsItem[]): NewsCard[] => {
  const cards: NewsCard[] = [];
  const byNotes = new Map<string, NewsCard>();
  for (const item of items) {
    const key =
      item.kind === 'firmware'
        ? item.notes
            .map(note => note.id)
            .sort()
            .join('\n')
        : null;
    const same = key === null ? undefined : byNotes.get(key);
    if (same) {
      same.ids.push(item.id);
      if (item.deviceId && !same.deviceIds.includes(item.deviceId)) same.deviceIds.push(item.deviceId);
      same.fromVersion = null;
      same.toVersion = null;
      continue;
    }
    const card: NewsCard = {
      id: item.id,
      ids: [item.id],
      kind: item.kind,
      at: item.at,
      notes: item.notes,
      deviceIds: item.deviceId ? [item.deviceId] : [],
      fromVersion: item.fromVersion,
      toVersion: item.toVersion,
      for: item.kind === 'firmware' ? meantFor(item.notes) : null,
    };
    cards.push(card);
    if (key !== null) byNotes.set(key, card);
  }
  return cards;
};

const meantFor = (notes: readonly ChangeNote[]): 'all' | string[] | null => {
  if (notes.some(note => !note.devices?.length)) return null;
  const types = new Set(notes.flatMap(note => note.devices ?? []));
  return DEVICE_TYPES.every(type => types.has(type)) ? 'all' : DEVICE_TYPES.filter(type => types.has(type));
};
