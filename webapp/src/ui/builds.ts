import type { ChangeNote } from '@fg2/shared-types/v1';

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
