---
summary: How the server is put together and what every route obeys - process and boot, configuration and env variables, the /v1 contract and status codes, sessions and accounts, demo mode, share links, the broker side of MQTT, security decisions
updated: 2026-12-24
source: AI assistants over MCP (Chris, 2026-12-24); the same view for readers from outside, a grow entered by its phases, films per phase (Chris, 2026-12-24; the form - strip, tabs, player - by the agent that built it); API tokens and the sign-in flow (Chris, 2026-12-16); the docs page behind the /api prefix (2026-12-12); a demo account instead of demo devices (Chris, 2026-12-10); terms of use, their acceptance and the password rule for the hosted cloud's sign-up (Chris, 2026-11-27); the tenth whole-app walk's lists built - a diary day's devices, a place link's grows (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a claim's place a tent, a released device's name (the redesign session's fix round of 2026-11-15); a reset code checked before a new password, after the seventh whole-app walk (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - done tasks of an ended grow, a grow reopened (the redesign session's fix round of 2026-11-14, the second Chris's answer); a grow's reminders resting while it is ended (Chris, 2026-11-14, built by the redesign session); a public grow's age, the profile card (the third whole-app walk's fix round, 2026-11-14); the share card's line over the title (the redesign session's fix round of 2026-11-14); a budget on testing a stream's address (the redesign session, 2026-11-14); the archive routes removed, a window link's reach (Chris's answers and the final fix round's second part, 2026-11-13); the image's swc build broken by `satisfies` (the redesign session, 2026-11-13); Chris (PR reviews and sessions 2025-10..2026-10); rooms, names and `home.people`: the redesign session of 2026-11-12; app-rewrite sessions and their critics 2026-09..10; PRs #27-#141; commit history; codebase cleanup (2026-10-08); checked against the code on 2026-10-08; an ended place's refusals and the archive routes' `own`: the redesign session's clearing-up round of 2026-11-13; an ended place refusing a reminder, a grow and its own change (the redesign session after its critic's walk of the clearing-up round, 2026-11-13); an ended place refusing a camera, a diary line and a preset (the redesign session's consolidation pass of 2026-11-13)
paths:
  - server/**
  - shared-types/**
  - docker-compose.yaml
  - .env.sample
  - rabbitmq/**
---
# Server

NestJS 12 on Fastify, with Mongoose, the InfluxDB client and mqtt.js; how it was moved there and what the HTTP layer
keeps from Express is [ADR 0004](../adr/0004-server-on-nestjs-and-fastify.md). Model, access rules and routes are
decided in [ADR 0001](../adr/0001-app-rewrite-data-model.md); what a device sends and receives is
[the device protocol](../device-protocol.md). What the engines do - alarms and notifications, device settings and
plans, read models - is in [server-engines.md](server-engines.md); storage, exports, cleanup and retention in
[data.md](data.md), migrations and backups in [data-operations.md](data-operations.md); cameras in
[terp-cam.md](terp-cam.md). The code comments are thorough: this says where things are and which rules span files.

## Map
- `server/src/main.ts` boots, `app.module.ts` lists the modules in order of dependence. `modules/device-protocol/` is
  the frozen boundary to the hardware, `modules/v1/*` are the API slices, `common/v1/` is what they share
  (`access.service.ts`, `range.ts`, `entry-writer.service.ts` - the only writer of diary entries - `problem.ts`).
- A slice that needs another names a port (an injection token, injected `@Optional()`) and `wiring.module.ts` binds
  it; there is no `forwardRef`, keep it so. Nest says nothing when this goes wrong: an unbound port silently does
  nothing (an unbound `ALARM_ROUTING` once dropped every routed alarm) and a provider cycle boots and never listens.
  After adding one, check the binding and that the server really listens.
- Outside `/v1`: `/device/*` and `/auth/v0.0.1/device/*`, `/mqttauth/:secret/*`, `/healthz`, `/readyz`,
  `/telegram/:secret`, `/terpcam/relay` (an HTTP upgrade), `/g/:slug`, its tabs and `/@:handle` (Open Graph shells),
  `/api-docs` with `/swagger.json`.
- **The docs page names no absolute path** - not in its asset links, not in a redirect (`src/openapi.ts`). The hosted
  cloud serves the API under `/api` behind a reverse proxy, and an absolute `/api-docs` drops the prefix and lands on
  the webapp. That proxy still has a rule from before the rewrite that sends `/api/api-docs` to `/api/api-docs/`, so
  the slashed form serves the page (Nest renders it with `./` links) and must never redirect back; only
  `/api-docs/?query` and a wrongly cased slashed form get the relative `../api-docs`. `index.spec.ts` resolves every
  asset from each spelling (2026-12-12, when `/api/api-docs/` bounced to the webapp). In a browser that has opened
  the app, the app's service worker must also let the path through ([webapp.md](webapp.md#pwa-install-push)).
  Nest's Swagger page names no viewport and offers no option for one, so the same hook writes it in; without it a
  phone lays the page out 980 px wide.

## Process
- One Node process (`node dist/main.js`), one compose `server` service. The in-memory rate limits, the per-device
  locks of the ingest and the alarm engine and the tunnel table rely on that; a second replica or a worker cluster
  needs shared state first.
- Boot: `NestFactory.create`, the migrations, `listen`. Everything that works on its own starts in `onModuleInit`,
  which `listen` triggers, so a migration sees a quiet database. Also at boot: the environment is validated
  (`config/validate-environment.ts` names every missing variable, then exit 1); the five hardware device classes -
  fridge, fan, light, plug, controller - are seeded (a type without one is refused at `POST /device/register`, the
  retired dryer included); the `ADMINUSER_*` account is created, or made admin and active **with its password reset
  to the configured one** - a password changed in the app is lost on the next restart.
- `/readyz` answers 200 once the admin account exists; the compose health check and `scripts/wait-for-healthy.sh`
  read it. Background loops are kept out of it on purpose - a lagging loop must not take a working API out of
  rotation - and report on `GET /v1/admin/stats` (`retention`, `alarmWatch`).
- A throw nobody catches, an unhandled rejection included, ends the process on purpose (`main.ts`) and
  `restart: always` brings it back. Work without a caller - timers, MQTT and stream callbacks - runs through
  `BackgroundWork` or `logIfItFails` (`common/background-work.ts`), which log a failure as `<name> failed: <stack>`.
  A periodic job is `repeat` (fixed ticks, a tick skipped while the last pass still runs) or `loop` (the next pass
  armed only once one has finished, its delay computed per pass if need be), never a timer it re-arms itself in a
  `finally`; neither arms anything while the server stops. A `void` promise fired from a timer once crash-looped a
  server. A socket and a listening server keep an `error` listener for as long as they live: a broken connection ends
  only itself.
- Loops: MQTT connect (retry 5 s), plan engine 20 s, alarm health 60 s, schedule clocks 60 s, firmware rollout 10 s,
  camera poller (5 s between passes), export builder and the sweep of old exports 5 min, timelapses, task announcer, weekly recap and the resume of
  unfinished account deletions hourly, cleanup and climate retention daily.
- SIGTERM: logged at both ends around `app.close()`; the tunnel tells every device it is closing while the broker is
  still connected (`beforeApplicationShutdown`); then the signal is re-raised.
- Logs: console, plus daily files under `LOG_DIR` (`debug/`, `error/`, 30 days). `LOG_DIR` is an image constant, like
  the container ports: `server/Dockerfile` sets it and creates the directory for its user; compose neither passes it
  nor gives it a volume, so the files go with the container. `SERVER_LOG_FORMAT=disabled` drops the access lines;
  `/v1` refusals log 5xx as error, 404 as debug, other 4xx as warn.

## Configuration
- Defaults, also values derived from other variables, live in `docker-compose.yaml`; the server reads what compose
  passes (Chris, 2026-09-09 and 2026-09-30: "not the first time this happened"; rule in `AGENTS.md`). Example:
  `TERPCAM_RELAY_URL: ${TERPCAM_RELAY_URL-${API_URL_EXTERNAL}/terpcam/relay}` - `-` keeps an empty value empty,
  which turns the relay off. Code falls back only where the value is also read outside compose, and says so
  (`MIGRATION_LOCALE` for `npm run migrate`, `RETENTION_CLIMATE_DAYS`).
- Settings are explained in `.env.sample`, in their service's section, not in compose comments. Container ports are
  constants; only the published port is a setting (Chris, 2026-09-29). A `*_PORT_EXTERNAL` may carry a bind address,
  and what need not be reachable from outside keeps the localhost bind `.env.sample` gives it. The MQTT ports stay
  bare: they are compiled into the firmware.
- Required: `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `SECRET_KEY` (from `TOKEN_SECRET_KEY`), `LOG_DIR`, `ADMINUSER_*`,
  `API_URL_EXTERNAL` - the only source of absolute URLs; the old `Host`-header fallback let a request put its own
  address into every public diary's `og:image`.
- The rest is off until set (`.env.sample`). `PREMIUM_*` unset gates nothing, so a local stack shows the enforced
  Premium screens only with `PREMIUM_ENFORCED`, `PREMIUM_EXTEND_URL` and `PREMIUM_PRICE_LABEL` set.
  `AUTOMATION_TOKEN` buys a 5-minute token at `POST /v1/sessions/automation` for an administrator without an
  account or session row - enough for `/v1/admin`, nothing that needs a person (the firmware build CLI,
  `fw-buildcontainer/cli.py`).
- Behind a reverse proxy the server trusts exactly one hop (`trustProxy`, `main.ts`), so the proxy must send
  `X-Forwarded-For` and `X-Forwarded-Proto`, or all clients share one rate-limit budget. What the camera relay and
  firmware uploads need of the proxy: `.env.sample` and [terp-cam.md](terp-cam.md).

## The /v1 contract
- Wire shapes are zod schemas in `shared-types/src/v1/`; `npm run generate` writes `v1.d.ts`, `v1-schemas/` and
  `openapi-schemas.json`, all committed, and CI fails on a stale generation. Why two entry points, and why server and
  shared-types must be on one zod version: the header of `shared-types/scripts/generate.mjs`. A rule both ends apply
  (`value-age.ts`, `alert-routing.ts`, `day-night.ts`, `plan-clock.ts`, `steering.ts`, ...) lives beside the schemas
  in a schema-free module, which the web app and the simulator load at runtime - how such a module may import:
  [webapp.md](webapp.md#the-shared-contract).
- Routes declare `@V1Answer(schema, { status })`, validate with `@V1Body`/`@V1Query` and need a tag with a
  description in `TAGS` (`src/openapi.ts`); `test/specs/openapi.spec.ts` holds real answers, bodies and refusals to
  `/swagger.json`. The page and `/swagger.json` list only what an API token is for (`src/openapi-public-routes.ts`,
  [ADR 0008](../adr/0008-api-tokens-and-the-sign-in-flow.md)); the suite sets `API_DOCS_ALL_ROUTES=true` to see every
  route. A new route a token can call that is not for somebody's own program gets `@ApiInternal()`.
- Secrets are not in the contract, and their fields are `select: false` ([data.md](data.md)). Answers go through
  serialisers, never as a stored row - sign-up once answered the bcrypt hash and the activation code.
- Bodies drop unknown fields. Query flags are `z.enum(['true','false'])` read as `=== 'true'` (`z.coerce.boolean()`
  reads `'false'` as true); instants use `instantQuery()` (an untyped `'1'` became 2001-01-01); a list
  (`metrics=a&metrics=b`) is `repeated(item)` (`common/v1/validation.ts`), because one value arrives as a string and
  several as an array; a sparse enum-keyed map is `z.partialRecord`, because zod 4's `z.record` over an enum demands
  every key.
- Every access decision is `access(ctx, subject, need)` (`AccessService`); never hand-roll an ownership check. Its
  `Grant` also says what the reader may see: the window (`clampRange`), `redacted`, `includeCameras`. A space answers
  `youMay` (`own` · `manage` · `log` · `view`) per reader, from `SpacesService.mayIn`, which
  `test/unit/v1-spaces.spec.ts` holds to `access()`; clients draw from it rather than re-derive a role. The one
  exception are rows in no space and of no grow (saved charts, feeding schemes): `ownRows` for a list (personal, even
  for an administrator) and `requireOwned` for one named row (`common/v1/owned-rows.ts`). A route about the caller's
  own account takes its id from `accountOf` (`modules/v1/caller.ts`), which answers a demo session 403 `no_account`.
- 401 means only "no valid session": the webapp refreshes once and replays on it, so an authorization failure must
  never answer 401. What the caller may not see, what never existed and what is somebody else's answer the same 404
  (`AccessService.require`), also when a list filter names it (except `tasks?assigneeId`); a refused write on
  something visible is 403, and so is a non-admin on `/v1/admin`.
- One global filter answers every throw, `ApiExceptionFilter` (`common/exception.filter.ts`): a problem document
  under `/v1`, `{ message }` beside it, plain text for a `PlainTextException` (the broker's auth backend reads words).
  A Nest `HttpException` under `/v1` gets its status's generic code (`not_found`, `forbidden`); a refusal a client
  must tell apart is thrown with the helpers of `common/v1/problem.ts`. A second global filter would never be asked.
- Every cursor-paged list is read with `findPage` and answered with `mapPage` (`common/v1/pages.ts`), never a
  hand-built query: it puts visibility, filters and cursor under one `$and`, because two `$or` in one object overwrite
  each other ([data.md](data.md#mongodb)). A list built in memory cuts its page with `pageOf`. A list widens as
  `access()` does (a room membership covers the spaces in it: `withSpacesInside`, `common/v1/rooms.ts`). An
  administrator's own lists stay personal; the install is read via `/v1/admin/*`.
- **A room is a field of the place** (the redesign session of 2026-11-12; ADR 0001, "Places, rooms and where a
  device stood", awaiting Chris's confirmation). It is still a row of `spaces` with `kind: room`, because memberships
  and invites on it cover the places in it, but no client makes, ends or archives one: those answer 409
  `room_by_itself`. A place names its room in `POST`/`PATCH /spaces` - `roomId` for one that exists, `roomName` for
  the owner's room of that name, made where there is none (both at once: 422 `two_rooms`) - and
  `SpacesService.endRoomIfEmpty` ends a room once no place that has not ended stands in it, and deletes the
  memberships, invites and share links on it: a room exists only while a place stands in it. It is called wherever
  that can become true - a place leaves a room, ends or is archived - and a new path that takes a place out of a
  room calls it too.
- **Ending a place ends every way into it** (the redesign session of 2026-11-13, awaiting Chris's confirmation
  with the ADR's amendment). `SpacesService.remove` refuses for a device, a camera and a running grow (409
  `space_in_use`: `device_here`, `camera_here`, `grow_here`) and no longer for members - `member_here` is gone. It
  then deletes the place's memberships, invites, share links and the reminders about it through `closeWaysInto`, the function
  `endRoomIfEmpty` ends a room with. There is no other way to end a place: the archive routes, which put one away
  with its people and could be undone, are gone (Chris, 2026-11-13), and `archivedAt` is the tombstone alone.
- **An ended room takes nothing, and neither does an ended place.** One helper says both refusals
  (`refuseEnded`, `common/v1/rooms.ts`; `refuseEndedId` where only the id is in hand): 409 `room_ended` for a
  room, 409 `space_archived` for a place. `SpacesService.requireStanding` refuses any ended space - room or
  place - in `PATCH /spaces/{id}` (the whole request: name, kind, room, retention and preset prompt),
  `POST /spaces/{id}/invites`, `POST /spaces/{id}/members` and `POST /share-links` with it as the subject;
  `requireRoom` refuses an ended room as the `roomId` of `POST`/`PATCH /spaces`. A reminder on an ended place
  (`POST /reminders`), a grow started in it, moved to it, split off into it or corrected into it (`POST /grows`,
  `POST /grows/{id}/placements`, `POST /grows/{id}/splits`, `PATCH /grows/{id}/placements/{pid}`), the device
  move and the claim refuse through the same helper; so do a camera made in an ended place or moved into it
  (`POST`/`PATCH /cameras`), a diary line or a photo about it (`POST /entries`, a line moved onto it by
  `PATCH /entries/{id}`, `POST /media`) and a climate preset (`POST /spaces/{id}/preset-applications`). Only
  what a person asks for is refused: the machines' lines (`EntryWriterService.write`) are still written, and a
  camera or a line that already stands there stays changeable. The place's part is the redesign session's of 2026-11-13,
  the wider refusals after its critic's walk of the clearing-up round and in its consolidation pass, all awaiting Chris's confirmation.
  "Ended" is `archivedAt` set, so it holds for a place that was removed and for one put away - the data cannot
  tell them apart; bringing a place back and removing one are unaffected. **Left as it is**, with the question
  what "put away" means ([handover](../app-rewrite-handover.md#open-for-chris)): a put-away place's old share
  link stays readable, its guests go on reading it and its old invitation is alive again once it is brought
  back; and the task of a reminder on a put-away place can no longer be ticked, since the tick writes a line
  about the place. Redeeming a code cut for an ended room stays the 404 `invite_not_found` every dead code gets,
  because that route is reachable by anybody with an account.
- `POST /entries` answers a line sent a second time with the one already written, told by `sendId` alone: an id the
  app makes once per line and repeats on every attempt (`lineSender`, `webapp/src/api/entries.ts`). The app sends a
  line again when the connection broke before the answer, and the diary held it twice. Never told by content: two
  cans of the same size, both dated to the same minute by hand, are two. A line without one (an app from before, a
  script) is always written. Unique per author by an index partial by
  `$exists` - MongoDB does not look an id up through one partial by `$type: 'string'` -, which also settles attempts
  that arrive together; the CO₂ refill and a task ticked off send none.
- **A grow's reminders rest while it is ended** (Chris, 2026-11-14): the harvest of its last plant or an `endedAt`
  set gives them `restingSince` (`GrowsService.restReminders`), which every list, task read and announcement leaves
  out (`AWAKE`, `due-tasks.ts`); `PATCH /reminders/{id}` refuses one of an ended grow (409 `grow_ended`), as
  `POST` does. Reopening the grow wakes them and sets `resumedAt`, from which a rhythm counts on, so it is not
  overdue for the whole rest. Deleting the grow deletes them. A place's are deleted when it ends, as before. What
  was ticked off lately is still listed as done (`GET /tasks?done=true` reads resting reminders and ended grows
  too), so a morning's watering stays under "Erledigt" when the grow ends that day. A grow is reopened by `endedAt:
  null` (Chris, 2026-11-14, "Grow wieder öffnen" under its ⋯); where it stood in a place that has ended since, it
  runs on at no fixed place from its old end (`reopenedPlacements`, `grows.service.ts`).
- **What is the owner's stays the owner's.** Beside ending a place, only its owner (or an administrator) says
  which room it stands in - `roomName`, or a `roomId` other than the one it has, `null` included, in
  `PATCH /spaces/{id}` - and takes a device out of every place (`DELETE /spaces/{id}/devices/{deviceId}`,
  `PATCH /devices/{id}` with `spaceId: null`). A member who may manage gets 403 `insufficient_access`, a stranger
  404. The checks are `access.require(…, 'own')` in `SpacesService.update`, `SpacesController.removeDevice` and
  `DevicesController.update`; a manager still renames a place, changes its kind and moves the owner's devices
  between the owner's places.
- **A claim may say what the device joins.** `joinSpaceId` in `POST /devices/claims` is read as `spaceId` for a
  type outside `OWN_CLIMATE_TYPES` (fan, plug, light) and ignored for a controller or a fridge module, which gets
  its own place; both fields together are 422 `two_places`. `spaceNames` (`tent`, `fridge`) is what a place the
  claim makes is called, in the claimer's language; the server picks by the device's type, numbers the name where
  it is taken, and falls back to the device's name, then to "Tent" / "Fridge" - never part of an id. The place is of
  the kind its name says: a fridge module's a fridge, anything else's a tent (a fan's "Zelt" was of the kind "Sonstiges"
  on its share page, the ninth whole-app walk).
- **A device given up forgets what its owner had set about it** (Chris, 2026-12-22): the sensor factors, the choices of
  its germination and the update channel go back to the defaults (`releaseClaim`), as the plan, the rules and the name
  go. The device goes on running what it runs, so a humidifier the choices had rested gets its band back first
  (`forgetGerminationChoices`).
- **A device given up keeps its name for the places it stood in**: `releaseClaim` clears `name` and keeps who held it
  and what they called it in `state.released` (`ownerId`, `name`; not served, and not kept once the account is
  deleted, whenever it had given the device up), so Verlauf, the overview and the diary
  page, which answer what the devices of their lines are called (`calledIn`, `common/v1/device-called.ts`), still
  name it to that place's owner while nobody holds it; one claimed by somebody else since is called by its type. A day
  of the diary says which devices stood where the grow stood that day (`GrowDiaryDay.deviceIds`, from
  `GrowClimateService.alongside`), which its lines are named among.
- **A place's share link is told the grows of its window** (`SpaceTimeline.grows`; `Grant.linkOn`, set by
  `AccessService.grant` for a link): its lines name their grow as the owner's Verlauf does. A grow's link is told no
  other grow (the tenth whole-app walk), and no line of the place itself.
- `POST` and `PATCH /reminders` refuse `defaults` that are not entry values (422 `defaults_not_entry_values`,
  field `defaults`): a tick writes them into the diary, and values no entry takes made a task nobody could tick.
- **A device stands only in a place of its owner** (the redesign session of 2026-11-12, awaiting Chris's
  confirmation with the ADR's amendment): `DevicesService.requireAPlaceOf` refuses a claim or a move into a place of
  another account (409 `place_of_another_account`), into a room (409 `room_by_itself`) and into a place that has
  ended (409 `space_archived`), for every caller - a
  member who may manage the place and an administrator included. Every write of where a device stands goes through
  it, because they all go through `DevicesService.update` or `claim`.
- **A second name is refused with a sentence:** 409 `name_taken`, whose `detail` names the place or room that has it
  ("Another place is already called "Zelt"."), from `POST`/`PATCH /spaces`; a blank name is 422 `name_required`.
  A claim is never refused for a name: the place it makes counts on ("Zelt 2"). **Two devices standing in one place
  carry different names too** (the redesign session of 2026-11-13): a rename or a move that would make a second
  "Abluft" there is 409 `name_taken` (`field` `name` or `spaceId`), compared as place names are; a device whose
  name is its type takes no part, a claim numbers a second "Abluft" on, and duplicates stored before stay until
  somebody renames or moves one (`refuseTakenName`, `devices.service.ts`).
- `GET /home` names in `people` the owner of every place on it that is not the reader's own, beside the authors and
  assignees its cards name, so a shared place can say whose it is.
- **A reminder given to somebody who is no longer let in is everybody's again**: taking a member out, or their
  leaving, clears them as `assigneeId` where they may not write any more (`MembersService.remove`), and the task
  announcer tells everybody who keeps the place when the one named does not - the plants may have moved to a place
  that person was never in.
- A write is authorised on every subject it names (an entry's grow, space, device, plants, media), not on a primary
  one. A write that must happen once rests on a unique index, and a duplicate key (E11000, `isDuplicateKey()` in
  `database/duplicate-key.ts`) is answered as already done: a read followed by a write cannot stop a race, and there
  are no transactions.
- `main.ts` and `http-compatibility.ts` keep what clients relied on from Express (listed in
  [ADR 0004](../adr/0004-server-on-nestjs-and-fastify.md#consequences), held by `test/specs/http-contract.spec.ts`).
  Registering a body parser through Nest drops both Fastify defaults, so `http-compatibility.ts` parses JSON and form
  bodies itself (the broker's auth backend posts forms), capped at 1 MiB (multipart files at 64 MiB). `@BodyLimit`
  raises one route's cap, for admins only (firmware binaries: 16 MiB): Nest hands Fastify only a route's `config`, so
  an `onRoute` hook (`common/body-limit.ts`) moves the limit into place and puts the admin check into `onRequest`,
  because Fastify reads a body before any guard runs.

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
  cannot throttle sign-ins), invite lookups, the public and Open Graph routes. Few doors with a session have a budget
  too: a new password, a new address and deleting the account, which ask for the current password, and
  testing a stream's address (`POST /v1/cameras/test-captures`, ten a minute), because each start is an ffmpeg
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
  the member's `GET /v1/grows/{id}/chapters`, the public page and the report. A film made of the phase comes first;
  week films, which are the only ones made without being asked for, fill the stretches it leaves, each told by the
  phase its middle lies in - a phase too short to hold a middle takes the film that shows most of it. A reader from
  outside is played only films wholly inside a stay. Week films are cut on Mondays, so the first one began before the
  grow did and its first phase had no film for them; that week now has a second film, from the grow's start (Chris,
  2026-12-24; [terp-cam.md](terp-cam.md)). The week a grow ends in, where the camera films on, and the one it moves to
  another tent in have none: there they still lack one its owner has.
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

## Media serving
- `GET /v1/media/{id}/content` (a session, the media token as `?token=`, or a share link) and
  `GET /v1/public/grows/{slug}/media/{id}` both hand the bytes over through `MediaDeliveryService`: byte ranges
  honoured (Safari plays no video without a 206), pictures for link and public readers re-encoded without metadata,
  `Cache-Control: private, max-age=3600` so no shared cache outlives a grow taken private. An export's bytes need a
  session, or the token `POST /v1/media/{id}/downloads` answers one: five minutes, that file's content only
  (`token_type: download`), never the media token.
- Where `PREMIUM_ENFORCED` is set, a camera without entitlement has its stills served `PREMIUM_FREE_STILL_WIDTH`
  wide. Only the answer is narrowed, never the stored bytes, so an extended camera serves its history at full size
  again.
- Text drawn into stills, films and share cards needs the fonts the image installs (`server/Dockerfile`): without a
  font fontconfig can find, sharp renders SVG text empty.

## Broker and MQTT
- What the broker checks and what the ingest does with every topic: [device protocol](../device-protocol.md) §4-§8.
- MQTTS as Chris specified it (2026-06-25): certificates are `.env` values, not a folder - `MQTTS_CERT_PEM_B64`,
  `MQTTS_KEY_PEM_B64`, optional `MQTTS_CA_PEM_B64`, base64 PEM. The TLS listener starts only when cert and key are
  set; the plaintext listener always stays for old firmware; no client certificates. `scripts/setup-mqtts.sh` makes
  a CA and a server certificate for `MQTT_HOST_EXTERNAL`, writes them into `.env` and saves the CA key to
  `./mqtts-ca.key` (`MQTTS_CA_KEY_FILE`), never into `.env`; a later run rotates the server certificate under the
  same CA without touching a device. Lifetimes, rotation on a deploy host and the key's safekeeping:
  [MQTTS certificates](../runbooks/mqtts-certificates.md); the firmware side: [firmware.md](firmware.md).
- `rabbitmq/docker-entrypoint-wrapper.sh` runs as root: it writes the URL-encoded `MQTTAUTH_SHARED_SECRET` into the
  auth URLs (and refuses to start without one), and has to `chown` the certificate directory to `rabbitmq`, or the
  broker dies at boot with `ssl_options.keyfile invalid`.
- The server's client (`modules/mqtt/mqtt-client.service.ts`) is ended only when its first handshake fails; after
  that mqtt.js reconnects by itself. The old subscriber is dropped before a new one is attached, or every message is
  handled twice. `publish` answers `false` rather than throwing; an HTTP caller turns that into 503.
- One device's messages are handled in order (`DeviceIngestService` chains them per device): each handler re-reads
  the device row, and pairs like `webcam_did`/`webcam_ip` raced.

## Security decisions
- A claim code without the device password, for firmware that never reported `claimcode_auth=on`, is deliberate
  backward compatibility (Chris, 2026-08-25).
- No Flux from raw request input (Chris, 2026-08-25): only validated names and formatted instants are interpolated
  (`modules/data/flux.ts`, [data.md](data.md)) - a crafted range once read every account's readings.
- Logs keep request paths without query strings and with the `mqttauth` secret replaced (`common/log-path.ts`); every
  diary entry passes `withoutCredentials()` at write time - failed captures once wrote camera passwords into stored
  diary lines.
- Alarm webhook targets and headers (they can carry bearer tokens) are served only to whoever may manage the device
  and left out of exports.
- A check on a request's path reads it as the router matches it, which ignores case: `routePath()` and `isUnder()`
  (`common/route-path.ts`, no query, lower-cased). `/V1/media/...` reaches the same handler as `/v1/media/...`, so a
  check on the path as written is a way around it; the demo guard and the media token's reach use them.
- Every secret is compared with `sameSecret` (`common/same-secret.ts`: constant time, lengths in UTF-8 bytes) - the
  automation token, the broker's shared secret and the server's own broker password, legacy device passwords, the
  Telegram webhook secret and link signature. Never `===`, nor a bare `timingSafeEqual`, which throws on unequal
  lengths.

## Dependencies
- `@nestjs/common`, `core` and `platform-fastify` move together (12.1 of one does not compile against 12.0 of
  another). NestJS 12 ships ESM only and the server compiles to CommonJS, so `DOCKER_NODE_SERVER_IMAGE` must be a Node
  that can `require` ESM.
- sharp 0.35 refuses corrupt images, so test fixtures must be valid files. Which packages may run install scripts
  (`allowScripts`): [ci-and-release.md](ci-and-release.md).
- The image compiles `server/` with swc (`npm run build`), not with `tsc`, and the swc in the lockfile does not parse
  every syntax `tsc` accepts: `as const satisfies Record<…>` in `src/modules/v1/sharing/link-card.ts` passed `tsc`,
  lint and every suite and still broke the image build ("Expected a semicolon"). Run `npm run build` in `server/`
  before a commit that adds new TypeScript syntax; `npx swc <file> -o /dev/null` names the line (the redesign
  session, 2026-11-13).
