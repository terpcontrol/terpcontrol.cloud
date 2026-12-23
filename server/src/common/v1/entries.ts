import type { Entry, EntryKind } from '@fg2/shared-types/v1';
import { QueryFilter } from 'mongoose';
import { EntryDocument } from '@database/schemas/v1/entries.schema';

/**
 * The kinds a device writes only where somebody pressed its knob - a watering, a feed, a training, a note or a task
 * ticked off at its display (docs/device-protocol.md 6.4). Such a line has no author, since nobody can tell who stood
 * at the device, but it is the grower's diary all the same: it counts, is shown and goes as a person's does. No other
 * line of a device has one of these kinds - the migration gave a device's old lines `measurement` or `system`.
 */
export const AT_THE_DEVICE_KINDS: readonly EntryKind[] = ['water', 'feed', 'training', 'note'];

/** Whether a grower wrote a line, in the app or at a device's display. */
export const byTheGrower = (entry: Pick<EntryDocument, 'source' | 'kind'>): boolean =>
  entry.source === 'human' || (entry.source === 'device' && AT_THE_DEVICE_KINDS.includes(entry.kind));

/** `byTheGrower` as a query. */
export const BY_THE_GROWER: QueryFilter<EntryDocument> = {
  $or: [{ source: 'human' }, { source: 'device', kind: { $in: [...AT_THE_DEVICE_KINDS] } }],
};

/** `byTheGrower` as an aggregation expression over a stored entry. */
export const BY_THE_GROWER_EXPRESSION = {
  $or: [{ $eq: ['$source', 'human'] }, { $and: [{ $eq: ['$source', 'device'] }, { $in: ['$kind', [...AT_THE_DEVICE_KINDS]] }] }],
};

/** Field by field, because `_id` rides on a stored document and never leaves the server. */
export const serialiseEntry = (entry: EntryDocument): Entry => ({
  id: entry.id,
  createdAt: entry.createdAt.toISOString(),
  kind: entry.kind,
  occurredAt: entry.occurredAt.toISOString(),
  source: entry.source,
  authorId: entry.authorId,
  editedBy: entry.editedBy ?? null,
  growId: entry.growId,
  spaceId: entry.spaceId,
  deviceId: entry.deviceId,
  plantIds: entry.plantIds,
  cameraId: entry.cameraId,
  taskId: entry.taskId,
  alertId: entry.alertId,
  severity: entry.severity,
  text: entry.text,
  message: entry.message,
  values: entry.values,
  firmware: entry.firmware ? { id: entry.firmware.id, version: entry.firmware.version, previousId: entry.firmware.previousId ?? null } : null,
  mediaIds: entry.mediaIds,
  undoUntil: entry.undoUntil?.toISOString() ?? null,
});
