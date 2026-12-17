import { z } from 'zod';
import { id, instant, named } from './common.js';

/**
 * What a change does for a grower, as its pull request wrote it down in
 * `changelog/`. Notes are English and written for the person at the tent, not
 * for a developer; `internal` notes never leave the repository, so they have no
 * type here.
 */
export const CHANGE_TYPES = ['new', 'changed', 'fixed', 'removed', 'security'] as const;
export const changeType = named('ChangeType', z.enum(CHANGE_TYPES));

export const changeNote = named(
  'ChangeNote',
  z.object({
    id: z.string().describe("The note's file name in `changelog/`, without `.md`. Stable across builds, so a note collected twice is one note."),
    type: changeType,
    important: z.boolean().describe('A safety-relevant fault, a security fix or anything a grower should update for: said first.'),
    action: z.string().nullable().describe('What a grower has to do once, such as pairing their sockets again; null when nothing.'),
    text: z.string().describe('One or two sentences, English, from the grower’s side.'),
    devices: z
      .array(z.string())
      .nullable()
      .optional()
      .describe('The device types a firmware note is for, every type where it is for all; null for an app note and a note attached before notes said it.'),
  }),
);

/**
 * `GET /devices/{id}/firmwares/{firmwareId}/changes`: what moving the device
 * from the build it runs to this one changes. `newer` lists what comes with it,
 * `older` what going back takes away; `unknown` is a device whose running build
 * the cloud does not hold, and then only the chosen build's own notes are said.
 */
export const firmwareChanges = named(
  'FirmwareChanges',
  z.object({
    direction: z.enum(['newer', 'older', 'same', 'unknown']),
    notes: z.array(changeNote).describe('Important ones first, then newest first; a note that came with several builds once.'),
  }),
);

/**
 * One item of What's new: a release of the app, or a firmware update one of the
 * reader's devices installed. Both carry the notes a grower reads; a firmware
 * item says which device and between which builds.
 */
export const newsItem = named(
  'NewsItem',
  z.object({
    id: z.string().describe('`app-<instant>` for a release of the app, the update line’s entry id for a firmware update.'),
    kind: z.enum(['app', 'firmware']),
    at: instant().describe('When the release went live or the device reported the new build.'),
    deviceId: id().nullable(),
    fromVersion: z.string().nullable().describe('The build the device ran before; null for the app and where it is not known.'),
    toVersion: z.string().nullable(),
    notes: z.array(changeNote),
  }),
);

export const news = named(
  'News',
  z.object({
    items: z.array(newsItem).describe('Newest first, at most the last 90 days and 100 items. Items with no notes are left out.'),
  }),
);
