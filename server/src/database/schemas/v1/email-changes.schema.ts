import { Schema } from 'mongoose';

/**
 * A login address waiting for the mail to it to be answered. The new address
 * is answered to the owner as `Me.pendingEmail`; the code is not, because what
 * is stored is the hashed half of what was mailed and the other half exists
 * only in that one mail.
 */
export interface StoredEmailChange {
  id: string;
  createdAt: Date;
  userId: string;
  email: string;
  /** The session the change was asked from, which is the one it keeps signed in once it is confirmed. */
  sessionId: string | null;
  tokenHash: string;
  expiresAt: Date;
}

export const emailChangesSchema = new Schema<StoredEmailChange>(
  {
    id: { type: String, required: true, unique: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    userId: { type: String, required: true },
    email: { type: String, required: true },
    sessionId: { type: String, default: null },
    // The unique index is what a redemption looks the mailed code up by; the
    // value itself is read by no service, so nothing selects it.
    tokenHash: { type: String, required: true, unique: true, select: false },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'emailChanges', versionKey: false },
);

// Asking again, discarding, confirming and deleting the account each retire the outstanding one.
emailChangesSchema.index({ userId: 1 });

// An unconfirmed change must stop working on its own.
emailChangesSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
