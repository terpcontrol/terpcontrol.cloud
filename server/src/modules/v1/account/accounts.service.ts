import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { compare, hash } from 'bcrypt';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { AdminUserCreate, AdminUserUpdate, Me, MeUpdate, NotificationCategory, NotificationSettings, User } from '@fg2/shared-types/v1';
import { nameKey, USERNAME_MAX_LENGTH, usernameFits } from '@fg2/shared-types/v1-schemas';
import { CursorPage, findPage, mapPage } from '@common/v1/pages';
import { PageQuery } from '@common/v1/validation';
import { isAvatarOf } from '@common/v1/avatar';
import { conflict, notFound, tooManyRequests, unprocessable } from '@common/v1/problem';
import { duplicateField, isDuplicateKey } from '@database/duplicate-key';
import { MODEL_V1 } from '@database/models';
import { StoredEmailChange } from '@database/schemas/v1/email-changes.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { StoredPushSubscription } from '@database/schemas/v1/push-subscriptions.schema';
import { StoredSession } from '@database/schemas/v1/sessions.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { namedLike, SHOWN_AS_DEMO, StoredNotificationSettings, StoredUser } from '@database/schemas/v1/users.schema';
import { authConfig, notificationsConfig, premiumConfig, pushAvailable, retentionConfig, telegramAvailable } from '@config/configuration';
import { climateWindowOf } from '@modules/retention/climate-window';
import { alertCategory } from '@fg2/shared-types/v1-schemas/alert-routing.js';
import { freeTierOf } from '../camera/entitlement.service';
import { layersOf } from './diary-layer';
import { logger } from '@utils/logger';

/**
 * The one reader and writer of `users`.
 *
 * Everything an account is made of sits here rather than in the routes, because
 * three of them ask for the same things: signing in reads the hash, the account
 * screens read and write the person's own row, and an administrator does both
 * for somebody else. What differs between them is who may ask, which the routes
 * decide, and how much of the row is serialised, which is the pair of
 * serialisers below.
 *
 * A password is hashed here and nowhere else, and the hash is `select: false` on
 * the schema, so a read that did not ask for it cannot leak it by accident.
 */

const PASSWORD_ROUNDS = 10;

/** What is compared to sign somebody in; nothing else ever asks for the hash. */
const WITH_PASSWORD = '+passwordHash';

/** The shortest new password taken, as EN 303 645 and the BSI ask of a device's cloud. */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * Refuses a new password that is too short, naming the field it came in. Only a
 * password a person sets for themselves is held to it: one being signed in with
 * may predate the rule, and one an administrator sets - through the admin routes
 * or the environment - is the operator's call, which test and demo installs rely
 * on for short throwaway passwords.
 */
export const requireNewPassword = (password: string, field: string): void => {
  if (password.length >= PASSWORD_MIN_LENGTH) return;

  const detail = `A new password needs at least ${PASSWORD_MIN_LENGTH} characters.`;
  throw unprocessable('password_too_short', detail, [{ field, code: 'too_small', detail }]);
};

/** How many addresses besides its login an account may name for its notifications in a day. */
const ADDRESSES_A_DAY = 5;
const ADDRESS_WINDOW_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AccountsService implements OnModuleInit {
  constructor(
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.pushSubscription) private readonly pushSubscriptions: Model<StoredPushSubscription>,
    @InjectModel(MODEL_V1.session) private readonly sessions: Model<StoredSession>,
    @InjectModel(MODEL_V1.emailChange) private readonly emailChanges: Model<StoredEmailChange>,
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @Inject(authConfig.KEY) private readonly auth: ConfigType<typeof authConfig>,
    @Inject(premiumConfig.KEY) private readonly premium: ConfigType<typeof premiumConfig>,
    @Inject(notificationsConfig.KEY) private readonly notifications: ConfigType<typeof notificationsConfig>,
    @Inject(retentionConfig.KEY) private readonly retention: ConfigType<typeof retentionConfig>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
  ) {}

  /** The addresses that are not its login each account named for its notifications today, and when. */
  private readonly named = new Map<string, Map<string, number>>();

  /**
   * The account the environment names is created on first start and has its
   * password reset to the configured one on every start, so an operator who has
   * lost it only has to change the setting and restart.
   */
  public async onModuleInit(): Promise<void> {
    const { adminUsername, adminPassword } = this.auth;

    try {
      const passwordHash = await hash(adminPassword, PASSWORD_ROUNDS);
      const existing = await this.byEmail(adminUsername);

      if (existing) {
        await this.users.updateOne({ id: existing.id }, { $set: { passwordHash, isAdmin: true, isActive: true, activationCode: null } });
        return;
      }

      logger.info(`Creating the configured admin account ${adminUsername}`);
      await this.store({ email: adminUsername, handle: await this.freeHandle(adminUsername), passwordHash, isAdmin: true, isActive: true });
    } catch (error) {
      // Not fatal: the rest of the API still works, and the readiness probe
      // reports the account as missing until this succeeds.
      logger.error(`Could not bootstrap the admin account: ${String(error)}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  public async byId(id: string): Promise<StoredUser | null> {
    return this.users.findOne({ id }).lean();
  }

  /** By the login identity. Never answers whether an address is registered to anyone but the caller of this. */
  public async byEmail(email: string): Promise<StoredUser | null> {
    return this.users.findOne(namedLike('email', email)).lean();
  }

  /** The same, as a demand: a route that names an account it cannot find has been given a wrong id. */
  public async require(id: string): Promise<StoredUser> {
    const user = await this.byId(id);
    if (!user) throw notFound('user_not_found', 'There is no account with that id.');

    return user;
  }

  /**
   * The sign-in lookup. It answers the same nothing for an unknown address and
   * for a wrong password, so that what comes back never says who has an account
   * here.
   *
   * An account whose deletion has begun answers that same nothing: the run takes
   * a while and can be resumed across a restart, and a session opened in the
   * middle of one would write into the half that is still standing.
   */
  public async verify(email: string, password: string): Promise<StoredUser | null> {
    const user = await this.users
      .findOne({ ...namedLike('email', email), deletionStartedAt: null })
      .select(WITH_PASSWORD)
      .lean();
    if (!user) return null;

    return (await compare(password, user.passwordHash)) ? user : null;
  }

  /** Whether there is a demo to open; never whose account it is. */
  public async hasDemo(): Promise<boolean> {
    return (await this.users.exists(SHOWN_AS_DEMO)) !== null;
  }

  public async list(query: PageQuery): Promise<CursorPage<User>> {
    return mapPage(await findPage(this.users, [], query), row => this.serialise(row));
  }

  // ---------------------------------------------------------------------------
  // Writing
  // ---------------------------------------------------------------------------

  /**
   * A sign-up. An account that signs itself up is sent an activation code when
   * the install asks for one, and is active at once when it does not - so the
   * code exists exactly when there is a mail carrying it.
   */
  public async signUp(email: string, handle: string, password: string, acceptTerms = false): Promise<StoredUser> {
    requireNewPassword(password, 'password');
    const { termsUrl } = this.auth;
    if (termsUrl && !acceptTerms) {
      const detail = 'Creating an account here needs the terms of use accepted.';
      throw unprocessable('terms_not_accepted', detail, [{ field: 'acceptTerms', code: 'required', detail }]);
    }
    const activationCode = this.auth.requireActivation ? randomUUID() : null;

    return this.create({
      email,
      handle,
      password,
      isActive: activationCode === null,
      activationCode,
      termsAcceptance: termsUrl ? { url: termsUrl, at: new Date() } : null,
    });
  }

  /**
   * The current terms of use, accepted by somebody who already has an account.
   * The address has to be the one in force: a tab opened before the terms
   * changed would otherwise accept terms its reader never saw.
   */
  public async acceptTerms(id: string, url: string): Promise<StoredUser> {
    const { termsUrl } = this.auth;
    if (!termsUrl) throw conflict('no_terms', 'This install has no terms of use to accept.');
    if (url !== termsUrl) throw conflict('terms_changed', 'These are not the terms of use in force any more.');

    return this.apply(id, { termsAcceptance: { url, at: new Date() } });
  }

  /** The terms the account still has to accept, by their address; an administrator runs the install and is never asked. */
  public termsToAccept(user: StoredUser): string | null {
    const { termsUrl } = this.auth;
    if (!termsUrl || user.isAdmin || user.termsAcceptance?.url === termsUrl) return null;

    return termsUrl;
  }

  /**
   * An account an administrator makes. It is active at once and has no
   * activation code, because whoever created it can hand the password over.
   */
  public async createAsAdmin(body: AdminUserCreate): Promise<StoredUser> {
    return this.create({
      email: body.email,
      handle: body.handle,
      password: body.password,
      isAdmin: body.isAdmin ?? false,
      isActive: body.isActive ?? true,
      activationCode: null,
    });
  }

  /**
   * What the account screens own. The login address is the identity and is not
   * changed here: it moves through `moveEmail`, which only the route that asks
   * for the password again reaches.
   */
  public async updateOwn(id: string, body: MeUpdate): Promise<StoredUser> {
    const { notifications, preferences, ...rest } = await this.claimed(id, body);
    const changes: Record<string, unknown> = { ...rest };
    if (rest.avatarMediaId || notifications !== undefined) {
      const user = await this.require(id);
      if (rest.avatarMediaId && rest.avatarMediaId !== user.avatarMediaId) await this.requireOwnPicture(id, rest.avatarMediaId);
      if (notifications !== undefined) changes.notifications = { ...stored(notifications), channels: this.channelsFrom(user, notifications) };
    }
    if (preferences !== undefined) Object.assign(changes, await this.preferencesFrom(id, preferences));

    return this.apply(id, changes);
  }

  private async requireOwnPicture(userId: string, mediaId: string): Promise<void> {
    if (isAvatarOf(await this.media.findOne({ id: mediaId }, { kind: 1, uploadedBy: 1 }).lean<MediaDocument>(), userId)) return;

    throw unprocessable('avatar_not_own', 'An avatar is a picture the account uploaded as one.', [
      { field: 'avatarMediaId', code: 'not_allowed', detail: 'Upload the picture as an avatar first, then name it.' },
    ]);
  }

  /**
   * Where an account is told. A Telegram chat is only ever connected by the
   * signed link its owner opens in that chat (`telegram-link.ts`), so what a
   * body says of it is that it stays or that it goes. A mail address may be
   * any, because alarms may well go to another mailbox than the login; how many
   * of them an account may name in a day is bounded, and a mail to one says
   * whose account it comes from (`EmailChannel`).
   */
  private channelsFrom(user: StoredUser, wanted: NotificationSettings): StoredNotificationSettings['channels'] {
    const { email, telegram, webhook } = stored(wanted).channels;
    const linked = user.notifications.channels.telegram;
    if (telegram !== null && telegram.chatId !== linked?.chatId) {
      throw unprocessable('telegram_not_linked', 'A Telegram chat is connected by opening the link in it.', [
        { field: 'notifications.channels.telegram', code: 'not_allowed', detail: 'Ask for the link and open it in Telegram.' },
      ]);
    }
    if (email !== null && email !== user.notifications.channels.email && email.toLowerCase() !== user.email.toLowerCase())
      this.countAddress(user.id, email);

    return { email, telegram: telegram && linked, webhook };
  }

  private countAddress(userId: string, email: string): void {
    const since = Date.now() - ADDRESS_WINDOW_MS;
    const today = new Map([...(this.named.get(userId) ?? [])].filter(([, at]) => at > since));
    if (!today.has(email) && today.size >= ADDRESSES_A_DAY) {
      throw tooManyRequests('too_many_addresses', `An account names at most ${ADDRESSES_A_DAY} addresses for its notifications in a day.`);
    }
    this.named.set(userId, today.set(email, Date.now()));
  }

  /**
   * The preferences a body names, each written as a field of its own, so that
   * whatever it leaves out stays as stored: two writes in the same second - the
   * zone a first sign-in adopts and the shape of the app it records - each keep
   * the other's. The zone counts as picked once it is changed or kept on
   * purpose, and is never un-picked.
   */
  private async preferencesFrom(id: string, wanted: NonNullable<MeUpdate['preferences']>): Promise<Record<string, unknown>> {
    const current = (await this.require(id)).preferences;
    const { notifyLaterUntil, newsSeenAt, timezoneChosen: _chosen, ...rest } = wanted;
    const set: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(rest)) if (value !== undefined) set[`preferences.${key}`] = value;
    if (notifyLaterUntil !== undefined) set['preferences.notifyLaterUntil'] = notifyLaterUntil === null ? null : new Date(notifyLaterUntil);
    if (newsSeenAt !== undefined) set['preferences.newsSeenAt'] = newsSeenAt === null ? null : new Date(newsSeenAt);
    if (zoneChosen(current, wanted)) set['preferences.timezoneChosen'] = true;

    return set;
  }

  /**
   * Critical alarms by mail to the address this account signs in with, which is
   * the one way that address becomes a notification address without being
   * typed: the person asked for exactly this, by tapping a button that names
   * it. An address already set is the one the person chose and stays; the
   * routing gains mail on the critical row and loses nothing. Both are written
   * field by field rather than as the whole settings object, so a change made a
   * moment ago in another tab is not carried back over.
   */
  public async mailAlarms(id: string, rows: NotificationCategory[] = [alertCategory('critical')!]): Promise<StoredUser> {
    const user = await this.require(id);

    await this.users.updateOne({ id, 'notifications.channels.email': null }, { $set: { 'notifications.channels.email': user.email } });
    await this.users.updateOne({ id }, { $addToSet: Object.fromEntries(rows.map(row => [`notifications.routing.${row}`, 'email'])) });

    return this.require(id);
  }

  /**
   * The same fields an administrator may create, each only if it changes, and
   * whether this is the demo account. An administrator who sets the address or
   * the password is taking the account back in hand, so an address change
   * still waiting for its code goes too.
   */
  public async updateAsAdmin(id: string, body: AdminUserUpdate): Promise<StoredUser> {
    const { password, ...rest } = await this.claimed(id, body);

    const changes: Partial<StoredUser> = { ...rest };
    if (password !== undefined) changes.passwordHash = await hash(password, PASSWORD_ROUNDS);

    // One account is the demo, so making this one the demo ends the other's
    // part first; stopped in between, the install has no demo until somebody
    // asks again, and never two.
    if (rest.isDemo === true) {
      const account = await this.require(id);
      if (!(rest.isActive ?? account.isActive) || account.deletionStartedAt) {
        throw conflict('account_not_active', 'An account nobody can sign in to shows nothing as the demo.');
      }
      await this.users.updateMany({ isDemo: true, id: { $ne: id } }, { $set: { isDemo: false } });
    }
    // Kept, the mark would put everything back on show the day the account is opened again.
    if (rest.isActive === false) changes.isDemo = false;
    // Whether the account is on is the administrator's decision from here on, so no code is kept beside it.
    if (rest.isActive !== undefined) changes.activationCode = null;

    const updated = await this.apply(id, changes).catch(error => {
      if (rest.isDemo && isDuplicateKey(error)) throw conflict('demo_account_taken', 'Another account has just been made the demo account.');
      throw error;
    });
    if (body.email !== undefined || password !== undefined) await this.discardEmailChange(id);

    return updated;
  }

  /**
   * Whether this is the account the environment names. It is found by its
   * address on every start, so moving that address would have the next start
   * create a second administrator under the configured one; the address is the
   * operator's to change, in the environment, and the account cannot move it.
   */
  public async addressKept(user: Pick<StoredUser, 'id'>): Promise<boolean> {
    return (await this.byEmail(this.auth.adminUsername))?.id === user.id;
  }

  /**
   * The login address, moved. Alarms that went to the old login address go to
   * the new one with it, because that address was "where I sign in" rather
   * than an address of its own; one typed by hand stays where it was sent. The
   * address is written first and refused by the unique index if another
   * account took it since it was checked, so a lost race changes nothing.
   */
  public async moveEmail(id: string, email: string): Promise<StoredUser> {
    const user = await this.require(id);
    await this.claimEmail(email, id);
    await this.apply(id, { email });
    await this.users.updateOne({ id, 'notifications.channels.email': user.email }, { $set: { 'notifications.channels.email': email } });

    return this.require(id);
  }

  /**
   * An address change that was asked for and not confirmed, dropped: the code
   * mailed for it confirms nothing any more. Here rather than with the rest of
   * the change because deleting an account drops it too.
   */
  public async discardEmailChange(userId: string): Promise<void> {
    await this.emailChanges.deleteMany({ userId });
  }

  /**
   * A new password secures the account against whoever knew the old one, so
   * an address change that was asked for with it and not yet confirmed is
   * dropped: its code would otherwise still hand the account over.
   */
  public async setPassword(id: string, password: string): Promise<void> {
    await this.apply(id, { passwordHash: await hash(password, PASSWORD_ROUNDS) });
    await this.discardEmailChange(id);
  }

  /**
   * Every session of an account but the one asking. It lives here rather than
   * with the sessions because the two things that reach for it are an account's
   * own doing - changing a password, and saying so after a laptop is lost - and
   * because the sessions already depend on this service, while the other way
   * round would be a circle.
   *
   * A caller that names no session of its own ends nothing: signing yourself
   * out along with everybody else would make this the control people avoid at
   * the moment they need it.
   */
  public async endOtherSessions(userId: string, keep: string | null): Promise<number> {
    if (keep === null) return 0;

    const ended = await this.sessions.deleteMany({ userId, id: { $ne: keep } });
    return ended.deletedCount;
  }

  /**
   * Every session of an account, for when it is taken back by somebody who is
   * not signed in to it: a recovery link, an administrator. Whoever held it is
   * signed out with everybody else, and cannot mint a token afterwards.
   */
  public async endAllSessions(userId: string): Promise<void> {
    await this.sessions.deleteMany({ userId });
  }

  /**
   * The code is the whole proof, so it is looked up on its own and retired with
   * the account it activated: a code that has been spent activates nothing a
   * second time.
   */
  public async activate(activationCode: string): Promise<void> {
    const activated = await this.users.updateOne({ activationCode }, { $set: { isActive: true, activationCode: null } });
    if (activated.matchedCount === 0) throw notFound('activation_code_unknown', 'That activation code belongs to no account.');
  }

  /**
   * The first write of a deletion, and the one the rest of it hangs off: there
   * are no transactions here, so a single-document update is the only thing that
   * either happened or did not. Filtered on the field still being empty, so a
   * run picked up again after a restart keeps the moment it really began rather
   * than moving it forward on every attempt.
   */
  public async beginDeletion(id: string): Promise<void> {
    await this.users.updateOne({ id, deletionStartedAt: null }, { $set: { deletionStartedAt: new Date(), isDemo: false } });
  }

  /** The accounts whose deletion began and never finished, which is what a boot sweep has to pick up. */
  public async deletionsUnfinished(): Promise<string[]> {
    const rows = await this.users.find({ deletionStartedAt: { $ne: null } }, { id: 1 }).lean();
    return rows.map(row => row.id);
  }

  /**
   * The row itself. It is deleted last of everything an account owns, because
   * while it is there the marker above names a run that can be finished, and
   * once it is gone nothing left behind can be found again.
   */
  public async remove(id: string): Promise<void> {
    const removed = await this.users.deleteOne({ id });
    if (removed.deletedCount === 0) throw notFound('user_not_found', 'There is no account with that id.');
  }

  // ---------------------------------------------------------------------------
  // Serialising
  // ---------------------------------------------------------------------------

  /**
   * The account as an administrator reads it. The address and the activation
   * code are on the wire for an administrator and for the account itself, and
   * for nobody else; the hash has no field at all.
   */
  public serialise(user: StoredUser): User {
    return {
      id: user.id,
      createdAt: user.createdAt.toISOString(),
      email: user.email,
      isAdmin: user.isAdmin,
      isActive: user.isActive,
      isDemo: user.isDemo === true,
      activationCode: user.activationCode,
      handle: user.handle,
      bio: user.bio,
      avatarMediaId: user.avatarMediaId,
      publicProfile: user.publicProfile,
      privacy: { hideWeights: user.privacy.hideWeights, hideCounts: user.privacy.hideCounts },
      preferences: {
        units: { ...user.preferences.units },
        locale: user.preferences.locale,
        timezone: user.preferences.timezone,
        timezoneChosen: user.preferences.timezoneChosen === true,
        diary: user.preferences.diary ?? null,
        notifyLaterUntil: user.preferences.notifyLaterUntil?.toISOString() ?? null,
        layoutSeen: user.preferences.layoutSeen ? { diary: user.preferences.layoutSeen.diary, places: user.preferences.layoutSeen.places } : null,
        newsSeenAt: user.preferences.newsSeenAt?.toISOString() ?? null,
        deviceOfferDeclined: user.preferences.deviceOfferDeclined === true,
      },
      retention: { climateDays: user.retention.climateDays },
      notifications: {
        channels: {
          email: user.notifications.channels.email,
          telegram: user.notifications.channels.telegram && {
            chatId: user.notifications.channels.telegram.chatId,
            linkedAt: user.notifications.channels.telegram.linkedAt.toISOString(),
          },
          // The headers are restated rather than spread along with the rest,
          // because a row written before the schema kept an empty map has no
          // such key and the reads here are lean ones, which carry what the
          // document carries and not what the schema would have defaulted. The
          // contract declares the map required, so it is this answer that owes
          // every client a complete webhook, whatever the row it was read from
          // is missing.
          webhook: user.notifications.channels.webhook && {
            url: user.notifications.channels.webhook.url,
            method: user.notifications.channels.webhook.method,
            headers: { ...user.notifications.channels.webhook.headers },
          },
        },
        routing: { ...user.notifications.routing },
        quietHours: user.notifications.quietHours && { ...user.notifications.quietHours },
        mutedUntil: user.notifications.mutedUntil?.toISOString() ?? null,
      },
      deletionStartedAt: user.deletionStartedAt?.toISOString() ?? null,
    };
  }

  /**
   * The account as its owner reads it: without the activation code and whether
   * it is the demo account, which only an administrator is told, and with the
   * facts about this install that the account screens need before they can
   * offer anything.
   */
  public async serialiseMe(user: StoredUser): Promise<Me> {
    const { activationCode: _code, isDemo: _demo, ...rest } = this.serialise(user);
    // Whether the push row of the grid goes anywhere: a browser somewhere has
    // subscribed, which is the one half of the channel the account holds.
    const pushSubscribed = (await this.pushSubscriptions.countDocuments({ userId: user.id })) > 0;

    return {
      ...rest,
      premium: {
        enforced: this.premium.enforced,
        extendUrl: this.premium.extendUrl || null,
        priceLabel: this.premium.priceLabel || null,
        // The free tier's own numbers, so the Premium screen and the privacy
        // screen state what this install actually does rather than a window
        // written into the app. They are configuration, and an install that has
        // said nothing answers null to each of them.
        free: freeTierOf(this.premium),
      },
      // What the privacy screen's menu will really come to. Its "keep
      // everything" option stores null, which means "I have not said" and not
      // "for ever": on an install that sets RETENTION_CLIMATE_DAYS the sweep
      // then summarises and deletes at the install's own age, and the screen
      // had no figure with which to say so. Both numbers come out of the very
      // function the sweep decides by, so the answer and the deletion cannot
      // drift apart.
      climateRetention: {
        installDays: climateWindowOf(null, null, this.retention.climateDays),
        appliesDays: climateWindowOf(null, user.retention, this.retention.climateDays),
      },
      // Each is offered only where it could actually send - which is what "the
      // screen says so" needs to be true of.
      pushPublicKey: pushAvailable(this.notifications) ? this.notifications.pushPublicKey : null,
      telegramAvailable: telegramAvailable(this.notifications),
      pushSubscribed,
      termsToAccept: this.termsToAccept(user),
      pendingEmail: (await this.emailChanges.findOne({ userId: user.id, expiresAt: { $gt: new Date() } }, { email: 1 }).lean())?.email ?? null,
      emailKept: await this.addressKept(user),
      layers: await layersOf(user.id, user.preferences.diary, {
        grows: this.grows,
        entries: this.entries,
        memberships: this.memberships,
        spaces: this.spaces,
      }),
    };
  }

  // ---------------------------------------------------------------------------
  // The shared half
  // ---------------------------------------------------------------------------

  private async create(account: {
    email: string;
    handle: string;
    password: string;
    isAdmin?: boolean;
    isActive: boolean;
    activationCode: string | null;
    termsAcceptance?: StoredUser['termsAcceptance'];
  }): Promise<StoredUser> {
    await this.claimEmail(account.email, null);
    await this.claimHandle(account.handle, null);

    return this.store({
      email: account.email,
      handle: account.handle,
      passwordHash: await hash(account.password, PASSWORD_ROUNDS),
      isAdmin: account.isAdmin ?? false,
      isActive: account.isActive,
      activationCode: account.activationCode,
      termsAcceptance: account.termsAcceptance ?? null,
    });
  }

  /** Everything not named here is the schema's default, which is where a new field's "none" is decided. */
  private async store(account: Partial<StoredUser> & { email: string; handle: string; passwordHash: string }): Promise<StoredUser> {
    const created = await this.users.create({ ...account, id: randomUUID() }).catch(nameTaken);
    return created.toObject<StoredUser>();
  }

  private async apply(id: string, changes: Partial<StoredUser> | Record<string, unknown>): Promise<StoredUser> {
    // A partial update that names no field is the account as it stands, and is
    // answered as such: an empty `$set` is a write the database refuses.
    if (Object.keys(changes).length === 0) return this.require(id);

    // A new address or username takes its key along; every write of either goes through here or `store`.
    const { email, handle } = changes;
    const keys = {
      ...(typeof email === 'string' ? { emailKey: nameKey(email) } : {}),
      ...(typeof handle === 'string' ? { handleKey: nameKey(handle) } : {}),
    };
    const updated = await this.users
      .findOneAndUpdate({ id }, { $set: { ...changes, ...keys } }, { returnDocument: 'after' })
      .lean()
      .catch(nameTaken);
    if (!updated) throw notFound('user_not_found', 'There is no account with that id.');

    return updated;
  }

  /**
   * An update without the names it does not change, and with the ones it does
   * checked. What an account already has stays its own whatever the rules have
   * become since, so it is not claimed again.
   */
  private async claimed<T extends { email?: string; handle?: string }>(id: string, body: T): Promise<T> {
    if (body.email === undefined && body.handle === undefined) return body;

    const account = await this.require(id);
    const changes = { ...body };
    if (body.email === account.email) delete changes.email;
    if (body.handle === account.handle) delete changes.handle;
    if (changes.email !== undefined) await this.claimEmail(changes.email, id);
    if (changes.handle !== undefined) await this.claimHandle(changes.handle, id);

    return changes;
  }

  /**
   * The two unique names, checked before they are written. The indexes are what
   * make them unique, and `nameTaken` words what they refuse in a race.
   */
  public async claimEmail(email: string, ownedBy: string | null): Promise<void> {
    if (await this.users.exists({ id: { $ne: ownedBy }, ...namedLike('email', email) })) throw emailTaken();
  }

  private async claimHandle(handle: string, ownedBy: string | null): Promise<void> {
    if (!handle.trim()) {
      const detail = 'A username cannot be empty.';
      throw unprocessable('handle_required', detail, [{ field: 'handle', code: 'required', detail }]);
    }
    if (!usernameFits(handle)) {
      const detail = `A username is made of the letters a-z, digits and . _ - and has at most ${USERNAME_MAX_LENGTH} characters.`;
      throw unprocessable('handle_invalid', detail, [{ field: 'handle', code: 'invalid_format', detail }]);
    }
    if (await this.users.exists({ id: { $ne: ownedBy }, ...namedLike('handle', handle) })) throw handleTaken();
  }

  /**
   * A handle for the account the install seeds, which names an address and not a
   * handle. The local part is the obvious reading of what the operator meant;
   * where that is taken or unusable, a suffix keeps the start-up from being the
   * thing that fails.
   */
  private async freeHandle(email: string): Promise<string> {
    const local = email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      // With room for the suffix.
      .slice(0, USERNAME_MAX_LENGTH - 9);
    const wanted = usernameFits(local) ? local : 'admin';
    const taken = await this.users.exists(namedLike('handle', wanted));

    return taken ? `${wanted}-${randomUUID().slice(0, 8)}` : wanted;
  }
}

const emailTaken = () => conflict('email_taken', 'There is already an account with that address.');
const handleTaken = () => conflict('handle_taken', 'That username is taken.');

/** Two requests at once can both find a name free; the index refuses the second write, and it is told what the first check would have said. */
const nameTaken = (error: unknown): never => {
  const field = duplicateField(error);
  if (field === 'email' || field === 'emailKey') throw emailTaken();
  if (field === 'handle' || field === 'handleKey') throw handleTaken();
  throw error;
};

/**
 * The one difference between the notification settings on the wire and the ones
 * in the database: an instant is an ISO string out there and a BSON date in
 * here. Everything else of them is the contract's shape unchanged, which is why
 * only the two instants are named.
 */
const stored = (settings: NotificationSettings): StoredNotificationSettings => ({
  channels: {
    email: settings.channels.email,
    telegram: settings.channels.telegram && { chatId: settings.channels.telegram.chatId, linkedAt: new Date(settings.channels.telegram.linkedAt) },
    webhook: settings.channels.webhook,
  },
  routing: settings.routing,
  quietHours: settings.quietHours,
  mutedUntil: settings.mutedUntil === null ? null : new Date(settings.mutedUntil),
});

/**
 * Whether the zone is now one a person picked. Changing it is picking it, and
 * so is saying so outright - keeping UTC on purpose. Once picked it stays
 * picked: a body that leaves the flag out is not a person un-choosing their zone.
 */
const zoneChosen = (current: StoredUser['preferences'], wanted: NonNullable<MeUpdate['preferences']>): boolean =>
  current.timezoneChosen === true || wanted.timezoneChosen === true || (wanted.timezone !== undefined && wanted.timezone !== current.timezone);
