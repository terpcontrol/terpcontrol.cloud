import { Schema } from 'mongoose';
import type { ChangeNote } from '@fg2/shared-types/v1';
import { changeType } from '@fg2/shared-types/v1-schemas';

/**
 * A change note about the app (`changelog/`, `area: app`), as the server image
 * that runs brought it. `publishedAt` is the boot that first ran it, or first ran
 * its text as it stands: notes that went live together are one release of What's
 * new, and a note edited by a later pull request goes live again, once.
 */
export interface StoredChangeNote extends ChangeNote {
  publishedAt: Date;
}

export const changeNotesSchema = new Schema<StoredChangeNote>(
  {
    id: { type: String, required: true, unique: true },
    type: { type: String, enum: changeType.options, required: true },
    important: { type: Boolean, required: true, default: false },
    action: { type: String, default: null },
    text: { type: String, required: true },
    translations: { type: Schema.Types.Mixed, default: undefined },
    publishedAt: { type: Date, required: true },
  },
  { collection: 'changeNotes', versionKey: false },
);

changeNotesSchema.index({ publishedAt: -1 });
