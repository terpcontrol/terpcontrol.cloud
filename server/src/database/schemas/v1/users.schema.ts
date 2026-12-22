import { QueryFilter, Schema } from 'mongoose';
import type { LayoutSeen, NotificationChannels, NotificationSettings, TelegramChannel, User, UserPreferences } from '@fg2/shared-types/v1';
import {
  diaryChoice,
  nameKey,
  notificationCategory,
  notificationChannel,
  temperatureUnit,
  volumeUnit,
  webhookMethod,
  weightUnit,
} from '@fg2/shared-types/v1-schemas';

/**
 * The account as it is stored: the contract's `User`, with its instants as BSON
 * dates, plus the password hash the contract deliberately does not carry.
 */
interface StoredTelegramChannel extends Omit<TelegramChannel, 'linkedAt'> {
  linkedAt: Date;
}

interface StoredNotificationChannels extends Omit<NotificationChannels, 'telegram'> {
  telegram: StoredTelegramChannel | null;
}

export interface StoredNotificationSettings extends Omit<NotificationSettings, 'channels' | 'mutedUntil'> {
  channels: StoredNotificationChannels;
  mutedUntil: Date | null;
}

interface StoredUserPreferences extends Omit<UserPreferences, 'notifyLaterUntil' | 'newsSeenAt'> {
  notifyLaterUntil?: Date | null;
  newsSeenAt?: Date | null;
}

/** Which terms of use the account accepted, by the address they are published at, and when. */
export interface StoredTermsAcceptance {
  url: string;
  at: Date;
}

export interface StoredUser extends Omit<User, 'createdAt' | 'deletionStartedAt' | 'notifications' | 'preferences'> {
  createdAt: Date;
  deletionStartedAt: Date | null;
  preferences: StoredUserPreferences;
  notifications: StoredNotificationSettings;
  passwordHash: string;
  termsAcceptance?: StoredTermsAcceptance | null;
  emailKey: string | null;
  handleKey: string | null;
}

/**
 * The accounts an address or a username means, however its case was typed: the one spelled exactly so and the one
 * holding the name's key. They are two only among the accounts made before the keys, see `emailKey` below.
 */
export const namedLike = (field: 'email' | 'handle', typed: string): QueryFilter<StoredUser> => ({
  $or: [{ [field]: typed }, { [`${field}Key`]: nameKey(typed) }],
});

/** The account the demo shows: the one marked as it, while it can be signed in to and is not being deleted. */
export const SHOWN_AS_DEMO = { isDemo: true, isActive: true, deletionStartedAt: null } as const;

const termsAcceptanceSchema = new Schema<StoredTermsAcceptance>(
  {
    url: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const telegramChannelSchema = new Schema<StoredTelegramChannel>(
  {
    chatId: { type: String, required: true },
    linkedAt: { type: Date, required: true },
  },
  { _id: false },
);

const layoutSeenSchema = new Schema<LayoutSeen>(
  {
    diary: { type: Boolean, required: true },
    places: { type: Boolean, required: true },
  },
  { _id: false },
);

const webhookChannelSchema = new Schema<NonNullable<NotificationChannels['webhook']>>(
  {
    url: { type: String, required: true },
    method: { type: String, enum: [...webhookMethod.options], required: true },
    // A target and its headers can name an internal host and carry an
    // authorisation header, so they are read for their owner alone.
    headers: { type: Schema.Types.Mixed, required: true, default: () => ({}) },
  },
  // A webhook with no headers of its own is the ordinary one, and its empty map
  // has to survive the write: mongoose drops an empty object on its way into the
  // database unless it is told not to, and the contract declares the key
  // required, so what came back was a webhook a client could not read. The
  // alarm rule's webhook already says this, and so does the migrations record.
  { _id: false, minimize: false },
);

const quietHoursSchema = new Schema<NonNullable<NotificationSettings['quietHours']>>(
  {
    fromMinute: { type: Number, required: true, min: 0, max: 1439 },
    toMinute: { type: Number, required: true, min: 0, max: 1439 },
  },
  { _id: false },
);

// The what-goes-where grid, one key per category, so a category added to the
// contract cannot be left out here. `[]` means the category is not announced.
const notificationRouting = Object.fromEntries(
  notificationCategory.options.map(category => [category, { type: [String], enum: [...notificationChannel.options], default: [] }]),
);

export const usersSchema = new Schema<StoredUser>(
  {
    id: { type: String, required: true, unique: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    email: { type: String, required: true, unique: true },
    // The address and the username without regard to case, which is what they
    // are unique by; the fields themselves keep the spelling, for display and
    // for mail. Null for an account that had to share: of several whose address
    // differed only in case when step 045 gave out the keys, one has it and the
    // others are found by their own spelling alone.
    emailKey: {
      type: String,
      default(this: StoredUser) {
        return nameKey(this.email);
      },
    },
    handleKey: {
      type: String,
      default(this: StoredUser) {
        return nameKey(this.handle);
      },
    },
    // Read by the authentication service alone, which signs somebody in and
    // changes the password; `select: false` keeps it out of every other read.
    passwordHash: { type: String, required: true, select: false },
    isAdmin: { type: Boolean, required: true, default: false },
    isActive: { type: Boolean, required: true, default: false },
    // Whether everybody may look at what this account owns, read-only, through
    // the demo. The index below lets one account be it.
    isDemo: { type: Boolean, required: true, default: false },
    // Only an account that signed itself up has one, and only an administrator reads it.
    activationCode: { type: String, default: null },
    handle: { type: String, required: true, unique: true },
    bio: { type: String, default: null },
    avatarMediaId: { type: String, default: null },
    publicProfile: { type: Boolean, required: true, default: false },
    // Hidden from everybody outside the place - a link, a public page, a follow -
    // until the person shows them; the owner and the members see them either
    // way. A default only fills a new document, so an account written with both
    // shown - every one `002-users` carried over among them - keeps that until
    // its owner changes it.
    privacy: {
      hideWeights: { type: Boolean, required: true, default: true },
      hideCounts: { type: Boolean, required: true, default: true },
    },
    preferences: {
      // Presentation only: everything is stored in the first value of each enum.
      units: {
        temperature: { type: String, enum: [...temperatureUnit.options], required: true, default: temperatureUnit.options[0] },
        weight: { type: String, enum: [...weightUnit.options], required: true, default: weightUnit.options[0] },
        volume: { type: String, enum: [...volumeUnit.options], required: true, default: volumeUnit.options[0] },
      },
      locale: { type: String, required: true, default: 'en' },
      // An IANA name, and what quiet hours are read in, so the server needs it.
      timezone: { type: String, required: true, default: 'UTC' },
      // Whether a person picked it, rather than it being the UTC an account
      // starts on - which is every migrated account, the old cloud never having
      // known a zone. The app adopts the device's zone while this is false.
      timezoneChosen: { type: Boolean, default: false },
      // Whether the grow diary is offered, as the person answered; null is "not
      // said", and then what the account has used decides.
      diary: { type: String, enum: [...diaryChoice.options, null], default: null },
      // "Later" on the notice that no channel carries the critical alarms.
      notifyLaterUntil: { type: Date, default: null },
      // The shape of the app this person was last told about, so a change to it is said once.
      layoutSeen: { type: layoutSeenSchema, default: null },
      // When What's new was last opened; what went live after it is unread.
      newsSeenAt: { type: Date, default: null },
      // "No thanks" to the sensor offered under a diary kept without one.
      deviceOfferDeclined: { type: Boolean, default: false },
    },
    retention: {
      climateDays: { type: Number, default: null },
    },
    notifications: {
      channels: {
        email: { type: String, default: null },
        telegram: { type: telegramChannelSchema, default: null },
        webhook: { type: webhookChannelSchema, default: null },
      },
      routing: notificationRouting,
      quietHours: { type: quietHoursSchema, default: null },
      mutedUntil: { type: Date, default: null },
    },
    deletionStartedAt: { type: Date, default: null },
    // The record that the person accepted the install's terms of use, which is
    // what makes them a contract. Only the latest acceptance is kept: the
    // address is the version, and an older one says nothing about the current.
    termsAcceptance: { type: termsAcceptanceSchema, default: null },
  },
  { collection: 'users', versionKey: false },
);

usersSchema.index({ isDemo: 1 }, { unique: true, partialFilterExpression: { isDemo: true } });

// `$gt: ''` is "a string": unlike `$type`, a lookup by key is recognised as covered by it.
usersSchema.index({ emailKey: 1 }, { unique: true, partialFilterExpression: { emailKey: { $gt: '' } } });
usersSchema.index({ handleKey: 1 }, { unique: true, partialFilterExpression: { handleKey: { $gt: '' } } });

// Deletion is resumable, so the boot sweep asks for the accounts whose deletion
// began and never finished.
usersSchema.index({ deletionStartedAt: 1 }, { partialFilterExpression: { deletionStartedAt: { $type: 'date' } } });
