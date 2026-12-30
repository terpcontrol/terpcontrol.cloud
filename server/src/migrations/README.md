# Migrations

The move from the shapes this server has always written to the model in
[`docs/adr/0001-app-rewrite-data-model.md`](../../../docs/adr/0001-app-rewrite-data-model.md).

Versioned, ordered, applied once each, recorded in `migrations`, and run at boot **before the server listens or
subscribes to MQTT** — `main.ts`, between building the application and letting it serve. `NestFactory.create`
builds every provider and opens the database connection but runs no lifecycle hook, so that is the one moment at
which the database is reachable and nothing is reading or writing it. A failure throws out of `bootstrap` and ends
the process.

## The state the server is in afterwards

The migration renames each old collection to `legacy_<name>` and builds the new one in its place. Two of the new
collections carry the name of an old one: `users` and `devices`. So the moment the migration has run:

- **The server reads the new collections and nothing else.** There is no code left that knows the old shapes: the
  modules that read them are gone together with their routes, and what replaced them was written against the
  collections this migration builds.
- **Nothing is served from `legacy_*`.** It is the old database kept where it fell, and a later release drops it.
  Only the picture sweeps look into it, to spare what `legacy_images` names (`way-back.ts`).
- **The indexes of `users` and `devices` are built by the runner rather than by mongoose.** Those two collections
  hold the old shapes under their own name until the rename happens, and mongoose builds a model's indexes as the
  model is compiled — which is before this runs. So the two models say `autoIndex: false`
  (`database/models.module.ts`) and the runner builds them itself once a run has finished.
- **Pictures are untouched.** The GridFS bucket is never rewritten: a `media` row keeps the `image_id` of the
  `images` row it was made from as its own `id`, so every file stays exactly where it is and is reachable by
  either id. Of InfluxDB, `020-retired-dryers` deletes the readings of dryers; nothing else in it is touched.

On an install with no old data — a fresh one, and the integration suite — **nothing is moved**: a collection with
no documents in it is not renamed aside. Every step still runs, finds nothing and records itself, so a later boot
has nothing to do.

## What the log says

A run reports as it happens rather than when it returns, so a long step names itself while it works and a run that
was killed leaves a log saying how far it got. `Migrations:` is the run, `Migration <name>` is a step:

```
Migrations: <n> of <total> to apply (<k> already applied); checking the database first
Migrations: applying 003-fleet, 004-spaces, …
Migration 003-fleet starting (1 of <n>)
Migration 003-fleet applied in 16 ms: deviceclasses.read=5, deviceClasses.written=5, …
…
Migrations: finished; <n> migrations applied in 1412 ms
```

A boot with nothing to do says so — `Migrations: nothing to do; all <total> of them have already been applied`. That
line is the difference between a database that is migrated and one the server never looked at, and silence is not.
A step that left rows behind is a warning rather than an info line and carries the count; a run that stops says
`Migrations: stopped at 003-fleet; nothing after that was written` before the report of why.

## A record that claims more than the database holds

A restore of a dump taken before the upgrade puts the old collections back, and `mongorestore --drop` drops only
the collections the archive carries — so a `migrations` record already in that database survives it. Every step
then counts as applied over a database that still holds every old shape: nothing is pending, nothing is renamed,
and the accounts are in a shape nobody can sign in to.

So the record is not believed on its own, and the question is asked of **each step it says has run** rather than
only of a full record. A step that ran has moved the collections it reads aside (`moves` on the step says which,
which the stale-record check reads), so finding one of them standing under its own name with old rows in it
says the record is describing a database that is no longer there. The server then **refuses to start** naming
them. Drop `migrations` and `migrationLock` and start again; `npm run migrate:check` asks the same thing.

**Unless the old data is there twice**, which is what a restore over a *migrated* database leaves: the
migration-day copy under `legacy_devicelogs` and the restore under `devicelogs`, because the archive carries only
the second name. Dropping the record and starting again is then the wrong answer and a quiet one - a step reads
its source under whichever name it currently has, and `legacy_*` is that name, so the run would transform the
migration-day generation and leave the restore exactly where it is. The boot and `migrate:check` refuse that
database in the same words (`preflight.ts`, `TwoGenerationsOfOldData`) and ask for the one thing that is not in
the data: which of the two copies is authoritative. Drop the other, then drop `migrations` and `migrationLock`.

A record of a run that stopped part way survives a restore exactly as a complete one does, and is the worse of
the two: a handful of steps count as applied, the rest transform freshly restored old data, and the boot
*succeeds* half-migrated. The collections no recorded step has reached yet are not asked about — that is
precisely where a resumable run leaves them.

## Two accounts with one address or username

An e-mail address and a username are unique whatever their case and spacing. Where a database holds two accounts that
share one, what becomes of them is a person's to say (Chris, 2026-12-23), so the server **refuses to start**, and
`migrate:check` and a dry run refuse in the same words (`account-names.ts`, `AccountsSharingAName`). The report names
each account by its id, the day it was made, whether it is active and how many devices it owns - never by its address
or username. No account has been changed by then.

This section is about a database already in the new shape, where an account carries `id`, `email` and `handle`. An
install from before the rewrite hears of it from [the preflight](#the-preflight).

- **One e-mail address:** one mailbox, so one person's two accounts. Decide which stays; the other goes.
- **One username:** often two people who chose, or were given, the same word. Nobody's account goes: one of the two
  needs another username, and is told, because it is part of the address of a public profile.

Where `./migrate-check.sh` said it before the upgrade, do either under Verwaltung in the version that is still running:
delete the account, or change its username. Where the server is down already, one write in the database is enough:

```js
// an unwanted account: out of the other's way first, deleted once the server runs
db.users.updateOne({ id: "<id>" }, { $set: { email: "remove-<id>@example.invalid" } })
// a username
db.users.updateOne({ id: "<id>" }, { $set: { handle: "<another username>" } })
```

Then start again - a run that was stopped by this carries on with the steps that are left - and delete the unwanted
account under Verwaltung. Do not delete its row in the database: only the deletion under Verwaltung takes along its
places, grows and pictures and hands its devices back without its plan, alarm rules and camera password. Two accounts
that share both need both writes. The `ADMINUSER_*` account cannot be deleted, so that one is the one to keep.

It is asked on every start, not only while `045` is pending, and the keys of accounts an earlier version of the server
wrote in the meantime are filled then too, so neither write has to touch `emailKey` or `handleKey`.

## A row it cannot take stops it

A transform that meets a row it cannot carry records it with its reason and **stops the run there**. The steps
before it stay applied, the step that rejected is not recorded, and the next run repeats it and stops again - a
refusal that lasted one run would be no refusal at all.

That is deliberate, and it is the lesson of a rule that read a diary entry's flag as a deletion: it dropped every
line every grower had written, reported each one, and finished green. A report nobody has to read is not a
safeguard.

So the run ends in one of two places. Either the rows are fixed in the database and it is run again, or whoever
read the report decides that leaving them behind is the intention and says so - `--allow-rejects` on the command
line, `MIGRATION_ALLOW_REJECTS=true` where the server's environment is set, since nobody types a flag when a
container starts.

Read `--dry-run` first: it reports exactly the rows the real run would reject, and writes nothing at all. It is
the one thing that does **not** stop at a step that rejected something — it is read to find out what the real run
will refuse, and a rehearsal that stopped at the first such step would name that step's rows and say nothing
whatsoever about the transforms after it.

## The steps, in order

| | What it does |
| --- | --- |
| `001-picture-bytes-into-the-bucket` | Moves the payload of pictures written before the image store into the GridFS bucket. First, because it looks for those documents in `images` and everything after it has moved that collection aside. |
| `002-users` | `users` → `users`. Refuses two accounts under one `user_id`, as the preflight does before it. |
| `003-fleet` | `deviceclasses`, `devicefirmwares`, `devicefirmwarebinaries`, `claimcodes` → `deviceClasses`, `firmwares`, `firmwareBinaries`, `claimCodes`. Field renames only. |
| `004-spaces` | One `spaces` row per claimed device. |
| `005-devices` | `devices` → `devices`, reduced to what the device is. |
| `006-plans` | `devices.recipe` → `plans`. |
| `007-alarm-rules` | `devices.alarms[]` → `alarmRules`, and an open `alerts` row for each alarm standing triggered. |
| `008-cameras` | `devices.cloudSettings` + `hardwareInfo.webcam_*` → `cameras`, including a retired one for a device whose pictures outlived its stream. |
| `009-plan-templates` | `recipetemplates` → `planTemplates`. |
| `010-grows` | The lifecycle entries → `grows` with their phases and one placement. A device running a plan and never logged into a stage becomes a grow that starts with its step — unless no step of that plan carries a stage at all, which says nothing about what is growing and becomes no grow, counted as `grows.planWithoutStage` and named in the log. That is the ordinary shape of a plan: only the guided onboarding's reference plans ever wrote a stage, and the old app made no grow of one either. |
| `011-entries` | `devicelogs` → `entries`. The two lines a controller repeats until somebody fixes the fault behind them — `message-ext-sensor-fail` and `message-ext-sensor-deviate` — keep their newest 100 per device and the rest are left behind, counted as `entries.repeatedLeftBehind` and named in the log per device and in total. They are most of the collection and say nothing a hundred of them do not. |
| `012-media` | `images` → `media`. The bytes are not touched. |
| `013-retired-collections` | `passwordtokens`, `shares` and `chartpresets` aside, unmigrated by decision. |
| `014-one-line-per-task` | Drops the non-unique `taskId` index on `entries`, so the schema's unique one is built on the next boot. |
| `015-warnings-routing` | Writes `notifications.routing.warnings: []` into every account that has no such row, because a lean read answers what the document holds and not what the schema would default. Reads the new `users` and moves nothing aside. |
| `016-measurement-band` | Spreads every grow's single measurement `target` over `targetMin` and `targetMax` and drops the old key, for the same reason: a lean read answers what the document holds, and a definition stored before the band would reach a client with neither end. Reads the new `grows` and moves nothing aside. |
| `017-entry-credentials` | Strikes the `user:password@` out of every diary line that carries one. An RTSP camera is opened with its credentials in the address, and a capture that failed quoted the whole ffmpeg command line into the line it wrote - so the migrated diary holds the password of every stream that ever failed, and the diary is exported, shown on the Timeline and printed on a day's card. What is written from here on is redacted as it is written; this is for what is already stored. Reads the new `entries` and moves nothing aside. |
| `018-target-record` | Opens the target record of every device that states targets, with what it aims at now, so a band across the past agrees with Start from that instant on. A device whose record has begun already is left alone. Reads the new collections and moves nothing aside. |
| `019-work-modes` | Writes every device the work mode it goes back to when its control comes back on or a drying spell ends, holds every fridge's document to the figures the server now decides itself (the dehumidifier tuned from the day humidity, the day gliding into the night, no CO2 at sunset, a compressor resting at least 240 s), and clears `small`/`full` - and a fridge's server-owned figures - out of every plan step and template, which a running plan would otherwise re-send every hour. Reads the new collections and moves nothing aside. |
| `020-retired-dryers` | Deletes every dryer with what it left behind, because the hardware type is gone: its readings in InfluxDB (raw and daily, through the store's delete API, before anything else), its alarm rules, alerts, log lines, plan, target record and claim code; a saved chart forgets it, a camera it answered for is let go, and a place left holding nothing and nobody is ended the way the app ends one. The `dryer` class goes with its builds, so the hardware is refused when it registers. Without InfluxDB configured - only a spec runs that way - the readings are left in the store and counted as `readings.leftInTheStore`. A database without dryers is left as it is. Reads the new collections and moves nothing aside. |
| `021-light-windows` | Puts the stored light schedules into the shape `day-night.ts` writes: a fridge's or controller's document, the window of every plan step and template as the hours it means (`lightHours`), and a target-record row per fridge and controller with the cycle it runs now. Reads the new collections and moves nothing aside. |
| `022-dark-germination` | Renames germination that ran the light to seedling in plans, templates, grows and the diary lines that announced it, because germination now means the dark `breed` mode; a step or a plan that carries that mode keeps germination. Reads the new collections and moves nothing aside. |
| `023-fridge-co2-sensor` | Takes the `co2` key out of every fridge's hardware report: only a tent controller reports whether it found a CO2 sensor, and a stale `co2=off` from a build of another type hid a fridge's CO2 target, readings and alarms for good. Reads the new `devices` and moves nothing aside. |
| `024-orphaned-alerts` | Clears the alerts nothing could ever close or that belong to somebody who no longer holds the device - what giving a device up, removing a camera and disabling a rule left behind before they cleaned up after themselves; the step's header lists each case. Reads the new collections and moves nothing aside. |
| `026-device-placements` | Gives every device without the field its `placements`: one open placement in the place it stands in, from `state.claimedAt` or - for every device carried over, whose claim nothing recorded - its `createdAt`; an empty list for a device standing nowhere. Counts `devices.placed`, `devices.standingNowhere` and `devices.placedInAnEndedSpace`. Reads the new collections and moves nothing aside. |
| `027-empty-rooms` | Ends every room with no place that has not ended and nothing standing in it itself, the way the app ends a place (a tombstone; its members' rows, invites and share links deleted), and takes the ended places still naming it out of it. Counts `rooms.ended`, `rooms.kept` and, where an ended room had members, `memberships.endedWithARoom`. A database from the old cloud has no rooms. Reads the new collections and moves nothing aside. |
| `028-unique-place-names` | Renames the places - and, among themselves, the rooms - of one owner that share a name: the oldest keeps it, each later one counts on ("Fridge 2"). Ended places take no part. Counts `spaces.renamed` and `rooms.renamed`. After 027, so a room that has just ended takes no name from one that stays. Reads the new collections and moves nothing aside. |
| `029-reminders-of-ended-places` | Deletes the reminders about a place or a room that has ended (or is gone): a place's reminders end with it now, and ending one used to leave them listed without a place. A grow's reminders are not looked at. Counts `reminders.endedWithAPlace`. After 027, so a room that step ends loses its own too. A database from the old cloud has no reminders. Reads the new collections and moves nothing aside. |
| `030-open-alerts-where-the-device-stands` | Gives every open alert the place its device stands in now - one of a camera alone the camera's, "no place" where that is none: an open alert moves with its device now, and a move used to leave it under the place the device had left. Alerts that are over keep their place. Counts `alerts.movedToTheirDevice`. A database from the old cloud has no alerts. Reads the new collections and moves nothing aside. |
| `031-hand-set-phases` | Gives every phase stored as `source: 'preset'` - entered with a climate preset, by a person; a plan writes `plan` - to a person: `human`, with the grow's owner as `setBy` where none is stored, since who tapped was not recorded; its line in the diary with it. The app read such a phase as "von allein". A grow without an owner is left. Counts `phases.givenToTheirPerson` and `entries.givenToTheirPerson`. Reads the new collections and moves nothing aside. |
| `032-resting-reminders-of-ended-grows` | Rests the reminders about a grow that has ended - `restingSince` the instant it ended, which takes them off every list and announcement until the grow is reopened (Chris, 2026-11-14) - and deletes those of a grow that is gone, as deleting a grow does now: ending one used to leave them listed under Rhythmen with nothing to change them by. A place's reminders are 029's. Counts `reminders.restingWithAGrow` and `reminders.goneWithAGrow`; a reminder resting already is passed by. A database from the old cloud has no reminders. Reads the new collections and moves nothing aside. |
| `033-one-climate-a-place-with-its-past` | Splits a place that holds two controllers or fridge modules - a place holds one climate (Chris, 2026-11-14), and the server refuses a second since. The lead stays (the first that holds targets, else the first, by `createdAt` and id); each other one gets a new place named after it, else after the old place, numbered where the name is taken, of the old place's kind, room, owner, preset question and retention, with its memberships copied. The new place holds the device's whole stay - its placement keeps its start and changes only its place - and its Terp Cam, the alerts it and the camera raised over that stay (an open one wherever it began) and the lines it, its alarms and its plan wrote there go along, the lines out of the old place's grow. Ended places and rooms are left. Its first version (`033-one-climate-a-place`, run only on a test stack) began the new place at the step's instant; this repairs that: a placement in a place the step made that begins when the place was made, straight after one that ended then, becomes one stay from where the first began. Counts `spaces.madeForASecondClimate`, `devices.movedToAPlaceOfTheirOwn`, `memberships.copiedToTheNewPlace`, `cameras.movedWithTheirDevice`, `alerts.movedWithTheirDevice`, `entries.movedWithTheirDevice` and `devices.givenTheirPastInTheirPlace`. Ids derived from the device and the membership. Reads the new collections and moves nothing aside. |
| `034-fans-without-a-lamp` | Takes `lights` and `daynight` out of every AIR fan's document: a climate written to a place merged a preset's lamp limit and light window into any document that stated targets, a fan's too, and Steuerung drew a light output the fan does not have. The server writes a section only into a document that carries it since. Counts `devices.fanLampSectionsRemoved`; a fan's own upload never carries them, so a second run finds none. Reads the new `devices` and moves nothing aside. |
| `035-lamps-dark-where-it-is-dark` | Puts every lamp module standing where the place germinates or dries to nothing (`limit` 0, its brightness kept in `limitBeforeDark`), as the server does when such a spell begins (`lampsFollow`), because a place that was germinating or drying before that was built kept its lamp burning. A lamp a spell darkened and somebody lit since keeps their brightness. Reads the new `devices` and moves nothing aside. |
| `036-co2-fan-windows` | Writes every AIR fan slowed for a smart socket's CO2 the section the server writes it from the socket's document - its dosing windows, its day and night, the speed, on the socket's schedule clock - because the old app left the day and night out and the fan then slowed on its compile-time 06:00-22:00 UTC, through the socket's dark hours. A fan whose socket no longer names it is told it is slowed for nothing; a fan that already says it is left alone. Reads the new `devices` and moves nothing aside. |
| `037-first-still` | Dates every camera's first picture (`state.firstStillAt`), which the server sets with the first still it stores since: a camera that delivered by its oldest still still stored, else by its own `createdAt`. One that never delivered keeps none. Counts `cameras.datedByStill`, `cameras.datedByRow` and `cameras.neverDelivered`. Reads the new collections and moves nothing aside. |
| `038-co2-alarm-at-8000` | Raises the stage rule "CO₂ too high" from 1500 ppm to `CO2_ALARM_PPM`: a stage writes its rules when it is set, so an older one would keep ringing at 1500 until the grower changes stage. Only a stage rule still at exactly 1500 is moved. Counts `alarmRules.raised`. Reads the new `alarmRules` and moves nothing aside. |
| `039-demo-account` | Takes `isDemo` off every device, space, camera and grow and drops the two indexes on it: the demo shows one account, which an administrator picks, and no account is picked here - so the demo is empty until somebody does. Counts `<collection>.demoFlagRemoved`. `025-demo-places`, which kept those flags in step with the devices, is gone with them. Reads the new collections and moves nothing aside. |
| `040-builds-of-past-updates` | Names the builds on the firmware-update lines written before a device line carried its build - which one the device took and which it ran before - for What's new and the line's "What changed". A name is looked up by version or id among the builds of the device's class; one that cannot be told is left. Counts `entries.updateBuildsNamed` and `entries.updateBuildsUnknown`. Reads the new collections and moves nothing aside. |
| `041-ended-access` | Closes a place for the guests who left it before a grow kept when that was: every stay of a grow in a place its owner neither owns nor is let into gets this run's time as `seenUntil`, up to which the grow tells them of the place. The real moment was never written down. And takes the activation code from accounts an administrator switched off: inactive ones that own, were let into or are signed in to anything, which one still waiting for its code never does. Counts `grows.staysClosed` and `users.codesDropped`. Reads the new collections and moves nothing aside. |
| `043-films-by-their-span` | Gives every `custom` film the end of the span it was asked for (`spanEndsAt`, taken from its `endsAt`) and drops the unique `media` index that allowed one film per start, which would stand beside the schema's new one and go on refusing the second. Takes `filmMediaId` off a grow whose film is gone, and marks a film of a phase, a grow or a chosen range whose camera has no still left from before the end of the film's first day but those a diary holds (`picturesGone`), so that it is not made again without its beginning. Waits with the drop while an index of `media` is being built, which MongoDB up to 4.4 refuses. Counts `media.filmsGivenTheirSpan`, `media.filmsWithPicturesGone`, `grows.filmGone` and `media.startIndexDropped`. Reads the new collections and moves nothing aside. |
| `044-camera-placements` | Gives every camera the record of where it stood (`placements`) and every film the places it shows (`filmedIn`), which say whose its pictures are; a stay without a still, too young for retention to have deleted one, is none of a film's places. A camera standing where its device stands - or stood, when it was taken away - gets that device's recorded stays; every other one is taken to have never moved, because nothing says where it stood before. Counts `cameras.movedWithTheirDevice`, `cameras.whereTheirDeviceStood`, `cameras.takenAsNeverMoved`, `cameras.standingNowhere`, `media.filmsPlaced` and, of those, `media.filmsAcrossAMove`. Reads the new collections and moves nothing aside. |
| `045-account-names-and-former-owners` | Gives every account `emailKey` and `handleKey`, its address and username without regard to case, by which they are unique and looked up since. Refuses, before it writes anything and on a dry run too, where two accounts share an address or a username but for case or spacing ([below](#two-accounts-with-one-address-or-username)). Changes no name; counts `users.keyed`, and a second run writes nothing. Clears who held a device given up before, and what they called it, where that account no longer exists (`devices.formerOwnersForgotten`). Reads the new collections and moves nothing aside. |
| `046-configuration-changed-at` | Dates every stored configuration document with the run (`configurationChangedAt`): a device that reconnects with a change made on its own menu, unheard by the cloud, keeps it only where it is later than the cloud's copy last changed, and an undated copy would lose to every such change, one made before the owner changed it in the app included. Dated now, a change from before the update loses to the cloud, as every change did then. Counts `devices.configurationDated`; a dated copy no longer matches, so a second run writes nothing. Reads the new `devices` and moves nothing aside. |

Each step declares the collections it reads as `moves` and the runner moves them aside before calling it; the move
is skipped when it has already happened, so a step that shares a source with an earlier one finds it already moved,
and a run that was killed after a rename repeats without ever touching the old data again. A step that has *not*
run has moved nothing, which is what the stale-record check reads that declaration for.

Every copy is an upsert by `id`, and every id a migration invents is derived from what the old document already
is (`ids.ts`), so a repeated run rewrites the same documents rather than making second ones.

## Running one by hand

The commands run the compiled server in `dist/`, which the image ships; in a checkout, `npm run build` first.

```sh
MIGRATION_LOCALE=de npm run migrate      # the same, told what language this install's growers speak
npm run migrate:check                    # only what a run refuses to start on; writes nothing (same as `--check`)
npm run migrate -- --dry-run             # every transform, counts and rejects, writes nothing at all
npm run migrate                          # the steps the server runs at boot, over the same indexes, without the server
npm run migrate -- --allow-rejects       # the same, told that the rows it cannot take may be left behind
```

`migrate:check` is the one to run days before an upgrade: it is the preflight below and nothing else, so it costs
a few aggregations rather than a whole rehearsal, and it exits non-zero with the report on stderr. The dry run is
the rehearsal: it reads the whole database, runs every transform and writes nothing, not even the rename. Take it
against a copy of the database that is about to be migrated and read the rejects before the real run.

`MIGRATION_LOCALE` is the one thing the old database cannot be asked: an old account records no language at
all, and the eight measurement definitions a reconstructed grow is given - along with each account's own
language preference - are written once and are then that person's own words, which nothing translates again. A
shop whose growers are German sets it to `de` before the run rather than having every one of them rename the
same eight rows. `en` unless set.

**A rehearsal's duration is not the outage.** It is the one number anybody has for how long the server is down
during an upgrade, and it is not that number: the rehearsal reads every row and runs every transform and then
writes none of it, so the upserts, the index maintenance on them and the renames are all missing from it. How
much that is depends on how much the run writes, which is the one thing the rehearsal can say — it prints the
count of documents it built and threw away beside its duration, and says what the duration leaves out. Read a
rehearsal for its rejects and its counts; take the duration from a real run against a copy of the database.

**The command builds the indexes a boot has before it starts.** It opens a bare connection rather than building
the application, and a bare connection has no models on it - so without this every upsert by `id` would land in
a collection carrying `_id` and nothing else, and each one would read everything the step had written so far. It
registers the models of `database/models.module.ts` and awaits their index builds first, which is why `users` and
`devices` are still the exception here that they are at boot: they hold the previous release's shapes until the
run renames them aside, so their own indexes are built after the run, by the same code that builds them at boot.
A rehearsal registers nothing, because building an index creates the collection it is on.

## Going back is the backup

**There is no command here that undoes a run.** Take a `./backup.sh` before the upgrade, and check that it
restores — into a scratch database, on the machine that would have to do it — before the upgrade starts rather
than on the evening it is needed. That check is the whole of the way back, and a backup nobody has restored is
not one.

What the migration leaves is not a substitute for it, though it is why a restore is a restore of the old shapes
rather than an archaeology: the old collections stand untouched under `legacy_*` until the release that drops
them, and a step that has not run has not moved its sources at all. The picture bytes are never rewritten — the
first step moves an inline payload into the bucket and a `media` row keeps the `image_id` it was made from, so a
restored `images` row finds its file by the same id. The sweeps leave a picture the migration carried over alone
for as long as `legacy_images` stands (`way-back.ts`), which is what keeps those bytes there to be found.
InfluxDB keeps every reading but those of the dryers `020-retired-dryers` deleted.

## The preflight

`preflight.ts`, before the lock and before the first step, at boot and in the CLI alike. It finds nothing on a
database that can carry the transforms and the run goes on silently; it finds anything and **nothing is written
at all** — the process ends non-zero with the whole list on stderr.

It is there because a transform can reject a document and carry on, but cannot decide between two rows that both
claim to be the same thing: two accounts under one `user_id` own one set of devices, and which of them owns them
is not in the data. That is a question for a person, every such question is asked at once rather than one per
attempt, and the report carries what the answer turns on — for each row its `_id`, and the date, the state and the
counts that tell it from the others. An account's address is not in it, because the report is in the boot log too.

Two accounts under one e-mail address, whatever its case and spacing, are found here as long as the database has the
old shape, in which an account is named by `user_id` and its address is `username`. Do not delete the unwanted one in
the version from before the rewrite: that removes its row and leaves what it owns. Give it an address of its own,
`db.users.updateOne({ user_id: "<id>" }, { $set: { username: "remove-<id>@example.invalid" } })`, migrate, and delete
the account under Verwaltung afterwards. Usernames are made by `002-users` and cannot collide.

**Every check counts what is in the collections.** None of them asks an index and none believes one: mongoose
builds a model's indexes in the background and swallows a build that failed, so a unique index added to a
collection that already held duplicates never finished, never said so, and is still listed as if it held.

What is checked is what a transform cannot survive — every unique index of the new collections against the rows a
transform would produce for it, every id derived from something that is not unique, and every reference that
would be copied pointing at a row that is not there. What is not checked is everything a transform already
answers for: a duplicate `class_id`, `firmware_id` or `alarmId` keeps the first row by decision, an unparseable
configuration is migrated without one, a claim code that names no device is dropped. Those are rejects, which the
step reports ([below](#rejects)).

## Rejects

A document a transform cannot take is recorded with its id and the reason, and the step carries on to its end; the run
then stops there unless it was told to leave rejects behind ([above](#a-row-it-cannot-take-stops-it)). The reject
says whether the document was dropped or written with the part it could not take left out — an unparseable device
configuration is the second kind. The first 200 go into the migration's own record, the count of all of them
goes with it, and every one of them goes to the log.

## Adding one

A step is `{ name, run(context) }` in `steps/`, added to the list in `steps/index.ts`. `name` is what the
record says has already run, so it is never changed once a release carrying it has shipped. Inside `run`:
`context.source(name)` reads a collection under whichever name it currently has, `context.renameAside(name)`
moves it, `context.write(collection, document)` upserts, `context.count(key)` counts and `context.reject(...)`
reports. A dry run is the same code with every write and every rename turned off, so a transform must not read
back what it has written — where one migration needs what another derived, it derives it again from the old data
(`ids.ts`, `grow-cycles.ts`, `device-facts.ts`).

Documents are read and written through the driver rather than through a mongoose model. The old shapes have no
model once their collection is renamed aside, and a transform has to produce a *complete* document: the model
says "none is null, never absent", and a default quietly filled in by mongoose would hide a field the transform
forgot to decide. `test/unit/migrations.spec.ts` is what checks the result, against the database
`test/fixtures/legacy-database.ts` builds in the old shapes: the transforms row by row, the counts, the rejects,
and that the run is idempotent, resumable and reversible. `test/specs/migrations.spec.ts` runs the three commands
above over the same fixture from outside, so what an operator reads is held to as well.
