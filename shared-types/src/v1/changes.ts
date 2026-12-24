import { z } from 'zod';
import { id, instant, named } from './common.js';

/**
 * What a change does for a grower, as its pull request wrote it down in
 * `changelog/`. Notes are written for the person at the tent, not for a
 * developer, in English and translated into the app's other languages;
 * `internal` notes never leave the repository, so they have no type here.
 */
export const CHANGE_TYPES = ['new', 'changed', 'fixed', 'removed', 'security'] as const;
export const changeType = named('ChangeType', z.enum(CHANGE_TYPES));

/** The words of a change note in one language: its text, and what has to be done once. */
export const changeNoteWords = named('ChangeNoteWords', z.object({ text: z.string(), action: z.string().nullable() }));

export const changeNote = named(
  'ChangeNote',
  z.object({
    id: z.string().describe("The note's file name in `changelog/`, without `.md`. Stable across builds, so a note collected twice is one note."),
    type: changeType,
    important: z.boolean().describe('A safety-relevant fault, a security fix or anything a grower should update for: said first.'),
    action: z.string().nullable().describe('What a grower has to do once, such as pairing their sockets again; null when nothing.'),
    text: z.string().describe('One or two sentences, English, from the grower’s side.'),
    translations: z
      .record(z.string(), changeNoteWords)
      .nullable()
      .optional()
      .describe('The same words in the app’s other languages, by language ("de", "es"). A language missing here is read in English: the note is older than its translation, or was reworded since the build that carries it.'),
    devices: z
      .array(z.string())
      .nullable()
      .optional()
      .describe('The device types a firmware note is for, every type where it is for all; null for an app note and a note attached before notes said it.'),
  }),
);

/** A build as a range of changes names it. */
export const firmwareRef = named(
  'FirmwareRef',
  z.object({
    id: id(),
    version: z.string().describe('What the build container stamped it with, `<sha>-<slug>`; empty on a build carried over without one.'),
    createdAt: instant(),
  }),
);

/**
 * What the changes of `GET /devices/{id}/firmwares/{firmwareId}/changes` are
 * counted from: the build the device runs (what installing it would change),
 * the class's last stable build made before it (what an update brought, every
 * test build in between combined), or nothing - the build's own notes.
 */
export const firmwareChangesQuery = named(
  'FirmwareChangesQuery',
  z.object({
    since: z.enum(['running', 'stable', 'own']).default('running'),
    previous: id()
      .optional()
      .describe('With `stable`: the build the device ran before, counted from where the class has no stable build made before this one.'),
  }),
);

/**
 * The answer: the notes between `from` and `to`. `newer` lists what comes with
 * `to`, `older` what going back to it takes away. `since` says what was counted
 * from - `previous` and `own` also where what was asked for was not there: a
 * class without an earlier stable build, a device whose running build the cloud
 * does not hold. `own` has no `from`, and its direction is `unknown`.
 */
export const firmwareChanges = named(
  'FirmwareChanges',
  z.object({
    direction: z.enum(['newer', 'older', 'same', 'unknown']),
    since: z.enum(['running', 'stable', 'previous', 'own']),
    from: firmwareRef.nullable(),
    to: firmwareRef,
    notes: z.array(changeNote).describe('Important ones first, then newest first; a note that came with several builds once.'),
  }),
);

/** One release of the app on What's new: the notes one server start published. */
export const newsItem = named(
  'NewsItem',
  z.object({
    id: z.string().describe('`app-<instant>`.'),
    at: instant().describe('When the release went live.'),
    notes: z.array(changeNote),
  }),
);

export const news = named(
  'News',
  z.object({
    items: z.array(newsItem).describe('Newest first, at most the last 90 days and 100 releases.'),
  }),
);
