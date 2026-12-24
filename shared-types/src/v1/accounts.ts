import { z } from 'zod';
import {
  accountLayers,
  diaryChoice,
  id,
  instant,
  named,
  notificationChannel,
  page,
  severity,
  subjectRef,
  unitPreference,
  webhookMethod,
} from './common.js';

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
export const userPrivacy = named(
  'UserPrivacy',
  z.object({
    hideWeights: z.boolean(),
    hideCounts: z.boolean(),
  }),
);

/**
 * The shape of the app as somebody was last shown it: whether the grow diary
 * was laid over the climate, and whether Start listed several places rather than
 * being the one place itself. Both move the navigation under a person's thumb,
 * so the app records the shape it drew and says once what changed rather than
 * flipping it silently.
 */
export const layoutSeen = named(
  'LayoutSeen',
  z.object({
    diary: z.boolean().describe('Whether the diary was there: the Log button in the navigation and the grow block on a place.'),
    places: z.boolean().describe('Whether Start listed several places rather than being the page of the only one.'),
  }),
);

/**
 * Display and scheduling. `units` is presentation only; `timezone` is an IANA
 * name and is also what quiet hours are read in, so it is a fact the server
 * needs rather than a client-side preference.
 */
export const userPreferences = named(
  'UserPreferences',
  z.object({
    units: unitPreference,
    locale: z.string(),
    timezone: z.string(),
    timezoneChosen: z
      .boolean()
      .optional()
      .describe(
        'Whether a person picked `timezone`. False while it is still the UTC every account starts on and every migrated account was given, because the old cloud never knew a zone; the app then adopts the zone of the device it is signed in on, once, and says so. Any change of `timezone` sets it, and a client may set it to keep UTC deliberately. It is never set back.',
      ),
    diary: diaryChoice
      .nullable()
      .optional()
      .describe(
        'Whether the grow diary is offered, as the person answered; null where they have not, and `layers.diary` then follows what the account has used. A body that leaves it out keeps what is stored.',
      ),
    notifyLaterUntil: instant()
      .nullable()
      .optional()
      .describe(
        'Until when "Later" put away the notice that no channel carries this account\'s critical alarms; null until somebody taps it. A body that leaves it out keeps what is stored.',
      ),
    layoutSeen: layoutSeen
      .nullable()
      .optional()
      .describe(
        'The shape of the app this person was last shown, as the app recorded it; it says once what changed when the diary comes in or a second place appears. Null until the app first records one. A body that leaves it out keeps what is stored.',
      ),
    newsSeenAt: instant()
      .nullable()
      .optional()
      .describe(
        "When this person last opened What's new; newer items count as unread. Null until they first do, and then what came after the account was made counts, from 2026-12-01 at the earliest. A body that leaves it out keeps what is stored.",
      ),
    deviceOfferDeclined: z
      .boolean()
      .optional()
      .describe(
        'Whether "No thanks" was said to the line that offers a sensor to somebody who keeps a diary without one. A body that leaves it out keeps what is stored.',
      ),
  }),
);

/** How long raw climate points are kept; `null` keeps them for as long as the install does. */
export const userRetention = named(
  'UserRetention',
  z.object({
    climateDays: z.number().int().positive().nullable(),
  }),
);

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
export const notificationCategory = named('NotificationCategory', z.enum(['alerts', 'warnings', 'tasks', 'plan', 'weekly_timelapse']));

/**
 * A webhook the person owns. Its target and its headers are secrets - they can
 * name an internal host and carry an authorisation header - so they are on the
 * wire for their owner alone, on the account screens that set them, and appear
 * in no shared or public view. Per-alarm bodies and templates are a different
 * thing and live on the alarm rule's `delivery.custom`.
 */
export const webhookChannel = named(
  'WebhookChannel',
  z.object({
    url: z.string(),
    method: webhookMethod,
    headers: z.record(z.string(), z.string()),
  }),
);

/** The chat the install's bot answers in, and which a reply is matched back to. */
export const telegramChannel = named(
  'TelegramChannel',
  z.object({
    chatId: z.string(),
    linkedAt: instant(),
  }),
);

/**
 * The addresses. `null` is "not configured", which is also "off": the login
 * address is deliberately not used as a fallback, so that no notification goes
 * anywhere the person did not name. It becomes the mail address only when the
 * person asks for exactly that, with `POST /me/email-alarms`.
 */
export const notificationChannels = named(
  'NotificationChannels',
  z.object({
    email: z.string().nullable(),
    telegram: telegramChannel.nullable(),
    webhook: webhookChannel.nullable(),
  }),
);

/**
 * The what-goes-where grid: every category names the channels it goes out on,
 * and `[]` is "this category is not announced at all".
 */
export const notificationRouting = named('NotificationRouting', z.record(notificationCategory, z.array(notificationChannel)));

/**
 * A wall-clock window in the person's own time zone, so it is minutes from
 * midnight rather than an instant - it has no date and no offset, and therefore
 * neither an ISO string nor an `...At` name. A window that crosses midnight has
 * `fromMinute` greater than `toMinute`. Critical alarms come through it.
 */
export const quietHours = named(
  'QuietHours',
  z.object({
    fromMinute: z.number().int().min(0).max(1439),
    toMinute: z.number().int().min(0).max(1439),
  }),
);

/** One send decision is made from this: mute, then quiet hours, then the routing. */
export const notificationSettings = named(
  'NotificationSettings',
  z.object({
    channels: notificationChannels,
    routing: notificationRouting,
    quietHours: quietHours.nullable(),
    mutedUntil: instant().nullable().describe('Mutes every category, critical alarms included, for this person only.'),
  }),
);

/**
 * The account, as `GET /admin/users` answers it. Its owner is answered `Me`
 * below, and a sign-up `SignupUser`.
 *
 * There is no password hash here and there is no field for one: this contract
 * describes what crosses the wire, a secret never does, and where the hash is
 * kept is the mongoose schema's business. `activationCode` is the one secret of
 * this shape that does cross, and only towards an administrator.
 */
export const user = named(
  'User',
  z.object({
    id: id(),
    createdAt: instant(),
    email: z.string(),
    isAdmin: z.boolean(),
    isActive: z.boolean(),
    isDemo: z
      .boolean()
      .describe('Whether this is the demo account: what it owns is what everybody who opens the demo is shown. At most one account is.'),
    // Only an account that signed itself up is sent one; an account an
    // administrator created has none. Serialised to an administrator alone,
    // because handing the code over is how such an account is activated.
    activationCode: z.string().nullable(),
    handle: z.string(),
    bio: z.string().nullable(),
    avatarMediaId: id().nullable(),
    publicProfile: z.boolean().describe('Whether /@handle answers with a page at all.'),
    privacy: userPrivacy,
    preferences: userPreferences,
    retention: userRetention,
    notifications: notificationSettings,
    deletionStartedAt: instant().nullable().describe('Set when deletion begins; it is resumable, so it outlives one request.'),
  }),
);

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
export const premiumFree = named(
  'PremiumFree',
  z.object({
    stillWidth: z.number().int().positive().nullable().describe("The width a free camera's stills are served at; null is the stored picture whole."),
    stillDays: z.number().int().positive().nullable().describe("How long a free camera's stills are kept; null is for as long as an entitled one's."),
    timelapseDays: z.number().int().positive().nullable(),
  }),
);

/**
 * What this install says about Premium, read from its configuration. `enforced`
 * is false in a self-hosted install, where nothing is gated; `extendUrl` and
 * `priceLabel` are what the renewal notice links to and says, which is why this
 * server needs no billing of its own; `free` is what a camera without Premium
 * gets here, so the screens state this install's limits rather than a number
 * written into the app.
 */
export const premium = named(
  'Premium',
  z.object({
    enforced: z.boolean(),
    extendUrl: z.string().nullable(),
    priceLabel: z.string().nullable(),
    free: premiumFree,
  }),
);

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
export const meClimateRetention = named(
  'MeClimateRetention',
  z.object({
    installDays: z
      .number()
      .int()
      .positive()
      .nullable()
      .describe(
        "The install's own window, which applies where the account has named none. Null where the install has named none either, and then nothing is ever swept.",
      ),
    appliesDays: z
      .number()
      .int()
      .positive()
      .nullable()
      .describe(
        "What will actually happen to this account's raw samples: its own window where it named one, otherwise the install's. Null keeps them for ever. A tent may name a window of its own, which wins for the devices standing in it.",
      ),
  }),
);

/**
 * `GET /me`: the account as its owner sees it, plus the facts about the install
 * that the account screens need before they can offer anything - what Premium
 * costs here, what this install will really do with the climate the privacy
 * screen offers to keep, the VAPID key a push subscription is made with, and
 * whether a Telegram bot is configured at all.
 */
export const me = named(
  'Me',
  user.omit({ activationCode: true, isDemo: true }).extend({
    premium: premium,
    climateRetention: meClimateRetention,
    pushPublicKey: z.string().nullable().describe('VAPID public key; null until the install configures a key pair.'),
    telegramAvailable: z.boolean(),
    pushSubscribed: z
      .boolean()
      .describe('Whether any browser of this account is subscribed to push, so a screen can say whether the push row of the grid goes anywhere.'),
    layers: accountLayers,
    pendingEmail: z
      .string()
      .nullable()
      .describe(
        'The login address this account asked to move to and that waits for the code mailed to it. Null where no change waits; until it is confirmed, the address above is still the one to sign in with.',
      ),
    emailKept: z
      .boolean()
      .describe(
        'Whether this is the account the install is configured with, whose address is how the install finds it at every start and so is not changed from here.',
      ),
    termsToAccept: z
      .string()
      .nullable()
      .describe(
        "The terms of use this account still has to accept before it goes on, as the address they are published at: the install's current terms where the account has not accepted that very address. Null where the install has none, where they are accepted, and for an administrator.",
      ),
  }),
);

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
export const meUpdate = named(
  'MeUpdate',
  user
    .pick({
      handle: true,
      bio: true,
      avatarMediaId: true,
      publicProfile: true,
      privacy: true,
      retention: true,
      notifications: true,
    })
    .extend({ preferences: userPreferences.partial() })
    .partial(),
);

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
const password = () => z.string().min(1);

/**
 * `POST /me/email-alarms`: which rows of the grid the tap sends to the login
 * address - the ones that can call on this account at all, which the app works
 * out from what the account has. Without a body it is the critical alarms.
 */
export const emailAlarmsCreate = named(
  'EmailAlarmsCreate',
  z.object({
    categories: z.array(notificationCategory).min(1).optional(),
  }),
);

/** `PUT /me/password`. The current one is asked for again, because a stolen session must not be able to keep itself. */
export const passwordChange = named(
  'PasswordChange',
  z.object({
    currentPassword: password(),
    newPassword: password(),
  }),
);

/**
 * `DELETE /me`. The current password, for the same reason as at `PUT /me/password`: an open browser is not its owner,
 * and nothing here can be undone less than this.
 */
export const accountDeletion = named('AccountDeletion', z.object({ currentPassword: password() }));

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
export const emailChange = named(
  'EmailChange',
  z.object({
    currentPassword: password(),
    email: z.string().trim().pipe(z.email()),
  }),
);

const accountCreate = user.pick({ email: true, handle: true }).extend({ password: password() });

/**
 * `POST /users`. A sign-up names its own handle, because it is the only name
 * this account will ever show and inventing one would only have to be corrected.
 *
 * Where the install publishes terms of use, `acceptTerms` is the person saying
 * they are of age and accept them; a sign-up without it is refused with
 * `terms_not_accepted`, and the acceptance is recorded with the account.
 */
export const userCreate = named(
  'UserCreate',
  accountCreate.extend({
    // The one address nobody has vouched for yet, and the only way back in: it has to be one a mail can reach. Signing
    // in and what an administrator creates stay free text, for the accounts whose login never was an address.
    email: z.string().trim().pipe(z.email()),
    acceptTerms: z
      .literal(true)
      .optional()
      .describe("Confirms being at least 18 and accepting the install's terms of use, which it asks for where it has any."),
  }),
);

/**
 * What a sign-up is told about the account it just made. Never the activation
 * code: the route is open, so anyone could otherwise activate an address they do
 * not own.
 */
export const signupUser = named('SignupUser', user.pick({ id: true, createdAt: true, email: true, handle: true, isActive: true }));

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
export const userActivation = named('UserActivation', z.object({ activationCode: user.shape.activationCode.unwrap() }));

/**
 * `POST /me/terms-acceptances`: the terms of use as the person read them, by the
 * address `Me.termsToAccept` named. An address that is no longer the current one
 * is refused with `terms_changed`, so a tab left open does not accept terms its
 * reader never saw.
 */
export const termsAcceptanceCreate = named('TermsAcceptanceCreate', z.object({ url: z.string().min(1) }));

/**
 * One signed token and the instant it stops working. A duration would be the
 * other way of saying it; the instant is what a client can compare against its
 * own clock without having to remember when it asked.
 */
export const authToken = named(
  'AuthToken',
  z.object({
    token: z.string(),
    validUntil: instant(),
  }),
);

/**
 * The three tokens a session is made of: one to call with, one to renew it, one
 * for picture URLs. Handed once to the client that signed in and never answered
 * again - `GET /sessions` names a session by its id, which is not a secret.
 */
export const sessionTokens = named(
  'SessionTokens',
  z.object({
    userToken: authToken,
    refreshToken: authToken,
    mediaToken: authToken,
  }),
);

/**
 * A session, as `GET /sessions` lists it and `DELETE /sessions/{id}` revokes
 * it. Everything here is the server's own bookkeeping - there is nothing a
 * client writes - so unlike the resources that carry settings, a session has no
 * configuration to keep apart from its state.
 */
export const session = named(
  'Session',
  z.object({
    id: id(),
    createdAt: instant(),
    userId: id(),
    userAgent: z.string().nullable(),
    lastSeenAt: instant(),
    expiresAt: instant(),
  }),
);

export const sessionPage = named('SessionPage', page(session));

/** `POST /sessions`. The login identity is the e-mail address; there is no user name to remember. */
export const sessionCreate = named(
  'SessionCreate',
  user.pick({ email: true }).extend({
    password: password(),
    stayLoggedIn: z.boolean().optional().describe('Absent means a session that ends with the browser.'),
  }),
);

/**
 * Who the session belongs to, as the sign-in routes report it. Enough to draw
 * the shell - the rest of the account is `GET /me` - and `isDemo` says that it
 * is a visitor looking at the demo account, with no account of its own.
 */
export const sessionUser = named(
  'SessionUser',
  z.object({
    id: id(),
    handle: z.string(),
    isAdmin: z.boolean(),
    isDemo: z.boolean(),
  }),
);

/** `GET /sessions/demo`: whether the install has a demo to open. An app offers it only then; opened without one it is empty. */
export const demoOffer = named('DemoOffer', z.object({ available: z.boolean() }));

/** What `POST /sessions` and `POST /sessions/demo` answer. The id is how this session revokes itself. */
export const sessionResult = named(
  'SessionResult',
  sessionTokens.extend({
    sessionId: id(),
    user: sessionUser,
  }),
);

/**
 * `POST /sessions/refresh`. The refresh token is spent and a fresh
 * `SessionTokens` triple comes back - not a `SessionResult`: the session and the
 * person behind it are the ones the client already knows.
 */
export const sessionRefresh = named('SessionRefresh', z.object({ refreshToken: z.string() }));

/** `POST /sessions/automation`. The token is the install's own, out of its configuration. */
export const automationSessionCreate = named('AutomationSessionCreate', z.object({ token: z.string() }));

/**
 * What the automation token buys: a short-lived administrator session and
 * nothing to renew it with, so a caller that needs longer asks again.
 */
export const automationSession = named('AutomationSession', sessionTokens.pick({ userToken: true }));

/**
 * `POST /password-resets`. Answered 202 with no body, the same way whether or
 * not the address has an account: what comes back must not tell a stranger who
 * is registered here.
 */
export const passwordResetCreate = named('PasswordResetCreate', user.pick({ email: true }));

/**
 * `POST /password-resets/{token}/redemptions`. The token is in the path, because
 * it is what was mailed. Answers 204 and no session, so that a reset link read
 * by somebody else is one more thing to sign in with rather than a way in.
 */
export const passwordResetRedemption = named('PasswordResetRedemption', z.object({ password: password() }));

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
export const pushSubscriptionKeys = named(
  'PushSubscriptionKeys',
  z.object({
    p256dh: z.string(),
    auth: z.string(),
  }),
);

export const pushSubscription = named(
  'PushSubscription',
  z.object({
    id: id(),
    createdAt: instant(),
    userId: id(),
    endpoint: z.string(),
    keys: pushSubscriptionKeys,
    userAgent: z.string().nullable().describe('Which browser this subscription is, so that a person can tell two apart.'),
  }),
);

/** `POST /me/push-subscriptions`. The endpoint identifies it, so re-subscribing the same browser is an upsert. */
export const pushSubscriptionCreate = named('PushSubscriptionCreate', pushSubscription.pick({ endpoint: true, keys: true }));

/**
 * `POST /me/telegram-link`: the one-time link that connects a chat to this
 * account. The request carries nothing - the session says whose account it is -
 * and this is the answer. Opening the link starts the install's bot, which is
 * what produces the `chatId` in `NotificationChannels`.
 *
 * The URL carries the link secret, so it is answered to the person who asked for
 * it and to nobody else; whoever opens it gets the chat bound to this account.
 */
export const telegramLink = named(
  'TelegramLink',
  z.object({
    url: z.string(),
    validUntil: instant(),
  }),
);

/**
 * What was sent to whom. It is what keeps a due task from being announced
 * twice, and what maps a Telegram reply back to the thing it answers - hence
 * `externalMessageId`, which is the id the channel gave the message and is null
 * for a channel that gives none.
 */
export const notificationSubjectType = named('NotificationSubjectType', z.enum(['alert', 'task', 'plan', 'media']));

export const notificationLogEntry = named(
  'NotificationLogEntry',
  z.object({
    id: id(),
    createdAt: instant(),
    userId: id(),
    channel: notificationChannel,
    category: notificationCategory,
    subject: subjectRef(notificationSubjectType),
    externalMessageId: z.string().nullable(),
    sentAt: instant(),
    expiresAt: instant(),
  }),
);

/**
 * `GET /admin/users`. An administrator is the one other reader of an address and
 * the only reader of an activation code, which is all of `User` as it stands -
 * so there is no narrower admin shape to name, and the list is a page of users.
 */
export const adminUserPage = named('AdminUserPage', page(user));

/**
 * `POST /admin/users`. A sign-up plus the two flags only an administrator may
 * set; both are optional, and an account made this way is active at once and has
 * no activation code, because whoever created it can hand the password over.
 */
export const adminUserCreate = named('AdminUserCreate', accountCreate.extend(user.pick({ isAdmin: true, isActive: true }).partial().shape));

/**
 * `PATCH /admin/users/{id}`: the same fields, each only if it changes. `password`
 * among them, which is how an administrator resets one for somebody who cannot
 * receive the mail.
 */
export const adminUserUpdate = named('AdminUserUpdate', adminUserCreate.extend(user.pick({ isDemo: true }).shape).partial());

/**
 * What a Web Push carries, as the server encodes it and the service worker
 * reads it: the two lines of the announcement and what it is about. It is
 * named here because the worker in the browser and the channel on the server
 * are two ends of one wire, and a field renamed on one end would otherwise be
 * found by a push that shows nothing.
 */
export const pushPayload = named(
  'PushPayload',
  z.object({
    title: z.string(),
    body: z.string(),
    category: notificationCategory,
    subject: subjectRef(notificationSubjectType),
    severity: severity,
    // A week's film is watched on the page of the camera that shot it, and the
    // film's own id says nothing about which camera that is. Without this the
    // worker has nowhere to send a tap but Start.
    cameraId: id().nullable().describe('Where the subject is looked at, for a subject its own id cannot address.'),
  }),
);

/**
 * Which client an API token was handed to. `manual` is one a person made on the
 * account screen and copied somewhere themselves; the others came out of the
 * sign-in flow that client starts (`GET /oauth/authorize`). `mcp` is every AI
 * assistant: which one it is, is the token's name, as the assistant gave it.
 */
export const apiTokenClient = z.enum(['manual', 'swagger', 'garmin', 'mcp']);

/**
 * The clients the sign-in flow knows by name. Any other `client_id` of
 * `GET /oauth/authorize` is an assistant's, handed out by `POST /oauth/register`.
 */
export const apiTokenFlowClient = apiTokenClient.exclude(['manual', 'mcp']);

/** What a token may do: look, or look and change. Only an assistant's can be told to look alone. */
export const apiTokenAccess = z.enum(['read', 'write']);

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
export const apiToken = named(
  'ApiToken',
  z.object({
    id: id(),
    name: z.string(),
    hint: z.string().describe('The first characters of the secret, for telling tokens apart.'),
    client: apiTokenClient,
    access: apiTokenAccess,
    createdAt: instant(),
    lastUsedAt: instant().nullable().describe('Recorded at most once a minute.'),
  }),
);

export const apiTokenPage = named('ApiTokenPage', page(apiToken));

const apiTokenName = () => z.string().trim().min(1).max(60);

/** `POST /api-tokens`. */
export const apiTokenCreate = named('ApiTokenCreate', z.object({ name: apiTokenName() }));

/** `PATCH /api-tokens/{id}`: a token's name is all there is to change. */
export const apiTokenUpdate = named('ApiTokenUpdate', z.object({ name: apiTokenName() }));

/** What `POST /api-tokens` answers: the token and, this once, its secret. */
export const apiTokenCreated = named(
  'ApiTokenCreated',
  apiToken.extend({
    token: z.string().describe('The secret, sent as `Authorization: Bearer <token>`. It is not shown again.'),
  }),
);

/**
 * `POST /api-tokens/authorizations`: the answer of the person on the consent
 * screen to a client's sign-in request. The fields are the request's own, as
 * `GET /oauth/authorize` passed them on, and are checked again here.
 */
export const apiTokenAuthorization = named(
  'ApiTokenAuthorization',
  z.object({
    clientId: z.string().min(1).max(3000).describe('A client the flow knows by name, or the id `POST /oauth/register` gave an assistant.'),
    redirectUri: z.string().url().max(2000),
    state: z.string().max(2000).optional(),
    codeChallenge: z.string().min(43).max(128).optional(),
    codeChallengeMethod: z.enum(['S256', 'plain']).optional(),
    access: apiTokenAccess.optional().describe('What an assistant may do; `read` where nothing is said. The other clients take no choice.'),
    allow: z.boolean().describe('false answers the client `access_denied`.'),
  }),
);

/**
 * `GET /api-tokens/clients?clientId=`: who is asking on the consent screen. An
 * assistant's `name` is what it called itself when it registered - nobody has
 * checked it, which is why the screen shows the address beside it.
 */
export const apiTokenClientInfo = named('ApiTokenClientInfo', z.object({ client: apiTokenClient.exclude(['manual']), name: z.string() }));

/** Where the browser goes next: the client's address, with the code or the refusal. */
export const apiTokenAuthorizationResult = named('ApiTokenAuthorizationResult', z.object({ redirectTo: z.string() }));

/**
 * `POST /feedback/previews` and `POST /feedback`: a report about the software
 * for the people who make it. It is published - the feedback form of the app
 * files the same public issue - so the preview says word for word what will
 * stand there, for the person to agree to. The service adds the time and the
 * app's address once more.
 */
export const feedbackCreate = named(
  'FeedbackCreate',
  z.object({
    kind: z.enum(['bug', 'feature', 'question']),
    title: z.string().trim().min(5).max(200),
    text: z.string().trim().min(10).max(5000),
    withAccount: z
      .boolean()
      .optional()
      .describe('false leaves out the id and name of the account, which are published otherwise so that questions find their way.'),
    deviceId: id().optional().describe('The device it is about: its type, firmware and last sign of life are added.'),
  }),
);

export const feedbackPreview = named(
  'FeedbackPreview',
  z.object({
    title: z.string(),
    text: z.string().describe('The whole text as it will be published, with what is added about the account and the device.'),
    publishedAt: z.string().describe('Where anybody will be able to read it.'),
  }),
);

/** What `POST /feedback` answers. */
export const feedbackSent = named('FeedbackSent', z.object({ url: z.string().describe('The public issue.') }));
