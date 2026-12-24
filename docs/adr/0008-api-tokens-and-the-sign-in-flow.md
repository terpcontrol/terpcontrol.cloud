---
summary: Why a program calls the API with one long-lived, revocable API token rather than a session, what a token may not do, and how the API page and the Garmin widget get one through an OAuth sign-in - read before touching API tokens, `/oauth`, the guards' token handling or the widget's login
updated: 2026-12-24
source: AI assistants over MCP (Chris, 2026-12-24); Chris (2026-12-16, kept tokens on the whole API rather than an allowlist of writes; asked for a token page, one token instead of three, a public API page that explains and makes tokens, the Garmin widget on tokens only, and a login button where one is possible, and an API page that shows only what a token is for); built the same day
paths:
  - server/src/modules/v1/api-tokens/**
  - server/src/common/auth/**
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
- **It opens what a session of its owner opens**, including the picture reads with `?token=` and the exports, the
  account's included. It is resolved against its row and the account on every request, like a session
  (`TokenService`). It is **never an administrator**: the admin routes read only the session credential.
- **It does not open what keeps the account itself, and nothing else is refused to it.** `@SessionOnly()` routes
  answer an API token with 403 `session_required`: sessions, API tokens (including the consent answer), password,
  login address and its cancel, deleting the account. A token lives in more places than a browser - a script, a
  phone's widget settings, the API page's storage - and must not be able to lock its owner out or mint itself
  company. Everything else - inviting, sharing, publishing, moving things, stored logins, webhooks - a stolen session
  does just the same, so refusing it to a token alone would protect nothing (Chris, 2026-12-16). Review rounds on
  2026-12-16 had refused a token one such write after another; none of those refusals were kept. A new route is
  session-only when it is about owning the account, and not otherwise.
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
- **The clients and their addresses are fixed in the server**, never taken from a link (*amended 2026-12-24*: AI
  assistants register themselves, [ADR 0010](0010-ai-assistants-over-mcp.md), and their tokens open `/mcp` only): `swagger` gets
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
  from every place of the week, the rule from the place of the moment.
- The API page keeps the token it was given in the browser (`persistAuthorization`) until **Logout** in its
  Authorize dialog, and says so.
- `POST /v1/sessions` stays for the app, so a widget from before this change keeps working until it is updated.
