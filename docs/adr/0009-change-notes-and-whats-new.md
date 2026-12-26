---
summary: Why every pull request that changes what a grower meets brings a change note in changelog/ in every language of the app, how the languages are kept in step, how a release finds a build's notes by commit, and where the app shows them (version picker, log lines, What's new for the app's own) - read before touching changelog/, scripts/changelog.mjs, the notes in the deploy, /news or the firmware on entries
updated: 2026-12-26
source: an update's "What changed" counted from the version installed before, not the last stable one, and the installed versions listed on the firmware card (Chris, 2026-12-26); notes in every language of the app, kept in step (Chris, 2026-12-24); the server and its hosting are internal (Chris, 2026-12-23); Chris (2026-12-17: changelog generated at build or deployment and found by commit sha, recorded by an agent hook in readable form, English, firmware versions and the selection logic unchanged, changes shown for alpha and beta builds too, app changes included, What's new as a notice and a page, one line per feature when several pull requests change it, the firmware back on log lines; later that day: What's new for the app only and short, an update's line opening everything since the last stable version, builds clickable); built the same day
paths:
  - changelog/**
  - scripts/changelog.mjs
  - server/src/modules/v1/news/**
---
# 0009 Change notes and What's new

Status: accepted

## Context

Release notes were written by hand after the fact. With the factory turning issues into pull requests, there are
too many changes for that. A grower choosing a firmware version saw only version names, and since the app rewrite
the log no longer said which firmware wrote a line. Firmware versions are `<sha>-<slug>` labels that cannot be
compared, and builds are not ordered by anything but when they were made.

## Decision

- **The pull request writes the note.** `changelog/<slug>.md`: front matter (`area`, `devices`, `type`,
  `important`, `action`) and one or two sentences from the grower's side, in English and every other language of
  the app. How to write one:
  [changelog/README.md](../../changelog/README.md). `scripts/changelog.mjs` is the only parser. The Stop hook
  `.claude/hooks/changelog.mjs` and the `changelog` job in `build.yml` refuse a branch that touches what a firmware
  release builds from (deploy.yml's shared and per-type filters, the build container included), `webapp/src/`,
  `webapp/public/`, `server/src/` or `shared-types/src/` without a note; `type: internal` is the way to say
  nothing changes for a grower, or nothing notable: only notable changes are told. What concerns running the
  server - migrations, `.env`, scripts - is internal too: What's new is read by the cloud's users. A note turned internal later is
  taken back at the next boot, from What's new and from every build. A firmware note names the firmware it is in
  (`devices`, mostly `all`); `plug` is the Plantalytix Socket, never the Tasmota smart sockets a device switches,
  and `check` refuses a note that mixes them up.
- **Every note in every language of the app** (Chris, 2026-12-24; until then English only): the translations stand in
  the same file, under `## de` and `## es`, so an edit has them in view and a diff shows them together.
  `changelog.mjs check` refuses a shown note without one, and an app language the notes do not know; `require` refuses
  a note whose English changed while a translation did not. It reads the branch commit by commit, because the usual
  slip is English reworked in review after the note was translated. CI checks out the merge alone and compares it
  with master; the hook, with the branch's commits at hand, sees the rest. Case and punctuation do not count as a
  change. A release and the server image take a note without a translation and show it in English: a branch merged on
  a check from before must not cost a build its notes or stop the image.
- **The English is what a note says; a translation is not news.** `ChangeNote.translations` holds the other languages,
  the client picks its reader's and falls back to English. Whether a note was reworded - to be published again,
  collected for a release, counted between two builds - is decided by the English, so a translation that comes later
  or is corrected changes no date and no unread count. Every boot gives the bundle's translations to the app's notes
  and to the notes on builds that say the same English words; a build older than a rewording keeps its English.
- **One feature, one note.** A later pull request on the same feature edits its note. A release collects the notes
  added **or modified** in its commit range, and every reader keeps one line per note id with the newest text.
- **Firmware notes travel with the build.** `deploy.yml`'s `detect` collects the notes changed between the last
  release that went through and this commit, per device type (`changelog.mjs firmware`), and hands them base64 to
  both firmware jobs. `dev-build.sh` attaches each type's notes to its build with `fgcli.py set-notes`
  (`PATCH /admin/firmwares/{id}` `changes`). A server that refuses or drops the field, a note that does not parse,
  and a release with no earlier release to count from (where every note ever written would ride along) all give
  builds without notes, not a failed release. The version name and which builds a device is offered are unchanged.
- **Changes that lead to a build** (`GET /devices/{id}/firmwares/{firmwareId}/changes`): the merged notes of every
  build of the class made after one build up to another, counted from where `since` says. `running` (the default):
  from the build the device runs to the chosen one (`newer`), or the other way round (`older`, what is lost) - the
  version picker, for any build it offers, alpha and beta included. `previous`: from the build the
  device ran before the update, as the update's line names it - what the update changed, also what went away where it
  went back to an older build (Chris, 2026-12-26; until then it counted from the last stable build, which told a
  device on test builds the same changes with every update and never that one was lost); without such a build of the
  class it is the build's own notes. `own`: the build's own notes. The answer names the two builds and
  what it counted from (`since`, `from`, `to`).
- **One view for firmware changes** (`webapp/src/ui/FirmwareChanges.tsx`): a word for what the list is - "What you
  get", "What you lose", "Since the version the device ran before" -, the builds it runs between, and the notes,
  important ones first. It stands under the version picker, and opens as a sheet from a log line: "What changed"
  on a finished update (`since=previous`), the build a line names (`since=own`). A build named in the view opens
  that build's own notes.
- **App notes travel with the server image.** `server/Dockerfile` bundles `area: app` notes into
  `changelog.json`; a boot publishes the notes it has not run before, or whose words changed (`changeNotes`,
  `publishedAt`). Notes published by one boot are one release.
- **What's new** (`GET /news`) is the app's changes only (Chris, 2026-12-17: the page grouped by release and
  audience read as too much): the app's releases of the last 90 days, at most 100, and the unread count counts
  their notes. The page lists them by day, a short row per note, the newest eight or so first. What firmware
  brought is read where the firmware is - on the update's line and in the version picker -, so no reader is told
  a build's notes as news. `preferences.newsSeenAt` is when the page was last read; the notice above Start counts
  what came after it, and an account that never read it counts from 2026-12-01 (`NEWS_SINCE`), or from when it
  was made where that is later.
- **Device lines name their build.** `entries.firmware` is `{ id, version, previousId }`, written by
  `EntryWriterService.writeDeviceLine` from the device's last reported build; the update-complete line carries the
  new build and the one before. Migration `040-builds-of-past-updates` names the two builds on the update lines
  written before, looked up by version or id in the device's class; other lines from before this have none. An
  update line stands in the grow diary and on Start's tail as a line of its own.
- **The firmware card lists what was installed** (Chris, 2026-12-26): "Installed versions", folded at first
  (`screens/devices/FirmwareInstalls.tsx`), holds the device's update lines, newest first, each with its version and
  "What changed" as in the diary (`useBuildChanges`). They are read only once unfolded, from `GET /entries` with
  `message` naming the key of the line; an install that was not an update from the cloud - over USB - wrote no line.
- **Notes written after the fact.** Changes that went live before this got notes later (from 2026-12-01 on), with
  `date` - when the change went live - and, for firmware, `commit`, the merge commit it went live with. An app note
  goes live in What's new at its `date`. A firmware note is never carried by a release (`changelog.mjs firmware`
  skips dated notes): at every boot the server attaches it once to the first build of each of its device types
  whose version starts with that commit's sha and whose files were uploaded (`FleetService.attachAfterTheFact`). A
  note lists several commits where a release failed for some types and a later one brought the change; where none
  made a build of the type, the note stays unattached and the boot logs it. Matching by commit and not by time, because firmware jobs queue: a build of
  an earlier merge can be made after a later one went live. A pull request that changes the words of a dated
  firmware note must drop `date` (`changelog.mjs require` refuses it otherwise; `commit` goes with it), so the next
  release carries the new text. A note two builds carry in the same words - releases that overlap, or one that
  catches up on a failed one - is told once: between two builds, what the earlier holds already is left out.

## Consequences

- Touching `build-fw.sh` and `fw-buildcontainer/` released every firmware variant with this change, as any change
  to them does.
- A note's file name is its id for good: renaming one makes it a new note (the release diff runs with
  `--no-renames`, so a renamed note is collected as added).
- Only push runs count as the release a range starts from. A manual run of master attaches the notes since the
  last push release, and the next push release attaches them again; a device that took the manual build is not
  told them twice, as the earlier build holds them already.
- A release whose `set-notes` fails after retrying is uploaded without notes, and the next release counts from it:
  those notes stay unattached. The firmware job's log says so.
- A wording fix to the English of a released app note shows again in What's new, a firmware note's with the next build: notes
  are changed for what growers notice.
- Notes are matched to builds by commit range, not by per-type history: a note naming a device type whose build was
  not made in that release is not shown for it. The paths a release builds and the `devices` a note names agree
  when the note is right.
- Notes in three languages are about three times as long, and a release passes them on in one argument: where they do
  not fit, `deploy.yml` passes on the English and the server's next boot adds the rest.
- A server started outside its image (`npm start`) has no bundle, and its What's new is empty.
- Going back to an older server image after a release that edited a note publishes the older words again as news,
  and the release after that the newer ones once more: a boot compares words, not ages.
- A manual run of a branch other than master attaches no notes; its notes are not master's, and the builds of master
  after it would list them.
- A dated firmware note may be given a missing `commit` or device type and keep its `date`: the boot attaches it
  where it is missing, and nobody is told it again. A build that holds it wrongly keeps it.
