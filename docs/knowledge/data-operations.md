---
summary: Operating the data - MongoDB version upgrades, the boot migration in practice (rejects, re-runs, duration), shapes old data has in real databases, backups and restores, disk space; read it before an upgrade, a restore or a repair by hand
updated: 2026-12-30
source: no compatibility for old MongoDB releases (Chris, 2026-12-23); going back past 041-046 rehearsed on a production copy (the audit session, 2026-12-22); the production migration stopped at 011-entries by lines of deleted devices (Chris, 2026-12-01); a full disk caused by the nightly backup, 2026-11-27; compacting the production and staging databases, 2026-11-26; the eighth whole-app walk's lists built - step 035 (the redesign session's fix round of 2026-11-15); step 033 changed to hold a second climate's past and repair its first version, after the seventh whole-app walk (the redesign session's fix round of 2026-11-15); step 034 (the redesign session's fix round of 2026-11-15, after the sixth whole-app walk); step 033 (Chris, 2026-11-14, after the fifth walk's fix round; built by the redesign session); step 032 (the redesign session of 2026-11-14, after the fourth whole-app walk); step 031 (Chris, 2026-11-13; built by the redesign session's final fix round); Chris (decisions in sessions and PR reviews, 2026-09-17..10-06); steps 026-028: the redesign session of 2026-11-12; agent sessions on the migration and on upgrades, 2026-09-17..10-06; PRs #29, #69, #126, #134, #135, #141; codebase cleanup (2026-10-08); checked against the code on 2026-10-08
paths:
  - server/src/migrations/**
  - backup.sh
  - restore.sh
  - upgrade-mongodb.sh
  - migrate-check.sh
  - up.sh
  - scripts/mongodb.sh
---
# Data operations: upgrades, migrations, old data, backups, disk space

Where the data lives and the rules for code are in [data.md](data.md). The migration was decided in
[ADR 0001](../adr/0001-app-rewrite-data-model.md#migration); its runner, steps, commands and refusals are explained in
[`server/src/migrations/README.md`](../../server/src/migrations/README.md), the everyday commands in the
[README](../../README.md#upgrading--restarting). The procedures are runbooks:
[upgrade a pre-rewrite install](../runbooks/upgrade-a-pre-rewrite-install.md),
[MongoDB upgrade](../runbooks/mongodb-upgrade.md), [backup and restore](../runbooks/backup-and-restore.md),
[test against a production backup](../runbooks/test-against-a-production-backup.md). This document holds the
background they rest on.

## MongoDB versions

`docker-compose.yaml` pins `mongo:9.0`, the newest release supported; raising it means teaching `upgrade-mongodb.sh`
the way there (Chris, 2026-10-01). An image whose release does not accept the data's featureCompatibilityVersion (FCV)
exits with code 62 and leaves the data intact - what an unpinned `mongo` did when `latest` became 9.0; an image
matching the FCV starts it again. Only official images the scripts can upgrade are supported, from 5.0 on: no script
or health check carries a branch for an older release or for the Raspberry Pi's unofficial image, whose guide stays as
a hint (Chris, 2026-12-23). `mongo:4.4` never became healthy since the health check asks with `mongosh`. `./up.sh`
compares FCV and image before it recreates `mongodb`, prints what to do and exits 1 on a mismatch; it never upgrades
by itself, since an FCV raise cannot be undone, and cannot check an image that hides its release (the unofficial
Raspberry Pi build, where `./up.sh` already stops at the image pull - the guide starts that stack with `docker compose
up`). `./upgrade-mongodb.sh` backs up, then moves one release at a time and raises the FCV after each; its path, its
failures and the hosts that cannot follow (no AVX, Raspberry Pi) are in the [MongoDB upgrade
runbook](../runbooks/mongodb-upgrade.md).

## Migrations in operation

- **Every reject stops a real run** unless `--allow-rejects`/`MIGRATION_ALLOW_REJECTS=true` - also those that keep the
  row (an unparseable configuration; a duplicate `class_id`, `firmware_id` or `alarmId`).
- **A step reads its sources from `legacy_<name>` once moved,** so fixing a refused row in the new collection changes
  nothing - fix it in `legacy_*`. Steps already applied miss that fix: on 2026-10-04 an `owner_id` set in
  `legacy_devices` let `008-cameras` pass after 004, 005 and 007 had written the device ownerless - a device with an
  owner and no space, repaired by hand the way 004 would have written it.
- **`008-cameras` refuses a device with an RTSP stream and no owner,** because the URL carries the last owner's
  credentials. After reading the report, pass it with `MIGRATION_ALLOW_REJECTS=true`; a Terp Cam is re-created at the
  first hardware report after a claim. Counting such devices instead (PR #135) was closed by Chris on 2026-10-06.
- **`011-entries` refuses the lines of a deleted device** ("the entry names a device that is not in the database"):
  the old app deleted a device's row and kept its `devicelogs`. The production run of 2026-12-01 stopped there on 20
  boot and firmware lines of 5 deleted devices; Chris had the rows deleted by hand from `legacy_devicelogs` (by
  `_id` and `device_id`) rather than the step changed, and the next boot migrated. To list every reject of every
  step at once before deciding, run a dry run with the deployed image (`npm run migrate -- --dry-run` in `server/`):
  it writes nothing and does not stop at a reject.
- **InfluxDB is rewritten once:** `020-retired-dryers` deletes every dryer's points, raw and daily, so the store has to
  be reachable when a database with dryers is migrated.
- **Some steps run live code:** `011-entries` the device-message parser (`common/v1/device-messages.ts`), `017` the
  credential filter of `common/log-path.ts`, `018` and `021` `targetsOf`, `019` and `021` the class rules, work modes
  and plan steps of the server, `020` the Influx delete predicate, `002`, `021` and `028` modules of `shared-types` (`028`: `nameKey` and `numbered` of `place-names.ts`).
  Changing one changes what that step writes on every install not yet migrated, while migrated ones keep the old
  result: a refactor there leaves each step's output as it was (the step specs and a dry run on a copy show it), and
  a new meaning for migrated data is a new step.
- **Steps on the new collections** (from `014` on; what each does and counts is in the [migrations
  README](../../server/src/migrations/README.md#the-steps-in-order), why in ADR 0001) read the new shape and move
  nothing aside; only `017` can reject a row. Each finds its work by what is still wrong - a device without
  `placements`, a room nothing is left in, two names that collide - so a second run changes nothing and a run killed
  half-way continues. They cost next to nothing: 026 to 028 took 10 ms on a restored copy of a migrated database
  (2026-11-12). What the README does not say:
  - `028-unique-place-names` renames, in a database from the old cloud, only the places of one owner that were named
    after devices sharing a name; step 004 numbers the places it names itself.
  - `031-hand-set-phases` gives every `preset` phase to a person because the data cannot tell a phase set on the grow
    page from a preset applied under Steuerung, and only a plan writes `plan`.
  - Two names a `migrations` record may hold are answered by no step, and both ran on the redesign session's test
    stack only: `032-reminders-of-ended-grows`, which deleted where the shipped step rests, and
    `033-one-climate-a-place`, which began a split place's stay at the step's instant. The shipped steps run once more
    there; 033 repairs what its first version did (on a copy of that stack 9 devices got their past, 2 alerts and 22
    lines moved, and a second run found nothing).
  - `035-lamps-dark-where-it-is-dark` counts `devices.lampsDarkened`. The lamp is handed the stored document at its next
    `fetch`, which the release's recreated broker makes every device send.
  - `044-camera-placements` does not come back after a rollback: the server of before ignores `placements` and
    `filmedIn`, and writes only `spaceId` when a camera moves. The step stays on record as done, so after rolling
    forward again a camera moved in the meantime files its pictures under its old place until it is moved once more.
- **Empty curves on a restored copy are not the migration's fault:** a backup's readings end on the day it was taken,
  so reads over "the last 24 hours" are empty. Check a place's curves with `?at=` on that day, and a grow's diary on
  its older pages.
- **Duration:** the real run on a copy of the hosted database took 1.5 to 2 minutes (93-115 s for the 17 steps of
  2026-09-23) once the command built its indexes first and `011-entries` thinned the repeated sensor lines, nearly all
  of it `011-entries`. A dry run writes nothing and under-reports (6x before the thinning).
- **Going back past 041-046, and forward again** (rehearsed on a production copy and planted rows, 2026-12-22): the
  server of before starts and answers on the migrated data, but it writes in the old shape - it builds the old unique
  index on `media` again, and accounts made meanwhile get no `emailKey`. The steps are on record and do not run
  again, so after the second update a film of a chosen range can answer 500 and one mailbox can get two accounts.
  Before that update: stop the server, delete the records of 041 to 046 from `migrations`, start it. Every one of
  them finds nothing to do on rows it has already changed.
- **A killed migration** leaves its lock: the next start waits up to 60 s for it, then finishes the step.
- **Names:** old collections are lower case (`claimcodes`, `deviceclasses`, `chartpresets`, ...); only `users` and
  `devices` share a name with the new ones. An old collection that was empty is never renamed and has no `legacy_` twin.
  No release drops `legacy_*` yet; until one does, the picture sweeps spare what `legacy_images` names
  ([data.md](data.md)).
- **TypeScript, not JavaScript inside MongoDB** (Chris asked, 2026-09-19): server-side JavaScript is gone since 4.2
  outside aggregation, and pipelines would lose the per-row reject report.

## Legacy shapes in real databases

In `legacy_*`, in what the migration carried over, and in InfluxDB; `migrations/legacy.ts` reads them.

- **Instants** are epoch milliseconds as Numbers, `0` meaning never (`images.timestamp`: compare with `Date.now()`).
- **Flags and numbers** were cast by Mongoose, so `1`, `'1'`, `'true'`, `'yes'` are true and `'30'` is 30. Read them
  with `flagOf`/`numberOf` - `===` would deactivate accounts and demote admins - and look values up with `fromTable`.
- **`owner_id: ''`** is unowned. **`configuration`** is a JSON string; absent, empty and unparseable become `null`
  ("never reported"), and the device sends its settings when it connects (PR #141).
- **Device MQTT passwords** are re-hashed on a device's successful broker sign-in when the stored form is not the
  current one (`utils/devicepassword.ts`).
- **`devicelogs`:** the kind is `categories[1]`; lifecycle lines carry `diary-plant-lifecycle` or `plant-lifecycle`.
  `deleted: true` means "not interesting on the device card" - set on every diary entry, while a real deletion removed
  the row (Chris, 2026-09-18). Read as a deletion it once dropped every grower's diary and finished green. A line a
  client wrote with its key already resolved carries the old app's English heading ("Plant log entry", "User
  measurement", ...) instead; `011-entries` drops those (`RENDERED_TITLES`) and keeps what the grower typed.
- **Alarms** (`devices.alarms[]`) may watch an output rather than a reading. A heater's thresholds are percentages,
  because the old engine multiplied that output (0..1) by 100; `007-alarm-rules` divides them, and its header lists
  what else it decides.
- **Duplicates:** real databases held two accounts under one `user_id` and addresses shared by several accounts. The
  preflight names them and nothing runs until a person has decided (migrations README, "The preflight").
- **`images`:** `format` `jpeg` (still), `mp4` (timelapse; `duration` `1d`/`1w`/`1m`; `timestamp` starts its period)
  or `user/jpeg` (photo). Rows from before GridFS held their bytes in `data` - project it away; `001` moved them.
- **A paired Terp Cam** was `cloudSettings.rtspStream` = `terpcam://<id>` or `okam://<id>`.
- **Camera passwords in diary lines:** failed RTSP captures quoted ffmpeg's command line, `rtsp://user:password@`
  included, into `message-rtsp-stream-error` params and free text; `017-entry-credentials` strikes them, the entry
  writer redacts at ingest since.
- **Migrated diary photos hang on `note` entries**, not `photo` ones: count pictures by `mediaIds`.
- **Alarm lines** are stored as composed English text in `message.params` (`message-alarm-triggered-text` is
  `{{value}}`), so wording changes never reach stored lines; older offline lines say "quiet for" and were left alone.
- **Migrated accounts** have `createdAt` from the ObjectId and `timezone: UTC` with `timezoneChosen: false`.
- **InfluxDB:** older points carry a `user_id` tag (never read). CO2 sentinels - `co2` −1 (no SCD) or a flat 0
  (plug), `out_co2` −1 or 4294967295 (−1 as uint32) - are no longer written and are dropped on read
  (`common/v1/sentinels.ts`); `co2=off` in the hardware report hides a removed sensor's old values - a controller's only: a fridge always has its
  sensor, and `023-fridge-co2-sensor` removed the stale `co2` a fridge had carried over from a build of another type.

## Backups and restores

The way back from an upgrade is a backup proved restorable beforehand
([ADR 0001](../adr/0001-app-rewrite-data-model.md#going-back)). What a backup holds and misses, and the steps, are in
the [backup-and-restore runbook](../runbooks/backup-and-restore.md); what they rest on:

- A Mongo dump is the whole database, pictures and films included (GridFS, [data.md](data.md)) - where cameras run,
  most of its size.
- A restore goes by name and replaces: `mongorestore --drop` takes only `${MONGODB_DATABASE}.*` - a dump of a database
  under another name restores nothing - and drops only the collections the archive carries; InfluxDB's bucket is
  deleted and restored, so readings written since the backup are gone.
- **Old data and a migrated database do not mix.** Over a migrated database the restored old collections stand beside
  their `legacy_*` twins and the boot refuses (`TwoGenerationsOfOldData`); after a boot on an empty database the
  `migrations` record claims every step and the boot refuses the old data as stale. So a dump from before the rewrite
  goes into empty databases no server has booted on; the migrations README says what to do otherwise.
- A restored copy reaches real people from its first boot: mail, Web Push and Telegram where its `.env` configures
  them, the webhooks stored in the data always - see
  [test against a production backup](../runbooks/test-against-a-production-backup.md).

## Disk space

- **Deleted documents do not give their space back.** WiredTiger keeps it in the collection's file and reuses it only
  for that collection. Where new documents are smaller than the deleted ones, it is never reused: the pre-rewrite
  `images` collection kept ~18 GB after its pixels had moved to GridFS and old pictures were deleted (file 33 GB,
  data 9.8 GB); `legacy_images` kept 4.6 GB after the migration had emptied it.
- `db.getSiblingDB(<db>).runCommand({compact: "<collection>"})` gives it back; `stats().freeStorageSize` shows what is
  there. Since MongoDB 4.4 it does not block reads and writes; the 18 GB took 42 s (2026-11-26). It frees less than
  `freeStorageSize` when the free blocks lie between used ones (`imagedata.chunks`: 1.7 GB free, 0 freed). The
  dumps are logical, so a compact does not shrink a backup.
- **A backup that runs the disk full** left the whole dump in the mongodb container's writable layer
  (`docker ps -s` shows it) and no backup for that night, until `backup.sh` streamed its dumps and checked the space
  first (2026-11-27; peak and checks: [backup-and-restore](../runbooks/backup-and-restore.md#options)).
- **A full disk takes down every stack on it, and InfluxDB stays broken after.** MongoDB crash-loops on `No space left
  on device` (the lock file cannot be written), the server restarts with it, InfluxDB rejects writes and readings are
  lost. Once space is back, MongoDB recovers by itself; InfluxDB kept failing writes with `error writing WAL entry`
  for the WAL of a shard created while the disk was full, so restart it and check the server log for write errors.
