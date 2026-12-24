import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import type { EntryKind, EntrySource } from '@fg2/shared-types/v1';
import { DataStoredInToken } from '@common/auth/auth.interface';
import { TokenService } from '@common/auth/token.service';
import { AccountsService } from '@modules/v1/account/accounts.service';
import { AccountMailService, activationMail, emailChangedMail, emailConfirmationMail, recoveryMail } from '@modules/v1/account/account-mail.service';
import { EmailChangeService } from '@modules/v1/account/email-change.service';
import { ApiTokensService } from '@modules/v1/api-tokens/api-tokens.service';
import { PasswordResetService } from '@modules/v1/account/password-reset.service';
import { SessionsService } from '@modules/v1/sessions/sessions.service';
import { ProblemException } from '@common/v1/problem';
import { namedLike, StoredUser } from '@database/schemas/v1/users.schema';
import { useV1TestDatabase } from './support/v1-database';

/**
 * The account and the session it is used to open.
 *
 * Both are a handful of queries and a pair of serialisers, and both decide
 * things that are only visible in the database: that a password is stored as a
 * hash and a recovery link only as the hash of what was mailed, that an
 * activation code is spent once, that revoking a session is what makes the next
 * renewal refuse. A stubbed model would only confirm that the spec and the
 * service agree on what to stub, so this runs against a real one.
 */

const PASSWORD = 'Passw0rd!test';
const NEW_PASSWORD = 'An0ther!pass';

const auth = {
  secretKey: 'unit-spec-secret',
  automationToken: 'unit-automation-token',
  requireActivation: false,
  enableSelfRegistration: false,
  selfRegistrationPassword: undefined,
  adminUsername: 'admin@test.invalid',
  adminPassword: 'Adm1n!pass',
  termsUrl: null as string | null,
};

const premium = { enforced: true, freeStillWidth: 0, freeRetention: false, freeStillDays: 0, freeTimelapseDays: 0, extendUrl: '', priceLabel: '' };

/** No install-wide climate window, which is what a server that has said nothing has. */
const retention = { climateDays: 0 };

const notifications = {
  pushPublicKey: null,
  pushPrivateKey: null,
  pushContact: null,
  telegramBotToken: null,
  telegramBotUsername: null,
  telegramWebhookSecret: null,
};

const mailed: { to: string; subject: string; text: string }[] = [];

// Each service reads one thing out of what is stubbed here: the transport's
// `send`, and the address of the app a recovery link leads into.
const app = { appUrlExternal: 'https://app.test.invalid' };
const mail = {
  send: jest.fn(async (message: { to: string; subject: string; text: string }) => {
    mailed.push(message);
    return undefined;
  }),
};

const database = useV1TestDatabase();
let accounts: AccountsService;
let resets: PasswordResetService;
let sessions: SessionsService;

const build = (termsUrl: string | null = null): void => {
  accounts = new AccountsService(
    database.users,
    database.pushSubscriptions,
    database.sessions,
    database.emailChanges,
    database.grows,
    database.entries,
    database.memberships,
    database.spaces,
    { ...auth, termsUrl },
    { ...premium },
    { ...notifications },
    { ...retention },
    database.media,
  );
  resets = new PasswordResetService(database.passwordResets, accounts, new AccountMailService(mail as never, app as never));
  sessions = new SessionsService(database.sessions, accounts, { ...auth });
};

const signUp = (prefix: string) => accounts.signUp(`${prefix}@test.invalid`, prefix, PASSWORD);

const refusal = async (action: () => unknown): Promise<ProblemException> => {
  try {
    await action();
  } catch (error) {
    return error as ProblemException;
  }
  throw new Error('It was allowed.');
};

beforeEach(async () => {
  await database.reset();
  mailed.length = 0;
  build();
});

describe('signing up', () => {
  it('stores the password as a hash and nothing readable', async () => {
    const user = await signUp('hashed');
    const stored = await database.users.findOne({ id: user.id }).select('+passwordHash').lean();

    expect(stored?.passwordHash).toBeDefined();
    expect(stored?.passwordHash).not.toContain(PASSWORD);
  });

  it('leaves every field the model names decided, rather than absent', async () => {
    const user = accounts.serialise(await signUp('defaults'));

    expect(user).toMatchObject({
      isAdmin: false,
      bio: null,
      avatarMediaId: null,
      publicProfile: false,
      // A shared view leaves the harvest weights and the plant counts out until the person shows them.
      privacy: { hideWeights: true, hideCounts: true },
      retention: { climateDays: null },
      deletionStartedAt: null,
    });
    expect(user.notifications.routing).toMatchObject({ alerts: [], warnings: [] });
    expect(user.preferences.timezone).toBe('UTC');
  });

  it('is active at once, with no code, where the install asks for no activation', async () => {
    const user = await signUp('open');

    expect(user.isActive).toBe(true);
    expect(user.activationCode).toBeNull();
  });

  it('is sent a code, and is not active until it is used, where the install asks for one', async () => {
    accounts = new AccountsService(
      database.users,
      database.pushSubscriptions,
      database.sessions,
      database.emailChanges,
      database.grows,
      database.entries,
      database.memberships,
      database.spaces,
      { ...auth, requireActivation: true },
      { ...premium },
      { ...notifications },
      { ...retention },
      database.media,
    );

    const user = await signUp('activating');
    expect(user.isActive).toBe(false);
    expect(user.activationCode).not.toBeNull();

    await accounts.activate(user.activationCode as string);
    expect((await accounts.byId(user.id))?.isActive).toBe(true);

    // Spent: the code is cleared with the account it activated.
    expect((await refusal(() => accounts.activate(user.activationCode as string))).problem.status).toBe(404);
  });

  it('refuses an address and a handle that are taken, each by its own name', async () => {
    await signUp('taken');

    expect((await refusal(() => accounts.signUp('taken@test.invalid', 'other', PASSWORD))).problem.code).toBe('email_taken');
    expect((await refusal(() => accounts.signUp('other@test.invalid', 'taken', PASSWORD))).problem.code).toBe('handle_taken');
  });
});

describe('a new password', () => {
  it('takes no address and no username another account has in another case', async () => {
    await accounts.signUp('Case.One@test.invalid', 'CaseOne', PASSWORD);
    const other = await accounts.signUp('case-two@test.invalid', 'casetwo', PASSWORD);

    expect((await refusal(() => accounts.signUp('case.one@TEST.invalid', 'free', PASSWORD))).problem.code).toBe('email_taken');
    expect((await refusal(() => accounts.signUp('free@test.invalid', 'caseone', PASSWORD))).problem.code).toBe('handle_taken');
    expect((await refusal(() => accounts.updateAsAdmin(other.id, { email: 'CASE.ONE@test.invalid' }))).problem.code).toBe('email_taken');
    expect((await refusal(() => accounts.updateOwn(other.id, { handle: 'CASEONE' }))).problem.code).toBe('handle_taken');
    // The case of one's own name is one's own to change.
    expect((await accounts.updateOwn(other.id, { handle: 'CaseTwo' })).handle).toBe('CaseTwo');
  });

  it('takes a new username of letters, digits and . _ - only, and leaves one from before the rule alone', async () => {
    const user = await signUp('ruled');

    for (const handle of ['a b', 'a/b?c#d', '<b>x</b>', '../me', '..', 'müller', ' ruled-2', 'x'.repeat(31)]) {
      const refused = await refusal(() => accounts.updateOwn(user.id, { handle }));
      expect([handle, refused.problem.code, refused.problem.errors[0]?.field]).toEqual([handle, 'handle_invalid', 'handle']);
      expect((await refusal(() => accounts.signUp('unruled@test.invalid', handle, PASSWORD))).problem.code).toBe('handle_invalid');
    }
    for (const handle of ['Ruled.2', '_x_', 'x'.repeat(30)]) expect((await accounts.updateOwn(user.id, { handle })).handle).toBe(handle);

    const old = 'Old Name / 1';
    await database.users.updateOne({ id: user.id }, { $set: { handle: old, handleKey: 'old name / 1' } });
    expect(await accounts.updateOwn(user.id, { handle: old, bio: 'Kept.' })).toMatchObject({ handle: old, bio: 'Kept.' });
    expect(await accounts.updateAsAdmin(user.id, { handle: old, isActive: true })).toMatchObject({ handle: old });
  });

  it('answers the second of two that ask for one name at once as taken', async () => {
    const outcomes = async (requests: Promise<unknown>[]) =>
      (await Promise.allSettled(requests)).map(one => (one.status === 'fulfilled' ? 'made' : (one.reason as ProblemException).problem.code)).sort();

    expect(
      await outcomes([accounts.signUp('race@test.invalid', 'race-a', PASSWORD), accounts.signUp('Race@test.invalid', 'race-b', PASSWORD)]),
    ).toEqual(['email_taken', 'made']);
    expect(
      await outcomes([accounts.signUp('race-c@test.invalid', 'race-c', PASSWORD), accounts.signUp('race-d@test.invalid', 'Race-C', PASSWORD)]),
    ).toEqual(['handle_taken', 'made']);

    const one = await accounts.signUp('race-e@test.invalid', 'race-e', PASSWORD);
    const two = await accounts.signUp('race-f@test.invalid', 'race-f', PASSWORD);
    expect(await outcomes([accounts.updateOwn(one.id, { handle: 'race-won' }), accounts.updateOwn(two.id, { handle: 'race-won' })])).toEqual([
      'handle_taken',
      'made',
    ]);
  });

  it('is refused under eight characters on sign-up, naming the field', async () => {
    const refused = await refusal(() => accounts.signUp('short@test.invalid', 'short', 'Sh0rt!x'));

    expect(refused.problem).toMatchObject({ status: 422, code: 'password_too_short', errors: [{ field: 'password' }] });
    expect(await database.users.countDocuments({ email: 'short@test.invalid' })).toBe(0);
  });

  it('is refused under eight characters when a recovery link sets it, and leaves the link unspent', async () => {
    const user = await signUp('short-reset');
    await resets.request(user.email);
    const token = mailed[0].text.match(/\/recover\/([\w-]+)/)?.[1] as string;

    expect((await refusal(() => resets.redeem(token, 'short'))).problem).toMatchObject({ status: 422, code: 'password_too_short' });
    await resets.redeem(token, NEW_PASSWORD);
    expect(await accounts.verify(user.email, NEW_PASSWORD)).not.toBeNull();
  });

  it("is not asked of a password an administrator sets, which is the operator's call", async () => {
    const made = await accounts.createAsAdmin({ email: 'made@test.invalid', handle: 'made', password: 'short' });
    expect(await accounts.verify(made.email, 'short')).not.toBeNull();

    const user = await signUp('reset-by-admin');
    await accounts.updateAsAdmin(user.id, { password: 'short' });
    expect(await accounts.verify(user.email, 'short')).not.toBeNull();
  });

  it('is not asked of a password signed in with, which may predate the rule', async () => {
    const user = await signUp('old-password');
    await accounts.setPassword(user.id, 'old');

    expect(await accounts.verify(user.email, 'old')).not.toBeNull();
  });
});

describe('the terms of use', () => {
  const TERMS = 'https://terms.test.invalid/terms?stand=2026-11';
  const NEWER = 'https://terms.test.invalid/terms?stand=2026-12';

  const signUpAccepting = (prefix: string) => accounts.signUp(`${prefix}@test.invalid`, prefix, PASSWORD, true);

  it('are neither asked for nor recorded where the install has none', async () => {
    const user = await signUp('no-terms');

    expect((await database.users.findOne({ id: user.id }).lean())?.termsAcceptance).toBeNull();
    expect((await accounts.serialiseMe(user)).termsToAccept).toBeNull();
    expect((await refusal(() => accounts.acceptTerms(user.id, TERMS))).problem).toMatchObject({ status: 409, code: 'no_terms' });
  });

  it('refuse a sign-up that does not accept them, naming the field', async () => {
    build(TERMS);

    const refused = await refusal(() => signUp('not-accepting'));
    expect(refused.problem).toMatchObject({ status: 422, code: 'terms_not_accepted', errors: [{ field: 'acceptTerms' }] });
    expect(await database.users.countDocuments({ email: 'not-accepting@test.invalid' })).toBe(0);
  });

  it('are recorded with the account that accepted them, by their address and the moment', async () => {
    build(TERMS);
    const before = Date.now();

    const user = await signUpAccepting('accepting');
    const stored = (await database.users.findOne({ id: user.id }).lean())?.termsAcceptance;

    expect(stored?.url).toBe(TERMS);
    expect(stored?.at.getTime()).toBeGreaterThanOrEqual(before);
    expect((await accounts.serialiseMe(user)).termsToAccept).toBeNull();
  });

  it('are asked again once their address changes, and only the address in force is taken', async () => {
    build(TERMS);
    const user = await signUpAccepting('changed-terms');

    build(NEWER);
    expect((await accounts.serialiseMe(await accounts.require(user.id))).termsToAccept).toBe(NEWER);

    // A tab opened before the change accepts nothing.
    expect((await refusal(() => accounts.acceptTerms(user.id, TERMS))).problem).toMatchObject({ status: 409, code: 'terms_changed' });

    const accepted = await accounts.acceptTerms(user.id, NEWER);
    expect(accepted.termsAcceptance?.url).toBe(NEWER);
    expect((await accounts.serialiseMe(accepted)).termsToAccept).toBeNull();
  });

  it('are asked of an account made before them or by an administrator, and never of an administrator', async () => {
    const plain = await signUp('before-terms');
    const made = await accounts.createAsAdmin({ email: 'made-terms@test.invalid', handle: 'made-terms', password: PASSWORD });
    const admin = await accounts.createAsAdmin({ email: 'admin-terms@test.invalid', handle: 'admin-terms', password: PASSWORD, isAdmin: true });
    build(TERMS);

    expect((await accounts.serialiseMe(plain)).termsToAccept).toBe(TERMS);
    expect((await accounts.serialiseMe(made)).termsToAccept).toBe(TERMS);
    expect((await accounts.serialiseMe(admin)).termsToAccept).toBeNull();
  });
});

describe('what is serialised', () => {
  it('hands an administrator the activation code and its owner nothing of the kind', async () => {
    accounts = new AccountsService(
      database.users,
      database.pushSubscriptions,
      database.sessions,
      database.emailChanges,
      database.grows,
      database.entries,
      database.memberships,
      database.spaces,
      { ...auth, requireActivation: true },
      { ...premium },
      { ...notifications },
      { ...retention },
      database.media,
    );
    const user = await signUp('serialised');

    expect(accounts.serialise(user).activationCode).not.toBeNull();
    expect(await accounts.serialiseMe(user)).not.toHaveProperty('activationCode');
  });

  it('tells the account what this install says about Premium and its channels', async () => {
    const user = await signUp('install');

    expect(await accounts.serialiseMe(user)).toMatchObject({
      premium: { enforced: true, extendUrl: null, priceLabel: null },
      pushPublicKey: null,
      telegramAvailable: false,
      pushSubscribed: false,
    });
  });

  it('says a browser of the account has subscribed to push, whichever browser it was', async () => {
    const user = await signUp('subscribed');
    await database.pushSubscriptions.create({
      id: 'sub-1',
      userId: user.id,
      endpoint: 'https://push.example/sub-1',
      keys: { p256dh: 'p', auth: 'a' },
      userAgent: null,
    });

    expect((await accounts.serialiseMe(user)).pushSubscribed).toBe(true);
  });

  it('answers instants as ISO strings, never as dates', async () => {
    const user = accounts.serialise(await signUp('instants'));

    expect(typeof user.createdAt).toBe('string');
    expect(new Date(user.createdAt).getTime()).not.toBeNaN();
  });

  /**
   * The privacy screen's menu offers "keep everything" and stores `null`, which
   * is "I have not said" rather than "for ever". On an install that sets a
   * window of its own the sweep then summarises and deletes at that age, and
   * the screen had nothing to say so with. These are the two figures it says it
   * with.
   */
  describe('what "keep everything" will really come to', () => {
    const withInstallWindow = (days: number): AccountsService =>
      new AccountsService(
        database.users,
        database.pushSubscriptions,
        database.sessions,
        database.emailChanges,
        database.grows,
        database.entries,
        database.memberships,
        database.spaces,
        { ...auth },
        { ...premium },
        { ...notifications },
        { climateDays: days },
        database.media,
      );

    it('names the install´s window, and does not let an account that named none be told its samples are kept for ever', async () => {
      const user = await signUp('install-window');
      const me = await withInstallWindow(365).serialiseMe(user);

      expect(me.retention.climateDays).toBeNull();
      expect(me.climateRetention).toEqual({ installDays: 365, appliesDays: 365 });
    });

    it('keeps everything only where the install keeps everything too', async () => {
      const user = await signUp('no-window');
      const me = await withInstallWindow(0).serialiseMe(user);

      expect(me.climateRetention).toEqual({ installDays: null, appliesDays: null });
    });

    it('does not cap what the account asked for: the install´s figure is a default and not a ceiling', async () => {
      const user = await signUp('longer-window');
      await database.users.updateOne({ id: user.id }, { $set: { retention: { climateDays: 730 } } });
      const stored = await database.users.findOne({ id: user.id }).lean<StoredUser>();

      const me = await withInstallWindow(365).serialiseMe(stored!);

      expect(me.climateRetention).toEqual({ installDays: 365, appliesDays: 730 });
    });
  });
});

describe('changing an account', () => {
  it('takes a whole object where the contract carries one, and reads its instants back as dates', async () => {
    const user = await signUp('settings');
    const mutedUntil = '2026-07-01T12:00:00.000Z';

    const updated = await accounts.updateOwn(user.id, {
      privacy: { hideWeights: true, hideCounts: false },
      notifications: {
        channels: { email: 'somewhere@test.invalid', telegram: null, webhook: null },
        routing: { alerts: ['email'], warnings: [], tasks: [], plan: [], weekly_timelapse: [] },
        quietHours: { fromMinute: 1320, toMinute: 420 },
        mutedUntil,
      },
    });

    expect(updated.notifications.mutedUntil).toBeInstanceOf(Date);
    expect(await accounts.serialiseMe(updated)).toMatchObject({
      privacy: { hideWeights: true, hideCounts: false },
      notifications: { channels: { email: 'somewhere@test.invalid' }, mutedUntil },
    });
  });

  /**
   * Every account starts on UTC, and every migrated one was given it, because
   * the old cloud never knew a zone. Whether a person has picked the zone since
   * is what lets the app adopt the device's zone once rather than on every
   * sign-in - and never over a zone somebody chose, UTC included.
   */
  it('says whether the zone was picked: not at first, then for good once it is changed or kept on purpose', async () => {
    const user = await signUp('zone');
    const units = { temperature: 'celsius' as const, weight: 'grams' as const, volume: 'liters' as const };
    expect((await accounts.serialiseMe(user)).preferences.timezoneChosen).toBe(false);

    const unitsOnly = await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'UTC', timezoneChosen: false } });
    expect(unitsOnly.preferences.timezoneChosen).toBe(false);

    const moved = await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'Europe/Berlin' } });
    expect(moved.preferences.timezoneChosen).toBe(true);

    const back = await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'Europe/Berlin', timezoneChosen: false } });
    expect(back.preferences.timezoneChosen).toBe(true);

    const kept = await signUp('zone-kept');
    const onPurpose = await accounts.updateOwn(kept.id, { preferences: { units, locale: 'en', timezone: 'UTC', timezoneChosen: true } });
    expect(onPurpose.preferences.timezoneChosen).toBe(true);
  });

  /**
   * "Later" on the notice that no channel carries the critical alarms is the
   * account's, so it holds on every browser - and a write that sends the
   * preferences back for another reason, as a change of units does, does not
   * bring the notice back early.
   */
  it('keeps the date "Later" put the notice away until, through writes that leave it out, until it is cleared', async () => {
    const user = await signUp('later');
    const units = { temperature: 'celsius' as const, weight: 'grams' as const, volume: 'liters' as const };
    const notifyLaterUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    expect((await accounts.serialiseMe(user)).preferences.notifyLaterUntil).toBeNull();

    const later = await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'UTC', notifyLaterUntil } });
    expect(later.preferences.notifyLaterUntil).toBeInstanceOf(Date);
    expect((await accounts.serialiseMe(later)).preferences.notifyLaterUntil).toBe(notifyLaterUntil);

    const unitsOnly = await accounts.updateOwn(user.id, {
      preferences: { units: { ...units, temperature: 'fahrenheit' }, locale: 'en', timezone: 'UTC' },
    });
    expect((await accounts.serialiseMe(unitsOnly)).preferences.notifyLaterUntil).toBe(notifyLaterUntil);

    const cleared = await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'UTC', notifyLaterUntil: null } });
    expect((await accounts.serialiseMe(cleared)).preferences.notifyLaterUntil).toBeNull();
  });

  /**
   * The shape of the app the person was last told about. Like the diary answer
   * it is the app's to set and every other screen's to leave alone: a units
   * change sends the preferences back without it, and must not make the app
   * explain the same change a second time.
   */
  it('keeps the shape of the app last shown, through writes that leave it out', async () => {
    const user = await signUp('layout');
    const units = { temperature: 'celsius' as const, weight: 'grams' as const, volume: 'liters' as const };
    expect((await accounts.serialiseMe(user)).preferences.layoutSeen).toBeNull();

    const seen = await accounts.updateOwn(user.id, {
      preferences: { units, locale: 'en', timezone: 'UTC', layoutSeen: { diary: false, places: true } },
    });
    expect((await accounts.serialiseMe(seen)).preferences.layoutSeen).toEqual({ diary: false, places: true });

    const unitsOnly = await accounts.updateOwn(user.id, {
      preferences: { units: { ...units, temperature: 'fahrenheit' }, locale: 'en', timezone: 'UTC' },
    });
    expect((await accounts.serialiseMe(unitsOnly)).preferences.layoutSeen).toEqual({ diary: false, places: true });

    const grown = await accounts.updateOwn(user.id, {
      preferences: { units, locale: 'en', timezone: 'UTC', layoutSeen: { diary: true, places: true } },
    });
    expect((await accounts.serialiseMe(grown)).preferences.layoutSeen).toEqual({ diary: true, places: true });
  });

  /**
   * A first sign-in writes two preferences of its own in the same second: the
   * zone it adopts and the shape of the app it showed. Each names only its own
   * field, and neither may take the other back - a zone lost this way left the
   * account on UTC for good, because it then counted as picked.
   */
  it('keeps a zone adopted in the same moment as another preference is written', async () => {
    const user = await signUp('race');

    await Promise.all([
      accounts.updateOwn(user.id, { preferences: { timezone: 'Europe/Berlin', timezoneChosen: true } }),
      accounts.updateOwn(user.id, { preferences: { layoutSeen: { diary: true, places: false } } }),
      accounts.updateOwn(user.id, { preferences: { diary: 'on' } }),
    ]);

    const after = await accounts.serialiseMe(await accounts.require(user.id));
    expect(after.preferences).toMatchObject({
      timezone: 'Europe/Berlin',
      timezoneChosen: true,
      layoutSeen: { diary: true, places: false },
      diary: 'on',
      locale: user.preferences.locale,
    });
    expect(after.preferences.units).toEqual(accounts.serialise(user).preferences.units);
  });

  it('answers the account as it stands when the body names no field', async () => {
    const user = await signUp('unchanged');

    expect((await accounts.updateOwn(user.id, {})).handle).toBe('unchanged');
    expect((await accounts.updateAsAdmin(user.id, {})).handle).toBe('unchanged');
  });

  it('lets an account keep its own handle and refuses somebody else´s', async () => {
    const mine = await signUp('mine');
    await signUp('yours');

    await expect(accounts.updateOwn(mine.id, { handle: 'mine' })).resolves.toBeDefined();
    expect((await refusal(() => accounts.updateOwn(mine.id, { handle: 'yours' }))).problem.code).toBe('handle_taken');
  });

  it('changes the handle to a free one and refuses an empty one', async () => {
    const user = await signUp('before');

    expect((await accounts.updateOwn(user.id, { handle: 'after' })).handle).toBe('after');
    expect((await refusal(() => accounts.updateOwn(user.id, { handle: '  ' }))).problem.code).toBe('handle_required');
  });

  it('hashes a password an administrator sets, and signs in with it', async () => {
    const user = await signUp('reset-by-admin');

    await accounts.updateAsAdmin(user.id, { password: NEW_PASSWORD });

    expect(await accounts.verify(user.email, NEW_PASSWORD)).not.toBeNull();
    expect(await accounts.verify(user.email, PASSWORD)).toBeNull();
  });
});

/**
 * Whether the grow diary is laid over the climate. A grower with one device who
 * has never written a line is shown the climate alone; whoever has used the
 * diary keeps it; and what somebody answered outright wins over either, on
 * every device they sign in on.
 */
describe('the diary layer', () => {
  const units = { temperature: 'celsius' as const, weight: 'grams' as const, volume: 'liters' as const };
  const layersOf = async (id: string) => (await accounts.serialiseMe((await database.users.findOne({ id }).lean<StoredUser>())!)).layers;

  const grow = (ownerId: string, over: Record<string, unknown> = {}) =>
    database.grows.create({
      id: `grow-${ownerId}`,
      ownerId,
      name: 'Spring run',
      type: 'photoperiod',
      phases: [],
      placements: [],
      slug: `spring-${ownerId}`,
      startedAt: new Date('2026-05-01T08:00:00.000Z'),
      endedAt: null,
      ...over,
    });

  const line = (authorId: string, kind: EntryKind, source: EntrySource = 'human') =>
    database.entries.create({
      id: `entry-${authorId}-${kind}-${source}`,
      createdAt: new Date(),
      kind,
      occurredAt: new Date(),
      source,
      authorId,
      growId: null,
      spaceId: 'space-1',
      deviceId: null,
      plantIds: [],
      values: { kind },
      mediaIds: [],
    });

  it('is off for an account that has kept no diary and said nothing about it', async () => {
    const user = await signUp('climate-only');

    expect((await accounts.serialiseMe(user)).preferences.diary).toBeNull();
    expect(await layersOf(user.id)).toEqual({ diary: false });
  });

  it('comes on with a grow of the account´s own, an ended one included', async () => {
    const user = await signUp('ended-grow');
    await grow(user.id, { endedAt: new Date('2026-08-01T08:00:00.000Z') });

    expect(await layersOf(user.id)).toEqual({ diary: true });
  });

  it('comes on with a line the account wrote itself, and not with a step-in or what a machine wrote', async () => {
    const user = await signUp('wrote');
    await line(user.id, 'visit');
    await line(user.id, 'note', 'device');
    expect(await layersOf(user.id)).toEqual({ diary: false });

    await line(user.id, 'note');
    expect(await layersOf(user.id)).toEqual({ diary: true });
  });

  it('is not turned on by a CO2 cylinder written down, which is a measurement of the device´s, and is by any other', async () => {
    const user = await signUp('cylinder');
    const measured = (...keys: string[]) =>
      database.entries.updateOne(
        { authorId: user.id },
        { $set: { values: { kind: 'measurement', readings: keys.map(key => ({ key, value: 6, plantId: null })) } } },
      );
    await line(user.id, 'measurement');
    await measured('co2FillingInitial', 'co2FillingRest');
    expect(await layersOf(user.id)).toEqual({ diary: false });

    await measured('co2FillingInitial', 'ph');
    expect(await layersOf(user.id)).toEqual({ diary: true });
  });

  it('is not turned on by somebody else´s grow', async () => {
    const user = await signUp('neighbour');
    await grow('somebody-else');

    expect(await layersOf(user.id)).toEqual({ diary: false });
  });

  it('comes on with a grow standing in a place the account was let into, and in a room it was let into', async () => {
    const guest = await signUp('guest');
    await database.memberships.create({ id: 'membership-guest', spaceId: 'shared-tent', userId: guest.id, role: 'can_log' });
    expect(await layersOf(guest.id)).toEqual({ diary: false });

    await grow('host', {
      placements: [{ id: 'placement-host', spaceId: 'shared-tent', plantIds: null, startedAt: new Date('2026-05-01T08:00:00.000Z'), endedAt: null }],
    });
    expect(await layersOf(guest.id)).toEqual({ diary: true });

    const roomGuest = await signUp('room-guest');
    await database.memberships.create({ id: 'membership-room-guest', spaceId: 'grow-room', userId: roomGuest.id, role: 'can_log' });
    await database.spaces.create({ id: 'tent-in-room', ownerId: 'room-host', kind: 'tent', name: 'Tent in the room', roomId: 'grow-room' });
    await grow('room-host', {
      placements: [
        { id: 'placement-room-host', spaceId: 'tent-in-room', plantIds: null, startedAt: new Date('2026-05-01T08:00:00.000Z'), endedAt: null },
      ],
    });
    expect(await layersOf(roomGuest.id)).toEqual({ diary: true });
  });

  it('takes an answer over what the account did, in both directions', async () => {
    const user = await signUp('answered');
    await grow(user.id);

    await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'UTC', diary: 'off' } });
    expect(await layersOf(user.id)).toEqual({ diary: false });

    const unused = await signUp('asked-for-it');
    await accounts.updateOwn(unused.id, { preferences: { units, locale: 'en', timezone: 'UTC', diary: 'on' } });
    expect(await layersOf(unused.id)).toEqual({ diary: true });
  });

  it('keeps the answer through a change that leaves it out, and forgets it only when told to', async () => {
    const user = await signUp('kept-answer');
    await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'UTC', diary: 'off' } });

    const unitsOnly = await accounts.updateOwn(user.id, { preferences: { units: { ...units, weight: 'ounces' }, locale: 'en', timezone: 'UTC' } });
    expect(accounts.serialise(unitsOnly).preferences.diary).toBe('off');

    const forgotten = await accounts.updateOwn(user.id, { preferences: { units, locale: 'en', timezone: 'UTC', diary: null } });
    expect(accounts.serialise(forgotten).preferences.diary).toBeNull();
  });
});

/**
 * A webhook with no headers of its own is the ordinary one - somebody pastes a
 * URL from their home automation and types nothing else - and its empty map has
 * to survive both the write and the read. Mongoose leaves an empty object out
 * of the document unless the schema says otherwise, and every read of an
 * account here is a lean one, which carries what the row carries rather than
 * what the schema would have defaulted; the contract meanwhile declares the map
 * required. The account that saved such a webhook was handed back a shape its
 * own app could not read, and lost the screen that holds the switch for turning
 * the webhook off again.
 */
describe('a webhook saved with no headers of its own', () => {
  const hook = { url: 'https://home.test.invalid/hook', method: 'POST' } as const;

  const save = (id: string, headers: Record<string, string>) =>
    accounts.updateOwn(id, {
      notifications: {
        channels: { email: null, telegram: null, webhook: { ...hook, headers } },
        routing: { alerts: [], warnings: [], tasks: [], plan: [], weekly_timelapse: [] },
        quietHours: null,
        mutedUntil: null,
      },
    });

  it('is stored with the empty map rather than with no headers at all', async () => {
    const user = await signUp('webhook-empty');
    await save(user.id, {});

    const stored = await database.users.findOne({ id: user.id }).lean();
    expect(stored?.notifications.channels.webhook).toEqual({ ...hook, headers: {} });
  });

  it('keeps the headers that were typed, which is the same write', async () => {
    const user = await signUp('webhook-headers');
    await save(user.id, { Authorization: 'Bearer x' });

    const stored = await database.users.findOne({ id: user.id }).lean();
    expect(stored?.notifications.channels.webhook).toEqual({ ...hook, headers: { Authorization: 'Bearer x' } });
  });

  it('is answered whole although the row it was read from has no headers', async () => {
    const user = await signUp('webhook-headerless');
    // Written through the driver rather than through the model, because that is
    // the shape of every row stored before the schema was told to keep the map,
    // and those rows are not rewritten by anything.
    await database.users.collection.updateOne({ id: user.id }, { $set: { 'notifications.channels.webhook': hook } });

    const read = (await accounts.byId(user.id)) as StoredUser;
    expect(accounts.serialise(read).notifications.channels.webhook).toEqual({ ...hook, headers: {} });
  });
});

describe('what an account may name', () => {
  const channels = (over: Record<string, unknown>) => ({
    notifications: {
      channels: { email: null, telegram: null, webhook: null, ...over },
      routing: { alerts: [], warnings: [], tasks: [], plan: [], weekly_timelapse: [] },
      quietHours: null,
      mutedUntil: null,
    },
  });
  const picture = (over: Record<string, unknown>) =>
    database.media.create({ kind: 'photo', mime: 'image/jpeg', bytes: 1, capturedAt: new Date(), ...over } as never);

  it('is a picture it uploaded as its face, and no photo of a diary, nobody else´s and no camera´s', async () => {
    const user = await signUp('faced');
    const other = await signUp('faced-other');
    await picture({ id: 'own-picture', kind: 'avatar', uploadedBy: user.id });
    await picture({ id: 'own-photo', uploadedBy: user.id, growId: 'grow-of-a-host' });
    await picture({ id: 'other-picture', kind: 'avatar', uploadedBy: other.id });
    await picture({ id: 'camera-picture', kind: 'still', cameraId: 'camera-1' });

    for (const avatarMediaId of ['other-picture', 'own-photo', 'camera-picture', 'no-picture']) {
      expect((await refusal(() => accounts.updateOwn(user.id, { avatarMediaId }))).problem).toMatchObject({ status: 422, code: 'avatar_not_own' });
    }
    expect((await accounts.updateOwn(user.id, { avatarMediaId: 'own-picture' })).avatarMediaId).toBe('own-picture');
    expect((await accounts.updateOwn(user.id, { avatarMediaId: null })).avatarMediaId).toBeNull();
  });

  it('is the Telegram chat it linked, which stays or goes - and no other, nor that one once it is gone', async () => {
    const user = await signUp('chatting');
    const linkedAt = new Date('2026-06-01T10:00:00.000Z');
    const chat = (chatId: string) => channels({ telegram: { chatId, linkedAt: '2026-12-01T00:00:00.000Z' } });

    expect((await refusal(() => accounts.updateOwn(user.id, chat('4711')))).problem).toMatchObject({ status: 422, code: 'telegram_not_linked' });

    await database.users.updateOne({ id: user.id }, { $set: { 'notifications.channels.telegram': { chatId: '815', linkedAt } } });
    expect((await refusal(() => accounts.updateOwn(user.id, chat('4711')))).problem.code).toBe('telegram_not_linked');
    expect((await accounts.updateOwn(user.id, chat('815'))).notifications.channels.telegram).toMatchObject({ chatId: '815', linkedAt });

    expect((await accounts.updateOwn(user.id, channels({}))).notifications.channels.telegram).toBeNull();
    expect((await refusal(() => accounts.updateOwn(user.id, chat('815')))).problem.code).toBe('telegram_not_linked');
  });

  it('is so many addresses for its alarms in a day, its login and one already named not counted', async () => {
    const user = await signUp('addressed');
    const name = (email: string) => accounts.updateOwn(user.id, channels({ email }));

    for (const number of [1, 2, 3, 4, 5]) await name(`alarms-${number}@test.invalid`);

    expect((await refusal(() => name('alarms-6@test.invalid'))).problem).toMatchObject({ status: 429, code: 'too_many_addresses' });
    expect((await name('alarms-1@test.invalid')).notifications.channels.email).toBe('alarms-1@test.invalid');
    expect((await name(user.email)).notifications.channels.email).toBe(user.email);
  });
});

/**
 * The one tap that mails critical alarms to the login address. It is the only
 * way that address becomes a notification address untyped, so what it may
 * touch is narrow: the mail address where there is none, and mail on the
 * critical row. Everything else the person set stays as they set it.
 */
describe('critical alarms by mail, in one tap', () => {
  it('names the login address and routes critical alarms to it, and nothing else', async () => {
    const user = await signUp('one-tap');

    const tapped = accounts.serialise(await accounts.mailAlarms(user.id));

    expect(tapped.notifications.channels).toEqual({ email: 'one-tap@test.invalid', telegram: null, webhook: null });
    expect(tapped.notifications.routing).toMatchObject({ alerts: ['email'], warnings: [], tasks: [], plan: [], weekly_timelapse: [] });
    expect(mailed).toEqual([]);
  });

  it('keeps an address and a routing the person already set, and changes nothing when asked twice', async () => {
    const user = await signUp('one-tap-kept');
    await accounts.updateOwn(user.id, {
      notifications: {
        channels: { email: 'elsewhere@test.invalid', telegram: null, webhook: null },
        routing: { alerts: ['push'], warnings: ['email'], tasks: [], plan: [], weekly_timelapse: [] },
        quietHours: { fromMinute: 1320, toMinute: 420 },
        mutedUntil: null,
      },
    });

    await accounts.mailAlarms(user.id);
    const twice = accounts.serialise(await accounts.mailAlarms(user.id));

    expect(twice.notifications.channels.email).toBe('elsewhere@test.invalid');
    expect(twice.notifications.routing).toMatchObject({ alerts: ['push', 'email'], warnings: ['email'] });
    expect(twice.notifications.quietHours).toEqual({ fromMinute: 1320, toMinute: 420 });
  });
});

describe('what else can call on an account, in the same tap', () => {
  /**
   * A grower without a device has nothing that raises a critical alarm: what
   * calls on them is a reminder that is due and a camera that stopped. The tap
   * routes the rows the app names, and still names no address but the login.
   */
  it('routes the rows it is asked to, and only those', async () => {
    const user = await signUp('one-tap-rows');

    const tapped = accounts.serialise(await accounts.mailAlarms(user.id, ['tasks', 'warnings']));

    expect(tapped.notifications.channels.email).toBe('one-tap-rows@test.invalid');
    expect(tapped.notifications.routing).toMatchObject({ alerts: [], warnings: ['email'], tasks: ['email'], plan: [], weekly_timelapse: [] });
  });
});

describe('signing in', () => {
  it('answers the same nothing for a wrong password and for an address with no account', async () => {
    const user = await signUp('verify');

    expect(await accounts.verify(user.email, PASSWORD)).not.toBeNull();
    expect(await accounts.verify(user.email, 'wrong')).toBeNull();
    expect(await accounts.verify('nobody@test.invalid', PASSWORD)).toBeNull();
  });

  it('takes the address in any case, by an index', async () => {
    const user = await accounts.signUp('Signs.In@test.invalid', 'signs-in', PASSWORD);

    for (const typed of ['Signs.In@test.invalid', 'signs.in@test.invalid', 'SIGNS.IN@TEST.INVALID']) {
      expect((await accounts.verify(typed, PASSWORD))?.id).toBe(user.id);
    }
    const plan = JSON.stringify(await database.users.find(namedLike('email', 'signs.in@test.invalid')).explain('queryPlanner'));
    expect(plan).toContain('emailKey_1');
    expect(plan).not.toContain('COLLSCAN');
  });

  it('refuses an account that has not been activated, and says which it is', async () => {
    accounts = new AccountsService(
      database.users,
      database.pushSubscriptions,
      database.sessions,
      database.emailChanges,
      database.grows,
      database.entries,
      database.memberships,
      database.spaces,
      { ...auth, requireActivation: true },
      { ...premium },
      { ...notifications },
      { ...retention },
      database.media,
    );
    sessions = new SessionsService(database.sessions, accounts, { ...auth }, new AccountMailService(mail as never, app as never));

    const user = await signUp('inactive');
    mailed.length = 0;

    expect((await refusal(() => sessions.logIn(user.email, PASSWORD, false, null))).problem.code).toBe('account_not_activated');
    // The right password is proof enough to be sent the code again; a second try at once sends nothing more.
    expect(mailed).toHaveLength(1);
    expect(mailed[0]).toMatchObject({ to: user.email });
    expect(mailed[0].text).toContain(`/activate/${user.activationCode}`);
    await refusal(() => sessions.logIn(user.email, PASSWORD, false, null));
    expect(mailed).toHaveLength(1);
    // A wrong password learns nothing and is sent nothing.
    expect((await refusal(() => sessions.logIn(user.email, 'not the password', false, null))).problem.code).toBe('credentials_wrong');
    expect(mailed).toHaveLength(1);
  });

  /** Whether an account is on is the administrator's decision once they have made it. */
  it('tells an account an administrator switched off that it is switched off, and no code lets it back in', async () => {
    const user = await signUp('switched-off');
    await database.users.updateOne({ id: user.id }, { $set: { activationCode: 'still-in-the-mailbox' } });
    await accounts.updateAsAdmin(user.id, { isActive: false });
    mailed.length = 0;

    expect((await database.users.findOne({ id: user.id }).lean())?.activationCode).toBeNull();
    expect((await refusal(() => sessions.logIn(user.email, PASSWORD, false, null))).problem).toMatchObject({
      status: 403,
      code: 'account_deactivated',
    });
    expect(mailed).toEqual([]);
  });

  it('writes a row that can be listed, and three tokens that say the same about who is asking', async () => {
    const user = await signUp('opened');

    const result = await sessions.logIn(user.email, PASSWORD, false, 'a browser');

    expect(result.user).toEqual({ id: user.id, handle: 'opened', isAdmin: false, isDemo: false });
    expect((await database.sessions.findOne({ id: result.sessionId }).lean())?.userAgent).toBe('a browser');

    for (const token of [result.userToken, result.refreshToken, result.mediaToken]) {
      const claims = jwt.verify(token.token, auth.secretKey) as Record<string, unknown>;
      expect(claims.user_id).toBe(user.id);
      expect(claims.session_id).toBe(result.sessionId);
    }
  });

  it('opens the demo without an account, and marks the tokens as one', async () => {
    const result = await sessions.openDemo(null);

    expect(result.user.isDemo).toBe(true);
    expect((jwt.verify(result.userToken.token, auth.secretKey) as Record<string, unknown>).is_demo).toBe(true);
  });

  it('trades the install´s own token for an administrator, and nothing else for anything else', async () => {
    const claims = jwt.verify(sessions.automation(auth.automationToken).userToken.token, auth.secretKey) as Record<string, unknown>;
    expect(claims.is_admin).toBe(true);

    expect((await refusal(() => sessions.automation('unit-automation-token-x'))).problem.status).toBe(401);
    expect((await refusal(() => sessions.automation('unit-automation'))).problem.status).toBe(401);
  });
});

describe('a session over its life', () => {
  it('renews from the row, and refuses once the row has been revoked', async () => {
    const user = await signUp('renewed');
    const opened = await sessions.logIn(user.email, PASSWORD, false, null);

    const renewed = await sessions.refresh(opened.refreshToken.token);
    expect((jwt.verify(renewed.refreshToken.token, auth.secretKey) as Record<string, unknown>).session_id).toBe(opened.sessionId);

    await sessions.revoke(user.id, opened.sessionId);
    expect((await refusal(() => sessions.refresh(renewed.refreshToken.token))).problem.code).toBe('session_gone');
  });

  it('refuses a user token where a refresh token is asked for', async () => {
    const user = await signUp('wrong-token');
    const opened = await sessions.logIn(user.email, PASSWORD, false, null);

    expect((await refusal(() => sessions.refresh(opened.userToken.token))).problem.code).toBe('token_invalid');
  });

  it('lists the caller´s own sessions, newest use first, a page at a time', async () => {
    const user = await signUp('lister');
    const stranger = await signUp('not-the-lister');
    await sessions.logIn(stranger.email, PASSWORD, false, null);

    const opened = [];
    for (const label of ['one', 'two', 'three']) {
      opened.push(await sessions.logIn(user.email, PASSWORD, false, label));
    }

    const first = await sessions.list(user.id, { limit: 2 });
    expect(first.items.length).toBe(2);
    expect(first.nextCursor).not.toBeNull();

    const second = await sessions.list(user.id, { limit: 2, cursor: first.nextCursor as string });
    const listed = [...first.items, ...second.items].map(row => row.id);

    expect(listed.sort()).toEqual(opened.map(row => row.sessionId).sort());
    expect(second.nextCursor).toBeNull();
  });

  it('ends nobody else´s session', async () => {
    const user = await signUp('owner-of-a-session');
    const stranger = await signUp('stranger-to-it');
    const opened = await sessions.logIn(user.email, PASSWORD, false, null);

    expect((await refusal(() => sessions.revoke(stranger.id, opened.sessionId))).problem.status).toBe(404);
    expect(await database.sessions.countDocuments({ id: opened.sessionId })).toBe(1);
  });
});

describe('recovering a password', () => {
  it('stores only the hash of what it mailed, and spends it once', async () => {
    const user = await signUp('recovering');

    await resets.request(user.email);
    const token = mailed[0].text.match(/\/recover\/([\w-]+)/)?.[1] as string;

    const stored = await database.passwordResets.findOne({ userId: user.id }).select('+tokenHash').lean();
    expect(stored?.tokenHash).not.toContain(token);

    await resets.redeem(token, NEW_PASSWORD);
    expect(await accounts.verify(user.email, NEW_PASSWORD)).not.toBeNull();

    expect((await refusal(() => resets.redeem(token, 'third!Password'))).problem.code).toBe('reset_unknown');
  });

  it('mails the code beside the link, so it can be typed on another device', async () => {
    const user = await signUp('typed');

    await resets.request(user.email);
    const token = mailed[0].text.match(/\/recover\/([\w-]+)/)?.[1] as string;

    expect(mailed[0].to).toBe(user.email);
    expect(mailed[0].text).toContain(`https://app.test.invalid/recover/${token}`);
    expect(mailed[0].text.split('\n')).toContain(token);
  });

  it('mails the address the account has, however the one asked for was typed', async () => {
    await accounts.signUp('Reset.Me@test.invalid', 'reset-me', PASSWORD);
    mailed.length = 0;

    await resets.request('reset.me@test.invalid');
    expect(mailed.map(mail => mail.to)).toEqual(['Reset.Me@test.invalid']);
  });

  it('mails nothing, and says nothing, for an address with no account here', async () => {
    await resets.request('nobody@test.invalid');

    expect(mailed).toEqual([]);
    expect(await database.passwordResets.countDocuments({})).toBe(0);
  });

  it('retires a link that was asked for and never used, when the password changes anyway', async () => {
    const user = await signUp('changed-instead');

    await resets.request(user.email);
    await accounts.setPassword(user.id, NEW_PASSWORD);
    await resets.retire(user.id);

    expect(await database.passwordResets.countDocuments({ userId: user.id })).toBe(0);
  });
});

describe('moving the login address', () => {
  const changesWith = (requireActivation: boolean): EmailChangeService =>
    new EmailChangeService(
      database.emailChanges,
      accounts,
      resets,
      new AccountMailService(mail as never, app as never),
      { ...auth, requireActivation },
      new ApiTokensService(database.apiTokens, database.apiTokenCodes, { apiUrlExternal: undefined, appUrlExternal: null } as never, {} as never),
    );

  const codeIn = (text: string): string => text.match(/\/confirm-email\/([\w-]+)/)?.[1] as string;

  describe('where the install confirms nothing', () => {
    it('moves at once, signs in with the new address only, and tells the old one', async () => {
      const user = await signUp('mover');
      const here = await sessions.logIn(user.email, PASSWORD, false, null);
      const elsewhere = await sessions.logIn(user.email, PASSWORD, false, null);

      const moved = await changesWith(false).request(user.id, here.sessionId, { currentPassword: PASSWORD, email: 'moved@test.invalid' });

      expect(moved.email).toBe('moved@test.invalid');
      expect(await accounts.verify('moved@test.invalid', PASSWORD)).not.toBeNull();
      expect(await accounts.verify(user.email, PASSWORD)).toBeNull();
      // Every other browser is signed out; the one that asked stays.
      expect(await database.sessions.exists({ id: here.sessionId })).not.toBeNull();
      expect(await database.sessions.exists({ id: elsewhere.sessionId })).toBeNull();
      expect(mailed).toHaveLength(1);
      expect(mailed[0]).toMatchObject({ to: user.email });
      expect(mailed[0].text).toContain('moved@test.invalid');
      expect((await accounts.serialiseMe(moved)).pendingEmail).toBeNull();
    });

    it('retires a recovery link that was mailed to the old address', async () => {
      const user = await signUp('retired-link');
      await resets.request(user.email);

      await changesWith(false).request(user.id, null, { currentPassword: PASSWORD, email: 'retired-link-new@test.invalid' });

      expect(await database.passwordResets.countDocuments({ userId: user.id })).toBe(0);
    });

    it('takes alarms that went to the login address along, and leaves an address typed by hand', async () => {
      const along = await signUp('alarms-along');
      await accounts.mailAlarms(along.id);
      const typed = await signUp('alarms-typed');
      await database.users.updateOne({ id: typed.id }, { $set: { 'notifications.channels.email': 'elsewhere@test.invalid' } });

      await changesWith(false).request(along.id, null, { currentPassword: PASSWORD, email: 'alarms-along-new@test.invalid' });
      await changesWith(false).request(typed.id, null, { currentPassword: PASSWORD, email: 'alarms-typed-new@test.invalid' });

      expect((await accounts.require(along.id)).notifications.channels.email).toBe('alarms-along-new@test.invalid');
      expect((await accounts.require(typed.id)).notifications.channels.email).toBe('elsewhere@test.invalid');
    });
  });

  describe('what is refused', () => {
    it('a wrong password, an address that is already this one, and one another account has', async () => {
      const user = await signUp('refused');
      await signUp('taken');
      const changes = changesWith(false);

      expect((await refusal(() => changes.request(user.id, null, { currentPassword: 'wrong', email: 'x@test.invalid' }))).problem.code).toBe(
        'current_password_wrong',
      );
      const same = await refusal(() => changes.request(user.id, null, { currentPassword: PASSWORD, email: 'REFUSED@test.invalid' }));
      expect(same.problem).toMatchObject({ status: 422, code: 'email_unchanged', errors: [{ field: 'email' }] });
      const taken = await refusal(() => changes.request(user.id, null, { currentPassword: PASSWORD, email: 'taken@test.invalid' }));
      expect(taken.problem).toMatchObject({ status: 409, code: 'email_taken' });

      expect((await accounts.require(user.id)).email).toBe(user.email);
      expect(mailed).toEqual([]);
    });

    it('any change to the account the install names, which a restart would otherwise seed again', async () => {
      await accounts.onModuleInit();
      const admin = (await accounts.byEmail(auth.adminUsername)) as StoredUser;

      const kept = await refusal(() =>
        changesWith(false).request(admin.id, null, { currentPassword: auth.adminPassword, email: 'other-admin@test.invalid' }),
      );

      expect(kept.problem).toMatchObject({ status: 409, code: 'admin_address_kept' });
      expect((await accounts.serialiseMe(admin)).emailKept).toBe(true);
      expect((await accounts.serialiseMe(await signUp('not-kept'))).emailKept).toBe(false);
    });
  });

  describe('where the install confirms addresses', () => {
    it('waits for the code mailed to the new address, keeping the old one until then', async () => {
      const user = await signUp('confirming');
      const here = await sessions.logIn(user.email, PASSWORD, false, null);
      const elsewhere = await sessions.logIn(user.email, PASSWORD, false, null);
      const changes = changesWith(true);

      const waiting = await changes.request(user.id, here.sessionId, { currentPassword: PASSWORD, email: 'confirmed@test.invalid' });

      expect(waiting.email).toBe(user.email);
      expect((await accounts.serialiseMe(waiting)).pendingEmail).toBe('confirmed@test.invalid');
      expect(mailed).toHaveLength(1);
      expect(mailed[0].to).toBe('confirmed@test.invalid');
      const code = codeIn(mailed[0].text);
      expect(mailed[0].text).toContain(`https://app.test.invalid/confirm-email/${code}`);
      expect(mailed[0].text.split('\n')).toContain(code);
      const stored = await database.emailChanges.findOne({ userId: user.id }).select('+tokenHash').lean();
      expect(stored?.tokenHash).not.toContain(code);
      expect(await accounts.verify(user.email, PASSWORD)).not.toBeNull();

      await changes.redeem(code);

      const moved = await accounts.require(user.id);
      expect(moved.email).toBe('confirmed@test.invalid');
      expect((await accounts.serialiseMe(moved)).pendingEmail).toBeNull();
      // The session that asked stays, wherever the link was opened.
      expect(await database.sessions.exists({ id: here.sessionId })).not.toBeNull();
      expect(await database.sessions.exists({ id: elsewhere.sessionId })).toBeNull();
      expect(mailed[1]).toMatchObject({ to: user.email });
      expect((await refusal(() => changes.redeem(code))).problem).toMatchObject({ status: 404, code: 'email_change_unknown' });
    });

    it('counts only the newest code, and none once the change is dropped', async () => {
      const user = await signUp('replaced');
      const changes = changesWith(true);

      await changes.request(user.id, null, { currentPassword: PASSWORD, email: 'first@test.invalid' });
      await changes.request(user.id, null, { currentPassword: PASSWORD, email: 'second@test.invalid' });
      const [first, second] = mailed.map(sent => codeIn(sent.text));

      expect((await refusal(() => changes.redeem(first))).problem.code).toBe('email_change_unknown');
      expect((await accounts.serialiseMe(await accounts.require(user.id))).pendingEmail).toBe('second@test.invalid');

      await changes.discard(user.id);

      expect((await refusal(() => changes.redeem(second))).problem.code).toBe('email_change_unknown');
      expect((await accounts.require(user.id)).email).toBe(user.email);
    });

    it('refuses a code that has run out, and one for an address another account took meanwhile', async () => {
      const late = await signUp('late');
      const raced = await signUp('raced');
      const changes = changesWith(true);

      await changes.request(late.id, null, { currentPassword: PASSWORD, email: 'late-new@test.invalid' });
      await database.emailChanges.updateOne({ userId: late.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await refusal(() => changes.redeem(codeIn(mailed[0].text)))).problem.code).toBe('email_change_unknown');

      await changes.request(raced.id, null, { currentPassword: PASSWORD, email: 'contested@test.invalid' });
      await accounts.signUp('contested@test.invalid', 'contested', PASSWORD);
      expect((await refusal(() => changes.redeem(codeIn(mailed[1].text)))).problem.code).toBe('email_taken');
      expect((await accounts.require(raced.id)).email).toBe(raced.email);
    });

    it('drops a waiting change once the password is new, changed or recovered, so a code sent with the old one hands nothing over', async () => {
      const changed = await signUp('pw-changed');
      const recovered = await signUp('pw-recovered');
      const changes = changesWith(true);

      await changes.request(changed.id, null, { currentPassword: PASSWORD, email: 'pw-changed-new@test.invalid' });
      const changedCode = codeIn(mailed[0].text);
      await accounts.setPassword(changed.id, NEW_PASSWORD);
      expect((await refusal(() => changes.redeem(changedCode))).problem.code).toBe('email_change_unknown');
      expect((await accounts.require(changed.id)).email).toBe(changed.email);

      await changes.request(recovered.id, null, { currentPassword: PASSWORD, email: 'pw-recovered-new@test.invalid' });
      const recoveredCode = codeIn(mailed[1].text);
      await resets.request(recovered.email);
      await resets.redeem(mailed[2].text.match(/\/recover\/([\w-]+)/)?.[1] as string, NEW_PASSWORD);
      expect((await refusal(() => changes.redeem(recoveredCode))).problem.code).toBe('email_change_unknown');
      await expect(accounts.serialiseMe(await accounts.require(recovered.id))).resolves.toMatchObject({ email: recovered.email, pendingEmail: null });
    });

    it('drops a waiting change when an administrator sets the address or the password, and keeps it for anything else', async () => {
      const handled = await signUp('admin-handled');
      const changes = changesWith(true);

      await changes.request(handled.id, null, { currentPassword: PASSWORD, email: 'admin-handled-new@test.invalid' });
      await accounts.updateAsAdmin(handled.id, { handle: 'admin-handled-2' });
      expect(await database.emailChanges.countDocuments({ userId: handled.id })).toBe(1);

      await accounts.updateAsAdmin(handled.id, { password: NEW_PASSWORD });
      expect((await refusal(() => changes.redeem(codeIn(mailed[0].text)))).problem.code).toBe('email_change_unknown');

      await changes.request(handled.id, null, { currentPassword: NEW_PASSWORD, email: 'admin-handled-new@test.invalid' });
      await accounts.updateAsAdmin(handled.id, { email: 'admin-handled-set@test.invalid' });
      expect((await refusal(() => changes.redeem(codeIn(mailed[1].text)))).problem.code).toBe('email_change_unknown');
      expect((await accounts.require(handled.id)).email).toBe('admin-handled-set@test.invalid');
    });

    it('applies a code once even when it is redeemed twice at the same moment', async () => {
      const twice = await signUp('twice');
      const changes = changesWith(true);

      await changes.request(twice.id, null, { currentPassword: PASSWORD, email: 'twice-new@test.invalid' });
      const code = codeIn(mailed[0].text);
      const outcomes = await Promise.allSettled([changes.redeem(code), changes.redeem(code)]);

      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(mailed.filter(sent => sent.to === twice.email)).toHaveLength(1);
    });
  });
});

describe('the mails before a first sign-in', () => {
  it('lead into the app where the install names it, in both languages', () => {
    const recovery = recoveryMail('https://app.test.invalid', 'tok-1');
    const activation = activationMail('https://app.test.invalid', 'code-1');

    expect(recovery.text).toContain('https://app.test.invalid/recover/tok-1');
    expect(recovery.text).toContain('Passwort vergessen?');
    expect(recovery.text).toContain('Forgot password?');
    expect(activation.text).toContain('https://app.test.invalid/activate/code-1');
    expect(activation.subject).toMatch(/Konto aktivieren.*Activate your account/);
  });

  it('carry the code alone, and no link to nowhere, where the install has not said where the app is', () => {
    const recovery = recoveryMail(null, 'tok-2');
    const activation = activationMail(null, 'code-2');

    expect(recovery.text).not.toMatch(/https?:\/\//);
    expect(recovery.text.split('\n')).toContain('tok-2');
    expect(activation.text).not.toMatch(/https?:\/\//);
    expect(activation.text.split('\n')).toContain('code-2');
  });

  it('send the activation code to the address it was asked for, and swallow a transport that fails', async () => {
    const service = new AccountMailService(mail as never, app as never);
    await service.activation('new@test.invalid', 'code-3');

    expect(mailed).toHaveLength(1);
    expect(mailed[0]).toMatchObject({ to: 'new@test.invalid' });
    expect(mailed[0].text).toContain('https://app.test.invalid/activate/code-3');

    const failing = new AccountMailService({ send: async () => Promise.reject(new Error('no smtp')) } as never, app as never);
    await expect(failing.recovery('new@test.invalid', 'tok-3')).resolves.toBeUndefined();
  });

  it('confirm a new address with link and code, and tell the old one in both languages', () => {
    const confirmation = emailConfirmationMail('https://app.test.invalid', 'code-4');
    const bare = emailConfirmationMail(null, 'code-5');
    const changed = emailChangedMail('new@test.invalid');

    expect(confirmation.text).toContain('https://app.test.invalid/confirm-email/code-4');
    expect(confirmation.subject).toMatch(/Neue Adresse bestätigen.*Confirm your new address/);
    expect(bare.text).not.toMatch(/https?:\/\//);
    expect(bare.text.split('\n')).toContain('code-5');
    expect(changed.text).toContain('new@test.invalid');
    expect(changed.subject).toMatch(/Login-Adresse geändert.*Login address changed/);
  });
});

describe('the account the install seeds', () => {
  it('is created on the first start and has its password reset on every later one', async () => {
    await accounts.onModuleInit();
    const seeded = await accounts.byEmail(auth.adminUsername);

    expect(seeded?.isAdmin).toBe(true);
    expect(seeded?.handle).toBe('admin');

    accounts = new AccountsService(
      database.users,
      database.pushSubscriptions,
      database.sessions,
      database.emailChanges,
      database.grows,
      database.entries,
      database.memberships,
      database.spaces,
      { ...auth, adminPassword: NEW_PASSWORD },
      { ...premium },
      { ...notifications },
      { ...retention },
      database.media,
    );
    await accounts.onModuleInit();

    expect(await database.users.countDocuments({ email: auth.adminUsername })).toBe(1);
    expect(await accounts.verify(auth.adminUsername, NEW_PASSWORD)).not.toBeNull();
  });

  it('is the same account when the environment spells its address in another case', async () => {
    await accounts.onModuleInit();
    const seeded = (await accounts.byEmail(auth.adminUsername))!;

    accounts = new AccountsService(
      database.users,
      database.pushSubscriptions,
      database.sessions,
      database.emailChanges,
      database.grows,
      database.entries,
      database.memberships,
      database.spaces,
      { ...auth, adminUsername: 'Admin@Test.invalid', adminPassword: NEW_PASSWORD },
      { ...premium },
      { ...notifications },
      { ...retention },
      database.media,
    );
    await accounts.onModuleInit();

    expect(await database.users.countDocuments(namedLike('email', auth.adminUsername))).toBe(1);
    expect((await accounts.verify('Admin@Test.invalid', NEW_PASSWORD))?.id).toBe(seeded.id);
    expect(await accounts.addressKept(seeded)).toBe(true);
  });
});

/**
 * A signed token states what was true when it was handed out, and goes on
 * stating it for as long as it lives. What a request is really allowed to do is
 * decided here instead, against the session row and the account row, which is
 * why revoking, deactivating, demoting and deleting all take effect at once
 * rather than five minutes later.
 */
describe('who a token still answers for', () => {
  let tokens: TokenService;

  const claimsOf = (token: string): DataStoredInToken => jwt.verify(token, auth.secretKey) as unknown as DataStoredInToken;

  beforeEach(() => {
    tokens = new TokenService(database.sessions, database.users, database.apiTokens, { ...auth });
  });

  it('answers for the account behind a live session, with the privilege the row carries now', async () => {
    const user = await signUp('resolved');
    const opened = await sessions.logIn(user.email, PASSWORD, false, null);

    expect(await tokens.resolve(claimsOf(opened.userToken.token))).toEqual({
      userId: user.id,
      isAdmin: false,
      isDemo: false,
      demoOwnerId: null,
      // Which session asked, so that the two things an account does to its own
      // sessions can spare the browser doing them.
      sessionId: expect.any(String),
    });

    await accounts.updateAsAdmin(user.id, { isAdmin: true });
    expect((await tokens.resolve(claimsOf(opened.userToken.token)))?.isAdmin).toBe(true);

    await accounts.updateAsAdmin(user.id, { isAdmin: false });
    expect((await tokens.resolve(claimsOf(opened.userToken.token)))?.isAdmin).toBe(false);
  });

  it('shows a demo session the one account an administrator made the demo, from its next request on', async () => {
    const [first, second] = [await signUp('demo-first'), await signUp('demo-second')];
    const claims = claimsOf((await sessions.openDemo(null)).userToken.token);
    // What is offered before anybody opens it is the same answer, without whose it is.
    const shown = async () => {
      const owner = (await tokens.resolve(claims))?.demoOwnerId;
      expect(await sessions.demoOffer()).toEqual({ available: owner !== null });
      return owner;
    };
    expect(await shown()).toBeNull();

    await accounts.updateAsAdmin(first.id, { isDemo: true });
    expect(await shown()).toBe(first.id);

    await accounts.updateAsAdmin(second.id, { isDemo: true });
    expect(await shown()).toBe(second.id);
    expect((await database.users.find({ isDemo: true }).lean()).map(user => user.id)).toEqual([second.id]);

    // Ending it on an account it is not on takes it from nobody.
    await accounts.updateAsAdmin(first.id, { isDemo: false });
    expect(await shown()).toBe(second.id);

    await accounts.updateAsAdmin(second.id, { isActive: false });
    expect(await shown()).toBeNull();
    // Nor does opening the account again put it back on show.
    await accounts.updateAsAdmin(second.id, { isActive: true });
    expect(await shown()).toBeNull();
  });

  it('keeps it to one account where two administrators choose at once', async () => {
    const chosen = [await signUp('demo-race-a'), await signUp('demo-race-b')];

    for (let round = 0; round < 5; round += 1) {
      const answers = await Promise.allSettled(chosen.map(user => accounts.updateAsAdmin(user.id, { isDemo: true })));

      expect((await database.users.find({ isDemo: true }).lean()).length).toBeLessThanOrEqual(1);
      for (const answer of answers) {
        if (answer.status === 'rejected') expect(answer.reason).toMatchObject({ problem: { status: 409, code: 'demo_account_taken' } });
      }
    }
    await expect(database.users.updateMany({ id: { $in: chosen.map(user => user.id) } }, { isDemo: true })).rejects.toMatchObject({ code: 11000 });
  });

  it('makes no account the demo that nobody can sign in to, and leaves the one it is', async () => {
    const [standing, gone] = [await signUp('demo-standing'), await signUp('demo-gone')];
    await accounts.updateAsAdmin(standing.id, { isDemo: true });

    await accounts.updateAsAdmin(gone.id, { isActive: false });
    await expect(accounts.updateAsAdmin(gone.id, { isDemo: true })).rejects.toMatchObject({ problem: { code: 'account_not_active' } });

    await accounts.updateAsAdmin(gone.id, { isActive: true });
    await accounts.beginDeletion(gone.id);
    await expect(accounts.updateAsAdmin(gone.id, { isDemo: true })).rejects.toMatchObject({ problem: { code: 'account_not_active' } });

    expect((await database.users.find({ isDemo: true }).lean()).map(user => user.id)).toEqual([standing.id]);
  });

  it('answers for nobody once the session is revoked, the account deactivated, marked or gone', async () => {
    const user = await signUp('no-longer');
    const opened = await sessions.logIn(user.email, PASSWORD, false, null);
    const claims = claimsOf(opened.userToken.token);

    await sessions.revoke(user.id, opened.sessionId);
    expect(await tokens.resolve(claims)).toBeNull();

    const again = claimsOf((await sessions.logIn(user.email, PASSWORD, false, null)).userToken.token);
    await accounts.updateAsAdmin(user.id, { isActive: false });
    expect(await tokens.resolve(again)).toBeNull();

    await accounts.updateAsAdmin(user.id, { isActive: true });
    await accounts.beginDeletion(user.id);
    expect(await tokens.resolve(again)).toBeNull();

    await database.users.deleteOne({ id: user.id });
    expect(await tokens.resolve(again)).toBeNull();
  });

  /**
   * The three that are not an account, and must go on working: a picture's URL
   * carries a token of its own for thirty days, the demo has a session and no
   * row, and the install's own token has neither.
   */
  it('answers for the media token, the demo and the install´s own token', async () => {
    const user = await signUp('the-three');
    const opened = await sessions.logIn(user.email, PASSWORD, false, null);

    expect(await tokens.resolve(claimsOf(opened.mediaToken.token))).toEqual({
      userId: user.id,
      isAdmin: false,
      isDemo: false,
      demoOwnerId: null,
      sessionId: expect.any(String),
    });

    const demo = await sessions.openDemo(null);
    expect(await tokens.resolve(claimsOf(demo.userToken.token))).toEqual({
      userId: 'demo',
      isAdmin: false,
      isDemo: true,
      demoOwnerId: null,
      sessionId: expect.any(String),
    });

    const automation = sessions.automation(auth.automationToken);
    // The install's own token names no session, because it is a script rather
    // than somebody signed in - and nothing it does can end anybody's browser.
    expect(await tokens.resolve(claimsOf(automation.userToken.token))).toEqual({
      userId: '',
      isAdmin: true,
      isDemo: false,
      demoOwnerId: null,
      sessionId: null,
    });
  });
});
