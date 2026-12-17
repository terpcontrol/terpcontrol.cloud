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

/** One card of What's new: an app release, or what one firmware release brought for one audience. */
export interface NewsCard {
  /** The first item's id; `ids` are every item told here, so an update's line finds its card. */
  id: string;
  ids: string[];
  kind: NewsItem['kind'];
  at: string;
  notes: ChangeNote[];
  deviceIds: string[];
  /** The builds, where one device took them; a card for several devices names the release's commit only. */
  fromVersion: string | null;
  toVersion: string | null;
  /** Whom the notes are for: every device type, some, or - notes from before they said - not known. */
  for: 'all' | string[] | null;
}

/** Whom a note is for, as a key and as the card says it. */
const audienceOf = (note: ChangeNote): 'all' | string[] | null => {
  if (!note.devices?.length) return null;
  return DEVICE_TYPES.every(type => note.devices!.includes(type)) ? 'all' : DEVICE_TYPES.filter(type => note.devices!.includes(type));
};

/**
 * The items as cards, each change told once. A firmware release builds every device type from one commit, so
 * its notes are split by whom they are for: those for all devices are one "All devices" card however many devices
 * took the release, a fridge's own notes a card of their own. A note is told with the newest update that brought
 * it; notes from before they named their types stay with the device that took them.
 */
export const cardsOf = (items: readonly NewsItem[]): NewsCard[] => {
  const cards: NewsCard[] = [];
  const byKey = new Map<string, NewsCard>();
  const told = new Map<string, NewsCard>();
  for (const item of items) {
    if (item.kind !== 'firmware') {
      cards.push({
        id: item.id,
        ids: [item.id],
        kind: item.kind,
        at: item.at,
        notes: item.notes,
        deviceIds: [],
        fromVersion: null,
        toVersion: null,
        for: null,
      });
      continue;
    }
    const release = item.toVersion ? shortBuild(item.toVersion) : item.id;
    let home: NewsCard | undefined;
    for (const note of item.notes) {
      const already = told.get(note.id);
      if (already) {
        home ??= already;
        continue;
      }
      const audience = audienceOf(note);
      const key = `${release}\n${audience === null ? `device:${item.deviceId}` : JSON.stringify(audience)}`;
      let card = byKey.get(key);
      if (!card) {
        card = {
          id: item.id,
          ids: [],
          kind: 'firmware',
          at: item.at,
          notes: [],
          deviceIds: [],
          fromVersion: item.fromVersion,
          toVersion: item.toVersion,
          for: audience,
        };
        byKey.set(key, card);
        cards.push(card);
      }
      card.notes.push(note);
      told.set(note.id, card);
      home ??= card;
      if (!card.ids.includes(item.id)) card.ids.push(item.id);
      if (item.deviceId && !card.deviceIds.includes(item.deviceId)) card.deviceIds.push(item.deviceId);
    }
    if (home && !home.ids.includes(item.id)) home.ids.push(item.id);
  }
  for (const card of cards) {
    if (card.ids.length > 1) card.fromVersion = null;
    card.id = card.ids[0] ?? card.id;
  }
  return cards.filter(card => card.notes.length > 0);
};
