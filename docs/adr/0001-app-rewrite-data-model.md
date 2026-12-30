---
summary: The /v1 data model, the API conventions and routes, the access rule, the frozen device protocol and the migration from the old database - read before changing a collection, a route, a migration step or anything a device touches
updated: 2026-12-30
source: AI assistants over MCP (Chris, 2026-12-24); the same view for readers from outside, a grow entered by its phases, films per phase (Chris, 2026-12-24; the form - strip, tabs, player - by the agent that built it); the later of two settings copies wins (Chris, 2026-12-17); entries made at a fridge's display, nobody's (Chris, 2026-12-16); the lines of second-hand hardware (the review of the demo account, 2026-12-11); a demo account instead of demo devices (Chris, 2026-12-10); Ives on the exhaust and the humidifier (2026-12-01); the focused critic's amendments after the eleventh walk's fix round - a plan step ending a germination, a plan started for the lead grow, a save that names no preset (the redesign session's fix round of 2026-11-16); the eleventh walk's amendments - a plan step's climate, the bands a save answers and its undo sends, a spell's end, a plan's grow (the redesign session's fix round of 2026-11-16); the tenth whole-app walk's lists built - every climate written moves the bands by the settings writer, a spell's name kept, a day's devices, a place link's grows, a silence past a window's ends (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a place's bands follow the climate written, an alarm line the place's, a move to where a grow stands refused, a device called alike everywhere (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - a lane of the reading, the devices of a window, a grow's climate by its stays, a move taken back, a lamp's kept brightness (the redesign session's fix round of 2026-11-15); a lamp module dark while its place dries too (Chris, 2026-11-15); the seventh whole-app walk's lists built - a device's past where it stood, step 033 with its past, an alert's starting place, the plants still standing, an unnamed grow's plants, a reset code checked (the redesign session's fix round of 2026-11-15); a climate written only into the sections a document carries, step 034 (the redesign session's fix round of 2026-11-15); places holding two climates split by step 033 (Chris, 2026-11-14, after the fifth walk's fix round); the fifth whole-app walk's lists built - one climate a place and a grow reopened (Chris, 2026-11-14), a harvest line's weights, a line's deleted plant, a grow's days before a phase, a silence's seconds, a released device, an invitation's camera, a split's chapter (the redesign session's fix round of 2026-11-14, not Chris, but the first two); the fourth whole-app walk's lists built - one yield, a grow's end instant, an awaited climate, Verlauf's stretches, a grow's reminders (the redesign session's fix round of 2026-11-14, not Chris); the third whole-app walk's lists built - a correction's recorded doses, a task named by its line, a plant's harvest taken along, a followed grow's newest sign of life (the redesign session's fix round of 2026-11-14); a target changed by hand clears the preset's name (Chris, 2026-11-14); the second whole-app walk's lists built - a diary day's stage, a harvest's plants, the climate preset a device was put on, the watering's bound, a film of the dark refused (the redesign session's fix round of 2026-11-14); Chris's answers of 2026-11-14 (six kinds of a place, a stream's address tested by a route that makes no camera); Chris's answers of 2026-11-13 (what nothing asks removed, more kinds of a place, hand-set phases migrated to their person, plants named on a share link, a paired camera called Terp Cam); the final fix round's second part - refusals, a window link's curves (the redesign session of 2026-11-13, not Chris); Chris's confirmation of the amendment on places, rooms and where a device stood (2026-11-13); the final fix round's contract additions (the redesign session of 2026-11-13, not Chris); Chris (decisions 2026-09-17, backend sign-off 2026-09-19, a still's colour 2026-10-08, several climates per place 2026-10-11); rewrite sessions and the commits of PR #104 (2026-09-16..10-04); PR #141; checked against server/, shared-types/ and firmware/ on 2026-10-08; the diary read of the navigation redesign (2026-11-12); places, rooms and device placements: the redesign session of 2026-11-12 within Chris's brief for the redesign, confirmed by him on 2026-11-13; an ended place's refusals, the archive routes' `own` and alerts by `resolvedAt`: the redesign session's clearing-up round of 2026-11-13, confirmed by him the same day; the wider refusal of an ended place (the redesign session after its critic's walk of the clearing-up round, 2026-11-13); an ended place refusing a camera, a diary line and a preset (the redesign session's consolidation pass of 2026-11-13)
paths:
  - server/src/database/**
  - server/src/migrations/**
  - server/src/modules/**
  - server/src/common/v1/**
  - shared-types/src/v1/**
---
# ADR 0001: Data model and API for the app rewrite

- **Status:** accepted on 2026-09-17 (revision 3). The model, the API, the frozen device protocol, the
  migration, the single firmware change and the order of delivery are agreed; the questions left open at the
  end each carry the assumption the work proceeds on.
- **Amended** on 2026-09-19 (Chris's sign-off of the backend as built), 2026-09-22 and 09-23 (access and sharing,
  measurement bands, the migration's names and corrections), 2026-10-01 to 10-04 (the work mode, the target
  record, light hours, the plan routes), 2026-10-07 (a device's settings in its `fetch`), 2026-10-08 (a still's
  colour), 2026-10-14 (deleting an alert) and 2026-11-12 (a grow's diary by the day; places, rooms and where a device stood -
  confirmed by Chris on 2026-11-13, see that section). Each change is marked "Amended <date>" where it stands and says what it replaced. Built and merged with
  #104 on 2026-10-04; every question left open at acceptance is answered, and two have been opened since (see the
  end). Decided on their own since: [ADR 0005](0005-device-times-on-the-wall-clock.md) (device times on the wall
  clock), [ADR 0006](0006-day-and-night-by-the-device-clock.md) (day and night by the device's clock),
  [ADR 0007](0007-germination-in-the-dark.md) (germination in the dark).
- **Date:** 2026-09-17
- **Touches:** `server/`, `shared-types/`, `firmware/` (smart sockets; more since, see the firmware delta),
  `scripts/simulate-device.mjs`, `fw-buildcontainer/`, `garmin/`

Revision 1 kept every existing shape alive and added the new model beside it: optional fields, read-time
normalisers, legacy fields written forever, a mirror between the old camera settings and the new camera record.
That is the smallest diff and the wrong goal. It leaves two vocabularies for every fact and makes the model
harder to reason about with every release. Revision 2 replaces it: **one well-defined model, one consistent
API, a real migration, and a frozen device protocol.**

## Context

The web app is being rewritten from scratch in React against a set of decided screens. The decision record and
the screens are kept with the company documents; this ADR records what they require of the server, the wire
shapes and the firmware. The screens assume twelve things the server does not have today:

1. A **space** (tent, fridge, room, balcony, no fixed place) that is not a device, with optional room grouping.
2. A **grow**: plants, photoperiod or autoflower, phases with a source, time-ranged placements in spaces, a
   feeding scheme with overrides, reminders, visibility and privacy, a cover image.
3. An **entry** with optional grow, plant and space references, an author, a kind and structured values.
4. A **task**, derived or stored.
5. **Membership** per space or room with two roles, and invite links.
6. A **camera** as its own record with an entitlement date, several per tent.
7. **Measurement definitions** per grow; feeding **schemes** as client assets with per-grow overrides.
8. A **share link** keyed by grow or space with a time range; a public page and a link card.
9. **Follow**, user to grow.
10. The manual stage picker writes the same phase the grow plan writes.
11. More **socket roles** and per-socket timed overrides that reach the firmware.
12. **RTSP cameras** through the controller; **standalone Terp Cams** without one (kept in the model, not reachable
    yet: see the cameras paragraph below).

Rules of the record that bind the model: no persona or mode selection; Premium covers camera images only; every
value carries an age (live under 2 min, stale 2 to 10 min, offline after 10 min, dimmed and never hidden); grows
exist without devices and devices without grows; no location is stored; harvest weights are hidden in shared
views by a setting; no comments, no feed, no directory.

### Requirements for the backend

- The database and the API are **well defined, consistent, unambiguous and normalised**. Data and API are
  **migrated** to the new model rather than extended beside the old one.
- The **firmware changes as little as possible**, and everything a device touches stays **backward compatible**,
  because not every device will update: its HTTP routes, the MQTT protocol, and the shapes on both.

### Decisions already taken

Settled on 2026-09-17 and written into the sections below rather than left as questions: the API has no other
users, so nothing of today's routes is kept for compatibility and the Garmin widget moves to `/v1` with them;
`/v1` is served under the base URL that deployed firmware builds already carry; the migration is rehearsed against
the database of the simulated stack (*amended 2026-09-19:* and against copies of the hosted database, see
"Tooling"); old share links and saved chart presets are not migrated; a camera gets twelve months of Premium when
it is first claimed or paired, and every camera that exists at the migration starts its twelve months on migration
day; pairing a standalone Terp Cam from the phone shipped as "coming soon" and was then taken out of the app
(Chris, 2026-10-08; see "Cameras").

Settled on 2026-09-19, when Chris signed off the backend: **a space is not deleted while it still has members**,
which is the opposite of what this record assumed. Deleting an account is the other act and stays possible, see
"Places, people, grows" below. And a **plan step names no stage unless somebody says so**: `stage` and `preset`
are omitted from a step a client writes, and the plan that comes back carries them as `null`.

Also settled in that sign-off, whose answers are dated 2026-09-19 (Chris): **the alarms on outputs are kept** and
the model grew a rule for them ("If that's missing in the concept, the concept is wrong"); a device keeps running
the plan it had, and saving it again follows the same rules, which is where the stageless step above comes from;
**there is no rollback command** ("This is what backups are for"); **the stale warning is opt-out**; of the two
sensor-fault lines a fridge repeats, the migration keeps the newest 100 per device and **the firmware logs each at
most once every 15 minutes**; the light row is two controls, the controller's dimmable output and every light
socket on its own; and which work mode a climate preset sets was left for later - decided on 2026-10-02 and 10-03,
see "The server decides the work mode" and ADR 0007. Everything else the sign-off asked was agreed as assumed
("Assume the rest is agreed"), which answers the open questions at the end.

### What is ambiguous today

- **Two naming styles** in one document (`device_id`, `owner_id`, `maintenance_mode_until` beside `cloudSettings`,
  `hardwareInfo`, `activeSince`), and three kinds of timestamp (epoch milliseconds, BSON dates, ISO strings).
- **The device document is everything**: owner, name, alarms, the running plan, the camera, the socket table.
  There is no space, grow, plant, membership, follow or entitlement anywhere.
- **Configuration and state share a subdocument.** An alarm holds its thresholds and whether it is triggered, and
  the client posts the whole array back. The plan holds its steps and its position.
- **Meaning by convention**: a diary entry's kind is the second element of `categories`; `deleted: true` means
  "hidden from the device card"; a share link's id is its secret token and its time window lives in an unenforced
  query string; `username` is an e-mail address; `user_id` has no unique index; `images` also holds videos;
  `recipe` is what the screens call a plan; `configuration` is JSON inside a string.
- **RPC-style routes without a version** (`/device/setname`, `/device/configure`, `/tokenlogin`), reads that
  answer 201, errors in several shapes, no pagination.
- **No migration tooling.** Shapes change by optional fields and normalisers that are never removed.

## Decision

1. **One model.** Every noun of the screens is one collection with one schema. References are ids. Nothing is
   stored twice, and nothing is signalled by a field being absent.
2. **One API**, versioned under `/v1`, resource-oriented, with one set of conventions for names, ids, time,
   errors, lists and status codes. Today's app routes go away together with the Angular app.
3. **A real migration.** Versioned, ordered, resumable migrations run at boot. Each old collection is renamed
   aside and transformed into its new shape, so the old data stands untouched beside the new for one release.
   The way back is a restore from the backup; what the old collections give is the evidence to put a wrong
   transform right by hand without reaching for one.
4. **A frozen device protocol.** The firmware's HTTP routes and the whole MQTT protocol keep their exact shapes.
   One server module owns them and translates between the device's vocabulary and the model.
5. **One firmware change**, for smart sockets (item 11), gated by capabilities the device reports. *Amended
   2026-09-19 to 10-07:* the firmware changed in a few more places, each one backward compatible with the server
   either side of it; see "Firmware delta".

## The device protocol (frozen)

This is everything a device touches, confirmed from the firmware source (`firmware/src/fridgecloud.cpp`). It
keeps its paths, bodies, status codes and key names. Changes here are additive and gated by a capability the
device reports, never anything else.

| Surface | Shape | Used by |
| --- | --- | --- |
| `POST /device/register` | `{ registration_password, device_type, device_id, username, password }` → 201 `{ fw }` | "Change server" on the device |
| `POST /device/claimcode` | `{ device_id, password }` → 200 `{ claim_code }` | the claim code on the display |
| `GET /device/firmware/:firmware_id/:binary` | the bytes, with `Content-Length` | OTA |
| `POST /auth/v0.0.1/device/claimcode`, `GET /auth/v0.0.1/device/firmware/:firmware_id/:binary` | as above | older builds |
| MQTT `/devices/<id>/{status, bulk, fetch, log, configuration, image, tunnel_read}` (device → server) and `{command, firmware, configuration, tunnel_write}` (server → device) | unchanged payloads, including the `hardware-info:` log sub-protocol and the device-owned configuration document | every device |
| MQTT `/devices/<id>/fwupdate` (`{ version, url }`) and `/devices/<id>/control/#` | `control/#` is subscribed by every device, `fwupdate` only by builds before 2026-11-27; never published by the server; they stay reserved and the broker's topic rules keep covering them | every device |
| MQTT `/devices/<id>/status/sensors/<key>` and `/status/outputs/<key>` | bare values a device publishes in its custom-MQTT mode; the server accepts and drops them, quietly rather than by a caught exception as today | devices in that mode |
| `POST /mqttauth/:secret/{user, vhost, topic, resource}` | unchanged | the broker |
| The API base URL compiled into each firmware build | `/v1` lives under the same base | every device |

These routes live in one `device-protocol` module. It is the only place that knows the device's snake_case
names, its epoch seconds, its `message-key:param` log lines and its flat `hardware-info` keys, and it translates
them at the boundary. The protocol gets a reference document, `docs/device-protocol.md`, written from the code.

*Amended 2026-10-07 (#141):* a device's `fetch` also carries the settings it runs with, because a cloud without a
configuration for it (a fresh registration, a restored backup) otherwise waited for one forever. The server stores
them only while it holds none, by a write conditional on `configuration: null`, so the cloud's copy always wins
and is sent down as before. Additive: a `fetch` without them is read as it always was.

*Amended 2026-12-17 (Chris):* the cloud's copy no longer always wins. A setting changed on the device's own menu
while it was offline was taken back on reconnect; now the later of the two copies wins, as a whole document. A
`fetch` may carry `configuration_age`, how many seconds ago the device changed its settings unheard by the cloud,
and `devices.configurationChangedAt` dates every change of the cloud's copy (migration 046 dated the stored ones).
A device that cannot date its change sends no age and the cloud's copy wins as before; old firmware and old servers
go on as they did ([device-protocol.md 5.3](../device-protocol.md#53-fetch--what-a-device-asks-for-when-it-connects)).

## Conventions

These hold for every collection, every schema in `shared-types` and every route.

- **Names** are `camelCase` in the database and in JSON. Collections and path segments are plural; path
  segments are `kebab-case`. Enum values are `snake_case`, which is also what the firmware already uses for
  socket roles and stages, so they need no translation.
- **Ids.** Every resource has a string `id` with a unique index. References are `<resource>Id`. Mongo's `_id`
  is internal and never leaves the server. A device's `id` is the id its firmware was provisioned with.
- **Time.** Instants are BSON dates in the database and ISO 8601 UTC strings in JSON, and every instant is
  named `...At` or `...Until` (`createdAt`, `startedAt`, `measuredAt`, `validUntil`), without exception.
  Durations are integers named with their unit (`forSeconds`), except where the user's own unit is the fact
  (`{ value: 3, unit: "weeks" }` on a plan step).
- **Presence.** A field that belongs to a resource is always present. "None" is `null`. Nothing is signalled by
  absence, and a list is `[]`, never missing.
- **Configuration and state are separate.** What a client may write and what the server or a device maintains
  never share a writable object. Maintained values sit in a read-only `state` object on the resource
  (`devices.state`, `cameras.state`, `plans.state`, `alarmRules.state`, `invites.state`, `shareLinks.state`).
  Identity and ownership (`id`, `ownerId`, `createdBy`, `createdAt`) are set at creation and immutable.
- **A reference to one of several kinds** is `subject { type, id }`, never a row of fields of which exactly one
  is filled.
- **One schema per resource** in `shared-types`, from which the types, the validation and the OpenAPI document
  are generated as today. Request bodies are derived from the resource schema, not restated. The package offers
  the contract twice: flat interfaces with no dependency on zod, for a client, and the schema objects
  themselves, so the server validates against the contract rather than against a copy of it. The legacy
  contract went with the Angular app (#104). *Amended 2026-09-18 to 10-03:* arithmetic that both ends must agree
  on lives in the contract as well, in modules without a schema (`feeding.ts`, `grow-days.ts`, `day-night.ts`,
  `value-age.ts`, `climate-presets.ts`, `configuration-fields.ts` and a few more), which the server, the web app
  and the simulator import at runtime as `@fg2/shared-types/v1-schemas/<module>.js`: two copies of a rule agree
  until one of them rounds differently.
- **The server compiles strictly.** "None is `null`" only survives into the inferred types under
  `strictNullChecks`; without it a schema and the type generated from it describe different shapes.
- **Routes** are resource-oriented under `/v1`: `GET` list and read, `POST` create (201 with the resource),
  `PATCH` partial update (200 with the resource), `PUT` for a singleton that is replaced whole, `DELETE` (204).
  `DELETE` ends a resource's life for clients. Where history still refers to it (a space, a camera) the
  document stays as a tombstone with `archivedAt` or `removedAt` and is no longer listed. A grow is really
  deleted (*amended 2026-12-01, #211*): with it go its plants, its share links, reminders, follows and saved
  chart views naming it, its uploaded photos and the lines written for it (by hand, by a preset, and its phase,
  move and harvest lines); a device's or a plan's line that named it stays with the place, no longer naming it.
  The grow row goes first; the daily cleanup finishes a delete that was cut short. Giving a device up
  and revoking a link are not deletions and have their own nouns (`/claim`, `/revocation`).
  Work that does not finish in the request answers 202 with a resource that can be polled. Something that
  happens to a resource is a noun below it (`/plan/transitions`, `/tasks/{id}/completions`), not a verb in a path.
- **Lists** answer `{ items, nextCursor }` and accept `limit` and `cursor`; filters are query parameters named
  like the fields they filter.
- **Errors** are `application/problem+json` with `status`, `code`, `title`, `detail` and, for validation,
  `errors[]` by field.
- **Reads answer 200.** Authentication is a bearer token; pictures additionally accept a media token in the
  query string, as today. It lives 30 days, because it sits in the URL of a picture a page keeps showing, and it
  opens pictures only: an export's download refuses it.

## The model

Twenty-eight collections as accepted, twenty-nine since the target record (`targetChanges`, amended
2026-10-01), thirty since a person moves their own login address (`emailChanges`, amended 2026-12-08), thirty-two
since API tokens (`api_tokens`, `api_token_codes`, 2026-12-17), thirty-three since the change notes (`changeNotes`,
2026-12-17).
"→" marks a reference. Every resource also has `id` and `createdAt`; a `state` object is maintained
by the server and read-only. The tables give the decided shape and the fields later decisions added; the stored
schemas in `server/src/database/schemas/v1/` are the field-level truth.

### Accounts

| Collection | Fields |
| --- | --- |
| `users` | `email` (unique), `emailKey` and `handleKey` (*added 2026-12-22:* both names without regard to case, unique, on every account; *Chris, 2026-12-23:* two accounts whose address or username differ only in case are not wanted - the migration stops and names them, a person removes the unwanted one, or gives one of two people who share a username another, and no code carries such a pair along), `passwordHash`, `isAdmin`, `isActive`, `isDemo` (*added 2026-12-10, Chris:* the one account the demo shows; unique where true), `activationCode`, `handle` (unique, the only name others ever see), `bio`, `avatarMediaId`, `publicProfile`, `privacy { hideWeights, hideCounts }`, `preferences { units, locale, timezone, timezoneChosen, diary, layoutSeen, notifyLaterUntil, deviceOfferDeclined, newsSeenAt }`, `termsAcceptance { url, at }`, `retention { climateDays }`, `notifications { channels, routing, quietHours, mutedUntil }`, `deletionStartedAt` |
| `sessions` | `userId`, `userAgent`, `lastSeenAt`, `expiresAt` (TTL). A session can be listed and revoked |
| `api_tokens`, `api_token_codes` | A program's key to an account and the sign-in codes that make one (`expiresAt` TTL); only hashes are stored ([ADR 0008](0008-api-tokens-and-the-sign-in-flow.md)) |
| `passwordResets` | `userId`, `tokenHash`, `expiresAt` (TTL) |
| `emailChanges` | `userId`, `email` (the new address), `sessionId` (the session that asked, kept signed in), `tokenHash`, `expiresAt` (TTL, 24 h). At most one per account; `GET /me` shows its address as `pendingEmail`, never the code |
| `pushSubscriptions` | `userId`, `endpoint` (unique), `keys`, `userAgent` |
| `notificationLog` | `userId`, `channel`, `category`, `subject { type, id }`, `externalMessageId`, `sentAt`, `expiresAt` (TTL). What was sent to whom: it keeps a due task from being announced twice and maps a Telegram reply to what it answers |

No real name is stored. `notifications.routing` is the what-goes-where grid; `channels` holds the e-mail address,
the Telegram link and the webhook.

*Amended 2026-09-25 to 10-02.* The old cloud stored no zone, so every account starts on UTC and every migrated one
did. `timezoneChosen` says whether a person picked the zone; until somebody does, the app adopts the zone of the
device it is signed in on, once, and says so. That replaced the rule of 2026-09-23 that the device's zone is only
shown as a hint and never written, which left the times of every migrated grower hours off. `diary` (`on`, `off`,
`null` for not said) is the answer to whether the grow diary is offered; while it is `null` the server works the
answer out from whether the account can see a grow or has written a diary line itself (a CO2 cylinder noted under a
device's settings is none), and `/home` and `/me` both
answer it as `layers.diary`, so every device agrees. `PATCH /me` merges `preferences` key by key and a client
sends only the preference it changes: an object written back whole once raced an adopted zone back to UTC.

### Devices

| Collection | Fields |
| --- | --- |
| `devices` | `type`, `classId`, `serialNumber`, `ownerId`, `spaceId`, `name`, `mqtt { username, passwordHash }`, `firmware { channel, targetId }`, `configuration` (an object, or `null` before the device reported one; its schema belongs to the firmware of that type), `settings { vpdLeafOffsetDay, vpdLeafOffsetNight, ppfdLuxFactor }`, `state { lastSeenAt, claimedAt, firmwareId, updateStartedAt, updateEndedAt, updateFailedAt, maintenanceUntil, hardware (the raw `hardware-info` report), socketStateChangedAt (slot → instant), socketsReportedAt }`; server-side only (amended 2026-10-01 to 10-03): `scheduleClock { zone, offset }` (ADR 0005), `baseWorkmode`, `standardWorkmode`, `beforeDrying`, `beforeGermination`, `germinationChoices`, `restedHumidityBand` (the work mode, below, and ADR 0007; the answer's `control` is read from them), `limitBeforeDark` (a lamp module's brightness while its place is kept dark, ADR 0007; served as `state.limitBeforeDark`), `appliedClimate { stage, preset }` (amended 2026-11-14, see "The API"), `climateBeforeSpell { stage, preset }` (amended after the tenth walk), `awaitedClimate { spaceId, stage, preset, choices }` (amended 2026-11-14, see "The API"), `cameraSecret`, `climateSweptAt`, `state.readsFrom` (amended 2026-11-27, see "Places, rooms and where a device stood"), `placements[] { spaceId, startedAt, endedAt }` (amended 2026-11-12, confirmed by Chris 2026-11-13: "Places, rooms and where a device stood") |
| `deviceClasses` | `name`, `description`, `concurrentUpdates`, `maxFailures`, `firmwareIds { stable, beta, alpha }`, `rollout { paused, percent }` |
| `firmwares`, `firmwareBinaries` | `classId`, `name`, `version`, `wasStable`, `changes[]` (its change notes, [ADR 0009](0009-change-notes-and-whats-new.md)) / `firmwareId`, `name`, `data` |
| `changeNotes` | `id` (unique), `type`, `important`, `action`, `text`, `translations`, `publishedAt`: the app's notes as What's new tells them ([ADR 0009](0009-change-notes-and-whats-new.md)) |
| `claimCodes` | `code` (unique), `deviceId` (unique) |
| `plans` | `deviceId` (unique), `templateId`, `name`, `steps[] { id, name, stage, preset, duration { value, unit }, settings, lightHours, waitForConfirmation, confirmationMessage, germinationChoices }` (`lightHours` and `germinationChoices` amended 2026-10-02 and 10-03), `loop`, `notify { mode: off · on_step · on_confirmation, email, writeEntries }`, `state { status: running · paused · stopped · completed, activeStepIndex, stepStartedAt, pausedElapsedMs, pauseReason, lastAppliedAt, confirmationNotifiedAt, confirmationAskedAt, confirmationAskTriedAt }`, `growId` (the grow its steps move, amended after the eleventh walk; served as `Plan.growId`) |
| `planTemplates` | `ownerId`, `name` (unique per owner), `isPublic`, `steps[]` |
| `alarmRules` | `deviceId`, `name`, `watch` (one of `{ kind: reading, metric, upper, lower }`, `{ kind: output_level, output, upper, lower }`, `{ kind: output_running, output }`), `forSeconds`, `severity: critical · warning · info`, `origin: preset · always · device · human`, `presetId`, `presetKey` (which of a stage's bands a `preset` rule is; server-side only), `enabled`, `cooldownSeconds`, `repeatSeconds`, `delivery { mode: routing · custom, custom }`, `silencedUntil`, `state { triggered, lastTriggeredAt, lastResolvedAt, extremeValue, lastSampleAt }`; server-side only in `state`: `untold`, `endHeld` |
| `alerts` | `ruleId`, `deviceId`, `cameraId`, `spaceId`, `kind`, `severity`, `startedAt`, `resolvedAt`, `value`, `extremeValue`, `watched` (the rule's name and watch when the episode opened), `rested` (ADR 0007) |
| `targetChanges` | `deviceId`, `at`, `targets { day, night }` (temperature and humidity of each half), `cycle { day, night, workmode, sunrise, sunset, glides }`; one row each time the targets or the cycle in a device's configuration move (amended 2026-10-01) |

The device document keeps what the device is. What a human thinks about moves out: the plan, the alarm rules,
the camera. Today's `cloudSettings` dissolves: the firmware channel goes to `devices.firmware`, the VPD and PPFD
factors to `devices.settings`, the camera fields to `cameras`. Sockets and capabilities are typed views of
`devices.state.hardware`, served by the API and never stored twice. An alert is one document from trigger to
resolution, which is what the alerts inbox shows; today it has to be paired from two log lines. `delivery.mode:
custom` keeps today's per-alarm e-mail and webhook with its templates and the tunnel; `routing` uses the
person's notification settings.

*Amended 2026-10-01 and 10-03:* **what a device aimed at is recorded.** InfluxDB keeps readings and never
setpoints, and the configuration only says what is aimed at now, so `targetChanges` is the one place the past of
a target band and of the nights can be read from: a row each time the targets in a device's stored configuration
move, whoever moved them (a save, a plan step, a preset, the device's own menu), none for a write that moves
nothing, and each row with the cycle that decides which half holds. Timeline and Charts cut their bands where the
record says the targets moved, and the place's verdict judges each window against what held then
(`server/src/modules/v1/device/held-targets.ts`). It replaced drawing a band from the phase's snapshot alone,
which disagreed with that verdict whenever a preset moved the targets of a grow already in its stage; the snapshot
is still read where the record says nothing. Migration 018 opened the record for every device.

An alarm watches a reading or an output. The tent that gets too warm is the rule everyone writes, but a grower
also watches what the controller is *doing*: the fridge that has not stopped running in an hour, the CO2 valve
that is still open, the heater working harder than it should be. Both are alarms in the same sense, and the
outputs are a vocabulary the model already has for its charts, so the rule names one or the other rather than
pretending an output is a reading. What trips them differs, though, which is why `watch` is a choice between
shapes and not a wider enum: a band is what a reading is watched against and what an output's level is watched
against, and an output watched for running at all has no band to give - anything above zero is the output
working, and `forSeconds` is what makes that an alarm rather than a fact of every cycle. Written this way, a
rule that names an output and a threshold nothing would read cannot be written down at all.

### Places, people, grows

| Collection | Fields |
| --- | --- |
| `spaces` | `ownerId`, `kind: tent · fridge · balcony · dry_box · greenhouse · other · room` (*amended 2026-11-13 and 11-14, Chris:* six kinds of a place - Zelt, Kühlschrank, Balkon, Trockenbox, Gewächshaus, Sonstiges; `room` is only the grouping of places - a seventh kind for a place that is a room, `grow_room`, was taken out again on 2026-11-14 before any release stored it; no place migrated), `name`, `roomId` (→ a space of kind `room`, one level), `presetPrompt: ask · never`, `retention { climateDays }`, `archivedAt` |
| `memberships` | `spaceId`, `userId` (unique together), `role: can_log · can_manage`, `invitedBy`, `inviteId`. A membership on a room covers its spaces; a person may hold a row on a room and one of their own on a tent in it, and the stronger role counts (amended 2026-09-22). The owner is `spaces.ownerId`, never a row |
| `invites` | `code` (unique, 8 characters from the claim-code alphabet), `spaceId`, `role`, `createdBy`, `expiresAt`, `revokedAt`, `state { useCount, lastUsedAt }` |
| `grows` | `ownerId`, `name`, `description`, `type: photoperiod · autoflower`, `phases[]`, `placements[]`, `scheme`, `measurements[]`, `visibility: private · public`, `publicCameras` (whether the public page shows the camera's pictures; amended 2026-10-02), `slug` (unique), `coverMediaId`, `filmMediaId`, `startedAt`, `endedAt`, `updatedAt` |
| `plants` | `growId`, `strain` (empty where nobody named one; such plants are labelled with the grow's name and a number), `label`, `status: active · harvested · ended`, `harvest { harvestedAt, wetWeightG, dryWeightG }` |
| `follows` | `userId`, `growId` (unique together) |

- **A plant is a document.** "Amnesia × 8" on the new-grow sheet creates eight plants labelled "Amnesia 1" to
  "Amnesia 8". Entries, cameras, phases and placements refer to plants by id, a split harvest selects plants,
  and a count is simply how many there are. Weights live on the plant and are stripped from shared views.
- **`Phase`** `{ id, stage, preset, startedAt, source: preset · plan · human, plantIds, deviceId, targets,
  setBy }` (*amended 2026-11-13, Chris:* a phase a person set - with a climate preset or without, on the grow or
  under Steuerung - is `human` with `setBy` that person; only a plan writes one by itself; `preset` is no longer
  written, and migration step 031 gave the stored ones to their person, else to the grow's owner). `stage` is the six-value botanical stage. `preset` is the climate preset that was applied, such as
  `late_flowering`, which is how "Late flower" is drawn without a seventh stage. `plantIds: null` means every
  plant; a list is the scope of a split. `targets` is a snapshot of the controller's day and night targets,
  which gives charts a target band over a past phase (Influx stores sensors and outputs, never setpoints);
  *amended 2026-10-01:* where the device's target record says more, the band follows the record (see Devices).
  `grows.phases[]` is the single truth for day counter, phase and the "auto" tag.
- **`Placement`** `{ id, spaceId, startedAt, endedAt, plantIds }`. `spaceId: null` is "no fixed place";
  `endedAt: null` is open. "4 drying in the fridge, 4 still flowering" is two open placements and a drying
  phase scoped to four plants. `seenUntil` (server-side only, *amended 2026-12-22*) is when the grow's owner lost
  their access to that place, see "Access".
- **A lifecycle fact is one fact** (agreed with the sign-off, 2026-09-19). A phase or a placement is told twice,
  as its row and as the diary line that announced it, so correcting it moves both and withdrawing it deletes both -
  whichever of the two is taken back: the line of a phase or a move that still stands takes it along, and asks for
  `manage` on the grow as withdrawing it does (Chris, 2026-12-22); a harvest's line goes by the
  same rule: dated anew it takes its plants' harvest and the end of the grow it ended with it (`redateHarvest`), and
  taken back it stands its plants up again and runs a grow it ended on (`takeHarvestBack`), either with `manage`;
  who decided and which controller ran are never corrected. Withdrawing a move reopens the stay it closed, so the
  plants stand where they stood (`undoneMove`, `grows.service.ts`; the eighth whole-app walk, 2026-11-15). A grow
  always stands somewhere: withdrawing the stay it first stood in, with nothing before it and nothing else open, is
  refused (`grow_stands_nowhere`), and "nowhere" is a move to `spaceId: null`. A move of plants into the place they
  all stand in is refused too (`grow_already_there`, 409; the ninth whole-app walk, 2026-11-15): it would end their
  stay and begin it again there, with a diary line saying they were put where they stood. **No fact lies outside
  what it is about** (Chris, 2026-12-22): a move or a split dated before the stay it ends began is refused
  (`moved_before_it_stood_there`), a corrected stay and a harvest dated before the grow began too
  (`before_the_grow_began`), and of two moves made at once the second (`grow_moved_meanwhile`, 409), which would
  have left two open stays. A typed wet or
  dry harvest total is shared evenly over the plants named, the last plant taking the rounding remainder so the
  sum is what was typed, and the last harvest ends the grow. A split is a scoped phase and placement inside the
  same grow, not a second grow. Migrated grows have no plants, which every plant-scoped rule has to allow.
- **`scheme`** `{ origin { type: asset · own, assetId, version, schemeId }, strength, waterEc, plantType,
  flipWeek, edited, grid }`. Shipped schemes are JSON assets in the client and the server never reads one, so
  the grow stores the effective grid. That also keeps a grow's history stable when a scheme is edited later.
  *Amended 2026-12-22:* **the scheme shifts with the flip** (Chris, 2026-12-22: built at once, not postponed). A chart
  is printed for a vegetative time nobody keeps to the day, so its flowering weeks begin where the grow's do: the day
  the phase `flowering` was entered is day 1 of the grid's week `flipWeek`. An earlier flip skips the weeks left
  before it, a later one stays on the last of them until it comes - Biobizz prints its growth column as lasting "as
  long as needed". Nothing is stored for it and no grid is rewritten: `schemePlaceOf` and `schemeWeekAt` in
  `shared-types/src/v1/feeding.ts` work the week out from the phases, for the feed sheet, the entry writer, the
  Düngung tab and what is left to the harvest alike. How single cases are read is the builder's decision
  (2026-12-22), not Chris's word:
  - *Only the phases say when the flip was* - set by hand, by a plan step or along with a climate, all alike. A
    planned flip moves nothing until its step begins, and a phase dated ahead nothing until its day. One entered
    later, corrected or withdrawn moves the week from then on; a feed already written keeps its `schemeWeek` and its
    doses, and a new line dated back is dosed as that day reads now. The day of the flip is flower from its midnight.
  - *Without a flip the grow's own weeks count*: `type: autoflower`, whatever its grid says (the tab asks an
    autoflower for no flip), a scheme with `flipWeek: null` - which is also how a grower switches the shift off - and
    a grow no phase was ever entered for. An autoflower turned photoperiodic takes the flip week of its grid: nobody
    chose "none" for it (`flipRegained`, `grows.service.ts`).
  - *A grow put back into veg* waits on the last week before the flip again and starts the flowering weeks anew.
    A second phase of the same bloom (`preset`) and drying do not restart it.
  - *A split* is read by the plants: a feed that names plants goes by the phases they went through, the least far
    along of several; one for the whole grow goes by the plants the grow is headed by, as its page is. The server
    says who they are (`summary.headPlantIds`): `groups` is empty again once one group is left, and read by the phases
    of the whole grow alone two plants in flower went back to their vegetative feed when the third was taken out.
  - *A flip week that is not the scheme's own* cannot be told from one a grower set to the week of his own flip, as the
    old help text could be read, so nothing is migrated: the Düngung tab says it and offers the scheme's back -
    except on a grid the grower edited, whose flowering may begin elsewhere on purpose.
  - *A scheme chosen in the middle of a grow* starts on the week the phases put it on. One whose grid begins with its
    flowering has nothing to hold and stays on its first week until the flip.
  - The strength is a factor on the doses and moves nothing. A share link and the public page show the week a feed was
    written with; the report counts feedings and names no week.
- **`measurements[]`** `{ key, name, unit, perPlant, targetMin, targetMax, chart }`, the definitions of this grow.
  *Amended 2026-09-22:* the single `target` became `targetMin` and `targetMax`, each nullable, because the boards
  draw a target as a band ("1.4-1.8"). Two nullable ends rather than an object leave one spelling of "no target";
  one end alone means "at least" or "under". A derived target such as "runoff EC below input + 20 %" is
  deliberately not expressible and lives in the template's description. Migration 016 spread a stored figure over
  both ends.
- **A space with members is not deleted.** (Superseded 2026-11-13, confirmed by Chris the same day, by the amendment
  "Places, rooms and where a device stood", point 4: a place ends with every way into it.) `DELETE
  /v1/spaces/{id}` refused while a membership named it, beside
  the device, camera, grow and room it already refuses for, and the refusal says how many people are in it and
  that they are removed first. Letting somebody go is a thing their host does deliberately, one person at a
  time; a delete button that did it in passing would tell them by taking the tent away. The members counted are
  the space's own rows - a membership held on the room above reaches in as well, but it is the room's, and a
  room is already refused while any space is grouped under it, so a shared room is emptied and then meets its
  own members rather than making every tent inside it undeletable. *Amended 2026-11-12
  (confirmed by Chris 2026-11-13):* a client no longer deletes a room at all - the server ends it with its last place, see
  "Places, rooms and where a device stood".
- **Deleting an account is the other act, and stays possible.** A person cannot be held in an account because
  somebody else is a member of their tent, so `DELETE /me` removes the memberships on the spaces it owns as part
  of deleting them. The two are not the same thing said twice: ending one space is a place closing while its
  owner goes on using the app, and the people in it have somebody to hear it from, whereas deleting an account
  ends everything at once and there is nobody left to hand a tent over to. Handing the space to a member instead
  would give somebody a tent they never asked to own, with its devices and its history, at the moment its owner
  left; the members lose their access either way, and this way nobody inherits anything by surprise.
- **Rooms, tents and invites** (amended 2026-09-22). A tent refuses to change or remove a member whose row is the
  room's (409 `member_of_the_room`): the room answers for its own people. When the host removes a member who came
  in through an invite, that invite is revoked with the membership, so the same code cannot let them straight
  back in; a member who leaves on their own leaves the code alone. Remembering who was removed from where, to
  refuse them later, was rejected.

### Places, rooms and where a device stood

*Amended 2026-11-12 - decided by the redesign session of 2026-11-12 within Chris's brief for the navigation redesign
("a place is one air space with one climate; a room is a field of the place; the server keeps a placement history of
devices and unique names"), and **confirmed by Chris on 2026-11-13** as written, point by point.* It answers risk 11 and replaces three
things: a device that knows only where it stands now, names that may repeat, and a room that is made and deleted
like a place.

1. **A device keeps where it stood.** `devices.placements[] { spaceId, startedAt, endedAt }`, oldest first, at most
   one open (`endedAt: null`), as a grow keeps its placements - without an id and without plants, because no route
   addresses one and nothing is corrected in it. It is server-side only: no screen reads it, the reads below do.
   `devices.spaceId` stays, and is the open placement's place (null where there is none): every read about now -
   Start, Steuerung, the alarm and plan engines, access - asks "what stands here" by that indexed field, and one
   writer (`DevicesService.place`) sets both in one update, so they cannot say two things. Storing the place twice
   is against decision 1 of this record; deriving it instead would turn some twenty indexed reads into a search
   through arrays, which is why it is kept, and it is the point to refuse if that is wrong.
   - A claim opens a placement, a move closes it and opens the next, taking a device out of a place or giving it up
     closes it. Giving a device up keeps the closed placements: the readings stay in the store, and the grows of the
     account that gave it up keep their curves; the next owner's places begin with their own placement and read
     nothing from before it. Deleting an account closes the placements in its places the same way.
   - **A read of the device itself begins at the claim of second-hand hardware** (amended 2026-11-27, Chris, for
     the GDPR: `GET /devices/{id}/series` had read back past every claim, so a device bought used showed its last
     owner's home). A claim of a device somebody held before sets `state.readsFrom` to its instant, and the series
     answers a window reaching back from there (the answer's `startsAt` says so); a first holder gets null and reads
     back like a first placement. A row from before the field is told by a placement older than its claim
     (`readsFromOf`). Deleting an account deletes what its devices measured for it: every stay in its places, and
     what a device it holds measured since `readsFromOf`. A stay that somebody else's device began in its places
     since they have held it is theirs, ended or not: the deletion ends it itself, and a run picked up again must
     not take it then (2026-12-12).
     *So do its diary lines* (amended 2026-12-11, the review of the demo account): the lines the place and the
     device's own log list by device, the account's export and one line by its id leave out what happened before
     `readsFromOf` (`linesHeldOf`, `AccessService.ofDevice`). A line that names a place or a grow stays with that
     place or grow, whoever holds the device now.
     *Deleting an account deletes a device's lines by the same rule* (2026-12-11, Chris's decision for the GDPR above):
     those of a device it holds since `readsFromOf`, but none that names somebody else's place or grow, and those that
     name its own places and grows, whoever holds the device now - except what a device somebody else holds wrote
     in such a stay of theirs. It used to take every line of its devices, the last owner's diary included, and to leave those
     of a device it had given up.
   - **A device's first placement also speaks for what it measured before it was put there.** The hour between
     plugging a new device in and claiming it, and everything a device carried over from the old cloud had measured
     before anybody recorded a claim, was measured where it first stood; every later placement begins when it began.
     Where another device held the place until the new one was put in - a controller replaced - that device's days
     stay its own, and the new one's begin when it came. (It is also what keeps a simulated device's backfilled
     history readable: the simulator claims first and writes three weeks of readings behind the claim.)
   - **A device stands only in a place of its owner** (decided after the round's walk, 2026-11-12: a member who
     managed a host's place had hung a fan of their own in it, and the host's "Ort entfernen" then decided about
     hardware that was not the host's while the fan was on no Start of its owner). A claim, a move
     (`PATCH /devices/{id}`) and the third route that put a device into a place (removed 2026-11-13) refuse a place of another account with 409
     `place_of_another_account` and a sentence, whatever the caller may manage there; the refused claim does not
     spend its code. It narrows the access rule for these three writes only: `manage` on a place still steers what
     stands in it. No migration step moves anything: the old cloud had no memberships, so a database from it holds
     no such device, and the one test stack looked at held none either. A place that has ended takes no device
     either (409 `space_archived`), by all three writes alike. **Out of every place** a device is on nobody's
     screen but its owner's, so taking it out - `DELETE /spaces/{id}/devices/{deviceId}`, `spaceId: null` in
     `PATCH /devices/{id}` - is the owner's alone (403 for a member who may manage; after the second walk,
     2026-11-13).
   - **A claim may say what the device joins** (the redesign session of 2026-11-13: the app had claimed, moved
     the fan and ended the place the claim made - three writes, of which the second and third failed silently and
     left a stray place). `DeviceClaimCreate` gains `joinSpaceId`: the place a device hangs in if it holds no
     climate of its own - an AIR fan, a Plantalytix Socket, a LIGHT (`OWN_CLIMATE_TYPES` are the others). A client
     cannot know the type before the code is read, so it names the place and the server decides: such a device
     joins it and no place is made; a controller or a fridge module is given its own place as before. It is
     checked like `spaceId` - the caller manages the place, and it is a place of the claimer's that has not ended -
     before the device is taken, so a refused claim does not spend its code; both fields together are 422
     `two_places`. `spaceNames` carries what to call a place the claim makes - a word for a tent and one for a
     fridge, in the claimer's language, the server choosing by the type and numbering where the name is taken -
     so the place is named in the claim's own write; without it the place is called what the device was named,
     else "Tent", "Fridge" or "Place", never part of an id (the redesign session of 2026-11-13).
   - **An open alert stands where its device stands** (the redesign session of 2026-11-13, after its critics
     found a card headed by a removed place's id, Start marking two places for one alert, and a guest of the old
     place keeping a moved device's alerts; it replaces, for open alerts, "an alarm counts for the place it was
     raised in"). `DevicesService.place` writes the new `spaceId` onto the device's open alerts
     (`resolvedAt: null`) in the same call - a move, a move taken back, a claim, and `null` for a device taken
     out of every place; a camera moved by itself takes its own along. Start, a place's page, the inbox, the bell
     and Verlauf read an alert by the place it names, so one write is enough: whoever sees the place the device
     stands in now sees the alert and may do to it what they may do to the device, and whoever only saw the place
     it left sees nothing of it. An alert that is over keeps the place it happened in and is read by whoever sees
     that place, also after the device has gone; `Alert.spaceName` carries that place's name as it is now, an
     ended place's included, so no screen shows an id. An open alert that names no place is in its owner's inbox
     alone. Giving a device up deletes its alerts, as before.
   - **A stay of less than five minutes is a mistake put right, not a stay**: a move away from a place the device
     came to less than five minutes ago drops that placement, and where the device goes back to the place it had
     left, the placement there is opened again as if nothing had happened. The move sheet's "undo" is that case; five
     minutes is the window in which a diary line may be taken back, for the same reason.
2. **What a read does with it.** A read about now is unchanged. A read about a stretch of time takes **every device
   that stood in the place inside that stretch, each over the part of the stretch it stood there** - from its first
   moment there inside the stretch (for its first placement: from the beginning of the stretch) to its last; a
   device that left and came back inside one stretch is read across the gap, which the five-minute rule keeps to
   moves somebody meant.
   - *A place's Verlauf* (`GET /spaces/{id}/timeline`): the curve is the place's own climate device as
     before. Over the part of a window before that device came, it is the curve of the climate device that stood
     there then, with its targets, its nights and its outputs; a device that has left draws nothing after it left,
     and a device that came draws nothing from where it stood before - until now a device moved from one tent to
     another brought a month of the other tent's air along. `?deviceId=` may name a device that has left. The hour
     after a device came is its climate settling, as after any change of targets. **The change is said and is
     exact** (the redesign session of 2026-11-12, after its critic swapped two controllers): the answer lists
     when another device took over the place's climate inside the window (`deviceChanges`: when, and the device's
     name and type), read off the placements on every read and stored nowhere, so a move taken back inside its
     five minutes leaves none; not to a reader from outside, and not where one device was asked for. The leading
     device's curve *and* its output strips begin at the hand-over, a strip is bounded by its device's own read
     rather than by the window, and an alert that is over counts for the place it happened in - one that names no
     place by its device, inside the device's stay - so what a device raised where it went does not stand in the
     Verlauf of the place it left. An open alert stands where its device stands (point 1).
   - *A grow's diary and report* (`GET /grows/{id}/diary`, `/report`): a day's climate, its share inside the targets
     and what the lamp did are of the devices standing where the plants stood on that day, each for the hours it
     stood there *while the plants stood there too* (`staysWith`, `common/v1/device-placements.ts`): a grow moved to
     another tent for eleven minutes and back was told that tent's air over the whole day and the whole phase, and
     its day's mean fell below the day's lowest reading (the eighth whole-app walk, 2026-11-15). A change of the measuring device is an event of that day (`GrowDayEvent`, kind `device`),
     derived as Verlauf's is, and an excursion is dated no earlier than its device was read from. *The exports* (`climate.csv` of a grow) the same:
     the devices of the grow's places over the grow, each for its days there; `climate.csv` is in time order across
     the devices.
   - *Lines* are not joined through the history: a line a device writes has carried the place it was written in
     since the rewrite, so it already stays where it was written.
   - *Pictures* belong to the place the camera stood in when it took them (Chris, 2026-12-22; until then they all
     went with the camera to wherever it stands). A camera keeps its stays as a device does (`cameras.placements`,
     `common/v1/camera-placements.ts`), its own because a stream camera moves without a device; it still follows
     the device it is paired at.
3. **Names are unique per owner** - among the places an account owns that have not ended, and among its rooms that
   have not ended; a place may be called what a room is called. Compared as a person reads them: surrounding blanks
   and upper or lower case make no second name. `POST /spaces` and `PATCH /spaces/{id}` refuse a second one with
   409 `name_taken` and a sentence that says which name. A
   claim is never refused for a name: the place it makes takes the next free number ("Zelt", "Zelt 2"; a name that
   ends in a number counts on from it). No unique
   index states it - the comparison is not a field - so two writes in the same instant can still slip through, and
   the next rename meets the refusal. A place shared with somebody may be called what one of their own is; that is
   why Start says whose it is (point 5).
4. **A room is a field of the place.** It stays a row of `spaces` with `kind: room`, because sharing by room stays as
   it is - a membership or an invite on a room covers the places in it - and that needs something to hang on. What
   changes is who makes and removes it:
   - `SpaceCreate` and `SpaceUpdate` gain `roomName` (write-only, beside `roomId`): the owner's room of that name,
     made if there is none. `roomId` names an existing one, `roomId: null` takes the place out.
   - A room is **never made, turned into a place, ended or brought back by itself**: `POST /spaces` with
     `kind: room`, a `kind` that changes to or from `room` and `DELETE /spaces/{id}` on a room answer 409
     `room_by_itself`, and so does putting a device into a room - by a claim or a move. Its name can still be changed (`PATCH /spaces/{id}`), within point 3.
   - **A room exists only while a place stands in it** (changed after the round's walk, 2026-11-12; first written
     as "… and its last member have left", which kept an empty room with the people let into it - a list of people
     let into nothing, on no screen). Whenever a place leaves a room, ends or is put away, a room with no place in
     it that has not ended is ended the way a deleted place is - a tombstone with `archivedAt` - and every way into
     it goes with it: its members' rows, its invites and its share links. The app says so before the write that
     does it and names the people; the write itself is not refused, and cannot be taken back.
   - **A place ends with every way into it, as a room does** (changed after the second walk, 2026-11-13, by the
     redesign session; it replaces "A space with members is not deleted" above). `DELETE /v1/spaces/{id}` is no
     longer refused for the people in the place: the write that ends it deletes the place's own memberships, its
     invites and its share links - one function for a place and a room (`SpacesService.closeWaysInto`). The
     reminders kept for it end in the same function (the redesign session of 2026-11-13): work cannot fall due in
     a place that is gone, and a reminder naming one was left listed with nothing to change it by. A grow's
     reminders are the grow's and go where it goes. What the
     old rule was for - nobody should learn they were let go by a tent disappearing - is answered in the app:
     "Ort entfernen" names every guest who loses sight, and the room and its members where the place is the
     room's last, in the one question it asks. Letting each person go first was a second errand that said nothing
     the question does not say, and it left a room's members ended without a word while a direct guest blocked. A
     device, a camera and a running grow still refuse the removal (409 `space_in_use`), because each needs a
     destination; a person needs none. A membership held on the room is the room's: it stays while another place
     stands in the room. Nothing of it can be taken back. No migration step is touched: under the old rule an
     ended place could hold no member.
   - **An ended room takes nothing**: `PATCH /spaces/{id}` on one, a `roomId` that names one, an invite, a
     member by handle and a share link for one answer 409 `room_ended` with the rule in a sentence; a code cut for one is the 404
     every dead code gets. **Which room a place stands in is its owner's to say** - `roomName`, or a `roomId`
     other than the one it has, `null` included - because it decides who is let in and can end a room with its
     members; a member who may manage still changes the name and the kind (403 otherwise; both after the second
     walk, 2026-11-13).
   - Renaming a place or putting it into another room writes no line and no move into any grow; a grow moves only
     when its plants do.
5. **Start says whose a shared place is.** `home.people` also names the owner of every place on it that is not the
   reader's own, so a guest reads "von @handle" on the card without a second read. Nothing else of the owner is told.
6. **Left alone, deliberately.**
   - **A place that already holds two devices with a climate of their own stays as it is.** "One place, one climate"
     is what the app asks for when a device is added (a second controller or fridge module is offered a new place
     first); no migration step and no boot moves a grower's devices by itself, and "several climates in one place"
     below stays in force for the places that have them. *Amended 2026-11-14 (Chris):* a second one is no longer
     offered at all - the server refuses it - and the places that hold two are split by step
     `033-one-climate-a-place-with-its-past` ("Amended after the fifth walk" under "The API").
   - The kinds of a place stay `tent · fridge · room · balcony · other` (*superseded 2026-11-13 and 11-14:* six kinds,
     the `spaces` row above); a room that itself holds a device, a camera
     or a running grow - possible since the rewrite - is not emptied by any step, and counts as not empty.
   - No route is added for removing a place with what stands in it: the app sends each device, camera and grow to the
     destination chosen for it by the routes that exist, and ends the place last.

**Added while clearing up** (the redesign session of 2026-11-13, confirmed by Chris with the rest on 2026-11-13):
- **An ended place takes nothing, as an ended room does.** An invitation, a member by handle and a share link for
  a place that has ended answer 409 `space_archived`, the code a device put there already got; one helper says
  both kinds (`refuseEnded`). Until then its owner could still let somebody into a place that is on no screen.
  "Ended" is `archivedAt` set, which a removal writes.
  After the critic's walk of that round the same holds for the rest of what a place can be given: a reminder on
  it, a grow started in it, moved to it, split off into it or corrected into it, and any change of the place
  itself (`PATCH /spaces/{id}` is refused whole), and - with the consolidation pass - a camera made in it or
  moved into it, a diary line or a photo about it and a climate preset applied to it. Only what a person asks
  for is refused: what the alarm engine, a device or a plan records about the place is still written, and a
  camera or a line that already stands there stays changeable.
- **"Put away" is no state of its own** (Chris, 2026-11-13): the archive routes are gone, and `archivedAt` is the
  ended place's tombstone alone - a place ends by `DELETE /spaces/{id}`, and nothing brings it back.
- **What is over is listed by when it ended**: `GET /alerts?open=false` sorts and pages by `resolvedAt`, with an
  index for it declared on the schema (`{ spaceId, resolvedAt: -1, id: -1 }`, built at boot, no migration step);
  an open list and one without the filter stay by `startedAt`. Nothing stored changes.

**The migration** is five steps on the new collections, each idempotent, each a no-op on a fresh install, none
moving anything aside (production never ran a server with the model before this amendment; installs that did - a
test stack, a self-hosted one on master - are what the second and third are for):

| Step | What it does | To every shape it can meet |
| --- | --- | --- |
| `026-device-placements` | gives every device without the field its `placements` | a device standing in a place gets one open placement there, from `state.claimedAt`, or from its `createdAt` where nothing recorded the claim (every device carried over from the old database: step 005 left `claimedAt` null); being its first, it is read back past that instant, so nothing a screen shows changes with the step - every read assumed until now that a device has always stood where it stands; an unclaimed device, and a claimed one without a place (a repair by hand left such rows), gets an empty list; a device whose place has since ended is given the placement all the same and counted |
| `027-empty-rooms` | ends the rooms nothing is left in | a room with no place that has not ended and nothing standing in it directly is ended as point 4 says - its members' rows deleted with it and counted (`memberships.endedWithARoom`) -, and the ended places still naming it are taken out of it; a room with a place, or holding something itself, is left |
| `028-unique-place-names` | renames what collides | per owner, among the places that have not ended and among the rooms that have not: the oldest of a name keeps it, each later one takes the next free number ("Tent", "Tent 2"); ended places are not touched. Step 004 numbered the places it named itself, so on a database from the old cloud only places named after devices that share a name can collide |
| `029-reminders-of-ended-places` | deletes the reminders of ended places | a reminder about a place or a room that has ended, or that is gone, is deleted and counted; a grow's reminders are not looked at. Any database that ran the rewrite can hold them: `DELETE /spaces/{id}` left a place's reminders behind until 2026-11-13 |
| `030-open-alerts-where-the-device-stands` | moves open alerts to their devices | every open alert gets the place its device stands in now - a camera's alone the camera's, no place where that is none; an alert that is over is not touched |

### Diary, tasks, pictures

| Collection | Fields |
| --- | --- |
| `entries` | `kind: water · feed · photo · note · measurement · training · phase · move · harvest · visit · alarm · plan · system`, `occurredAt`, `source: human · device · plan · preset · alarm`, `authorId`, `growId`, `spaceId`, `deviceId`, `plantIds[]`, `cameraId`, `taskId`, `alertId`, `severity`, `text`, `message { key, params[] }`, `values` (typed per kind), `mediaIds[]`, `undoUntil`, `editedBy` (who else changed it last, amended 2026-12-22), `firmware { id, version, previousId }` (a device line's build, [ADR 0009](0009-change-notes-and-whats-new.md)), `sendId` (the sender's id for a line sent again; server-side only) |
| `reminders` | `subject { type: grow · space, id }`, `kind: water · feed · chore · custom`, `label`, `everyDays`, `onceAt`, `assigneeId`, `defaults`, `createdBy`; server-side only: `restingSince`, `resumedAt` (amended 2026-11-14, a grow's reminders resting while it is ended) |
| `cameras` | `ownerId`, `kind: terpcam_controller · terpcam_standalone · rtsp`, `deviceId`, `spaceId`, `name`, `looksAt`, `plantIds[]`, `did`, `uid`, `ip`, `secret` (server only), `url`, `transport`, `tunnel`, `model`, `stillIntervalSeconds`, `orientation { rotation, flipHorizontal, flipVertical }`, `nightOff`, `maintenanceOff`, `phaseFilmNights` (amended 2026-12-25), `logErrors`, `staleWarning` (amended 2026-09-19, see "The alarm engine"), `entitlement { validUntil, grant }`, `removedAt`, `placements[] { spaceId, startedAt, endedAt }` (where it stood, no place included; server-side only, amended 2026-12-22), `state { firstStillAt (amended 2026-12-01), lastStillAt, lastError, firmwareVersion }` |
| `media` | `kind: still · timelapse · photo · avatar · export` (`export` amended 2026-09-22, see "Exports"), `mime`, `bytes`, `cameraId`, `growId`, `spaceId`, `uploadedBy`, `capturedAt`, `endsAt`, `window: day · week · month · phase · grow · custom` (`phase` and `grow` amended 2026-12-25), `quality`, `lengthSeconds`, `render` (composer options and status), `exportJob` (an export's scope and status), `lit` (whether a still was taken with the light on), `monochrome` (whether a still came out grey, a camera's night mode; server-side only, amended 2026-10-08, ADR 0006). `spanEndsAt` (the end a `custom` film was asked for, and since 2026-12-24 the end of the part of a week a `week` film is of, which the API says as `partOfWeek`; since 2026-12-25 also the end of the phase a `phase` film the builder keeps is of, `keptOfPhase` in the API) and `replaces` (the film a new version takes the place of once it is made; both server-side only, amended 2026-12-22), `picturesGone` (a film retention has deleted pictures of, which is not made again) and `renderStarts` (how often its render was begun; server-side only), both amended 2026-12-22. `filmedIn` (the places a film shows, null among them for a camera that stood in none; server-side only, amended 2026-12-22). Unique on `{cameraId, kind, window, capturedAt, spanEndsAt, replaces}` for camera media (amended 2026-12-22) |
| `schemes` | `ownerId`, `name`, `origin { assetId, version }`, `grid` (a user's own feeding schemes) |
| `chartViews` | `ownerId`, `name`, `definition` (structured, not a query string) |
| `shareLinks` | `token` (unique, separate from `id`), `kind: view · public_page`, `subject { type: grow · space, id }`, `range { startsAt, endsAt }`, `includeCameras`, `createdBy`, `expiresAt`, `revokedAt`, `state { openCount, lastOpenedAt }` |
| `migrations` | `name`, `appliedAt`, `durationMs`, `stats`, `rejects[]`, `rejectCount` |

- **Undo.** `entries.undoUntil` is the instant until which the author may take a line back without anybody else's
  permission; after it, deleting somebody's line is the owner's or a manager's. It is five minutes rather than the
  five seconds the toast shows: the toast is what a person sees, and a window as short as it would be decided by
  the network rather than by them.
- **One timeline.** A human's watering, a device's log line and an alarm are all entries, told apart by `kind`
  and `source`. A device's `message-key:param` line is parsed once into `message { key, params }`. A human
  writes `text`. `values` has one schema per kind; readings of any kind share one shape, `values.readings:
  [{ key, value, plantId }]`, keyed by the grow's measurement definitions. The lines a device and the plan engine
  write for themselves (`system`, `plan`) are kept like any other but left out of reports.
  *Amended 2026-11-12:* a grow's diary (`GET /grows/{id}/diary`) draws them in: what the devices and the plan wrote
  in the places the grow stood, while it stood there, for the people who keep the place - a curated list of keys,
  joined at read time by place and placement, so no line gained a `growId` and nothing stored changed.
- **A feed stores what was poured** (2026-09-18), absolute and resolved, so the line reads the same after the
  scheme is edited: litres without doses resolve against the scheme row the grow was on when the feed happened, doses
  given are stored as given, `schemeWeek` records the row, doses are rounded to two decimals. The arithmetic
  (`shared-types/src/v1/feeding.ts`) is shared by the sheet, which draws the figures before anybody taps, and the
  server, which resolves a feed sent without doses. *Amended 2026-12-22:* the sheet sends the week and the doses it
  showed. A page that had not heard of a flip or an edited grid showed one dose, and the server wrote another; what was
  shown is what was poured. An app from before that sends the can alone and is resolved as ever. A correction of a feed sends the `schemeWeek` and the doses it
  recorded (scaled per litre for another can), so a line saved unchanged stays as it was, whatever week its date
  falls in now (the third whole-app walk).
- **Tasks are derived**, never stored: from reminders, the grow's scheme grid, the plan's step end and plan
  suggestions, with deterministic ids. "Done" is an entry with that `taskId`. A watering or a feed that names
  none closes the one of its kind due on its grow or place; one written from a task's "Eintragen" names that
  task, and where somebody closed it meanwhile the line is still written, without it (`entry-writes.service.ts`).
- **A line entered at a device is nobody's** (amended 2026-12-17, Chris's decision of 2026-12-16): a watering, a
  feed, a training, a note or a ticked task from a device's display is written with `source: device`, the device's
  `deviceId` and **no author** - nobody can tell who stood at the knob. A quick entry is about the one grow standing in
  the device's place, or about the place (`spaceId`) where several stand there, as one about a room is in the app; a
  ticked task is about what the task is about. The access rule is
  not asked: the device acts for its owner, as its other lines do. Server and web app count these kinds among the grower's
  lines - shown to outsiders, counted, corrected and deleted with the grow as a person's
  (`AT_THE_DEVICE_KINDS`, `server/src/common/v1/entries.ts`) - and the web app names them "Am Gerät"
  (`webapp/src/ui/grower-entry.ts`); the protocol is
  [device-protocol.md 6.4](../device-protocol.md#64-act--what-the-grower-did-at-the-display).
- **A plant deleted takes its harvest line along**: a harvest of it alone is deleted; one of several plants keeps
  the others in `plantIds` and its typed amounts as they were, which is what the scale said (Chris, 2026-11-14;
  `removePlant`, `grows.service.ts`; the third whole-app walk found nameless "Geerntet" lines that nobody could
  correct).
- **A followed or public grow is dated by its newest sign of life** (`FollowedGrowCard.updatedAt` and
  `updatedBy`: a camera's still where the grow stands and its page shows the cameras, a device's last word there,
  the newest diary line, else its start; `growsMoved`, `server/src/modules/v1/grow/grow-moved.ts`), never by the
  grow row's `updatedAt`, which a grow nothing edits keeps for weeks.
- **Pictures belong to a camera, a grow or a space, never to a device.** The bytes stay where they are, in the
  GridFS bucket, whose file id is the media id. A camera's picture is seen by the people of the place the camera
  stood in when it was taken, a film by those who may see every place it shows (Chris, 2026-12-22).
- **Time series** stay in InfluxDB, measurement `status`, tagged by `device_id`. The `user_id` tag, which
  records whoever owned the device when a sample arrived and is never read, is no longer written. The API names
  metrics with one enum in `shared-types`, which the server maps to the device's field names
  (`server/src/common/v1/metrics.ts`).

## Access

One function decides every request: `access(ctx, subject, need)`.

```
need:    own     claim and unclaim, delete a space, grow or camera, members, invites, share links, entitlement,
                 publishing a grow, exports
         manage  configuration, alarm rules, plan (confirming a step through its task too), commands, sockets,
                 camera settings, others' entries
         log     write entries, upload photos, complete tasks, start a visit, edit own entries
         view    every read

subject -> { ownerId, isPublic, spaceIds[] }      device, space, grow, plant, camera, entry or media
admin                                    -> allow
demo session                             -> allow view of what the demo account owns, redacted
owner                                    -> allow
owner of a place a guest's grow stands in -> view, log and manage; never own (amended 2026-12-22)
member of one of subject.spaceIds        -> view and log; manage with can_manage; never own
need != view                             -> deny
a still or film taken where a grow of
  theirs stood, while they saw the place -> allow view
public grow                              -> allow view inside [startedAt, endedAt or now], privacy applied
valid share link covering the subject    -> allow view inside its range; camera pictures only when included; a link
                                            on a grow never covers a place, except for the place's Verlauf
otherwise                                -> deny
```

A grow's spaces are all its placements for `view` and only its open placements for `log` and `manage`. The
allowed range and the privacy owner ride on the request, so every read clamps its range and every serialiser
strips harvest weights, and plant counts when that setting is on, for anyone who is not the owner or a member.
Routes declare their need with one decorator. Camera secrets, webhook targets, headers and payloads are never
serialised to anyone but the owner.

*Amended 2026-09-19 and 09-22*, each found in review and agreed with the sign-off:

- **Needs above a route's own.** Publishing a grow (`visibility` in `PATCH /grows/{id}`) needs `own` while the
  grow's other fields need `manage`. Exporting a grow or the account needs `own`, because an export is filed under
  privacy beside `DELETE /me`; letting co-growers export would be switching that one decorator to `manage`.
  Confirming a plan step through its task needs `manage`, like the transition itself, and plan-step tasks are not
  listed to people who may not confirm them.
- **An administrator is allowed one named row, never a list.** A personal list (the caller's share links,
  cameras, Premium count) stays the caller's own; the install is read through `/admin`, and there is no
  `GET /admin/cameras`.
- **A camera's identity belongs to its host.** `did`, `uid`, `ip`, `url` and `state.lastError` are withheld from
  everybody but the owner and administrators, so a `can_manage` member sees an RTSP camera with `url: null`.
- **A share link's window and switches govern every read it reaches.** Week cards are cut to the window, the
  grow's summary and harvest are computed at its end, a closed window gets no live values, setpoints or
  `lastStillAt`, and an entry outside it answers 404. `includeCameras: false` hides camera ids, picture ids and
  capture instants, not only the bytes. Redaction fails closed when the owner's row is missing, and a revoked or
  expired token answers 404 exactly like one never issued. A public-page link dies with the page: once the grow is
  private again, every address pasted anywhere stops working. A space's member list refuses a share-link grant;
  the guest list is not what a link was handed out to show.
- **Sharing tells nobody whether an account or a code exists.** A member is added by handle only from accounts
  that already share a space with the caller - a public profile consents to being read, not to being put into a
  stranger's tent, so strangers join through an invite they accept themselves - and every other handle, one's
  own included, answers the same 404 `handle_not_found`. An invite preview carries no ids; a revoked, an expired,
  an archived space's and a never-issued code all answer the same 200 `{ isValid: false }`, acceptance refuses
  all four as 404 `invite_not_found`, and accepting twice is 409 `already_a_member`.

*Amended 2026-12-22 (Chris):* **a guest's grow in a host's place, after the guest is gone.**

- **The grow stays where it stands.** Its host goes on seeing it there; ending the guest's access ends no placement
  and moves nothing. (That the grow lost its place with its guest was proposed and refused.)
- **Whoever invited runs it on, and owns none of it.** The owner of a place reads, logs in, ends and moves a guest's
  grow there, while the guest is around as after they are gone; deleting, publishing, sharing and exporting it stays
  its owner's (`own`). Read by the builder from this rule: the host is given what a member with `can_manage` has
  (`AccessService.decide`, `Grant.asHost`), so they also rename it, set phases, harvest and correct lines. "Not
  delete" covers its parts: a plant of it, and a line, a picture or a phase somebody else put there, are refused
  (`refuseTheHost`, 403 `not_yours_to_delete`). So is a correction that leaves less of somebody else's line than there
  was: out of its grow or past its end, without its words, a picture, a plant, a reading, a dose or a figure (`takesOut`);
  and, on the plant, a harvest, an end or a weight somebody else entered taken back (`refuseTakingHarvestBack`). Its
  reminders are what is to be done next and not its record, so the host may delete those. Which cameras its public page shows is
  publishing. Once it has moved out of their places the host reads its diary still and manages it no longer, as a
  member would.
- **A place closed to a reader is not told to them** (decided in review on the careful side, not by Chris). To a
  reader other than the grow's owner - a former host, a member of one of its places - a stay in a place they are not
  let into names no place and gives no climate, no controller and no picture; the lines people wrote stay readable,
  without the place, the hardware and the camera pictures. The stays in the reader's own places stay whole. The
  owner's links and public page are read with the owner's access and never named a place.
- **A line names no picture its reader may not open** (builder; `access.seenLines`, `common/v1/line-sight.ts`). What a
  correction does not see it leaves where it is.
- **A line changed by somebody else says who changed it last** (`Entry.editedBy`; null while its author alone wrote
  it). Lines changed before 2026-12-22 name nobody: it was not written down.
- **Notifications and tasks of the grow go to the people of the place it stands in** (builder), and to its owner only
  while they can get to a place some of it stands in, or it stands in none (`RecipientsService.forGrow`). A task given
  to one person goes to those people once that person is no longer among them.
- **Whose account goes, goes with what it owns** (as before): a guest who deletes theirs takes the grow along, the
  host's lines in it included; a host who deletes theirs ends the stay, and the guest keeps the grow.
- **The guest keeps their diary, and of the place only what was there up to the moment their access ended**: its
  climate, its camera, its alarms and devices. Nothing newer, neither to them nor through anything of theirs - a link
  they made, the grow's public page, an export, a film. While they are a guest they may share the host's camera and
  climate by link.
- **The moment is stored on the stay** (`placements[].seenUntil`), written before the membership goes, by every way a
  guest can lose a place: removed, leaving, the place taken out of a shared room, the place or its room ending, the
  host's account deleted (`endSight`, `server/src/common/v1/grow-sight.ts`). Not on the membership, whose row is gone
  by then and which may be one of two ways in.
- **Whether they have access now is asked, never stored.** A guest invited again therefore sees all of it again, the
  weeks between included, as any new guest sees a place's past. No access and no moment reads as nothing of the place.
- **Every read of a grow's days goes through one function**, `seenGrows`: it narrows the stays to what the reader may
  see (the owner's access for the owner, their links and the public page, else the reader's own) and everything
  counted from the stays - climate, stills, films, machine lines, report, export, share card - follows. Which reader's
  eyes a grant has is `Grant.seesAs`; a new read of `placements` takes the grow from `GrowsService.requireFor` or asks `access.seen`.
- Grows of guests who left before this got the time of the upgrade as their moment (`041-ended-access`): when
  their access really ended was never written down.
- **Writing a climate with a phase needs `manage` on the place**, not only on the grow: the grow can outlive its
  owner's access to the devices there.
- **What a controller runs is the place's, so a phase keeps it only while the grow's owner has access.** After that the
  host's preset or plan step still sets the place and moves the grow on, and the phase records the stage alone, without
  targets and controller. The host misses nothing: the bands are drawn from the devices' own record.
- **A link on a grow never opens the whole place.** The one read of a place it reaches is the Verlauf its own curves
  are drawn from, told as that grow's alone: no other grow, no line of the place itself (`Grant.onlyGrow`).
- **A grow ends with its end.** What a camera saw in the place afterwards is not the grow's, although its last
  placement stays open as the record of where it stood (`livedStays`).
- How long a place keeps its climate (`retention`) needs `own`, like the room it stands in: what it thins out does not
  come back.

`publicProfile` gates the person, not the diary. Without it `/public/users/{handle}` answers 404 and a public
grow's author carries no `bio` and no avatar; the handle is shown either way, because a diary has an author and
the handle is the only name anybody ever gets. A grow's own `visibility` is what decides whether the grow is
readable at all, so somebody can publish a diary without publishing a profile page.

## The API

Everything below is under `/v1`. Every route that exists today and is not part of the device protocol is
removed together with the Angular app.

| Area | Routes |
| --- | --- |
| Sessions | `POST /sessions` (log in), `POST /sessions/demo`, `GET /sessions/demo` (whether there is one), `POST /sessions/automation`, `POST /sessions/refresh`, `GET /sessions`, `DELETE /sessions` (every other session), `DELETE /sessions/{id}` |
| API tokens | `GET /api-tokens`, `POST /api-tokens`, `PATCH /api-tokens/{id}`, `DELETE /api-tokens/{id}`, `POST /api-tokens/authorizations`, `GET /api-tokens/clients` (who asks, for the consent screen); beside `/v1`, `GET /oauth/authorize`, `POST /oauth/token`, `POST /oauth/register`, `/.well-known/…` and `/mcp` ([ADR 0008](0008-api-tokens-and-the-sign-in-flow.md), [ADR 0010](0010-ai-assistants-over-mcp.md)) |
| Account | `POST /users` (sign up), `POST /users/activations`, `POST /password-resets`, `GET /password-resets/{token}` (whether it can still set a password), `POST /password-resets/{token}/redemptions`, `POST /me/terms-acceptances`, `GET/PATCH/DELETE /me` (deleting asks for the current password), `PUT /me/password`, `PUT /me/email` (the current password and the new address), `DELETE /me/email-change`, `POST /email-changes/{code}/redemptions`, `GET /me/export`, `POST/DELETE /me/push-subscriptions[/{id}]`, `POST /me/telegram-link`, `POST /me/email-alarms` |
| Home | `GET /home` (one card per space, and one per grow that stands in no place: live values with age, setpoints, the 24-hour trend, the grow with its newest entries, latest still, open alerts; followed grows; `layers`), `GET /home/grows` (every grow the account can see, in one read) |
| Spaces | `GET/POST /spaces`, `GET/PATCH/DELETE /spaces/{id}`, `GET /spaces/{id}/overview` (with the 24 h climate verdict), `GET /spaces/{id}/live`, `GET /spaces/{id}/timeline` (one answer per range chip: panels with their bands, night, alarms, output lanes, the event rail and the camera frames), `GET /spaces/{id}/co2-report`, `DELETE /spaces/{id}/devices/{deviceId}`, `POST /spaces/{id}/preset-applications` |
| Members | `GET/POST /spaces/{id}/members`, `PATCH/DELETE /spaces/{id}/members/{userId}`, `GET/POST /spaces/{id}/invites`, `PUT /invites/{code}/revocation`, `DELETE /invites/{code}`, `GET /invites/{code}` (public preview), `POST /invites/{code}/acceptances` |
| Devices | `GET /devices`, `POST /devices/claims`, `GET/PATCH /devices/{id}`, `DELETE /devices/{id}/claim` (give the device up), `GET/PUT/PATCH /devices/{id}/configuration` (`PATCH`: settings by name), `PUT /devices/{id}/co2-fan`, `POST /devices/{id}/commands` (a typed union: reboot, maintenance, socket override, socket set), `GET /devices/{id}/firmwares`, `GET /devices/{id}/firmwares/{firmwareId}/changes`, `GET /devices/{id}/live`, `GET /devices/{id}/series` |
| Sockets | `GET /devices/{id}/sockets`, `PUT/DELETE /devices/{id}/sockets/{slot}` (pair by address, role, timer; remove), `PUT/DELETE /devices/{id}/sockets/{slot}/override`, `POST /devices/{id}/sockets/{slot}/tests` |
| Plan | `GET/PUT/DELETE /devices/{id}/plan` (`DELETE` stops; `?steps=remove` takes the plan away), `POST /devices/{id}/plan/transitions` (confirm, skip, extend, pause, resume, goto), `GET/POST /plan-templates`, `GET/PATCH/DELETE /plan-templates/{id}` |
| Alarms | `GET/POST /devices/{id}/alarm-rules`, `PATCH/DELETE /alarm-rules/{id}`, `PUT/DELETE /alarm-rules/{id}/silence`, `GET /alerts`, `GET/DELETE /alerts/{id}` |
| Grows | `GET/POST /grows`, `GET/PATCH/DELETE /grows/{id}`, `GET/POST /grows/{id}/plants`, `PATCH/DELETE /plants/{id}`, `POST /grows/{id}/phases`, `PATCH/DELETE /grows/{id}/phases/{phaseId}`, `POST /grows/{id}/placements` (a move), `PATCH/DELETE /grows/{id}/placements/{placementId}`, `POST /grows/{id}/harvests`, `POST /grows/{id}/splits`, `GET /grows/{id}/diary`, `GET /grows/{id}/chapters` (*added 2026-12-24*), `GET /grows/{id}/pictures`, `GET /grows/{id}/report`, `GET /grows/{id}/series` (a grow's own measurements), `GET/POST/DELETE /grows/{id}/export` |
| Diary | `GET/POST /entries`, `GET/PATCH/DELETE /entries/{id}`, `GET/POST /reminders`, `PATCH/DELETE /reminders/{id}`, `GET /tasks`, `POST /tasks/{id}/completions` |
| Cameras | `GET/POST /cameras`, `GET/PATCH/DELETE /cameras/{id}`, `POST /cameras/{id}/test-captures` (answered at once), `GET /cameras/{id}/test-captures/{captureId}`, `POST /cameras/test-captures` (a stream's address tested without a camera, answered at once), `GET /cameras/test-captures/{captureId}`, `GET /cameras/{id}/frames`, `GET/POST /cameras/{id}/timelapses`, `POST /cameras/{id}/still-deletions` and `/still-deletions/preview` (single pictures or a span) |
| Media | `POST /media` (a photo), `GET /media/{id}`, `GET /media/{id}/content`, `POST /media/{id}/downloads`, `DELETE /media/{id}` |
| Schemes, charts | `GET/POST /schemes`, `PATCH/DELETE /schemes/{id}`, `GET/POST /chart-views`, `PATCH/DELETE /chart-views/{id}` |
| Sharing | `GET/POST /share-links`, `PATCH/DELETE /share-links/{id}`, `PUT /share-links/{id}/revocation`, `GET /shared/{token}` (resolve), `GET /shared/{token}/{weeks,pictures,report}`, `GET /follows`, `PUT/DELETE /follows/{growId}` |
| Public | `GET /public/grows/{slug}`, `GET /public/grows/{slug}/{weeks,pictures,report}`, `GET /public/grows/{slug}/media/{id}`, `GET /public/grows/{slug}/card.png`, `GET /public/users/{handle}`, `GET /public/users/{handle}/card.png`; outside `/v1`, `GET /g/{slug}[/{tab}]` and `GET /@{handle}` answer a small HTML shell with Open Graph tags |
| News, feedback | `GET /news` ([ADR 0009](0009-change-notes-and-whats-new.md)), `POST /feedback`, `POST /feedback/previews` ([ADR 0010](0010-ai-assistants-over-mcp.md)) |
| Admin | `GET/POST /admin/users`, `GET/PATCH/DELETE /admin/users/{id}`, `GET /admin/fleet`, `GET /admin/stats`, `GET /admin/logs` (not built), `GET/POST /admin/devices`, `POST /admin/devices/provisioned`, `GET/POST /admin/device-classes`, `GET/PATCH /admin/device-classes/{id}`, `GET/POST /admin/firmwares`, `PATCH/DELETE /admin/firmwares/{id}`, `PUT /admin/firmwares/{id}/binaries/{name}`, `PUT /admin/cameras/{id}/entitlement` |

`GET /healthz` and `GET /readyz` replace `/` and `/readycheck`; the compose health check moves with them.

*Amended 2026-12-24:* a grow is entered by its phases and read from outside as its owner reads it (Chris). The weeks
of a diary and of its pictures take `dayFrom` and `dayTo`, days of the grow; `GrowChapter` is a phase with its days, a
picture and its films (`ChapterFilm`), on `GET /grows/{id}/chapters` and on `PublicGrowPage`, both with the `films` of the
whole grow beside them (2026-12-25); the page also carries
`plantList` and the grow's `scheme`. The public page and a link answer the pictures and the report too, each under
its own address and cut to the reader's window.

*Amended 2026-11-12:* `GET /grows/{id}/diary` is the read every diary is made of - the grow page's diary and
pictures, the public page and the share link (`GrowDiaryPage`: weeks of `GrowDiaryDay`, with everyone their lines
name, and on the last page the lines dated to before the grow began). **It replaces the week cards**:
`GET /grows/{id}/weeks`, `GrowWeekCard` and its parts are removed (the redesign session of 2026-11-12, for Chris
to confirm with the redesign's pull request), `PublicGrowPage.weeks` and the two public weeks routes answer `GrowDiaryWeek`, and a public page carries `readingNames`, so a reading in a
line is said by the grow's own name for it. It is a read model, nothing of it stored: a day is a date on the
owner's calendar with the camera's picture of it, the means of its climate, the share of it inside the targets
where the target record says what was aimed at, what happened that is nobody's line (`GrowDayEvent`: the lamp,
stretches outside the band, maintenance somebody switched, regulation switched off - `controlOff`, added by the
redesign session's final fix round of 2026-11-13) and its lines. The same round added, without a stored field:
`counts` on `AlarmRulePage` (what every rule of a device comes to, whichever page is read; its `germination`, what
was chosen where the device's place germinates, came with the fix round after the eighth whole-app walk, as did
`DeviceState.limitBeforeDark`, the brightness a darkened lamp module gets back - served from the field the device row
already kept), `plants`
(`PlantLabel`) on `SpaceOverview` and `PublicGrowPage` - a reader from outside gets none where the owner hides
counts - and `language` on a share link's card. It reaches whatever `view` on the grow
reaches, clamped to the grant's window; a reader from outside is answered no events, no plan lines, no share of a
day, and no pictures unless the grant carries the cameras. What it costs and how a day
is judged: [read-models.md](../knowledge/read-models.md). The stills a diary line or a grow's
cover names are spared by thinning and the sweeps ([terp-cam.md](../knowledge/terp-cam.md)), again without a new
field.

*Amended 2026-09-18 to 10-03:* a home card carries its own 24-hour trend, from one time-series query across all
devices, because a sparkline fetched per card made a club's home one request per card (09-18), and a grow started
on "no fixed place" gets a card of its own with `spaceId` and `kind` null (09-22). Routes added after acceptance:
moving a device into or out of a space (09-18), `GET /shared/{token}/weeks` and `GET /public/grows/{slug}/weeks`,
which page a long diary's earlier weeks from the same grant as the page and without people, owner ids, device ids
or authors (09-23), `DELETE /sessions`, which a password change also does, because a leaked password otherwise
left every other browser signed in (09-23), `POST /me/email-alarms` (one tap: critical alarms by mail to the login
address, 10-01), `PATCH /devices/{id}/configuration` (10-02, see the work mode below), `PUT /devices/{id}/co2-fan`
(the AIR fan a smart socket slows while it doses CO2, 10-02), `GET /spaces/{id}/series` (removed again 2026-11-13) and `/co2-report` (10-02),
`GET /home/grows` (running grows first, newest first, then finished ones by the day they ended, one cursor across
both, 10-03), and `POST /admin/devices/provisioned` (10-03). The commands union lost the firmware's bench
`test`/`stoptest` (09-24): only a fridge acts on it, and there it bypasses every safeguard the control loop keeps,
the compressor's included - an assembly check, not something to offer beside a grower's climate; a camera capture
is `POST /cameras/{id}/test-captures`. `GET /admin/logs` was never built, though the contract carries its shape
(`AdminLogPage`). Outside `/v1`, `POST /telegram/{secret}` is the bot's webhook. The full list as it stands is the
OpenAPI document the server serves at `/api-docs`.

*Amended 2026-11-13 (Chris, answering the redesign's open questions):* **what nothing asks is removed** -
`GET /spaces/{id}/series` (Verlauf reads the timeline), the climate half of `GET /grows/{id}/series` (it answers a
grow's measurements: `GrowSeries` is the range, the grow's days and `measurements`), `PUT /spaces/{id}/devices/
{deviceId}` (a device moves by `PATCH /devices/{id}`), `PUT/DELETE /spaces/{id}/archive`, `dueTasks` on Start's
cards and a place's overview (what is due is `GET /tasks`), and the chart view layout `day_of_grow`, which no
client wrote (a view stored with it reads as `stacked`); `AdminLogPage` waits for the decision about its route.
The same day: more kinds of a place (six since 2026-11-14, the `spaces` row above); a phase a person set is theirs (`Phase` above,
migration step 031); a camera paired from then on is named "Terp Cam" by the server; a share link names a line's
plants whatever `hideCounts` says - it hides how many, not which -, so `plants` on `SpaceOverview` and
`PublicGrowPage` and a line's `plantIds` reach a reader from outside too, while `plantCount` stays hidden.

*Amended 2026-11-13 (the redesign session's final fix round, not Chris):* **refusals instead of clamps** - a
target, the light limit or a plan step's figure written by a person is held to `TARGET_RANGES`
(`shared-types/src/v1/configuration-fields.ts`, the ranges Steuerung offers) and refused outside it: 400
`validation_failed`, `too_big` / `too_small` per field (`configuration.day.temperature`,
`steps.N.settings.day.temperature`), never clamped; a figure the device already holds and what the server writes
itself are not held to it again. An alarm rule whose lower limit is not below its upper one rings at every value:
422 `limits_contradict` (`watch.lower`, `not_below_upper`). (*Added 2026-12-22:* a limit or a time outside `alarm-figures.ts` is refused as a target is, a blank name too.) A stream camera's address is `rtsp://` or `rtsps://`
with a host: 422 `not_a_stream_address`. Two devices standing in one place cannot share a name: 409 `name_taken`
on a rename or a move, compared as place names are; a claim numbers a second "Abluft" on, and duplicates stored
before stay until somebody renames them. **A window link's curves**: a `view` link onto a grow whose window ends
reaches the places the grow stood in during that window, each only over the grow's stay there (`stayInside`,
`server/src/common/v1/access.service.ts`) - their Verlauf alone, clamped to that stay (their overview until 2026-12-22, see "Access") - and its
resolution names them (`SharedGrow.curves`: `SharedCurves` of place, name and stay, oldest first); a link onto a
running grow reaches no place.

*Amended 2026-11-14 (Chris):* **a stream camera's address is tested by a route of its own that makes no
camera** - before, the form made a silent camera for the test and removed it, a tombstone row per press.
`POST /cameras/test-captures` takes `StreamTestCreate`, the place the camera would hang in and its stream as
`RtspCameraCreate` says it, and judges it as that create does: an address that is a stream's (422
`not_a_stream_address`), a device it is pulled through managed by the caller and carrying a tunnel, no UDP through
it, the place managed by the caller (403 `insufficient_access`, 404 `space_not_found`) and not ended. It answers 202
with a `StreamTestCapture`, asked after through `GET /cameras/test-captures/{captureId}` by the account that started
it alone (404 `test_capture_not_found` for anybody else), for five minutes after it ends. It is the read a camera's
test is - the camera drafted as the create would store it (`CamerasService.draft`), through an online device,
within `CAPTURE_BUDGET_SECONDS` - and nothing is written: no camera, no media row, no diary line; the picture comes
back in the answer (`picture.jpeg`, base64, at most 720 pixels wide). A guest who manages the place is told the kind
of failure and not what the camera said, as on a camera's test. Each start is an ffmpeg run at an address of the
caller's choosing, so a client starts at most ten a minute (`@RateLimited`).

*Amended 2026-11-14 (the redesign session's fix round after the second whole-app walk, not Chris):* **a diary day
says its stage** - `GrowDiaryDay.phase` (`stage`, `preset`, `stageWeek` at the day's middle, from
`headlinePhaseAt`; null before the first phase, and optional, since an older server sends none), so a row of folded
days is named by the stage most of them lay in. **A harvest names its plants**: `GrowHarvest.plantIds` (required)
are the plants it is of while some of the grow's still grow, empty once the last is cut, when it is the grow's
(`harvestOf`, `grow-serialiser.ts`; the report, the public page, a link and `GET /home/grows`). **The climate preset a
device was put on is stored**: `devices.appliedClimate` (`AppliedClimate`: `stage`, `preset`), written by a
configuration `PUT` that names one (`DeviceConfigurationEnvelope.preset`), a plan step and a preset or a phase's
climate applied to a place, cleared by a write that moves a figure a preset sets without naming one - by hand, or a
plan step without a preset (Chris, 2026-11-14) -, and served as `DeviceControl.preset` (nullable,
optional for an older server); no migration - a device none was applied to since has none
([server-engines.md](../knowledge/server-engines.md#device-settings-and-plans)). **A watering's or a feed's
litres** are more than 0 and at most `MAX_LITRES`, 100 (`shared-types/src/v1/feeding.ts`), on `POST /entries` as in
the form: 400 `validation_failed`. **A film of the dark is refused at the request**: `POST
/cameras/{id}/timelapses` for a span whose every frame was taken with the light off, without the lights-off
frames, answers 422 `all_dark` and queues nothing, and one for a span with fewer than 13 frames answers 422
`too_few_pictures` the same way ([terp-cam.md](../knowledge/terp-cam.md)).

*Amended 2026-11-14 (the redesign session's fix round after the fourth whole-app walk, not Chris):* **a grow's yield
is what was typed into its harvest lines** - `GrowHarvest.wetWeightG` and `dryWeightG` add up the `harvest` entries'
`values` inside the reader's window (`harvestOf`, `grow-serialiser.ts`, for the report, `GET /home/grows` and the
public page), never the plants' `harvest` shares, which a plant deleted from a harvest of several takes off while
its line keeps what the scale said; a plant weighed on the plant alone, which no line names, counts by its own, and
a weight corrected by `PATCH /plants/{id}` moves the line that names the plant by as much (`reweigh`). **A grow's last line may stand at its end instant** - the harvest of the last
plant is dated `endedAt`, and writes up to it are allowed - so the diary's last day and the report's last chapter
read their lines through it (`linesOf`, `grow-calendar.ts`). **A climate chosen for a place before its device sent
its settings is kept for it**: a preset applied to a place - with a phase, at the claim - where a controller or a
fridge module has no `configuration` yet stores `devices.awaitedClimate` (`spaceId`, `stage`, `preset`,
germination's `choices`; server-side only), and the device is put on it as its first settings arrive
(`DEVICE_SETTINGS_SINK`, `ClimatePresetsService.settingsArrived`) if it still stands in that place; no migration - a
device none awaits has none. **Verlauf's answer carries the stretches** of maintenance and of regulation off
(`SpaceTimeline.stretches`, `GrowDayEvent`s, none to a reader from outside), whose lines it no longer lists, as a
day of the diary and Start's tail do. **A grow's reminders rest while it is ended** (Chris, 2026-11-14):
harvesting its last plant or an `endedAt` set gives each `reminders.restingSince` (server-side only), which takes it
off every list, every task and every announcement; reopening the grow clears it and sets `resumedAt`, from which a
rhythm is counted on; deleting the grow deletes them; `PATCH /reminders/{id}` refuses one of an ended grow (409
`grow_ended`) or place; step `032-resting-reminders-of-ended-grows` rests those of grows already ended - no
migration for the fields otherwise, an absent one reads as null.

*Amended after the fifth walk, 2026-11-14 (Chris's two answers; the rest the redesign session's fix round, not
Chris):* **a place holds one climate** (Chris) - one controller or fridge module (`OWN_CLIMATE_TYPES`), with any
number of sockets, fans and lights beside it; a claim naming such a place by `spaceId` and `PATCH /devices/{id}` moving
such a device into it are refused, 409 `place_holds_a_climate` (field `spaceId`, code `climate_held`), and the code is
not spent; `joinSpaceId` was already ignored for such a device. This narrows "several climates in one place" above,
and **places that hold two from before are split** (Chris, after the fix round): step `033-one-climate-a-place-with-its-past`
keeps the lead - of the place's controllers and fridge modules the first that holds targets, else the first, by
`createdAt` and id - and stands every other one in a new place: named after the device, else the old place,
numbered as the server numbers a name; of the old place's kind, room, owner, `presetPrompt` and retention; with each of the old place's memberships copied, role and all (a room's cover it
already), so nobody loses sight of a device they saw - invitations and share links name one place and stay with the
old one. *Amended after the seventh walk:* the second one was a climate of its own all along, so the new place holds
its whole stay - its placement keeps its start and changes its place -, and the alerts it and its Terp Cam raised
over that stay and the lines it, its alarms and its plan wrote there go along, out of the old place's grow; grows, a
person's lines, reminders and a stream camera stay. The step's first version began the new place at its own instant,
and the step under its new name repairs that where it ran (data-operations.md). Ended places and rooms are left. **An ended grow is reopened** (Chris) by `PATCH /grows/{id}` with `endedAt: null`, as
before; where its open placement stands in a place that has ended since - "Ort entfernen" with "Grow beenden" leaves
it open as the record of where it stood -, that placement closes at the old end and a placement at no fixed place
opens there. **A harvest line's weights are corrected on the line**: `EntryUpdate.values` takes `HarvestEntryValues`
on a harvest's line (no harvest is written through `POST /entries`), and its typed amounts are shared out again over
the plants it names (`shareOut`, `grow/harvest-shares.ts`). **A line keeps a plant deleted since**: `PATCH /entries`
checks only the plants a line newly names, and the ones it already named are kept as recorded. **A grow counts its
days from its start whether it entered a phase or not** (`summary.dayNumber`, which was null before the first
phase). **A silence's raise line carries its seconds** - `…, last heard 11 min ago, silent=700.25` - from which the
diary dates its start, as Meldungen does from the alert's `value`; lines from before are read by their span.
**`DeviceState.released`** (`{ at, by: 'given_up' | 'account_deleted' }`, null or absent otherwise) says when a
device's last owner let it go and how, set by giving it up or by account deletion and cleared by the next claim, so
support tells it from a device nobody added; no migration. **`DeviceState.awaitedClimate`** (`{ stage, preset }`,
null or absent otherwise; after the sixth walk) serves the climate a device waits for (`devices.awaitedClimate`
above) while it still stands in the place it was chosen for, so Steuerung and Start say "Veg wird gesetzt, sobald
das Gerät seine Einstellungen schickt" rather than that a climate can be set. **`InvitePreview.hasCamera`** says whether a camera hangs
in the place an invitation is for (false for a dead code), still with no ids. **The report has a chapter for a
split**: a phase only some plants entered runs from its start to the next phase any of its plants entered, or the
grow's end, beside the grow's chapters, which still add up to its days.

*Amended after the sixth walk, 2026-11-15 (the redesign session's fix round, not Chris):* **a climate goes into a
device's document section by section, and only into the sections the document carries** (`presetConfiguration`,
`space/climate-presets.ts`): an AIR fan states day and night targets, which drive its speed, and is given those and
no `lights` or `daynight` - a grow started with a stage in a place holding only a fan wrote a lamp's limit and a light
window into it, and Steuerung drew a light output the fan does not have. Step `034-fans-without-a-lamp` takes what was
written so out of every fan's document.

*Amended after the seventh walk, 2026-11-15 (the redesign session's fix round, not Chris):* **a device's past is read
where it stood.** Verlauf's answer says which devices standing in the place came from another one
(`SpaceTimeline.arrivals`: when, and the place before by name to a reader who may read it), and its `lastReadingAt`
is a reading taken in this place - a device's earlier readings are the other place's, and pointing to one led into a
window that showed nothing. An alert says the place its device stood in when it began (`Alert.startedIn`), which an
open one that moved with its device has left. A grow card counts the plants still standing (`GrowCard.standingCount`),
and a grow's stage is that of the plants still standing; a lamp module is kept dark while its place germinates or dries (ADR
0007).

*Amended after the eighth walk, 2026-11-15 (the redesign session's fix round, not Chris):* **a lane says that the
reading is its device's** (`TimelineOutputLane.reading`, told to a link too, which is not told the device): a place
lit by two lamps read the reading's level onto both on a link, whose lanes carry no device to tell them apart by. The
owner's answer names every device that stood in the place inside the window (`SpaceTimeline.devices`: name and type),
so a lamp or a line of a device that has left the place or the account since keeps its name; a name given by
somebody who holds the device now is not the place owner's to read, and only its type is told.

*Amended after the ninth walk, 2026-11-15 (the redesign session's fix round, not Chris):* **a device is called alike
everywhere.** A device nobody holds is called what the place's owner let it go under (`state.released.ownerId` and
`name`, stored and never served; kept for no account that is being deleted), and the place's overview
(`SpaceOverview.devices`) and a page of the grow's diary (`GrowDiaryPage.devices`) answer the same names as Verlauf,
so Meldungen, Start's "Zuletzt" and the diary name a lamp module as Verlauf does, with its tag beside another of its
kind. A claim's own place is a tent unless the device is a fridge's, as the name it is given says ("Zelt").

*Amended after the tenth walk, 2026-11-15 (the redesign session's fix round, not Chris):* **a line names its device
and its grow among those of its stretch.** A day of a grow's diary carries the devices that stood where the grow
stood that day (`GrowDiaryDay.deviceIds`, optional, absent for a reader from outside; `GrowDiaryPage.devices` names
them too), so the diary names a device as Verlauf does among the devices of its window, whoever holds it now. A
place's share link is answered the grows that stood in its window (`SpaceTimeline.grows`; a grow's link still none),
so its lines name their grow as the owner's do. A window that lies wholly inside a silence answers that silence
with ends outside the window (`SpaceTimeline.silences`). **The device remembers the name a spell found**:
`devices.climateBeforeSpell` (`AppliedClimate`, server-side only, absent while no spell runs) is the preset the
device was named by when germination or drying began, given back with the figures when the spell ends by its own
button - "One phase writer" below says why.

*Amended 2026-10-14 (Chris):* `DELETE /alerts/{id}` takes an alert that is over off the record, for whoever may
manage what it is about; an open one is refused (409 `alert_open`), since stopping it is the rule's business. Before,
the inbox could not be cleared at all, and an alert of a device given up stayed in it for good. Its timeline line
stays. Giving a device up now deletes its alerts, as it already deleted its rules.

## Behaviour the model implies

- **Day counter, phase, "auto".** Computed once in the grow serialiser from `phases[]`: `day = floor((now -
  phases[0].startedAt) / 1 d) + 1`; a plant's phase is the latest phase whose scope includes it; the headline is
  the largest plant group, and the groups are listed when they differ; `auto` is `source` in `{preset, plan}`
  (since 2026-11-13 only a plan: a preset a person applies makes the phase theirs).
  *Amended 2026-09-22 and 09-23:* the arithmetic is shared rather than the serialiser's - `growOriginOf`,
  `growDayAt` and `growWeekOfDay` in `shared-types/src/v1/feeding.ts`, `stageSpansOf` and `stageWeekOf` in
  `grow-days.ts`. Day 1 begins at the earlier of the grow's start and its first phase and is
  counted in elapsed 24-hour periods, so it is zone-free (*amended 2026-11-12:* no longer - a grow's day is a date
  on its owner's calendar, day 1 the date it began on, counted by `growDayAt(origin, at, zone)` in dates and never
  stored; `summary.zone` tells a member's client the zone, and `originAt` of a grow series is the start of that
  first date. The redesign session of 2026-11-12, for Chris to confirm with the redesign's pull request: one count
  everywhere, because 24 hours from the hour of the start filed a morning's line under yesterday); a stage's last day is the day before the next phase's
  first, so the spans tile the grow and add up to its day count; the server publishes `stageWeek` rather than each
  client counting it - a stage's week from the stage's own start, days 1 to 7 its week 1 (`stageWeekOf`; Chris,
  2026-11-13, replacing the count of the grow's weeks the stage had touched). `GET /grows/{id}/series` answers
  `originAt`, so a day-of-grow axis and one grow against another are the client's arithmetic over two ordinary
  reads, not a mode of the route.
- **Several climates in one place** (*amended 2026-10-11*, Chris: "mehrere Klimas pro Ort", chosen over making a
  room the group of one-climate places). A place may hold several devices that state targets - a tent controller
  and a fridge module stood together - and each is a climate of its own: `climatesOf` (`space/space-live.ts`) takes
  every device that holds targets, an AIR fan only where nothing else does, in the order the place lists its
  devices. `GET /spaces/{id}/overview` answers `climates[]` (each device's values, setpoints, both halves' targets
  and 24-hour verdict; the device id is null on a shared read) and `GET /home` a `climates[]` per card (values and
  setpoints); the flat `values`, `setpoints`, `targets` and `verdict` stay, as the place merged and its first
  climate. `GET /spaces/{id}/timeline?deviceId=` narrows panels, bands, nights and lanes to one device (404 `device_not_here` for one that does not stand there), which is how Verlauf
  offers "Alle Geräte" or one device. Still pooled or of the first climate: what Start says of a place,
  a week's climate and report, the phase snapshot's one `deviceId`, and the shared tent page. *Amended 2026-11-12:* the
  redesign asks for one climate per place when a device is added, and leaves the places that hold several exactly
  as they are ("Places, rooms and where a device stood", point 6). *Amended 2026-11-14 (Chris):* a place takes one
  controller or fridge module, and the server refuses a second (409 `place_holds_a_climate`); a place that holds two
  from before is split by a migration step, so "several climates" is left only to a room that holds devices
  ("Amended after the fifth walk" under "The API").
- **One phase writer.** `GrowService.setPhase` is called by the grow routes, the plan engine and
  `preset-applications`. It appends the phase, writes the `phase` entry and re-reads stage-bound alarm
  thresholds from one table in `shared-types`. Applying a preset to a space with an open grow sets its phase;
  without one the answer says so, and the client offers "start a grow here", "move a grow here" or "only
  climate". Nothing is created by a controller merely being on. *Amended 2026-10-01:* a new phase with `climate:
  true` also writes the stage's climate to the controllers where the plants stand, exactly as a preset does; a
  correction takes no climate, because repairing a record moves no tent. ~~The stage's alarm bands follow the phase
  or the climate written: entering, correcting or withdrawing the standing phase re-reads them.~~ *Amended
  2026-11-15 (the redesign session, after the ninth whole-app walk):* a place's alarm bands follow the climate
  written there and nothing else - a phase entered with its climate, a preset applied (with a grow or without), a
  plan step - on every device where the plants stand; a stage only recorded, a correction and a withdrawal re-read
  none (a germination or a drying recorded where the place already runs that mode takes its bands, the climate in
  force), and a device put into a place takes the bands its neighbours carry (`presetId`). A second grow recorded in
  Veg beside a flowering one had moved the tent to Veg's bands and closed the open "too humid" while the air stayed
  at 62 %. An alarm's diary line names no grow: it is the place's, and every grow standing there reads it for its
  stay (`linesOfGrow`); a line from before names the grow begun last and is read the same way.
  *Amended after the eleventh walk (2026-11-16, the redesign session; the Sämling end Chris's):* a plan step writes a
  climate only where it writes figures or a dark stage, and its re-send likewise; a configuration `PUT` that moves the
  bands answers the climate they followed before (`DeviceConfigurationEnvelope.bandsBefore`), which its undo sends
  back as `bands` (null: none); a germination ended by its own button where no climate had a name before ends on
  "Sämling · mit Licht" and a drying spell there drops the stage bands, which `DeviceControl.endsOn` says while the
  spell runs; a plan keeps the grow it was started for (`plans.growId`). No migration: a plan without `growId` takes
  the grow standing there at its next step.
  *Amended after the focused critic of that fix round (2026-11-16, the redesign session):* a plan step that writes
  nothing but a stage, or nothing, and ends a germination ends it as its own button does - the climate it came from,
  else "Sämling · mit Licht", bands included; a spell nudged by hand ends the same way. A plan at rest is started for
  the grow its `resume` or `goto` names (`PlanTransition.growId`, the place's lead the screen named) while that stands
  there, else for the grow standing there longest, as every screen leads with it. A configuration `PUT` may send
  `preset: null`: the targets are named by none again, as an undo of a preset over unnamed targets needs.
  *Amended after the tenth walk (2026-11-15, the redesign session, not Chris):* the bands are moved by the write of
  the climate, not by the phase: every write of a device's settings goes through `DeviceConfigurationService.store`,
  and one that puts a device on a climate - a preset under Steuerung, a phase's climate, the stage a grow already
  stands in included, a preset applied to a place, a plan step with a grow there or without, a climate waiting for a
  device's first settings - moves the bands of its place there; the phase writer moves none but a germination or
  drying recorded where the place runs that mode. Ending a spell by its own button ends on the climate it came from,
  its name kept from when it began (`climateBeforeSpell`), and the bands follow that one (overriding the ninth walk's
  answer that "Keimung beenden" leaves germination's bands; Chris has not been asked). A device put where no climate
  was written - no neighbour's bands, no grow's phase - drops its stage bands. "Blüte · jetzt" over a grow recorded
  in Blüte, a Steuerung preset and "Keimung beenden" had each written a climate and left another stage's bands.
  Starting a plan puts a grow standing there into the stage of the step it starts at.
- **The plan engine** keeps its 20 s tick, its hourly re-apply and its mails, and reads `plans` instead of a
  field on the device. Pause, resume, skip, confirm and extend are transitions of `plans.state`. Because the
  engine re-applies its step hourly, a preset applied beside a running plan would be undone: when the plan's
  next step carries the requested stage the action becomes a skip, otherwise the plan pauses and the preset is
  applied.
- **The plan routes** (agreed with the sign-off 2026-09-19, amended 09-25 and 10-02). The first `PUT` creates the
  plan at rest, and `resume` starts it. `DELETE` stops it and keeps its steps, like the old app's "Stop recipe":
  stopping must be safe to repeat - a screen may stop a plan it read a minute ago - and must not throw steps
  away when it arrives twice. Taking the plan away is asked for by name, `DELETE ...?steps=remove`; neither sends
  the device anything. Step ids carry the running position across an edit: a step inserted above keeps the tent
  on its step and its clock, and deleting the running step starts its replacement from zero. Every edit clears
  `lastAppliedAt`, so the engine sends the step within a tick. `goto` runs the plan from the start of the named
  step whatever its state (`plan_step_gone` when the step has vanished). Step durations need not be whole, since a
  plan in the field runs a step of half a day.
- **A step's photoperiod is hours** (amended 2026-10-02). `lightHours` (0 to 24, `null` leaves it) is sent as the
  device's own morning and the evening that many hours later, so a template carries hours rather than the UTC
  seconds of somebody else's tent. Only a step that names `settings.daynight.day` moves the morning; a preset
  changes how long the light stays on, never when it comes on. Migration 021 turned the whole windows the old
  recipes copied into every step into hours, keeping the hour only where a recipe really moves it - otherwise the
  hourly re-send put the old "light on at" back every hour.
- **A plan step names no stage unless somebody says so.** `stage` and `preset` are left out of a step a client
  writes and come back as `null`, because a recipe of nothing but climates is the ordinary recipe: every plan
  the migration carried over has a stage on none of its steps, and the guided onboarding's reference plans are
  the only ones that ever wrote one. A step with no stage moves the plan on and writes its diary line like any
  other and leaves the grow's phase exactly where it is. That is what makes the plan of a tent running since
  before the rewrite survive being opened and saved: a contract that asked every step to name one of the six
  stages would have the screen invent them, and the tent would start driving phases it never had.
- **The server decides the work mode** (amended 2026-10-02; the sign-off of 2026-09-19 had left the mapping open).
  The work mode is the one key of a fridge's or a controller's document that says what the hardware does as a
  whole, and the firmware reads any word it does not know as off, so no client writes it. A client asks: with
  `drying` and `germination` on a targets save (`true` starts, `false` ends, left out goes on), or by a setting
  named in `PATCH /devices/{id}/configuration`, which takes the fields `CONFIGURATION_FIELDS` in `shared-types`
  lists for the device's type, refuses anything else or out of range, keeps every other key and writes the diary
  line. The server decides on every write - saved targets, a preset, a phase, a plan step and its hourly re-send,
  a setting by name: a device that was off is switched on by saved targets, a preset, a phase's climate or a plan
  step; a drying stage dries, germination germinates in the dark (ADR 0007), and every other stage, a step that
  names none included, returns to the standard mode the device last ran. What it returns to is kept on the device
  row (`baseWorkmode`; `standardWorkmode` for a fridge's energy saving), because the document says one mode at a
  time and the firmware drops a key it does not know; a drying spell keeps the targets it overwrote
  (`beforeDrying`) and puts them back when it ends. The modes a person picks are one list, `WORK_MODES` in
  `shared-types` - standard, greenhouse, germination, drying; a fridge offers all four, a tent controller all but
  greenhouse (2026-10-06). Migration 019 took `small` and `full` out of plan steps and templates, which a running
  plan would otherwise re-send every hour.
- **Day, night and the clock.** Which half of the targets holds is decided as the firmware decides it, by the
  device's clock window and work mode and never by the lamp ([ADR 0006](0006-day-and-night-by-the-device-clock.md));
  the times of day a device keeps stay on its owner's wall clock across summer time
  ([ADR 0005](0005-device-times-on-the-wall-clock.md)).
- **The alarm engine** keeps its state machine and reads `alarmRules`. A trigger opens an `alert` and writes an
  entry; a resolution closes it. A health loop evaluates the `offline` metric from `lastSeenAt` and raises an
  alert for a camera that stopped delivering stills. **The stale warning is opted out of, not into**: a camera
  arrives with it on and its own settings turn it off, so an install that says nothing - a fresh one, and one
  that has just been migrated - comes up warning about every camera rather than about none.
- **Cameras.** The poller, the timelapse builder, thinning and retention iterate `cameras`. When a device reports
  a paired Terp Cam over MQTT, the protocol module upserts its camera row. A controller still pairs exactly one
  Terp Cam (*amended 2026-10-02:* so do a fridge, an AIR fan and a smart socket, one each); "several cameras per
  tent" is that camera plus RTSP cameras pulled through the controller's existing tunnel plus standalone Terp
  Cams, none of which needs firmware. Creating an RTSP camera is never refused; *amended 2026-10-08:* one created with a
  device and without `tunnel` is pulled through that device (not over UDP). **The app does not offer a standalone
  Terp Cam** (*amended 2026-10-08*, Chris; it first shipped as "coming soon"): the model and the camera kind are
  built, and the screen that adds a camera has no tab for one. The server-side path that was built for it - the cloud finding the camera through the manufacturer's
  rendezvous servers - is gone: those servers stopped answering, and the cloud now reaches every Terp Cam over a
  relay the device it is paired at opens to the API (`cam_relay`, see `docs/device-protocol.md` §9). A standalone
  camera has no such device, so it has no path at all until one is found, and the server refuses to create one.
  The timelapse composer stores a `media` row with `render.status: queued`, which the hourly builder drains first.
- **Entitlement** (`PREMIUM_ENFORCED`; unset gates nothing, which is what a self-hosted install gets) is enforced
  in the image pipeline only: free cameras are **served** at a reduced width while full stills stay stored, so
  extending restores history; HD and whole-grow renders need entitlement and free renders carry a watermark.
  **Deleting a free camera's older stills is a switch of its own and is off by default**, so an install that says
  nothing keeps every picture exactly as long as it does today and only the served resolution and the renders
  depend on entitlement; turning it on applies the free windows. The reduced width and the free retention windows
  are **configuration, not constants**: this repository carries the mechanism and the hosted install its numbers.
  Nothing renews on its own; the admin route is the only writer. A camera answers `entitlement { validUntil,
  grant, tier, renewalVisible }`, and `/me` carries `premium { enforced, extendUrl, priceLabel }` from
  configuration, so the renewal notice and its button need no billing in this server.
- **How entitlement is granted.** Per camera, as the record decides, and for twelve months: a Terp Cam starts
  its year when it is **first claimed or paired** (`grant: included`), and every camera that exists at the
  migration, RTSP cameras included, starts its year on **migration day** (`grant: migration`). After the
  migration an RTSP camera has no included year of its own and is entitled only by purchase (`grant:
  purchase`), which is what the Premium screen says about a camera that is not a Terp Cam. A camera that is
  unpaired and paired again keeps the entitlement it has; the year is not restarted by re-pairing.
- **Age of a value.** `/live` answers every metric as `{ value, measuredAt, state }` from one Flux `last()` per
  device, with `state` from one shared constant `VALUE_AGE = { liveSeconds: 120, staleSeconds: 600 }` and the
  server's clock, so no client does the arithmetic. Values are dimmed, never hidden.
- **Notifications.** One send decision per person: mute, quiet hours in the person's time zone (critical still
  comes through), otherwise the channels the routing names. An alarm is two rows of that routing rather than
  one - `alerts` for a critical rule, wanted where it wakes somebody, and `warnings` for a warning one, read in
  the morning - and an info rule stays in the inbox and is announced on no row at all. The other three rows are
  raised by a loop rather than by an event: `tasks` when a rhythm comes round, `plan` when a recipe step stands
  waiting for somebody, and `weekly_timelapse` when a camera's week of pictures has closed - whose link is the
  app's own address, from `APP_URL_EXTERNAL`, and is left out where an install has not said where its app is
  served. E-mail and webhook as today, Web Push with a VAPID key pair in configuration, Telegram as one bot per
  install with a webhook guarded by a secret, where a reply to a message the bot sent becomes a note. Every
  channel is off until configured and the screen says so.
- **Exports.** A zip of somebody's grows, their CSVs and their photos does not finish inside a request, so both
  `GET /me/export` and `GET /grows/{id}/export` answer a job that is polled until its file is ready, and the file
  is a `media` row of its own kind: it lives in the bucket the pictures already use, it is served by the route
  that serves any other media, and the sweep that removes what nothing points at removes it too. No collection and
  no lifecycle of its own. *Amended 2026-09-22:* both answer `{ media, queued }`, 202 while the file is being
  built and 200 once it is ready; the row is the caller's alone, a finished export stands in for the next request
  for an hour, and the daily sweep removes it about a week later. Its bytes are handed to a session only, never to
  the long-lived picture token, so the app fetches them and makes the download itself. *Amended 2026-12-10* (the
  session that put the camera pictures in; to be confirmed by Chris): a grow's zip runs to gigabytes, more than a
  page can fetch, so a session asks `POST /media/{id}/downloads` for a token that opens the bytes of that one file for
  five minutes, and the browser downloads it by itself. *Amended again that day* (Chris, for what it does; the routes
  are the session's): a `POST` on either route starts a build, a `GET` answers `{ media }` - the export last
  asked for, however far it is - and a `DELETE` cancels the build. The last file is there until a new one is asked
  for, which deletes it at once, or for 24 hours; none stands in for a new request any more.
- **Privacy.** The export above is "export everything". `DELETE /me` really
  deletes, in an order that can be resumed at boot; devices are unclaimed and stay claimable. Climate retention
  summarises the days about to leave the window into a `status_daily` measurement and then deletes the raw
  points; series older than the window are read from the summaries.
- **Demo.** A demo session reads everything the one demo account owns, redacted (*amended 2026-12-10, Chris*; before,
  `isDemo` marked single devices, spaces, cameras and grows); the simulator's `demo-seed` subcommand creates the demo grow with its public page.

## Firmware delta

Four files, all for item 11: `firmware/src/wifi.cpp`, `firmware/src/wifi.h`,
`firmware/src_hwtype/controller/controller.cpp`, `firmware/src_hwtype/fridge/fridge.cpp`, mirrored in
`scripts/simulate-device.mjs`. Nothing else in the firmware changes.

*Amended 2026-09-19 to 10-07:* a few more things changed, each additive or local to one device type and mirrored
in the simulator, and the server works with a build from either side of each:

- the fridge logs `message-ext-sensor-fail` and `message-ext-sensor-deviate` at most once every 15 minutes each,
  across a crash or a watchdog reboot too (Chris, 2026-09-19): the two lines were nearly all of the old device log;
- the laws below were sharpened (2026-10-02): an exhaust socket also runs on over-temperature in the standard
  mode, a controller's humidifier keeps the fridge's five-point minimum band, and a smart socket keeps to the
  protections it is set to;
- in germination a tent controller keeps its dehumidifier output off and a fridge's dehumidifier socket rests
  (2026-10-03, ADR 0007);
- *amended 2026-12-01 (Ives):* the exhaust socket follows the dehumidifier output in every mode, the
  over-temperature rule and the germination rest above are gone - germination cools like `temp` - and the
  humidifier is switched by a `controlHumidifier` of its own, like a plug's, in `temp` and `breed` only, with no
  minimum band;
- the dryer hardware type is gone, its firmware and build environment included (Chris, 2026-10-02); migration 020
  deletes the dryers an install still holds with their readings and records, and their class with its builds, so
  a dryer that registers is refused;
- a device sends the settings it runs with on every `fetch` (2026-10-07, see "The device protocol").

- **Roles** gain `humidifier · exhaust · circulation · fan · pump · custom_timer · manual`; the empty role is
  "unassigned" and never driven.
- **New command** `{ action: "socket_override", slot | output: "light", state: on | off | auto, seconds }`. The
  override is a per-row value in RAM with an expiry, consulted before the timer and the role's target. It dies
  with a reboot, which is the failsafe. The firmware re-asserts every socket at least every 60 s, so nothing but
  the firmware can hold a socket on or off.
- **`socket_set` gains `timer { onS, everyS }`** for `pump` and `custom_timer`, stored in the socket's NVS row.
- **Three boot keys** through the unchanged `hardware-info:` sub-protocol: `socket_roles=<csv>`, `caps=<csv>`
  (`socket_override`, `socket_timer`, `light_override`) and `socket_pulse=<role>:<seconds>,...`. The server
  sends a command or a role only to a device that announced it. It cannot compare versions: the reported
  firmware version is the build's uuid, and old firmware drops an unknown command without a word. A device that
  reports none of the keys is sent nothing new, and its switches are drawn disabled with "needs the next
  controller firmware".
- **The socket report** grows from `role|id|ip` to `role|id|ip|state|override-or-timer` and is re-sent when a
  row's state changes, at most once per 30 s. A parser that reads three columns keeps working.
- **Control laws** (proposed here, accepted with the sign-off of 2026-09-19; finer controls, such as a least time
  between humidifier and dehumidifier, are a later topic): humidifier mirrors the dehumidifier hysteresis below
  the target, exhaust follows the cooling condition the temperature mode already computes, circulation and fan run
  whenever the controller is not off, pump and custom timer follow their own timer, manual is off unless
  overridden.

## Migration

### Tooling

Versioned migrations in `server/src/migrations/`, applied in order at boot **before** the server listens or
subscribes to MQTT, recorded in `migrations`, guarded by a lock so two instances cannot both run them. Each one
is resumable: it copies with upserts by `id`, so a run that was killed continues where it stopped. `npm run
migrate -- --dry-run` runs the transforms against a database and reports counts and rejects without writing.
The rehearsal runs against the database of the simulated stack, which `./simulate-device.sh` can fill with
devices of every type, history, cameras, diary entries, plans, alarms and share links in today's shapes. That
covers every transform but not the size and the oddities of the hosted database, so the real run is still taken
with a fresh `./backup.sh` in hand and its reject report read before the server is let back in.

*Amended 2026-09-19 to 09-23.* The migration was also rehearsed, and run for real, on restored copies of the
hosted database (the backup of 2026-09-19): no rejects, every `legacy_*` collection reconciled with its new one,
about two minutes for the whole run, and repeated restores gave identical counts. That met what the simulated
stack could not show - the alarms on outputs, the stageless plans, the flood of sensor-fault lines, the devices
nobody ever named - and each is a rule above or below now. `npm run migrate:check` runs the preflight alone, the
check to make days before an upgrade. `MIGRATION_LOCALE` (default `en`) names the language the migration writes
names in, because the old database records no language for an account; guessing one would leave every grower
renaming the same rows. **A correction is a new step** (2026-09-23): an install that has upgraded has recorded the
step it ran and never runs it again, so a correction to that step reaches nobody, while a new step runs on the
next boot with nothing to drop or re-run. `017-entry-credentials` is the model - it reads the new collection,
moves nothing aside, rehearses without writing, is idempotent and rejects rather than loops on a row it cannot
change. The steps added since 013 carry later decisions into data that is already migrated; every step is a file in
`server/src/migrations/steps/`, and the commands are in `server/src/migrations/README.md`.

### Procedure

For every collection that changes shape:

1. rename the old collection to `legacy_<name>` (a metadata operation, instant). This step is skipped when
   `legacy_<name>` already exists, so a run that was killed after the rename continues with the copy and never
   touches the legacy data again,
2. transform it into the new collection or collections,
3. compare counts and write the statistics and every rejected document to the migration record.

A row a transform cannot take **stops the run at that step**. The steps before it stay applied, the step itself is
not recorded, so the next run repeats it and stops again; going on anyway is something an operator says out loud
(`--allow-rejects`, or `MIGRATION_ALLOW_REJECTS=true` where a container's environment is set). A report that stops
nothing is not a safeguard: a rule that read a diary entry's flag as a deletion dropped every line every grower
had written, reported each one, and finished green.

Before any of this, the existing background job that moves picture bytes still stored inside old `images`
documents into the GridFS bucket is run to completion as a migration of its own, because it looks for those
documents under the collection's old name.

The old data is therefore untouched. The GridFS bucket with the picture bytes and InfluxDB are not rewritten at
all. A later migration, in the following release, drops the `legacy_*` collections.

### Transform rules

| Today | Becomes | Rule |
| --- | --- | --- |
| `users` | `users` | `username` → `email`, `user_id` → `id`, `password` → `passwordHash`; `createdAt` from the old document's ObjectId, which is the rule for every migrated document without a better date; new fields get their defaults; a duplicate `user_id` aborts the migration with a report, because today nothing prevents one. Every account lands on UTC, no zone having ever been stored, and on the language `MIGRATION_LOCALE` names (amended 2026-09-23) |
| `passwordtokens` | – | not migrated; they live for minutes |
| every collection | every collection | mongoose's `__v` and the `_id` it adds to each subdocument (alarms, plan steps, `cloudSettings`) are dropped; they are its bookkeeping, not data |
| `devices` | `devices` | renames; `configuration` parsed from its string, where an absent or empty string becomes `null` and an unparseable one becomes `null` with the original kept in the reject report; `hardwareInfo` → `state.hardware`; the three update settings (`firmwareSettings.autoUpdate`, `cloudSettings.autoFirmwareUpdate` and `cloudSettings.firmwareChannel`, of which the first two are deprecated) fold into the one `firmware.channel`; the two pending-firmware fields and the two update-channel fields fold into `firmware`; `owner_id: ''` → `ownerId: null` |
| `devices.recipe` | `plans` | one plan per device that has steps; `state.status` is `running` when `activeSince > 0`, else `stopped`; step durations keep their unit; `email`, `notifications` and `additionalInfo` become `notify`; the active step's `lastTimeApplied` and `notified` become `state.lastAppliedAt` and `state.confirmationNotifiedAt`, and the same two flags on inactive steps are dropped because the engine resets them on every step change |
| `devices.alarms[]` | `alarmRules`, `alerts` | one rule each; e-mail and webhook actions become `delivery.custom` unchanged; a triggered alarm also gets its open alert. An alarm on an output keeps watching it: `co2_valve` is the model's `co2` output, `dehumidifier` and `co2_valve` become `output_running` because that is what the old engine tripped them on, the other three become `output_level`, and the heater's thresholds are divided by a hundred - they were percentages of a fraction, and the model compares an output against the number the series carries |
| `devices.cloudSettings` + `hardwareInfo.webcam_*` | `cameras`, `devices.settings`, `devices.firmware` | one camera per device that has a stream, its kind from the stream's scheme; a device with stills but no stream today gets a retired camera (`removedAt` set), so no picture loses its link. *Amended 2026-09-23:* a camera is dated by its device's newest still (`state.lastStillAt`), not left at `null`, and one whose device was never named is called what the app calls a new one, "Terp Cam 1" or "Camera 2", numbered per owner and kind |
| each claimed device | `spaces` | one space per device, kind from the device type, name from the device; unclaimed devices get none. *Amended 2026-09-23:* a device that was never named - most of them - gives its place the name the app gives a new one, "Tent 1", "Fridge 1", "Place 1", numbered per owner and kind, rather than its id, which would have greeted most growers with a hex string. An install that already ran the step needs a follow-up step, and the safe test there is `name === deviceId`: a "looks like an id" test would rename names people chose |
| `devicelogs` | `entries` | `kind` and `source` from `categories`; `message-key:param` parsed into `message`; `data` into `values` (the six fixed measurements become readings); `images` → `mediaIds`; `deleted` dropped, and **no row is dropped with it**: deleting a line really removed it, and the old app sets the flag on every diary entry it writes, so it means "not interesting on the device card" and nothing else. Every row still in the collection is a line somebody kept, and reading the flag as a deletion would empty a grower's whole diary; human diary entries get the device's owner as author, since a device has had exactly one writer. *Amended 2026-09-19 to 09-23:* the old log is a mixture of device alerts, system messages, alarms and diary lines (Chris, 2026-09-19), so a row is classified by its category - alarm lines become alarms, recipe lines plan entries, lifecycle lines phases, rows with readings measurements, the diary's own lines notes and measurements, and everything else a `system` entry that no week card or report shows. Of the two lines a fridge repeats until somebody fixes the fault, `message-ext-sensor-fail` and `message-ext-sensor-deviate`, only the newest 100 per device are carried and the rest are counted as left behind (Chris, 2026-09-19): they were nearly all of the collection and say nothing a hundred of them do not. The old app's own English headings ("Plant log entry") are dropped from a line's text: they are the app's label, not the grower's words |
| lifecycle entries | `grows` with `phases[]` and one placement | cycles by the rule today's grow report uses (a new cycle on a stage-order rollback or a changed name); a running plan without lifecycle entries becomes a grow that starts with its step, but only where a step of that plan carries a stage - a plan whose steps carry none says nothing about what is growing and becomes no grow, which is what it was before the upgrade too, since the old app wrote a lifecycle entry only for a step with a stage on it. That is the ordinary shape of a plan: only the guided onboarding's reference plans ever wrote a stage. The device, its space and its running plan migrate either way, and the first climate preset applied to that space offers to start a grow. Migrated grows have no plants, because none were ever recorded |
| `images` | `media` | `jpeg` → `still`, `mp4` → `timelapse` with its window, `user/jpeg` → `photo`; stills and timelapses get the camera of their device, photos the space and, through their entry, the grow |
| `shares` | – | not migrated: old links stop working, and `shareLinks` starts empty |
| `chartpresets` | – | not migrated: saved chart views are made again in the new app |
| `recipetemplates` | `planTemplates` | names made unique per owner |
| `deviceclasses`, `devicefirmwares`, `devicefirmwarebinaries`, `claimcodes` | `deviceClasses`, `firmwares`, `firmwareBinaries`, `claimCodes` | renames only |

### Going back

**The way back is the backup.** There is no rollback command, and there deliberately is not one: a command that
undoes a migration is a second transform to get right, reached for exactly once, in the hour somebody is least
able to read what it says it will do. Restoring the dump is the operation an operator already knows, it puts back
the database that was actually there rather than one reconstructed from what a rename left behind, and it is the
only answer that also covers the mistakes a rollback never could - a run that finished and was wrong.

So `./backup.sh` is taken before the upgrade and **restored somewhere once, to prove it restores**, rather than
being trusted on the evening it is needed. An untested backup is a hope, and this is the release it would be
tested by.

The `legacy_*` collections still matter, for a different reason: they hold the old rows untouched under their old
names for one release, so a transform that got something wrong can be read against what it read, and put right by
hand without going anywhere near the backup. They are not a way back on their own - nothing renames them into
place again - they are the evidence. The same goes for the picture bytes, which are never rewritten: the first
step moves the inline ones into the bucket and everything after it reads them there by the same ids, and for as
long as `legacy_images` stands, the daily sweep and the timelapse thinning leave the pictures the migration
carried over alone.

A run that stopped part way is therefore not a state anything undoes. The steps before it stay applied and are
recorded, the step that stopped is not, and the next run repeats that step and continues - which is what each one
being resumable and upsert-keyed is for. What an operator decides in that hour is whether to let it continue or
to restore, and both are things they can say out loud.

### What an upgrade looks like

- **The hosted install:** a rehearsal on the simulated database (*amended 2026-09-23:* and on a restored copy of
  its own), a `./backup.sh` **restored once to prove it restores**, then a deploy in a quiet hour. The server is
  down for as long as the transforms run, about two minutes on that copy. Devices keep their broker connection;
  samples published while the server is down are not recorded.
- **Self-hosted installs:** the README's upgrade section - `./backup.sh`, `git pull`, `./migrate-check.sh` (the
  preflight, which writes nothing), `./up.sh`. The migration runs by itself.
- **Devices:** nothing. They see the same routes and the same topics before and after.

## Clients in this repository that move with the API

`scripts/simulate-device.mjs` (its HTTP half; its MQTT half is the device protocol and stays),
`fw-buildcontainer/cli.py` and the firmware deploy workflow, the firmware-check skill, the Garmin widget, the
server's contract tests, and the README. They change in the same pull request as the routes they call.
*Amended 2026-10-07 (#142):* the firmware deploy uploads to a server that may still run the API from before
`/v1`, so `cli.py` falls back to that server's routes when `/v1/sessions/automation` answers 404; the fallback
goes once no deployed server is older than `/v1`.

## What is kept and what is rewritten

- **Kept, and pointed at the new model:** the MQTT ingest, the broker auth backend, the plan engine, the alarm
  state machine, the camera poller and the direct camera path, the timelapse builder, the tunnel, mail, the
  firmware rollout, background work, the token service.
- **Rewritten:** every mongoose schema, every shape in `shared-types`, every controller and request schema
  outside the device protocol, the access guards, cleanup, demo redaction, and the contract tests.
- **New:** the migrations, the device-protocol module as an explicit boundary, spaces, grows, plants, entries,
  reminders and tasks, memberships and invites, cameras as records, media, alerts, share links, follows, the
  read models (home, overview, weeks, report, live), notifications, export and deletion, the fleet routes.

This is a rewrite of the server's HTTP and persistence layers around engines that stay.

## Order of delivery

Foundation first - the conventions, the contract's schemas, the migrations with their test on a database in the
old shapes, the device-protocol module, the engines on the new collections, sessions and `/me` - then one slice
per round of the design record, each with its screens. Delivered in that order between 2026-09-17 and 2026-10-04
and merged as #104; the table of slices that planned it is done and was removed.

## Risks

1. **The migration is the risk.** It touches every document once. What bounds it is a backup taken before the
   upgrade and **proved restorable**, the reject report that stops a run rather than colouring it green, the
   counts, and the `legacy_*` collections standing untouched beside the new ones so a transform that read
   something wrong can be read against what it read and put right by hand. There is no rollback command; going
   back means restoring, which is the operation that also covers the run that finished and was wrong. The
   migration test on a database in today's shape was part of the foundation, not of the end. Restored copies of the
   hosted database met its size and its oddities before the day and run clean (amended 2026-09-23; the record
   expected the rehearsal on simulated data alone); what changes in that database after its last copy is still
   met on the day itself, which is what the backup and the reject report are for.
2. **Old links and saved views stop working**, deliberately. Share links people have sent out resolve to
   nothing after the migration, and saved chart presets are gone. Nothing else outside this repository calls the
   API, and the Garmin widget moves to `/v1` with it.
3. **Reconstructed grows inherit the grow report's heuristics.** Two consecutive grows with the same name and
   no stage rollback merge. Migrated grows have no plants.
4. **Membership widens what a non-owner can do.** The `need` each route declares is the checklist, and the
   contract test asserts it per route.
5. **Read models cost queries.** The home of a club is a handful of Mongo queries plus one Flux query per
   device; the diary and the public page run one read per week and controller.
6. **Cascading deletes are new to this server** and need their own specs.
7. **Control laws for the new socket roles are decided here, not by a screen.** They ship behind
   `socket_roles`, so a firmware that omits a role never offers it. A wrong law on a real tent is worse than no
   role - a humidifier that never stops soaks a room - so one tent with a real socket per new role is watched for
   a day or two before the roles reach a grower's controller; the firmware check only proves a build boots and
   updates. On 2026-10-02 the roles had not yet run on hardware.
8. **The standalone Terp Cam has no way in.** The app does not offer it rather than showing a tab that fails on a
   stranger's camera; with the rendezvous gone, finishing it needs a new path to a camera that stands at no
   device, not only a session with a camera on a desk.
9. **Retention can delete pictures** where today everything is kept for three years. It is off unless an
   install turns it on, so the risk is taken deliberately rather than by upgrading.
10. **Two new outward-facing surfaces**, Web Push and the Telegram webhook, both off until configured.
11. **Devices have no placement history** (found 2026-09-22). A device row knows only where it stands now, so
   grow series, the diary and exports miss a device that has since left the tent for the days it stood there.
   Fixing that needs placement history on devices, as grows have. *Amended 2026-11-12 (confirmed by Chris 2026-11-13):*
   `devices.placements[]` is that history; see "Places, rooms and where a device stood".

## Alternatives considered

- **Revision 1: everything additive.** Optional fields on the old collections, legacy shapes written forever,
  a mirror between camera settings and camera records, old routes kept beside new ones. Safe to roll back by
  construction, and rejected for exactly what it preserves: two names for every fact.
- **A new database instead of renaming collections aside.** Cleaner still, but the picture bytes would have to
  be copied, which is most of the disk.
- **Transforming documents in place.** No second copy, and nothing to read a wrong transform against afterwards;
  a run killed half-way leaves a collection in two shapes, with no way to tell which rows have been through it.
- **Keeping the old API beside `/v1` for a period.** Two APIs over one model double what has to be tested. A
  small read-only set for outside clients is a different question, see open question 1.
- **Plants as "strain × count" rows inside the grow.** Less to store, but a single plant then has no identity
  until it is split off, and a split harvest has to invent one.
- **Alerts paired from two log lines**, as the additive design did. An alert has a life of its own (open,
  silenced, resolved), which a document states and a pair of lines only implies.
- **Stored tasks.** The record allows either. Derived tasks have nothing to keep in sync.

## Open questions

Each with the assumption the design stood on until it was answered. What was settled on 2026-09-17 is in the
sections above, not here. All eleven were answered in Chris's sign-off of 2026-09-19: questions 3 and 4 in his
own words, the others by "Assume the rest is agreed", which made each assumption the answer.

1. **Does a Terp Cam's entitlement cover another camera in the same tent?** Assumed no: entitlement sits on the
   camera, as the record decides, so an RTSP camera beside an entitled Terp Cam is not entitled by it. Reading
   it per controller instead is one lookup in the tier function and changes nothing else. **Answered: no**, per
   camera (`server/src/modules/v1/camera/entitlement.service.ts`); confirmed by Chris on 2026-10-08.
2. **Free-tier limits as configuration.** Assumed the served width and the free retention windows stay out of
   this public repository and live in the hosted install's configuration. **Answered: yes** -
   `PREMIUM_FREE_STILL_WIDTH`, `PREMIUM_FREE_RETENTION` (the switch, off unless set), `PREMIUM_FREE_STILL_DAYS`
   and `PREMIUM_FREE_TIMELAPSE_DAYS`, none of them given a number here.
3. **Control laws for the new socket roles.** Assumed as listed under "Firmware delta". **Answered: they stand
   for now**; finer controls, such as a least time between humidifier and dehumidifier, are a topic of their own
   and not part of the rewrite.
4. **The light row on the Devices tab.** Assumed its switch overrides the controller's own light output.
   **Answered otherwise:** a tent may be lit by the controller's dimmable output and by further light sockets,
   each to be controlled on its own, and the screen has to make that obvious. Built (2026-09-20) as a light
   section: the output with a dimmer - its brightness a key of the configuration, which every build reads, its
   hold an override sent only to a build that announced `light_override` - and every light socket under it.
5. **A human phase action on a tent with a running plan.** Assumed skip when the plan's next step carries the
   stage, pause otherwise, and the sheet says which before the tap. **Answered: as assumed.**
6. **Notification channels.** Assumed Web Push, a Telegram bot per install and a weekly link to the week's
   timelapse ship with the alarms slice, each off until configured. **Answered: as assumed**, and built that way.
7. **"Mute all" mutes critical alarms too**, for the person who tapped it only. Assumed yes. **Answered: yes.**
8. **Authors of migrated diary entries.** Assumed the device's owner, since a device has had exactly one
   writer. **Answered: the device's owner.**
9. **Migrated grows** merge when two consecutive cycles share a name, and carry no plants. Assumed acceptable.
   **Answered: acceptable.**
10. **How many feeds a week has.** Assumed from the feed reminder's rhythm, else the water reminder's, else
   three. **Answered: as assumed.**
11. **Invite codes.** Assumed one 8-character code for link, typed code and QR, with a rate-limited preview.
   **Answered: as assumed.**

Open since:

12. **Keep the standalone Terp Cam kind at all?** (2026-10-04) **Answered 2026-10-08** (Chris): the app stops
   offering it for now; `terpcam_standalone` stays in the model, and the server goes on refusing to create one,
   because it may come back once a camera without a device has a way in.
13. **`GET /admin/logs`** is in the API above and its answer is in the contract (`AdminLogPage`), but the route
   was never built. Build it, or take it out of both?
