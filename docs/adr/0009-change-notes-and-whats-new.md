---
summary: Why every pull request that changes what a grower meets brings an English change note in changelog/, how a release finds a build's notes by commit, and where the app shows them (version picker, log lines, What's new) - read before touching changelog/, scripts/changelog.mjs, the notes in the deploy, /news or the firmware on entries
updated: 2026-12-17
source: Chris (2026-12-17: changelog generated at build or deployment and found by commit sha, recorded by an agent hook in readable form, English, firmware versions and the selection logic unchanged, changes shown for alpha and beta builds too, app changes included, What's new as a notice and a page, one line per feature when several pull requests change it, the firmware back on log lines); built the same day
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
  `important`, `action`) and one or two English sentences from the grower's side. How to write one:
  [changelog/README.md](../../changelog/README.md). `scripts/changelog.mjs` is the only parser. The Stop hook
  `.claude/hooks/changelog.mjs` and the `changelog` job in `build.yml` refuse a branch that touches what a firmware
  release builds from (deploy.yml's shared and per-type filters, the build container included), `webapp/src/`,
  `webapp/public/`, `server/src/` or `shared-types/src/` without a note; `type: internal` is the way to say
  nothing changes for a grower, or nothing notable: only notable changes are told. A note turned internal later is
  taken back at the next boot, from What's new and from every build. A firmware note names the firmware it is in
  (`devices`, mostly `all`); `plug` is the Plantalytix Socket, never the Tasmota smart sockets a device switches,
  and `check` refuses a note that mixes them up.
- **One feature, one note.** A later pull request on the same feature edits its note. A release collects the notes
  added **or modified** in its commit range, and every reader keeps one line per note id with the newest text.
- **Firmware notes travel with the build.** `deploy.yml`'s `detect` collects the notes changed between the last
  release that went through and this commit, per device type (`changelog.mjs firmware`), and hands them base64 to
  both firmware jobs. `dev-build.sh` attaches each type's notes to its build with `fgcli.py set-notes`
  (`PATCH /admin/firmwares/{id}` `changes`). A server that refuses or drops the field, a note that does not parse,
  and a release with no earlier release to count from (where every note ever written would ride along) all give
  builds without notes, not a failed release. The version name and which builds a device is offered are unchanged.
- **Changes between builds** (`GET /devices/{id}/firmwares/{firmwareId}/changes`): the merged notes of every build
  of the class made after the running one up to the chosen one (`newer`), or the other way round (`older`, what is
  lost). The app shows it in the version picker, for any build it offers, alpha and beta included.
- **App notes travel with the server image.** `server/Dockerfile` bundles `area: app` notes into
  `changelog.json`; a boot publishes the notes it has not run before, or whose words changed (`changeNotes`,
  `publishedAt`). Notes published by one boot are one release.
- **What's new** (`GET /news`): the app's releases and the firmware updates the reader's devices finished
  (the update-complete entry), with the notes between the two builds; 90 days, 100 items, and the unread count counts what they list. A step back to an older
  build is left out: what it took away is no news, and the version picker said it when the build was chosen.
  `preferences.newsSeenAt` is when the page was last read; the notice above Start counts what came after it, and
  an account that never read it counts from 2026-12-01 (`NEWS_SINCE`), or from when it was made where that is later.
  An update line's "What changed" link leads to its item, and the page says so where it lists none for it.
  The page tells a change once: updates of several devices that brought the same notes are one card, titled by
  whom the notes are for - "All devices", or the device types they name (`devices`, kept on each note of a build)
  - and only for notes from before they named types, by the reader's devices.
- **Device lines name their build.** `entries.firmware` is `{ id, version, previousId }`, written by
  `EntryWriterService.writeDeviceLine` from the device's last reported build; the update-complete line carries the
  new build and the one before. Migration `040-builds-of-past-updates` names the two builds on the update lines
  written before, looked up by version or id in the device's class; other lines from before this have none. An
  update line stands in the grow diary and on Start's tail as a line of its own.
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
- A wording fix to a released note shows again in What's new and with the next build: notes are changed for what
  growers notice.
- Notes are matched to builds by commit range, not by per-type history: a note naming a device type whose build was
  not made in that release is not shown for it. The paths a release builds and the `devices` a note names agree
  when the note is right.
- A server started outside its image (`npm start`) has no bundle and lists firmware updates only.
- Going back to an older server image after a release that edited a note publishes the older words again as news,
  and the release after that the newer ones once more: a boot compares words, not ages.
- A manual run of a branch other than master attaches no notes; its notes are not master's, and the builds of master
  after it would list them.
- A dated firmware note may be given a missing `commit` or device type and keep its `date`: the boot attaches it
  where it is missing, and nobody is told it again. A build that holds it wrongly keeps it.
