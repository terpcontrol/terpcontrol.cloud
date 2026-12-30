---
summary: Who may see and do what on the server, beyond ADR 0001's access rules - sessions, tokens and rate limits, API tokens and MCP, passwords, addresses and usernames, terms of use, account deletion, the demo account, share links and public pages
updated: 2026-12-30
source: split out of server.md on 2026-12-30, its sources with it: AI assistants over MCP (Chris, 2026-12-24); the same view for readers from outside, a grow entered by its phases, films per phase (Chris, 2026-12-24; the form - strip, tabs, player - by the agent that built it); API tokens and the sign-in flow (Chris, 2026-12-16); the docs page behind the /api prefix (2026-12-12); a demo account instead of demo devices (Chris, 2026-12-10); terms of use, their acceptance and the password rule for the hosted cloud's sign-up (Chris, 2026-11-27); the tenth whole-app walk's lists built - a diary day's devices, a place link's grows (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a claim's place a tent, a released device's name (the redesign session's fix round of 2026-11-15); a reset code checked before a new password, after the seventh whole-app walk (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - done tasks of an ended grow, a grow reopened (the redesign session's fix round of 2026-11-14, the second Chris's answer); a grow's reminders resting while it is ended (Chris, 2026-11-14, built by the redesign session); a public grow's age, the profile card (the third whole-app walk's fix round, 2026-11-14); the share card's line over the title (the redesign session's fix round of 2026-11-14); a budget on testing a stream's address (the redesign session, 2026-11-14); the archive routes removed, a window link's reach (Chris's answers and the final fix round's second part, 2026-11-13); the image's swc build broken by `satisfies` (the redesign session, 2026-11-13); Chris (PR reviews and sessions 2025-10..2026-10); rooms, names and `home.people`: the redesign session of 2026-11-12; app-rewrite sessions and their critics 2026-09..10; PRs #27-#141; commit history; codebase cleanup (2026-10-08); checked against the code on 2026-10-08; an ended place's refusals and the archive routes' `own`: the redesign session's clearing-up round of 2026-11-13; an ended place refusing a reminder, a grow and its own change (the redesign session after its critic's walk of the clearing-up round, 2026-11-13); an ended place refusing a camera, a diary line and a preset (the redesign session's consolidation pass of 2026-11-13)
paths:
  - server/src/common/auth/**
  - server/src/common/v1/access.service.ts
  - server/src/common/v1/grow-sight.ts
  - server/src/common/v1/line-sight.ts
  - server/src/modules/v1/sessions/**
  - server/src/modules/v1/account/**
  - server/src/modules/v1/account-deletion/**
  - server/src/modules/v1/admin-users/**
  - server/src/modules/v1/api-tokens/**
  - server/src/modules/v1/mcp/**
  - server/src/modules/v1/sharing/**
  - server/src/utils/demo.ts
---
# Server access: accounts, demo, sharing

The access rules are decided in [ADR 0001](../adr/0001-app-rewrite-data-model.md), "Access"; this is how they are kept
and what was decided since. The rest of the server, [security decisions](server.md#security-decisions) included, is in
[server.md](server.md).

## Sessions and accounts
- A sign-in is a `sessions` row and three JWTs: user 5 min, refresh 30 min (30 days with "stay signed in"), media
  30 days. Every authenticated request resolves its caller against session and account (`TokenService.resolve`), so
  revoking, deleting, deactivating or demoting acts at once, and a media token dies with its session.
- The media token counts only on `GET /v1/media/...` (it once opened the whole account).
- An API token (`tc_…`, [ADR 0008](../adr/0008-api-tokens-and-the-sign-in-flow.md)) is the credential for programs.
  `TokenService.authenticate` recognises it by its prefix and resolves it against `api_tokens` and the account, and
  `request.authTokenType` is `'api'`. `@SessionOnly()` (`common/auth/session-only.decorator.ts`) is what keeps it off
  a route behind `AuthGuard`; a new route that changes how somebody gets into the account needs the decorator. It
  also marks the route `x-session-only`, which `openapi.ts` turns into a `bearerAuth`-only requirement with a note, so
  the route leaves the API page and, with every route listed, is not offered the page's token. A
  download token asked for with an API token carries `api_token_id` and dies with that token. The sign-in flow is
  `modules/v1/api-tokens/` (`/oauth/authorize`, `/oauth/token`). It needs `API_URL_EXTERNAL` and `APP_URL_EXTERNAL`,
  and it answers 503 `sign_in_flow_unavailable` without them.
- `/mcp` (`modules/v1/mcp/`, [ADR 0010](../adr/0010-ai-assistants-over-mcp.md)) is where AI assistants connect. Its tools
  call `/v1` through `fastify.inject` with the caller's token, so a tool never needs a service or a check of its own. An
  assistant's own token answers 401 on `/v1` when it comes from anywhere else. In
  the log those calls carry `mcp-<token id>` as address and `lightMyRequest` as agent. To try it: `claude mcp add
  --transport http terp <API_URL_EXTERNAL>/mcp`, or a token made by hand as the bearer. A new device setting needs a note
  in `settings.ts` (a test says which is missing), and a change to how a device regulates needs `guide.ts`.
- The API page's sign-in runs in a popup that hands its code back through `window.opener`. Helmet's
  `Cross-Origin-Opener-Policy: same-origin` cuts that opener as soon as the popup reaches the app's origin, and
  Chromium applies the policy on a redirect too. So `/api-docs` answers `same-origin-allow-popups`, and
  `/api-docs/oauth2-redirect.html` and the `/oauth/authorize` redirect answer `unsafe-none` (`openapi.ts`,
  `oauth.controller.ts`; found 2026-12-16 when `oauth2-redirect.js` threw on a null opener).
- `DELETE /v1/sessions`, `PUT /v1/me/password` and a moved login address end every other session of the account.
- `@RateLimited` (per address and route, in memory) guards only the doors without a session: sign-in, sign-up,
  activation, password reset, recovery and change, the demo and automation logins (each with its own budget, so demo visitors
  cannot throttle sign-ins), the redemption of an address change, invite lookups, the public and Open Graph routes,
  the registration and token routes of `/oauth`. Few doors with a session have a budget too: a new password, a new
  address and deleting the account, which ask for the current password; making an API token or answering a program's
  sign-in; accepting an invite; a feedback report; and testing a stream's address (`POST /v1/cameras/test-captures`, ten a minute), because each start is an ffmpeg
  run at an address of the caller's choosing that writes nothing to look back at (Chris, 2026-11-14, gave the
  route; the budget is the redesign session's).
- Sign-in, password reset, adding a member by handle and invite previews answer alike whether or not the account or
  code exists. An inactive account gets 403 `account_not_activated` and its code mailed again (at most every 10 min).
  A recovery token is asked about before a new password is chosen - `GET /v1/password-resets/{token}`, 204 or 404
  `reset_unknown`, rate-limited as its redemption and spending nothing -, which tells a stranger no more than a
  redemption would: the token is a random UUID mailed to one address.
- `TERMS_URL` (empty: none) names the install's terms of use. With it, `POST /v1/users` needs `acceptTerms: true` -
  being 18 or older and accepting the terms, in one box - or answers 422 `terms_not_accepted`, and stores
  `termsAcceptance {url, at}` on the account. The address is the version: a new one is terms nobody has accepted, and
  `GET /v1/me` names it in `termsToAccept` to every account whose stored URL differs (null for an administrator, never
  asked of the demo, which has no `/me`). The app puts a gate before the shell until `POST /v1/me/terms-acceptances
  {url}` accepts it; a URL that is not the current one is 409 `terms_changed`, without `TERMS_URL` 409 `no_terms`.
  Admin-created accounts accept at that gate. The privacy statement (`PRIVACY_URL`) is information under Art. 13
  GDPR: linked at sign-up, never agreed to, nothing recorded.
- A new password a person sets for themselves needs 8 characters (EN 303 645, BSI): sign-up, `PUT /v1/me/password`
  and a recovery redemption answer 422 `password_too_short` with the field named. The wire contract keeps `min(1)`,
  because the same schema carries the password signed in with, which may predate the rule. Passwords an
  administrator sets - the admin routes and `ADMINUSER_PASSWORD` - are not checked: that is the operator's call, and
  the local test stacks create their account with a short throwaway password.
- A person moves their own login address with `PUT /v1/me/email {currentPassword, email}` (issue #254, Chris
  2026-12-07; ten a minute): a session somebody else holds must not move the address the recovery mails go to. A
  wrong password is 401 `current_password_wrong`, the same address (case and outer spaces aside) 422
  `email_unchanged`, a taken one 409 `email_taken`. With `REQUIRE_ACTIVATION` the new address must prove it is
  reachable: a random UUID, stored only as its hash in `emailChanges`, is mailed to it, valid 24 h and once; only the
  newest counts, `DELETE /v1/me/email-change` drops it, and until `POST /v1/email-changes/{code}/redemptions`
  (open, 204, 404 `email_change_unknown`, nothing about whose account it was) the old address stays the login. A
  redemption whose address was taken meanwhile is 409 `email_taken`. A new password - changed, recovered or set by an
  administrator - and an administrator setting the address drop a waiting change: securing the account must also
  stop a code asked for with the old password. Without it the address moves at once. On the
  move the old address is told in both languages (a failed send is only logged), every other session ends, recovery
  links are retired and the alarm address follows only where it was the old login address. The `ADMINUSER_*`
  account keeps its address (409 `admin_address_kept`, `Me.emailKept`): the next boot would create it again under
  the configured one. An administrator's change under Verwaltung stays as it was.
- **What an account names is checked to be its own** (2026-12-22). Its avatar is a picture it uploaded as
  `kind: avatar` (422 `avatar_not_own`); the public page and the export ask the same (`isAvatarOf`). What goes with a
  deleted account is decided by who uploaded a picture and where it hangs, never by a row that names it: a guest's
  photo in a host's diary is the diary's. A Telegram chat is only connected by its signed link; `PATCH /v1/me` keeps
  it or drops it (422 `telegram_not_linked`), so unlinking has no Undo. A mail address for notifications may be
  another than the login: a mail to such a one says in both languages which account entered it, and an account names
  at most five of them a day (429 `too_many_addresses`).
- **An administrator's `isActive` drops the activation code**: from then on it is the administrator's decision. A
  switched-off account is refused with 403 `account_deactivated`; one that still waits for its code with
  `account_not_activated`, and is sent it again. After the upgrade that brings `041-ended-access`, switch an inactive
  account that owns nothing off once more: it looks like one that waits for its code.
- **`taskId` on a diary line ticks the task off**, so it needs what ticking needs: `log` on the reminder's subject,
  `manage` on a plan step's device. A line that is not about the reminder's grow or place, or names a task that is
  gone or already ticked off, is written without it, in `PATCH` too. A line closes a due reminder of the place, and
  quietens its devices, only where its author may log in that place.
- **An address and a username are one whatever their case, and stored as typed** (Chris, 2026-12-22). `users.emailKey`
  and `users.handleKey` hold `nameKey` of them, required and unique; `AccountsService.store` and `apply`, the only
  writers, set them. Everything that finds an account by either name goes by `namedLike`: sign-in, sign-up, a reset -
  whose mail goes to the stored address, not to the one typed -, adding a member, `/@name`, and the `ADMINUSER_*`
  account at boot, so another case in the environment does not create a second administrator.
- **Two accounts whose names differ only in case or spacing are not wanted** (Chris, 2026-12-23): the server does not
  start on a database that holds such a pair, `migrate:check` says so beforehand, and a person sorts it out. One
  address is one person, so the unwanted account goes; one username may be two people, so one of them gets another
  (`AccountsSharingAName`, `migrations/account-names.ts`; the steps are in `server/src/migrations/README.md`). Nothing
  else in the code knows such pairs. Every start asks, not only step `045-account-names-and-former-owners`, and fills
  the keys that are missing or old: a version from before the keys, run for a while after a rollback, writes accounts
  without them and moves names without moving their key. The indexes are sparse, so it can go on making accounts.
- **A username is letters a-z, digits and `. _ -`, with at least one letter or digit, at most 30 characters** (Chris,
  2026-12-22), because it is an address (`/@name`) and the only name others see: 422 `handle_invalid`, by
  `usernameFits` (`shared-types/src/v1/usernames.ts`), which the forms ask too. It is asked of a name being taken, by
  a sign-up, its owner or an administrator; a name from before the rule stays, and a write that repeats it is no
  change. A sign-up's address must be one a mail can reach (400 `validation_failed` naming `email`); signing in and
  an administrator's account take any text, for logins that never were an address (`ADMINUSER_USERNAME=admin`).
- `DELETE /v1/me` and `DELETE /v1/admin/users/{id}` run one resumable cascade (`account-deletion.service.ts`). It
  refuses the `ADMINUSER_*` account (409 `admin_account_kept`), which the next boot would re-create anyway. Deleting
  one's own needs the password (Chris, 2026-12-22), as moving the address and changing the password do: `DELETE
  /v1/me {currentPassword}`, ten a minute, 401 `current_password_wrong`.
  Its grows go by the rule of a grow deleted on its own (`removeGrowRemains`): what a host's devices and plan
  recorded while one stood in their place stays in the host's diary, without the grow (Chris, 2026-12-22).

## Demo mode
- `POST /v1/sessions/demo` opens a session without an account (user id `demo`, never admin, its own rate budget).
  `DemoReadOnlyGuard` is global: anything but a read is 403 except under `/v1/sessions`, so no new write route can
  forget it.
- **One account is the demo account** (Chris, 2026-12-10; until then single devices, places, cameras and grows
  carried a flag that was set in MongoDB by hand): `users.isDemo`, on one account at most - a unique partial index
  holds it. An administrator sets it under Verwaltung › Demo-Konto ("Dieses Konto zum Demo-Konto machen") or on any
  account under Benutzer, asked first; on the wire it is `isDemo` in `PATCH /v1/admin/users/{id}`, which takes it off
  the account before. Deactivating or deleting the account ends it for good. `GET /v1/me` does not tell it. Without one the demo is empty, and step `039-demo-account` picks none: whoever
  put one device into the demo agreed to that device and not to the whole account.
- `GET /v1/sessions/demo` says whether there is a demo (`{available}`), openly and never whose it is. The app offers
  one, on the sign-in and on the Start of an empty account, only on a yes: a self-hosted install has none until an
  administrator picks an account, and an administrator can end it at any time, so it is no build setting.
- A demo session reads everything the account owns, ended and archived included, and a grow of somebody else's only
  while it runs in one of the account's places (Chris, 2026-10-17: that place's Start shows it, so its page and charts
  have to open). What others share with the account is not shown: a grow's time in a place of somebody else is left out
  of its days, curves and report (`GrowsService.requireFor`, by the grant's `tourOf`). Nor are the account's exports
  (`personal` in `access.service.ts`). Which account it is, is read on every request (`TokenService.resolve` -> `demoOwnerId`), so open
  sessions follow a change; an account that is not active or is being deleted is shown to nobody. Lines name nobody, on Start as in the
  diary.
- It is redacted by `utils/demo.ts` (camera address, DID, uid, IP and errors, socket addresses, what the hardware
  report says of the same, URLs in lines); alarm targets and a plan's mail address are withheld by `alarm.wire.ts` and
  `plan.wire.ts`, as from anybody who may not manage the device. Anything new that describes the owner's home has to be
  added there.
- The demo grant is `redacted` (the owner's privacy applies: weights, counts) but not an outsider (`isOutsider` in
  `common/v1/access.types.ts`): only a link or a public page loses device ids, room id, tasks and alerts. Gating
  those on `redacted` left a place on the demo's Start without its device.

## Share links and public pages
- The token comes as `X-Share-Token` or `?share=` and is looked up on every request, so revoking is immediate. A
  `public_page` link dies when its grow stops being public; a space link covers a grow only if the grow stood in the
  space within the link's window. **A grow link whose window ends reaches the places the grow stood in during it**,
  each only over the grow's stay there (`stayInside`, `common/v1/access.service.ts`; the redesign session of
  2026-11-13): their timeline alone, clamped to that stay and told as that grow's (`Grant.onlyGrow`), so a link made
  from Verlauf for a stretch shows its curves; a link onto a running grow reaches no place. **It never opens the place**
  (Chris, 2026-12-22): a route on a space refuses a grow's link unless it says `{ throughGrow: true }` in `@Requires`,
  and only one that can tell a single grow's part may say it. A live link cannot be deleted (409 `share_link_live`); it is revoked first.
- **A guest's grow tells of its host's place up to the end of the guest's access** (Chris, 2026-12-22;
  [ADR 0001](../adr/0001-app-rewrite-data-model.md), "Access"; `common/v1/grow-sight.ts`). Whatever reads a grow's
  `placements` to find readings, pictures or lines takes the narrowed grow: `GrowsService.requireFor(id, grant)`,
  `access.seen(grows, eyes)` where there is no grant. The stored row is for writing and for where the grow stands.
  Whatever ends a membership calls `endSight` or `endSightWith` first.
  The limit is no property of a link: the row stores the window and switches its maker asked for, and `create` and
  `update` take any; each read through it is cut anew to what the grow's owner may see then (`guest-sight.spec.ts`).
  A phase set in a place the grow's owner has no access to - by the host's preset or plan too - records the stage
  alone, no targets and no controller (`PhaseWriterService.setPhase`); the host's bands come from the device's record.
  It holds the other way round too: anybody but the grow's owner gets a stay in a place closed to them without the
  place. Whatever answers lines of a grow passes them through `access.seenLines(lines, grant)` before serialising
  (`common/v1/line-sight.ts`), which also leaves out the ids of pictures the reader may not open.
- **The owner of a place manages a guest's grow in it and never owns it** (Chris, 2026-12-22; same section): the
  grant says `asHost`. A route that deletes a part of a grow under `manage` calls `refuseTheHost(grant)`
  where somebody else put it there, and so does one that can empty it. A list that
  prints a grow names its owner where that is not the reader (`ownersNamed`, `common/v1/people.ts`), and whatever
  prints an entry hands on the people of `peopleOf(entry)`: its author and who changed it last.
- **A reader from outside gets every tab of a grow** (Chris, 2026-12-24), each read when it is opened: `/weeks`,
  `/pictures` and `/report` under `/v1/public/grows/{slug}` and `/v1/shared/{token}`. They are routes of their own
  rather than the member's: the address decides the grant, so the owner's session never changes what a public page
  answers. The page itself carries the phases (`chapters`), the plants (`plantList`, null where the counts are
  hidden) and the feeding scheme.
- **What a phase is played as** is `GrowChaptersService` (`modules/v1/diary/grow-chapters.service.ts`), one answer for
  the member's `GET /v1/grows/{id}/chapters`, the public page and the report. The film the builder keeps
  of every phase comes first, one somebody asked for instead while it leaves out less than a day of it, and week films
  only for a day or more no phase film shows, each told by the phase its middle lies in - a phase too short to hold a
  middle takes the film that shows most of it. A reader from outside is played only films wholly inside a stay, which
  is why a week a grow stood in a place for only a part of has a second film, of that part (Chris, 2026-12-24 and
  12-25; how these films and the one of the whole grow are made: [terp-cam.md](terp-cam.md)).
- **A reader's window is closed only once it ended longer ago than a reading stays current** (`closedBefore`,
  `common/v1/range.ts`; the agent's fix after a review, 2026-12-24). The window of a running public grow ends at the
  instant it was asked for, so a plain `endsAt < now` calls every such page closed. In a closed window the last phase
  and the last week end on the window's last day (`dayTo`), which is null only for a phase that runs on into today.
- A link or public reader must gain nothing. The window rule exists once, in `common/v1/range.ts`, as does whether a
  link or an invite still opens anything (`stillValid`); three private copies of the window had grown up and the grow
  report had none, which handed a fortnight's link the whole grow. Every route a link reaches clamps with it, applies
  the grant's `redacted` and `includeCameras`, and is tested outside the window. A film is served only when it lies
  wholly inside the window (refused, not cut); a grow's cover and film are exempt. So a cover is checked when it is
  set (422 `cover_not_of_grow`): a picture of the grow, one its uploader put into a line of its diary, or a still a
  camera took where the grow stood at the time - never another account's picture, an avatar or an export - and no public
  page serves an export whatever names it (`belongsToGrow`; review of 2026-12-16).
- Redacted readers get pictures re-encoded without metadata (migrated photos carried GPS), `null` device ids and
  camera owner, and only the diary kinds on the timeline. The share card is cached `public, max-age=300`, the Open
  Graph shell 120 s; a link's open counter is written at most once a minute.
- A share card's line over the title leaves out what the line under it says already, and a grow without a
  description of its own gets none (`metaLineOf`, `growSentence`, `modules/v1/sharing/link-card.ts`; the redesign
  session of 2026-11-14, after a card said "@handle · Tag 13 · Veg" twice); nor does a profile's card repeat the
  handle its title is (the third whole-app walk).
- A grow on a public profile and a followed one is dated by its newest sign of life, labelled by what it was
  ("Bild / Messwert / Eintrag vor …"; `updatedBy`, `growsMoved` in `modules/v1/grow/grow-moved.ts`), and a grow
  nothing moved since its start shows no age; the grow row's `updatedAt` had said "vor 20 T" beside today's
  picture ([ADR 0001](../adr/0001-app-rewrite-data-model.md)).
