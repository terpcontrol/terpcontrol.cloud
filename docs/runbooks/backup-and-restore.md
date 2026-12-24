---
summary: Backing up and restoring a stack beyond the README's commands - what a backup holds and misses, one-database backups, deploy hosts, restoring into a migrated database or from another install
updated: 2026-12-24
source: nightly backups the space check refused unseen, and the scheduled jobs' log and retention (Chris, 2026-12-24); the S3 bucket for pictures (2026-11-27); backup.sh, restore.sh, scripts/compose.sh and server/src/migrations/README.md as of 2026-10-08; commits 2025-10-30..2026-10-06; the production hotfix of 2026-09-23 (backup on a deploy host); a failed scheduled backup and the disk peak measured on 2026-11-26; the full disk the nightly backup caused on 2026-11-27
paths:
  - backup.sh
  - restore.sh
  - scripts/compose.sh
  - scripts/load-env.sh
---
# Backing up and restoring a stack

The everyday commands are in the README ([Backup](../../README.md#backup), [Restore](../../README.md#restore)), the
background in [data-operations.md](../knowledge/data-operations.md#backups-and-restores). This is what an operator
needs beyond them.

## What a backup holds

`./backup.sh` writes `<name>.mongodump` and `<name>.influxdump`; `<name>` defaults to `backup-<date>_<time>`.

- The MongoDB dump: accounts, devices with their broker credentials, diary, plans, alarms, firmware builds, and the
  pictures and timelapses (GridFS bucket `imagedata`). `restore.sh` takes only the database `MONGODB_DATABASE` out
  of it.
- The InfluxDB backup: every reading, the daily summaries included (they live in the same bucket,
  `INFLUXDB_BUCKET`).
- **Not in it:** an S3 bucket the pictures are stored in (`S3_BUCKET`, [data.md](../knowledge/data.md)) - the dump
  then holds only what has not been moved yet. Back the bucket up with the provider's tools.
- **Not in it either:** the env file and `mqtts-ca.key`. Keep both beside the backup. Devices have the API address, the MQTT
  host and the MQTTS CA built into their firmware, so an install restored elsewhere has to answer at the same
  addresses and serve a certificate signed by the same CA ([mqtts-certificates.md](mqtts-certificates.md)).

## Options

| Command | What it does |
| --- | --- |
| `./backup.sh mongo`, `./backup.sh influx` | one database only. `mongodb` has to be running in any case, `influxdb` unless the argument is `mongo` |
| `BACKUP_FILENAME=<dir>/<name> ./backup.sh` | where the files go: a path prefix without extension, default the current directory |
| `BACKUP_RESERVE_GB=<n> ./backup.sh` | free space that has to remain beside the backup, default 5 |
| `./restore.sh <name>` | both files |
| `./restore.sh <name>.mongodump` (or `.influxdump`) | that one only |

The Mongo dump is streamed straight to the host. The InfluxDB backup has to be a directory in the container first;
`tar --remove-files` deletes each file there once it is streamed out, so the two copies never add up. The peak is the
InfluxDB file plus the Mongo dump (or plus one shard, if that is larger). Until 2026-12-24 the directory stayed until
the tar was complete, and the peak was twice the InfluxDB backup. A scheduled backup that keeps earlier files until
the new ones are written needs that on top of them, and a cleanup by age (`find -mtime +0`) keeps a manual backup
from the day before as well.

Before each step `backup.sh` estimates the size from the database (the data size of all MongoDB databases, the size
of InfluxDB's engine directory; the first is close to the real file, the second about half as much again, because the
backup is compressed) and stops with `not enough disk space` when the free space minus `BACKUP_RESERVE_GB` (default
5) would not hold it: a backup that runs the disk full takes down the databases of every stack on it
([data-operations.md](../knowledge/data-operations.md#disk-space)). On any failure it removes what it left in the
containers and its unfinished `*.partial` file, and ends with `BACKUP FAILED` on stderr; only complete files carry
the backup's name.

## On a deploy host

- Pass what the deploy passes: `TERPCONTROL_ENV_FILE=<env-file> COMPOSE_OPTIONS='<options>' ./backup.sh`. Without
  them the scripts read `./.env`, which a deploy never ships (its rsync excludes `.env` and `.env.*`), and may address
  another compose project than the running one.
- Write outside the deploy directory: `BACKUP_FILENAME=<backup-dir>/backup-$(date +%F_%H-%M-%S)`. The next deploy's
  `rsync --delete` removes every file there that the repository does not have, backups included.
  `upgrade-mongodb.sh` always writes its backup into the repository directory - move it out before the next deploy.
- A scheduled backup that runs from its own copy of `backup.sh` and `scripts/` outside the deploy directory is not
  refreshed by a deploy: copy both again from master when they change. A copy whose `load-env.sh` still exports the
  file through `xargs` (before December 2026) stops at its first line, or loads nothing, once a value holds a space or
  a quote. It happened with `CUSTOM_SCRIPT_TAG`: cron's output went nowhere, so the backup failed silently
  (2026-11-26). Today's reads the file line by line and stops only at a line it cannot read, naming its number. Check
  that the newest backup carries today's date.
- **Send a scheduled job's output to a file** (`>> <backup-dir>/backup.log 2>&1` at the end of the cron line). Cron
  mails it, and without a mail server on the host it drops it (`No MTA installed, discarding output` in cron's
  journal). So the space check refused 4 of 27 nightly backups before anybody noticed (found 2026-12-24). The signs: a
  run that ends after a second or two instead of minutes, and no dump of either database for that night, since a
  refused InfluxDB backup ends the script before the Mongo dump.
- **Kept dumps count against the space check**: it wants the size of InfluxDB's engine directory plus the reserve
  free beside them, and the need grows with the readings. When it starts to refuse, keep fewer dumps: the reserve is
  for what else writes to the disk meanwhile, and pictures moved to S3 shrink only the Mongo dump. Production went from
  four days of four-hourly Mongo dumps to two for that reason (`-mtime +1`; Chris, 2026-12-24), when the check still
  wanted twice the engine directory.
- `find -mtime +0` before a nightly backup spares last night's file (minutes short of 24 hours old) and deletes the one
  before. After a refused night, the next run therefore deletes the only InfluxDB dump left before it writes a new
  one: make one by hand first (`./backup.sh influx`).
- Production's scheduled jobs run the deploy directory's `backup.sh` (seen 2026-12-24), so a change reaches them with
  the next deploy, not with the merge.
- A tree from before 2026-09-18 (a hotfix on an old base) has a `backup.sh` that ignores `COMPOSE_OPTIONS`. Where the
  project name comes from a `-p` flag there, run `mongodump` in the container directly.

## A database value that is read in full

MongoDB and InfluxDB take their credentials, organisation and bucket only at their first setup. Until December 2026
the scripts cut a value in the env file at its first blank and dropped quotes and backslashes, so a database set up
through `./up.sh` with `"my secret"` has the password `my`. Read in full, that line no longer gets in, and no script
checks for it. The data is untouched: write the line with the value the database has - what stands before the first
blank, without quotes and backslashes - and run `./up.sh` again. The same goes for a `DOCKER_COMPOSE_NAME` that had no
effect because an apostrophe kept the scripts from loading the file: an empty stack starts beside the old one; take
the line out.

## Restoring

- `restore.sh` looks for both files and both containers before it replaces anything. With one of the two files gone,
  name the other with its extension.
- Stop the server first (`./stop.sh server`) and keep `mongodb` and `influxdb` running; `./up.sh` afterwards. The
  server migrates restored old data at its next start.
- `mongorestore --drop` drops only the collections the archive carries. A dump from before a migration, restored
  into a database that has been migrated since, therefore leaves the `migrations` record, the collections the
  migration built and its `legacy_*` copies beside the restored old ones. The server refuses to start on that and
  says what it found. The clean way is an empty database:

  ```sh
  ./down.sh --volumes        # throws away both databases of this stack
  ./up.sh mongodb influxdb   # the databases only
  # wait until `influx ping` in the influxdb container answers: it has no healthcheck and sets itself up after starting
  ./restore.sh <name>
  ./up.sh
  ```

  Only the databases: a server that has once started on the empty database records every migration as done, and the
  old data restored afterwards is then refused as stale. `--volumes` leaves external volumes
  (`DOCKER_*DATA_EXTERNAL=true`) alone; remove those by hand. Where the database cannot be emptied, what to drop is in
  [server/src/migrations/README.md](../../server/src/migrations/README.md#a-record-that-claims-more-than-the-database-holds).
- A backup of another install restores only into the same names: `MONGODB_DATABASE`, `INFLUXDB_ORG` and
  `INFLUXDB_BUCKET` must be that install's. The InfluxDB token is the target's own and may differ.
- Restored accounts keep their passwords, except the one `ADMINUSER_USERNAME` names: the server sets it to
  `ADMINUSER_PASSWORD` at every start.

## Raspberry Pi

The unofficial MongoDB image of the Pi setup does not work with these scripts. Back up its volumes by hand with the
stack stopped ([RASPBERRY-PI.md](../../RASPBERRY-PI.md)).
