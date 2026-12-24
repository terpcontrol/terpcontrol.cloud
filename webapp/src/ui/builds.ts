import type { ChangeNote } from '@fg2/shared-types/v1';

/** Important notes first, otherwise in the order they came. */
export const notesInOrder = (notes: readonly ChangeNote[]): ChangeNote[] => [
  ...notes.filter(note => note.important),
  ...notes.filter(note => !note.important),
];

/** Words and the language they are in, for the element that says them. */
interface Said {
  words: string;
  lang: string;
}

/** What a note says to a reader of `language`: its translation, and in English whatever has none. */
export const wordsIn = (note: Pick<ChangeNote, 'text' | 'action' | 'translations'>, language: string): { text: Said; action: Said | null } => {
  const own = note.translations?.[language];
  const said = (translated: string | null | undefined, english: string): Said =>
    translated ? { words: translated, lang: language } : { words: english, lang: 'en' };
  return { text: said(own?.text, note.text), action: note.action ? said(own?.action, note.action) : null };
};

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
