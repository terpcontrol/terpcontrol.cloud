import { Schema } from 'mongoose';
import type { ChangeNote, Firmware } from '@fg2/shared-types/v1';
import { changeType } from '@fg2/shared-types/v1-schemas';

/** One build of one device class. Builds are not ordered: a version is the uuid the build container stamped. */
export interface StoredFirmware extends Omit<Firmware, 'createdAt'> {
  createdAt: Date;
}

/** A change note as the release attached it (`changelog/`), kept as it came: a later edit arrives with a later build. */
export const changeNoteSchema = new Schema<ChangeNote>(
  {
    id: { type: String, required: true },
    type: { type: String, enum: changeType.options, required: true },
    important: { type: Boolean, required: true, default: false },
    action: { type: String, default: null },
    text: { type: String, required: true },
    translations: { type: Schema.Types.Mixed, default: undefined },
    devices: { type: [String], default: undefined },
  },
  { _id: false },
);

export const firmwaresSchema = new Schema<StoredFirmware>(
  {
    id: { type: String, required: true, unique: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    classId: { type: String, required: true },
    name: { type: String, default: null },
    version: { type: String, required: true },
    // Once true it stays true, so a build can be rolled back to knowingly.
    wasStable: { type: Boolean, required: true, default: false },
    changes: { type: [changeNoteSchema], required: true, default: [] },
  },
  { collection: 'firmwares', versionKey: false },
);

// The builds of one class, newest first: the admin list and what a device is offered.
firmwaresSchema.index({ classId: 1, createdAt: -1 });
// A device and the build CLI name a build by its uuid, which is how one is found again.
firmwaresSchema.index({ version: 1 });
