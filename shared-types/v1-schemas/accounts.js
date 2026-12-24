"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.apiTokenFlowClient = exports.apiTokenClient = exports.pushPayload = exports.adminUserUpdate = exports.adminUserCreate = exports.adminUserPage = exports.notificationLogEntry = exports.notificationSubjectType = exports.telegramLink = exports.pushSubscriptionCreate = exports.pushSubscription = exports.pushSubscriptionKeys = exports.passwordResetRedemption = exports.passwordResetCreate = exports.automationSession = exports.automationSessionCreate = exports.sessionRefresh = exports.sessionResult = exports.demoOffer = exports.sessionUser = exports.sessionCreate = exports.sessionPage = exports.session = exports.sessionTokens = exports.authToken = exports.termsAcceptanceCreate = exports.userActivation = exports.signupUser = exports.userCreate = exports.emailChange = exports.accountDeletion = exports.passwordChange = exports.emailAlarmsCreate = exports.meUpdate = exports.me = exports.meClimateRetention = exports.premium = exports.premiumFree = exports.user = exports.notificationSettings = exports.quietHours = exports.notificationRouting = exports.notificationChannels = exports.telegramChannel = exports.webhookChannel = exports.notificationCategory = exports.userRetention = exports.userPreferences = exports.layoutSeen = exports.userPrivacy = void 0;
exports.feedbackSent = exports.feedbackPreview = exports.feedbackCreate = exports.apiTokenAuthorizationResult = exports.apiTokenClientInfo = exports.apiTokenAuthorization = exports.apiTokenCreated = exports.apiTokenUpdate = exports.apiTokenCreate = exports.apiTokenPage = exports.apiToken = exports.apiTokenAccess = void 0;
const zod_1 = require("zod");
const common_js_1 = require("./common.js");
/**
 * The account half of `/v1`: who somebody is, how they are signed in, and how
 * they are reached.
 *
 * Two fields carry the whole privacy rule of this domain. `email` is the login
 * identity: it is what a person signs in with, and it is never serialised to
 * anyone but its owner and an administrator. `handle` is the only name others
 * ever see - on a public grow, on a profile page, beside an entry somebody else
 * wrote - and no real name is stored anywhere.
 */
/** Stripped from shared views, so that a visitor sees a grow without its numbers. */
exports.userPrivacy = (0, common_js_1.named)('UserPrivacy', zod_1.z.object({
    hideWeights: zod_1.z.boolean(),
    hideCounts: zod_1.z.boolean(),
}));
/**
 * The shape of the app as somebody was last shown it: whether the grow diary
 * was laid over the climate, and whether Start listed several places rather than
 * being the one place itself. Both move the navigation under a person's thumb,
 * so the app records the shape it drew and says once what changed rather than
 * flipping it silently.
 */
exports.layoutSeen = (0, common_js_1.named)('LayoutSeen', zod_1.z.object({
    diary: zod_1.z.boolean().describe('Whether the diary was there: the Log button in the navigation and the grow block on a place.'),
    places: zod_1.z.boolean().describe('Whether Start listed several places rather than being the page of the only one.'),
}));
/**
 * Display and scheduling. `units` is presentation only; `timezone` is an IANA
 * name and is also what quiet hours are read in, so it is a fact the server
 * needs rather than a client-side preference.
 */
exports.userPreferences = (0, common_js_1.named)('UserPreferences', zod_1.z.object({
    units: common_js_1.unitPreference,
    locale: zod_1.z.string(),
    timezone: zod_1.z.string(),
    timezoneChosen: zod_1.z
        .boolean()
        .optional()
        .describe('Whether a person picked `timezone`. False while it is still the UTC every account starts on and every migrated account was given, because the old cloud never knew a zone; the app then adopts the zone of the device it is signed in on, once, and says so. Any change of `timezone` sets it, and a client may set it to keep UTC deliberately. It is never set back.'),
    diary: common_js_1.diaryChoice
        .nullable()
        .optional()
        .describe('Whether the grow diary is offered, as the person answered; null where they have not, and `layers.diary` then follows what the account has used. A body that leaves it out keeps what is stored.'),
    notifyLaterUntil: (0, common_js_1.instant)()
        .nullable()
        .optional()
        .describe('Until when "Later" put away the notice that no channel carries this account\'s critical alarms; null until somebody taps it. A body that leaves it out keeps what is stored.'),
    layoutSeen: exports.layoutSeen
        .nullable()
        .optional()
        .describe('The shape of the app this person was last shown, as the app recorded it; it says once what changed when the diary comes in or a second place appears. Null until the app first records one. A body that leaves it out keeps what is stored.'),
    newsSeenAt: (0, common_js_1.instant)()
        .nullable()
        .optional()
        .describe("When this person last opened What's new; newer items count as unread. Null until they first do, and then what came after the account was made counts, from 2026-12-01 at the earliest. A body that leaves it out keeps what is stored."),
    deviceOfferDeclined: zod_1.z
        .boolean()
        .optional()
        .describe('Whether "No thanks" was said to the line that offers a sensor to somebody who keeps a diary without one. A body that leaves it out keeps what is stored.'),
}));
/** How long raw climate points are kept; `null` keeps them for as long as the install does. */
exports.userRetention = (0, common_js_1.named)('UserRetention', zod_1.z.object({
    climateDays: zod_1.z.number().int().positive().nullable(),
}));
/**
 * What the server sends. Transactional mail - activation, password reset - is
 * not routed and not listed.
 *
 * An alarm is two rows of the grid rather than one, because the two are wanted
 * on different channels: a tent that is too hot is `alerts` and goes wherever
 * somebody wants to be woken, a warning is `warnings` and is read in the
 * morning. Which row an alarm falls in is its rule's severity, and an alarm
 * whose severity is `info` is in neither - it stays in the inbox and is never
 * announced.
 */
exports.notificationCategory = (0, common_js_1.named)('NotificationCategory', zod_1.z.enum(['alerts', 'warnings', 'tasks', 'plan', 'weekly_timelapse']));
/**
 * A webhook the person owns. Its target and its headers are secrets - they can
 * name an internal host and carry an authorisation header - so they are on the
 * wire for their owner alone, on the account screens that set them, and appear
 * in no shared or public view. Per-alarm bodies and templates are a different
 * thing and live on the alarm rule's `delivery.custom`.
 */
exports.webhookChannel = (0, common_js_1.named)('WebhookChannel', zod_1.z.object({
    url: zod_1.z.string(),
    method: common_js_1.webhookMethod,
    headers: zod_1.z.record(zod_1.z.string(), zod_1.z.string()),
}));
/** The chat the install's bot answers in, and which a reply is matched back to. */
exports.telegramChannel = (0, common_js_1.named)('TelegramChannel', zod_1.z.object({
    chatId: zod_1.z.string(),
    linkedAt: (0, common_js_1.instant)(),
}));
/**
 * The addresses. `null` is "not configured", which is also "off": the login
 * address is deliberately not used as a fallback, so that no notification goes
 * anywhere the person did not name. It becomes the mail address only when the
 * person asks for exactly that, with `POST /me/email-alarms`.
 */
exports.notificationChannels = (0, common_js_1.named)('NotificationChannels', zod_1.z.object({
    email: zod_1.z.string().nullable(),
    telegram: exports.telegramChannel.nullable(),
    webhook: exports.webhookChannel.nullable(),
}));
/**
 * The what-goes-where grid: every category names the channels it goes out on,
 * and `[]` is "this category is not announced at all".
 */
exports.notificationRouting = (0, common_js_1.named)('NotificationRouting', zod_1.z.record(exports.notificationCategory, zod_1.z.array(common_js_1.notificationChannel)));
/**
 * A wall-clock window in the person's own time zone, so it is minutes from
 * midnight rather than an instant - it has no date and no offset, and therefore
 * neither an ISO string nor an `...At` name. A window that crosses midnight has
 * `fromMinute` greater than `toMinute`. Critical alarms come through it.
 */
exports.quietHours = (0, common_js_1.named)('QuietHours', zod_1.z.object({
    fromMinute: zod_1.z.number().int().min(0).max(1439),
    toMinute: zod_1.z.number().int().min(0).max(1439),
}));
/** One send decision is made from this: mute, then quiet hours, then the routing. */
exports.notificationSettings = (0, common_js_1.named)('NotificationSettings', zod_1.z.object({
    channels: exports.notificationChannels,
    routing: exports.notificationRouting,
    quietHours: exports.quietHours.nullable(),
    mutedUntil: (0, common_js_1.instant)().nullable().describe('Mutes every category, critical alarms included, for this person only.'),
}));
/**
 * The account, as `GET /admin/users` answers it. Its owner is answered `Me`
 * below, and a sign-up `SignupUser`.
 *
 * There is no password hash here and there is no field for one: this contract
 * describes what crosses the wire, a secret never does, and where the hash is
 * kept is the mongoose schema's business. `activationCode` is the one secret of
 * this shape that does cross, and only towards an administrator.
 */
exports.user = (0, common_js_1.named)('User', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    email: zod_1.z.string(),
    isAdmin: zod_1.z.boolean(),
    isActive: zod_1.z.boolean(),
    isDemo: zod_1.z
        .boolean()
        .describe('Whether this is the demo account: what it owns is what everybody who opens the demo is shown. At most one account is.'),
    // Only an account that signed itself up is sent one; an account an
    // administrator created has none. Serialised to an administrator alone,
    // because handing the code over is how such an account is activated.
    activationCode: zod_1.z.string().nullable(),
    handle: zod_1.z.string(),
    bio: zod_1.z.string().nullable(),
    avatarMediaId: (0, common_js_1.id)().nullable(),
    publicProfile: zod_1.z.boolean().describe('Whether /@handle answers with a page at all.'),
    privacy: exports.userPrivacy,
    preferences: exports.userPreferences,
    retention: exports.userRetention,
    notifications: exports.notificationSettings,
    deletionStartedAt: (0, common_js_1.instant)().nullable().describe('Set when deletion begins; it is resumable, so it outlives one request.'),
}));
/**
 * What a free camera gets here. Every one of these is configuration of the
 * install rather than a number in the code, and every one of them is `null`
 * where the install has not set it - a served width of null is the stored
 * picture whole, and a window of null is "kept as long as it always has been",
 * which is what an install that has not turned the sweep on does.
 *
 * They are answered so that a screen can say what the free tier actually is
 * here instead of printing a number this repository invented. A screen that
 * reads `null` says what it does not know rather than guessing a window.
 */
exports.premiumFree = (0, common_js_1.named)('PremiumFree', zod_1.z.object({
    stillWidth: zod_1.z.number().int().positive().nullable().describe("The width a free camera's stills are served at; null is the stored picture whole."),
    stillDays: zod_1.z.number().int().positive().nullable().describe("How long a free camera's stills are kept; null is for as long as an entitled one's."),
    timelapseDays: zod_1.z.number().int().positive().nullable(),
}));
/**
 * What this install says about Premium, read from its configuration. `enforced`
 * is false in a self-hosted install, where nothing is gated; `extendUrl` and
 * `priceLabel` are what the renewal notice links to and says, which is why this
 * server needs no billing of its own; `free` is what a camera without Premium
 * gets here, so the screens state this install's limits rather than a number
 * written into the app.
 */
exports.premium = (0, common_js_1.named)('Premium', zod_1.z.object({
    enforced: zod_1.z.boolean(),
    extendUrl: zod_1.z.string().nullable(),
    priceLabel: zod_1.z.string().nullable(),
    free: exports.premiumFree,
}));
/**
 * What the account's own climate window comes to on this install.
 *
 * `retention.climateDays` is what the person chose and `null` there is "I have
 * not said", not "keep everything": where the account names no window the
 * install's own decides, and an install that sets one summarises and deletes
 * raw samples at that age whatever the menu offering "keep everything" led
 * somebody to believe. So the figure is answered here, beside `premium.free`
 * and for the same reason - no screen should print a window nobody configured,
 * and none should promise one the install will not keep.
 *
 * A number the account names is never capped by the install's: somebody asking
 * to keep three years of raw samples on an install whose default is one gets
 * three, because the install figure is a default and not a ceiling.
 */
exports.meClimateRetention = (0, common_js_1.named)('MeClimateRetention', zod_1.z.object({
    installDays: zod_1.z
        .number()
        .int()
        .positive()
        .nullable()
        .describe("The install's own window, which applies where the account has named none. Null where the install has named none either, and then nothing is ever swept."),
    appliesDays: zod_1.z
        .number()
        .int()
        .positive()
        .nullable()
        .describe("What will actually happen to this account's raw samples: its own window where it named one, otherwise the install's. Null keeps them for ever. A tent may name a window of its own, which wins for the devices standing in it."),
}));
/**
 * `GET /me`: the account as its owner sees it, plus the facts about the install
 * that the account screens need before they can offer anything - what Premium
 * costs here, what this install will really do with the climate the privacy
 * screen offers to keep, the VAPID key a push subscription is made with, and
 * whether a Telegram bot is configured at all.
 */
exports.me = (0, common_js_1.named)('Me', exports.user.omit({ activationCode: true, isDemo: true }).extend({
    premium: exports.premium,
    climateRetention: exports.meClimateRetention,
    pushPublicKey: zod_1.z.string().nullable().describe('VAPID public key; null until the install configures a key pair.'),
    telegramAvailable: zod_1.z.boolean(),
    pushSubscribed: zod_1.z
        .boolean()
        .describe('Whether any browser of this account is subscribed to push, so a screen can say whether the push row of the grid goes anywhere.'),
    layers: common_js_1.accountLayers,
    pendingEmail: zod_1.z
        .string()
        .nullable()
        .describe('The login address this account asked to move to and that waits for the code mailed to it. Null where no change waits; until it is confirmed, the address above is still the one to sign in with.'),
    emailKept: zod_1.z
        .boolean()
        .describe('Whether this is the account the install is configured with, whose address is how the install finds it at every start and so is not changed from here.'),
    termsToAccept: zod_1.z
        .string()
        .nullable()
        .describe("The terms of use this account still has to accept before it goes on, as the address they are published at: the install's current terms where the account has not accepted that very address. Null where the install has none, where they are accepted, and for an administrator."),
}));
/**
 * `PATCH /me`. Only what the person owns: the login address is the identity and
 * is moved by `PUT /me/email` alone, which asks for the password; `isAdmin`,
 * `isActive` and the activation code are an administrator's.
 *
 * The preferences are the one object written field by field: a body names the
 * ones it changes and keeps the rest. Several are written by the app on its own
 * - the zone a first sign-in adopts, the shape it last showed - often in the
 * same second, and a body that carried the whole object back as some screen had
 * read it undid whichever landed first.
 */
exports.meUpdate = (0, common_js_1.named)('MeUpdate', exports.user
    .pick({
    handle: true,
    bio: true,
    avatarMediaId: true,
    publicProfile: true,
    privacy: true,
    retention: true,
    notifications: true,
})
    .extend({ preferences: exports.userPreferences.partial() })
    .partial());
/**
 * A password on its way in. It travels in one direction only, so `User` has no
 * field to derive it from and it is stated here instead - once, for the five
 * bodies that carry one.
 *
 * Deliberately no more than "not empty". Strength is the server's rule and the
 * server's alone - a new password is refused under eight characters with
 * `password_too_short` - because a minimum written into the wire contract would
 * also be applied to the password somebody is signing *in* with, and lock out
 * every account whose password predates it.
 */
const password = () => zod_1.z.string().min(1);
/**
 * `POST /me/email-alarms`: which rows of the grid the tap sends to the login
 * address - the ones that can call on this account at all, which the app works
 * out from what the account has. Without a body it is the critical alarms.
 */
exports.emailAlarmsCreate = (0, common_js_1.named)('EmailAlarmsCreate', zod_1.z.object({
    categories: zod_1.z.array(exports.notificationCategory).min(1).optional(),
}));
/** `PUT /me/password`. The current one is asked for again, because a stolen session must not be able to keep itself. */
exports.passwordChange = (0, common_js_1.named)('PasswordChange', zod_1.z.object({
    currentPassword: password(),
    newPassword: password(),
}));
/**
 * `DELETE /me`. The current password, for the same reason as at `PUT /me/password`: an open browser is not its owner,
 * and nothing here can be undone less than this.
 */
exports.accountDeletion = (0, common_js_1.named)('AccountDeletion', zod_1.z.object({ currentPassword: password() }));
/**
 * `PUT /me/email`: the login address this account should move to. The current
 * password is asked for again, for the same reason as at `PUT /me/password`: a
 * session somebody else is holding must not be able to take the account by
 * moving the address its recovery mails go to.
 *
 * Where the install confirms addresses, the answer's `pendingEmail` is the new
 * one and the old one stays until the code mailed to it is redeemed; otherwise
 * the answer's `email` already is the new one. An address that is this
 * account's already is `email_unchanged`, one another account has is
 * `email_taken`.
 */
exports.emailChange = (0, common_js_1.named)('EmailChange', zod_1.z.object({
    currentPassword: password(),
    email: zod_1.z.string().trim().pipe(zod_1.z.email()),
}));
const accountCreate = exports.user.pick({ email: true, handle: true }).extend({ password: password() });
/**
 * `POST /users`. A sign-up names its own handle, because it is the only name
 * this account will ever show and inventing one would only have to be corrected.
 *
 * Where the install publishes terms of use, `acceptTerms` is the person saying
 * they are of age and accept them; a sign-up without it is refused with
 * `terms_not_accepted`, and the acceptance is recorded with the account.
 */
exports.userCreate = (0, common_js_1.named)('UserCreate', accountCreate.extend({
    // The one address nobody has vouched for yet, and the only way back in: it has to be one a mail can reach. Signing
    // in and what an administrator creates stay free text, for the accounts whose login never was an address.
    email: zod_1.z.string().trim().pipe(zod_1.z.email()),
    acceptTerms: zod_1.z
        .literal(true)
        .optional()
        .describe("Confirms being at least 18 and accepting the install's terms of use, which it asks for where it has any."),
}));
/**
 * What a sign-up is told about the account it just made. Never the activation
 * code: the route is open, so anyone could otherwise activate an address they do
 * not own.
 */
exports.signupUser = (0, common_js_1.named)('SignupUser', exports.user.pick({ id: true, createdAt: true, email: true, handle: true, isActive: true }));
/**
 * `POST /users/activations`. The code is the whole proof, so nothing else is
 * asked for, and the route answers 204: the client signs in afterwards like
 * anyone else, rather than being handed a session by a code that arrived in a
 * mail somebody else may be reading.
 *
 * It is the account's own field, without the `null` that only the resource needs
 * - there an account that was never sent a code has none, here the code is the
 * entire request.
 */
exports.userActivation = (0, common_js_1.named)('UserActivation', zod_1.z.object({ activationCode: exports.user.shape.activationCode.unwrap() }));
/**
 * `POST /me/terms-acceptances`: the terms of use as the person read them, by the
 * address `Me.termsToAccept` named. An address that is no longer the current one
 * is refused with `terms_changed`, so a tab left open does not accept terms its
 * reader never saw.
 */
exports.termsAcceptanceCreate = (0, common_js_1.named)('TermsAcceptanceCreate', zod_1.z.object({ url: zod_1.z.string().min(1) }));
/**
 * One signed token and the instant it stops working. A duration would be the
 * other way of saying it; the instant is what a client can compare against its
 * own clock without having to remember when it asked.
 */
exports.authToken = (0, common_js_1.named)('AuthToken', zod_1.z.object({
    token: zod_1.z.string(),
    validUntil: (0, common_js_1.instant)(),
}));
/**
 * The three tokens a session is made of: one to call with, one to renew it, one
 * for picture URLs. Handed once to the client that signed in and never answered
 * again - `GET /sessions` names a session by its id, which is not a secret.
 */
exports.sessionTokens = (0, common_js_1.named)('SessionTokens', zod_1.z.object({
    userToken: exports.authToken,
    refreshToken: exports.authToken,
    mediaToken: exports.authToken,
}));
/**
 * A session, as `GET /sessions` lists it and `DELETE /sessions/{id}` revokes
 * it. Everything here is the server's own bookkeeping - there is nothing a
 * client writes - so unlike the resources that carry settings, a session has no
 * configuration to keep apart from its state.
 */
exports.session = (0, common_js_1.named)('Session', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    userId: (0, common_js_1.id)(),
    userAgent: zod_1.z.string().nullable(),
    lastSeenAt: (0, common_js_1.instant)(),
    expiresAt: (0, common_js_1.instant)(),
}));
exports.sessionPage = (0, common_js_1.named)('SessionPage', (0, common_js_1.page)(exports.session));
/** `POST /sessions`. The login identity is the e-mail address; there is no user name to remember. */
exports.sessionCreate = (0, common_js_1.named)('SessionCreate', exports.user.pick({ email: true }).extend({
    password: password(),
    stayLoggedIn: zod_1.z.boolean().optional().describe('Absent means a session that ends with the browser.'),
}));
/**
 * Who the session belongs to, as the sign-in routes report it. Enough to draw
 * the shell - the rest of the account is `GET /me` - and `isDemo` says that it
 * is a visitor looking at the demo account, with no account of its own.
 */
exports.sessionUser = (0, common_js_1.named)('SessionUser', zod_1.z.object({
    id: (0, common_js_1.id)(),
    handle: zod_1.z.string(),
    isAdmin: zod_1.z.boolean(),
    isDemo: zod_1.z.boolean(),
}));
/** `GET /sessions/demo`: whether the install has a demo to open. An app offers it only then; opened without one it is empty. */
exports.demoOffer = (0, common_js_1.named)('DemoOffer', zod_1.z.object({ available: zod_1.z.boolean() }));
/** What `POST /sessions` and `POST /sessions/demo` answer. The id is how this session revokes itself. */
exports.sessionResult = (0, common_js_1.named)('SessionResult', exports.sessionTokens.extend({
    sessionId: (0, common_js_1.id)(),
    user: exports.sessionUser,
}));
/**
 * `POST /sessions/refresh`. The refresh token is spent and a fresh
 * `SessionTokens` triple comes back - not a `SessionResult`: the session and the
 * person behind it are the ones the client already knows.
 */
exports.sessionRefresh = (0, common_js_1.named)('SessionRefresh', zod_1.z.object({ refreshToken: zod_1.z.string() }));
/** `POST /sessions/automation`. The token is the install's own, out of its configuration. */
exports.automationSessionCreate = (0, common_js_1.named)('AutomationSessionCreate', zod_1.z.object({ token: zod_1.z.string() }));
/**
 * What the automation token buys: a short-lived administrator session and
 * nothing to renew it with, so a caller that needs longer asks again.
 */
exports.automationSession = (0, common_js_1.named)('AutomationSession', exports.sessionTokens.pick({ userToken: true }));
/**
 * `POST /password-resets`. Answered 202 with no body, the same way whether or
 * not the address has an account: what comes back must not tell a stranger who
 * is registered here.
 */
exports.passwordResetCreate = (0, common_js_1.named)('PasswordResetCreate', exports.user.pick({ email: true }));
/**
 * `POST /password-resets/{token}/redemptions`. The token is in the path, because
 * it is what was mailed. Answers 204 and no session, so that a reset link read
 * by somebody else is one more thing to sign in with rather than a way in.
 */
exports.passwordResetRedemption = (0, common_js_1.named)('PasswordResetRedemption', zod_1.z.object({ password: password() }));
/*
 * `POST /email-changes/{code}/redemptions` has no body: the code mailed to the
 * new address is in the path and is the whole proof that the address is
 * reachable. It answers 204 and says nothing about whose account it was, and
 * a pending change has no shape here for the same reason a pending reset has
 * none.
 */
/*
 * A pending reset has no shape here. Nothing of it is ever answered - the stored
 * record is the hashed half of what was mailed - and this contract describes
 * what crosses the wire, so the document's own shape belongs to the mongoose
 * schema instead.
 */
/** The Web Push keys the browser hands out with its endpoint. */
exports.pushSubscriptionKeys = (0, common_js_1.named)('PushSubscriptionKeys', zod_1.z.object({
    p256dh: zod_1.z.string(),
    auth: zod_1.z.string(),
}));
exports.pushSubscription = (0, common_js_1.named)('PushSubscription', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    userId: (0, common_js_1.id)(),
    endpoint: zod_1.z.string(),
    keys: exports.pushSubscriptionKeys,
    userAgent: zod_1.z.string().nullable().describe('Which browser this subscription is, so that a person can tell two apart.'),
}));
/** `POST /me/push-subscriptions`. The endpoint identifies it, so re-subscribing the same browser is an upsert. */
exports.pushSubscriptionCreate = (0, common_js_1.named)('PushSubscriptionCreate', exports.pushSubscription.pick({ endpoint: true, keys: true }));
/**
 * `POST /me/telegram-link`: the one-time link that connects a chat to this
 * account. The request carries nothing - the session says whose account it is -
 * and this is the answer. Opening the link starts the install's bot, which is
 * what produces the `chatId` in `NotificationChannels`.
 *
 * The URL carries the link secret, so it is answered to the person who asked for
 * it and to nobody else; whoever opens it gets the chat bound to this account.
 */
exports.telegramLink = (0, common_js_1.named)('TelegramLink', zod_1.z.object({
    url: zod_1.z.string(),
    validUntil: (0, common_js_1.instant)(),
}));
/**
 * What was sent to whom. It is what keeps a due task from being announced
 * twice, and what maps a Telegram reply back to the thing it answers - hence
 * `externalMessageId`, which is the id the channel gave the message and is null
 * for a channel that gives none.
 */
exports.notificationSubjectType = (0, common_js_1.named)('NotificationSubjectType', zod_1.z.enum(['alert', 'task', 'plan', 'media']));
exports.notificationLogEntry = (0, common_js_1.named)('NotificationLogEntry', zod_1.z.object({
    id: (0, common_js_1.id)(),
    createdAt: (0, common_js_1.instant)(),
    userId: (0, common_js_1.id)(),
    channel: common_js_1.notificationChannel,
    category: exports.notificationCategory,
    subject: (0, common_js_1.subjectRef)(exports.notificationSubjectType),
    externalMessageId: zod_1.z.string().nullable(),
    sentAt: (0, common_js_1.instant)(),
    expiresAt: (0, common_js_1.instant)(),
}));
/**
 * `GET /admin/users`. An administrator is the one other reader of an address and
 * the only reader of an activation code, which is all of `User` as it stands -
 * so there is no narrower admin shape to name, and the list is a page of users.
 */
exports.adminUserPage = (0, common_js_1.named)('AdminUserPage', (0, common_js_1.page)(exports.user));
/**
 * `POST /admin/users`. A sign-up plus the two flags only an administrator may
 * set; both are optional, and an account made this way is active at once and has
 * no activation code, because whoever created it can hand the password over.
 */
exports.adminUserCreate = (0, common_js_1.named)('AdminUserCreate', accountCreate.extend(exports.user.pick({ isAdmin: true, isActive: true }).partial().shape));
/**
 * `PATCH /admin/users/{id}`: the same fields, each only if it changes. `password`
 * among them, which is how an administrator resets one for somebody who cannot
 * receive the mail.
 */
exports.adminUserUpdate = (0, common_js_1.named)('AdminUserUpdate', exports.adminUserCreate.extend(exports.user.pick({ isDemo: true }).shape).partial());
/**
 * What a Web Push carries, as the server encodes it and the service worker
 * reads it: the two lines of the announcement and what it is about. It is
 * named here because the worker in the browser and the channel on the server
 * are two ends of one wire, and a field renamed on one end would otherwise be
 * found by a push that shows nothing.
 */
exports.pushPayload = (0, common_js_1.named)('PushPayload', zod_1.z.object({
    title: zod_1.z.string(),
    body: zod_1.z.string(),
    category: exports.notificationCategory,
    subject: (0, common_js_1.subjectRef)(exports.notificationSubjectType),
    severity: common_js_1.severity,
    // A week's film is watched on the page of the camera that shot it, and the
    // film's own id says nothing about which camera that is. Without this the
    // worker has nowhere to send a tap but Start.
    cameraId: (0, common_js_1.id)().nullable().describe('Where the subject is looked at, for a subject its own id cannot address.'),
}));
/**
 * Which client an API token was handed to. `manual` is one a person made on the
 * account screen and copied somewhere themselves; the others came out of the
 * sign-in flow that client starts (`GET /oauth/authorize`). `mcp` is every AI
 * assistant: which one it is, is the token's name, as the assistant gave it.
 */
exports.apiTokenClient = zod_1.z.enum(['manual', 'swagger', 'garmin', 'mcp']);
/**
 * The clients the sign-in flow knows by name. Any other `client_id` of
 * `GET /oauth/authorize` is an assistant's, handed out by `POST /oauth/register`.
 */
exports.apiTokenFlowClient = exports.apiTokenClient.exclude(['manual', 'mcp']);
/** What a token may do: look, or look and change. Only an assistant's can be told to look alone. */
exports.apiTokenAccess = zod_1.z.enum(['read', 'write']);
/**
 * An API token, as the account screen lists it.
 *
 * A session is a browser and lives as long as somebody keeps using it; a token
 * is a key handed to a program - a script, the API page, the Garmin widget -
 * that is meant to keep working until its owner revokes it. So it has a name,
 * never expires and says when it was last used. Its secret is shown once, when
 * it is made (`ApiTokenCreated`), and is not stored: `hint` is its first
 * characters, enough to tell two tokens apart.
 *
 * A token opens what a session of its owner opens, minus what keeps the account
 * itself: the sessions, the tokens, the password, the login address and deleting
 * the account need a session. It is never an administrator.
 *
 * An assistant's token (`client: 'mcp'`) opens the MCP endpoint alone, not the
 * routes themselves, and only looks where its `access` says so.
 */
exports.apiToken = (0, common_js_1.named)('ApiToken', zod_1.z.object({
    id: (0, common_js_1.id)(),
    name: zod_1.z.string(),
    hint: zod_1.z.string().describe('The first characters of the secret, for telling tokens apart.'),
    client: exports.apiTokenClient,
    access: exports.apiTokenAccess,
    createdAt: (0, common_js_1.instant)(),
    lastUsedAt: (0, common_js_1.instant)().nullable().describe('Recorded at most once a minute.'),
}));
exports.apiTokenPage = (0, common_js_1.named)('ApiTokenPage', (0, common_js_1.page)(exports.apiToken));
const apiTokenName = () => zod_1.z.string().trim().min(1).max(60);
/** `POST /api-tokens`. */
exports.apiTokenCreate = (0, common_js_1.named)('ApiTokenCreate', zod_1.z.object({ name: apiTokenName() }));
/** `PATCH /api-tokens/{id}`: a token's name is all there is to change. */
exports.apiTokenUpdate = (0, common_js_1.named)('ApiTokenUpdate', zod_1.z.object({ name: apiTokenName() }));
/** What `POST /api-tokens` answers: the token and, this once, its secret. */
exports.apiTokenCreated = (0, common_js_1.named)('ApiTokenCreated', exports.apiToken.extend({
    token: zod_1.z.string().describe('The secret, sent as `Authorization: Bearer <token>`. It is not shown again.'),
}));
/**
 * `POST /api-tokens/authorizations`: the answer of the person on the consent
 * screen to a client's sign-in request. The fields are the request's own, as
 * `GET /oauth/authorize` passed them on, and are checked again here.
 */
exports.apiTokenAuthorization = (0, common_js_1.named)('ApiTokenAuthorization', zod_1.z.object({
    clientId: zod_1.z.string().min(1).max(3000).describe('A client the flow knows by name, or the id `POST /oauth/register` gave an assistant.'),
    redirectUri: zod_1.z.string().url().max(2000),
    state: zod_1.z.string().max(2000).optional(),
    codeChallenge: zod_1.z.string().min(43).max(128).optional(),
    codeChallengeMethod: zod_1.z.enum(['S256', 'plain']).optional(),
    access: exports.apiTokenAccess.optional().describe('What an assistant may do; `read` where nothing is said. The other clients take no choice.'),
    allow: zod_1.z.boolean().describe('false answers the client `access_denied`.'),
}));
/**
 * `GET /api-tokens/clients?clientId=`: who is asking on the consent screen. An
 * assistant's `name` is what it called itself when it registered - nobody has
 * checked it, which is why the screen shows the address beside it.
 */
exports.apiTokenClientInfo = (0, common_js_1.named)('ApiTokenClientInfo', zod_1.z.object({ client: exports.apiTokenClient.exclude(['manual']), name: zod_1.z.string() }));
/** Where the browser goes next: the client's address, with the code or the refusal. */
exports.apiTokenAuthorizationResult = (0, common_js_1.named)('ApiTokenAuthorizationResult', zod_1.z.object({ redirectTo: zod_1.z.string() }));
/**
 * `POST /feedback/previews` and `POST /feedback`: a report about the software
 * for the people who make it. It is published - the feedback form of the app
 * files the same public issue - so the preview says word for word what will
 * stand there, for the person to agree to. The service adds the time and the
 * app's address once more.
 */
exports.feedbackCreate = (0, common_js_1.named)('FeedbackCreate', zod_1.z.object({
    kind: zod_1.z.enum(['bug', 'feature', 'question']),
    title: zod_1.z.string().trim().min(5).max(200),
    text: zod_1.z.string().trim().min(10).max(5000),
    withAccount: zod_1.z
        .boolean()
        .optional()
        .describe('false leaves out the id and name of the account, which are published otherwise so that questions find their way.'),
    deviceId: (0, common_js_1.id)().optional().describe('The device it is about: its type, firmware and last sign of life are added.'),
}));
exports.feedbackPreview = (0, common_js_1.named)('FeedbackPreview', zod_1.z.object({
    title: zod_1.z.string(),
    text: zod_1.z.string().describe('The whole text as it will be published, with what is added about the account and the device.'),
    publishedAt: zod_1.z.string().describe('Where anybody will be able to read it.'),
}));
/** What `POST /feedback` answers. */
exports.feedbackSent = (0, common_js_1.named)('FeedbackSent', zod_1.z.object({ url: zod_1.z.string().describe('The public issue.') }));
