---
summary: Why a program calls the API with one long-lived, revocable API token rather than a session, what a token may not do, and how the API page and the Garmin widget get one through an OAuth sign-in - read before touching API tokens, `/oauth`, the guards' token handling or the widget's login
updated: 2026-12-16
source: Chris (2026-12-16, kept tokens on the whole API rather than an allowlist of writes; asked for a token page, one token instead of three, a public API page that explains and makes tokens, the Garmin widget on tokens only, and a login button where one is possible, and an API page that shows only what a token is for); built the same day
paths:
  - server/src/modules/v1/api-tokens/**
  - server/src/common/auth/**
  - server/src/common/v1/reach.service.ts
---
# 0008 API tokens and the sign-in flow

Status: accepted

## Context

A session is made for the app: three signed tokens (user, refresh, media), a five-minute user token, and a renewal
loop. The media token is separate because it sits in picture URLs, which get copied and shared, and a leaked one
must not open the whole account. A program has none of those needs. It wants one key that keeps working, and its
owner wants to see that key, name it and revoke it. The Garmin widget used to sign in with an e-mail address and
password kept in the phone's widget settings, and it opened a new session on every start.

## Decision

- **An API token is one opaque secret**, `tc_` plus 240 random bits in base64url. Only its SHA-256 is stored
  (`api_tokens`), so a request is matched by an index lookup. A token has a name, a hint (its first characters) and
  the client it was made for. It never expires, `lastUsedAt` is written at most once a minute, and it is revoked on
  the account screen (`/me/api-tokens`).
- **It opens what a session of its owner opens**, including the picture reads with `?token=` and a grow's export.
  It is resolved against its row and the account on every request, like a session (`TokenService`). It is **never
  an administrator**: the admin routes read only the session credential.
- **It does not open what keeps the account itself.** `@SessionOnly()` routes answer an API token with 403
  `session_required`: sessions, API tokens (including the consent answer), password, login address, the
  address-change cancel, deleting the account, accepting the terms, and `PATCH /v1/me` (it carries the notification
  channels and the public profile). Also session-only is what hands somebody else lasting access or a copy of the
  alerts, or reads the ways in already out there: making an invite or listing a space's invites, adding a member or
  changing their role, making, changing or listing share links, a Telegram link, a push subscription, giving a device
  up (old firmware lets anybody claim a released device), or claiming one (a device its holder built could relay a
  camera's stream and login, or hear what the account sends it). Where it is one
  part of a request a token may otherwise make, the route refuses that part (`refuseApiToken`): a grow made public
  or its cameras shown, a plan template published, an alarm rule or a plan with an address of its own (`delivery.custom`,
  `notify.email`; a token is told neither, and the null it sends back for a plan keeps the address there), a
  camera's stored login carried to a new address on another host (a session may: it is how an address is corrected
  after the router handed the camera a new IP). A token leaking out of a script
  must not be able to lock the owner out, make more tokens, or leave a second way in that outlives its revocation.
  Nor does a token read what the account keeps secret and what outlives it: the account's webhook is answered
  without its URL and headers, an alarm rule without its own address (`delivery.custom` is null), and the account
  export, which carries both, is a session's to build, follow, cancel and read; a socket is added or re-addressed by a token
  only with its own login, because one sent none is reached with the login the device keeps - its broker password
  for a socket that never had one - in the query of a plain HTTP request to the new address.
  Nor is a camera with a stored password pulled through another device, or switched between the cloud and a
  device's tunnel, without a login of its own: the device relays the stream's bytes, login included.
  For the same reason accepting an invite is session-only, and a token puts a grow or a camera only in a place of
  its owner (`AccessContext.viaApiToken`): either one in another account's place is seen by everybody in it while it
  stands there; nor does a token reopen a grow that ended in another account's place. Nor does a token move a grow,
  a camera or a device into one of the owner's own places, or a place into a room, where a member or an open share
  link it did not reach before is let in (`ReachService.widens`): a member keeps what they were let into after the
  token is revoked, and one who may manage a camera or a device may send its stored login wherever they like. A grow
  made in such a place has nothing yet to show, so making one there stays open.
  Nor does a token show strangers a camera still nobody chose to show them (`ReachService`). Public pages
  judge a still by where its camera hangs now and where the grow stood when it was taken, so a token hangs no camera
  - added, moved, or carried along by its device, also the buried camera row a device's next report brings back - in
  a place a public grow with cameras shown ever stood in or an open share link with cameras reaches (on the place, a
  grow that stood there, or the room it stands in), moves no place with cameras into a room such a link is on, and does not stretch where such a grow stood, nor move it, even now, into a place a camera is filed under: no backdated move or split, no
  correcting or undoing a stay, no earlier start, no later end or reopening. A cover and a grow's film are shown even
  where a grow's cameras are hidden, so a token makes no camera picture a cover and asks for no film of a whole grow
  (review rounds of 2026-12-16).
- **A token may do what a session may, minus these exceptions - not only an allowlist of writes.** Review rounds kept
  finding new ways for a token to leave lasting access, a secret or a public exposure behind, and limiting tokens to
  reads plus a fixed list of writes was weighed as the way to end that. Chris chose to keep the full API for tokens
  and close each way found (2026-12-16). So a route that writes something placing, publishing, sharing or reaching
  outside the account has to decide what a token may do there, and a new such route needs that decision too.
- **Taking the account back ends its tokens.** A password changed with `PUT /v1/me/password` ends every token and
  every other session. A password reset by the recovery mail, or set by an administrator, ends every token and every
  session - a session left alive could mint the next token at once; an administrator setting their own keeps the one
  they do it with. A login address moved, by its owner or an administrator, ends every token and every other session too. "Sign out everywhere" ends
  sessions only; the token list is where a token is ended on its own. The
  boot-time reset of the configured admin account from `ADMINUSER_*` ends nothing; that account's tokens are never
  admin either.
- **The sign-in flow is OAuth 2.0's authorization code grant** (RFC 6749, PKCE from RFC 7636) at `/oauth`, beside
  `/v1` because its answers have the RFC's shapes. `GET /oauth/authorize` checks the request and sends the browser
  to the app's consent screen (`APP_URL_EXTERNAL` + `/connect`). The screen answers through
  `POST /v1/api-tokens/authorizations`, which redirects back with a five-minute single-use code
  (`api_token_codes`). `POST /oauth/token` trades the code for a token named after the client.
- **The clients and their addresses are fixed in the server**, never taken from a link: `swagger` gets
  `API_URL_EXTERNAL` + `/api-docs/oauth2-redirect.html` with PKCE S256 required, and `garmin` gets
  `connectiq://oauth`, the one result address Garmin documents for `Authentication.makeOAuthRequest`. A flow that
  sent its code to any address a link named would hand a token to whoever wrote the link, behind a consent screen
  that names a client the person trusts. The Garmin exchange does not compare `redirect_uri`, because Connect IQ has
  been seen rewriting it to `gcm://oauth` in the widget's next request. A code is bound to its client, so the
  comparison would add nothing.
- **The API page is public**, as it already was, and explains tokens in its description. Its **Authorize** dialog
  takes a pasted token (`bearerAuth`) or runs the flow (`signIn`).
- **The API page shows only what a token is for** (Chris, 2026-12-16): the routes an API token opens, with the token
  as the only scheme - no device protocol, sign-in, sessions, admin, public pages, share, picture or cookie
  credentials. One document, narrowed by a filter rather than kept twice: a route drops out by its security (it
  takes no credential or another one) or by `@ApiInternal()` (`common/api-internal.decorator.ts`, on what a token
  could call but is not meant for - the admin controllers). `API_DOCS_ALL_ROUTES=true` turns the filter off; the
  integration suite runs with it, so `openapi.spec.ts` still holds every route's answers against the document, and
  `test/unit/openapi-public-routes.spec.ts` holds the filter.
- **The Garmin widget uses tokens only** (built in a pull request of its own, after this server change). It gets
  one by the flow on the phone, or one pasted into its settings (`api_token_prop`), and keeps it.

## Consequences

- The flow needs both `API_URL_EXTERNAL` and `APP_URL_EXTERNAL`. Without them `/oauth/authorize` answers 503
  `sign_in_flow_unavailable` rather than guessing where the app is.
- A token in a picture URL is the whole token. That is accepted for the widget, whose URLs go only to the paired
  phone. Somebody sharing picture links should use the app, whose URLs carry the media token.
- The Garmin client has no PKCE yet. A code caught on its way back (`connectiq://` can be registered by another
  app on Android) could be traded for a token; the widget could send an S256 challenge with `Toybox.Cryptography`,
  untried because no Connect IQ SDK was at hand. Its `state` is not cryptographically random either.
- Left open, all minor: a code exchange already past its code when the tokens are revoked still makes its token (a
  window of one request); the consent screen's **Allow** is clickable at once, with only a frame check against
  clickjacking; every sign-in on the API page makes another token named *Swagger*, which the token list ends. The grow's
  pictures page can offer, on a week the grow moved, a still the cover rule then refuses (422): the list picks stills
  from every place of the week, the rule from the place of the moment. An alarm rule set to report delivery errors writes the error into the
  diary, and for a webhook that names the host it could not reach - a rule's own address, which a token is otherwise
  not shown. A token may edit a plan template the owner already published, and retune an alarm rule that already
  has its own address so that it mails that address more often (at most every five minutes, with fixed text). A token may read a camera still and upload its bytes as a photo of the grow, which a public page and the
  cover then take as any photo; it shows nothing the token could not already read, and no still taken later. A
  camera's stored login name, unlike its password, follows a new address to another host. A camera's stream address answers a login written into its query
  string (`?user=…&password=…`, which some cameras take) to a token as to a session; only the address's own login
  part is kept back.
- The API page keeps the token it was given in the browser (`persistAuthorization`) until **Logout** in its
  Authorize dialog, and says so.
- `POST /v1/sessions` stays for the app, so a widget from before this change keeps working until it is updated.
