import type { Entry } from '@fg2/shared-types/v1';

/**
 * The kinds a device writes only where somebody pressed its knob (`AT_THE_DEVICE_KINDS` on the server). No other line
 * of a device has one of them: the migration gave a device's old lines `measurement` or `system`.
 */
const GROWER_KINDS: ReadonlySet<string> = new Set(['water', 'feed', 'training', 'note']);

/**
 * A line somebody entered at a device's display - a watering, a note, a task ticked off - rather than one the device
 * wrote by itself (docs/device-protocol.md 6.4). It has no author, since nobody can tell who stood at the knob, but
 * it is the grower's line all the same: the diary shows it among theirs, as "Am Gerät".
 */
export const atTheDevice = (entry: Pick<Entry, 'source'> & Partial<Pick<Entry, 'kind'>>): boolean =>
  entry.source === 'device' && entry.kind !== undefined && GROWER_KINDS.has(entry.kind);

/** Whether a grower wrote a line, in the app or at a device's display. */
export const byTheGrower = (entry: Pick<Entry, 'source' | 'kind'>): boolean => entry.source === 'human' || atTheDevice(entry);
