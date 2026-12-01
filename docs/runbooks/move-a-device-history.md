---
summary: A device ran on another install for a while (a test stack, staging) and its readings, pictures and diary have to follow it back - what to copy, how ids are mapped, and the firmware trap
updated: 2026-12-01
source: a fridge moved back from staging to production after seven weeks (Chris, 2026-12-01); the firmware sent it straight back to staging
paths:
  - server/src/modules/device-protocol/**
---
# Moving a device's history from one install to another

Two installs migrated from the same old database share the derived ids of a device, its place, its plan, its grows
and its migrated rules (`server/src/migrations/ids.ts`), so most rows can be copied as they are. Everything is
keyed by `id`; insert only ids the target does not have, and drop `_id`.

## Before anything: the firmware

**A firmware build carries the server it talks to inside the image** ([device protocol](../device-protocol.md),
`registerWithCloud`). Never copy a build from the source install into the target, and never point the device's
`firmware.targetId` at one: the target then tells the device to install it, and the device reboots onto the source
install. It happened on 2026-12-01: staging's record still named the staging build, the device had already installed
production's stable build when it was switched, and copying the staging build "to keep it on what it runs" sent it
back to staging. What the device runs is what the **target** install recorded at the switch (`state.firmwareId`
after its registration), not what the source last saw.

## Settings the target pushes at the first connect

The target holds the device's state from when it left. At the first `fetch` it pushes its stored configuration, and
its plan engine applies a running plan's step. Decide with the owner which side's configuration, work modes, plan
state and alarm rules win **before** the device is switched; copying them after the connect does not reach the
device until its next `fetch` (a reboot or reconnect).

## What to copy (source → target), from the switch onward

The cut-off is the target's `state.lastSeenAt` of the device before it left; lines the source wrote before it are
the source's view of a device that was not there (offline alarms and the like).

| Data | Where | Mapping |
| --- | --- | --- |
| Readings | InfluxDB `status`, tag `device_id` | Flux query on the source, annotated CSV with `_start`/`_stop` dropped, piped into `influx write --format csv` on the target, a day at a time; compare `count()` on both |
| Diary and device lines | `entries` by `deviceId`/`spaceId` | `growId` and `cameraId` to the target's ids; leave out lines whose `alertId` is not copied |
| Alerts | `alerts` | `ruleId` of the always-on offline rule differs per install; `cameraId` |
| Settings history | `targetChanges` | none |
| Pictures and films | `media` rows + the bytes | `growId`, `cameraId`; the bytes first, rows after |
| Cameras | `cameras` | a Terp Cam re-reported at the switch already has a new row on the target: map onto it and copy `uid`, `secret`, `orientation` rather than inserting the source's row |

**Picture bytes:** each install keys its objects as its own `S3_PREFIX` + media id, usually with its own
credentials, even in a shared bucket ([data.md](../knowledge/data.md#gridfs-or-s3-pictures-films-and-exports)).
Copy each object with the source's credentials into the target's prefix with the target's (a one-off `node`
script in a container of the server image has `@aws-sdk/client-s3`), compare the size by HEAD, and skip the row of
an object that is missing. The orphan sweep deletes objects under a prefix that no row names, so insert the rows
soon after the copy.

## Done once

2026-12-01, Chris's development fridge, staging → production, everything from its switch to staging on 2026-10-11
21:24 UTC: about 8.1 million readings, about 14,800 stills and films (one staging timelapse had no object and was
left), 205 entries, 24 alerts and 17 target changes, with staging's settings and stopped plan taken over. Staging
and production keep their pictures in one bucket under prefixes of their own, with credentials of their own.
Production's rows of the device from before 2026-10-11, and what its old app wrote while the device was away
(stream errors of the RTSP camera, plan steps), were left as they were. The staging build first sent the device back to
staging; with the target set back to production's own build it registered again and kept that build, staging's
settings and the stopped plan.
