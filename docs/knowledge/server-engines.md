---
summary: What the server does on its own and for a device, and the rules behind it - alarms and notifications, device settings and plans, tasks and commands, the read models screens judge by
updated: 2026-12-31
source: alarms rest while regulation is off (Chris, 2026-12-31); a silence is no part of an alarm's duration (Chris, 2026-12-24); the later of two settings copies wins after an offline change (Chris, 2026-12-17); the focused critic's list after the eleventh walk's fix round built - a plan step ending a germination as its button does, a nudged spell ending on its climate, a plan started for the place's lead grow, a preset that only named the figures taken back (the redesign session's fix round of 2026-11-16, questions 86 to 88 settled by the session); the eleventh whole-app walk's lists built - a plan step without figures moves no band, an undo puts the bands back, a germination from no name ends on Sämling, a plan's own grow, a line for a climate over the standing phase (the redesign session's fix round of 2026-11-16; Sämling: Chris, 2026-11-16); the tenth whole-app walk's lists built - every climate written moves the place's bands by one way, a spell ended on the climate it came from, a device in a place where no climate was written without bands, a silence across a whole window (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a place's bands follow the climate written, an alarm line every grow's there, a silence stamped at the pass, one silence of split alerts, a device moved away silent (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - germination judged by the place, a silence from its last sample, "back after" from the silence (the redesign session's fix round of 2026-11-15); the seventh whole-app walk's lists built - stage rules by what a device measures (the redesign session's fix round of 2026-11-15); the sixth whole-app walk's lists built - excursions after a silence, a climate only into the sections a document carries (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - an alarm ending during maintenance, a silence's seconds, an awaited climate from a grow's phase, excursions from the samples, Verlauf's stretches across its edges, today's done tasks (the redesign session's fix round of 2026-11-14); a climate that waits for a device's first settings, an alarm's firings beside the tail (the redesign session's fix round after the fourth whole-app walk, 2026-11-14); a plan step without a preset clears the preset's name, built as Chris answered (the third whole-app walk's fix round, 2026-11-14); a target changed by hand clears the preset's name (Chris, 2026-11-14); the climate preset a device was put on, kept (the redesign session's fix round of 2026-11-14); no night shorter than a minute, alarm limits that contradict each other refused (the redesign session's final fix round, second part, 2026-11-13); regulation off as a stretch of the day, a device's rules counted on their page (the redesign session's final fix round, 2026-11-13); Verlauf's eighth list - the interval pooled and bounded, four and a half of them, one verdict carried by the answer (the redesign session of 2026-11-13, not Chris); Verlauf's seventh list - a silence by the interval the device was keeping (the redesign session of 2026-11-13, not Chris); a device heard by any of its fields (the redesign session of 2026-11-13, after Verlauf's sixth walk); Chris (fridge tuning and germination, 2026-10-01..04); app-rewrite sessions and their critics 2026-09..10; commit history up to #141 (2026-10-07); codebase cleanup (2026-10-08); checked against the code on 2026-10-08; the diary read of the navigation redesign (2026-11-12); the redesign session of 2026-11-12, a pending switch read as the firmware reads it included; the Timeline's step, extremes and named window (the redesign session of 2026-11-12, measured on a session stack); Verlauf's walk and its fixes (the redesign session of 2026-11-12); alerts listed by when they ended: the redesign session's clearing-up round of 2026-11-13; the report's count of entries (the redesign session after its critic's walk of the clearing-up round, 2026-11-13)
paths:
  - server/src/modules/alarm/**
  - server/src/modules/v1/notification/**
  - server/src/modules/device-protocol/**
  - server/src/modules/v1/plan/**
  - server/src/modules/v1/phase/**
  - server/src/modules/v1/device/**
  - server/src/modules/v1/space/**
  - server/src/modules/v1/timeline/**
  - server/src/modules/v1/diary/**
  - server/src/modules/v1/overview/**
  - shared-types/src/v1/configuration-fields.ts
  - shared-types/src/v1/climate-presets.ts
  - shared-types/src/v1/alert-routing.ts
  - shared-types/src/v1/alarm-figures.ts
  - shared-types/src/v1/called.ts
  - shared-types/src/v1/plan-clock.ts
---
# Server engines

The work the server does without a person asking, and the answers built on it. How the server is put together -
process, configuration, the contract, sessions, access, media serving - is in [server.md](server.md); cameras, the
poller and timelapses in [terp-cam.md](terp-cam.md); the stored data in [data.md](data.md); what a device sends in
[the device protocol](../device-protocol.md). Decisions behind the engines: times of day on the wall clock
([ADR 0005](../adr/0005-device-times-on-the-wall-clock.md)), day and night by the device's clock
([ADR 0006](../adr/0006-day-and-night-by-the-device-clock.md)), germination
([ADR 0007](../adr/0007-germination-in-the-dark.md)).

## Alarms and notifications
- `modules/alarm/`: the engine judges each sample against the device's rules under a per-device lock and keeps the
  episode in `alarmRules.state`, so a rule with a long `forSeconds` (a fridge allowed to cool for an hour) survives a
  restart.
- A device's rules are listed a page at a time with `counts` over all of them - total, on, raised - so a screen
  that counts them does not count a page (`AlarmRuleService.counts`; Steuerung said "100 Regeln" of 110).
- A rule rings above `upper` and below `lower`, so one whose lower limit is not below its upper one would ring at
  every value: it is refused on create and on an update that brings a `watch`, 422 `limits_contradict`
  (`refuseContradiction`, `alarm-rule.service.ts`; the redesign session of 2026-11-13, after "über 70, unter 80"
  fired at once).
- **A rule holds no figure that keeps it from ever firing** (`shared-types/src/v1/alarm-figures.ts`, the one table
  the sheet and the server refuse by): each reading's limits between what a tent, a fridge or an unheated room can
  read, an output's on the scale its series carries, `forSeconds` up to a day, `repeatSeconds` up to a week, neither
  negative. Outside it: 400 `validation_failed`, `too_big` / `too_small` per field, as a target is refused. A figure
  sent as it is stored passes, since the sheet sends a rule whole and older rules hold odd ones. A rule's name is
  never blank (400 on create and update); the sheet names one saved without after what it watches (`nameOf`,
  `alarms/rules.ts`).
- **Readings a device kept while it was offline are judged by their own time** (`AlarmEngineService.onSample`,
  `isReplayed`): how long a value was out of bounds, and when an episode began and ended, come from the readings'
  stamps, not from their arrival, which is seconds for hours of them. **An alarm that is already over when they
  arrive goes to the diary and Meldungen only** - no push, mail, Telegram or webhook (Chris, 2026-12-22). One that
  still holds at the first current reading is said then, once, with "seit" and its start; until then its rule
  carries `state.untold`. **An alarm people know of is not told "over" by the buffer**: one good reading in it says
  nothing about now, and "over" went out for a tent that had long been out again.
  Its end is written to the record at its own time, and the rule keeps the alert's id in `state.endHeld` - stored, so
  a restart in between changes nothing - until a reading decides (`confirmEnd`):
  - **In the band, and current**: it is said then.
  - **Out of the band within `GAP_MS` (10 min) of the end**, in the buffer or after it: the alert is opened again
    (`AlertService.reopen`, which takes the diary's "over" line back) and goes on as one, without a second patience.
  - **Out of the band later than that**: the end was one and stays in the record. The next alarm rings after its own
    patience and takes the place of the "over"; it says "neu seit" with its start, or whoever still waits would read a
    repeat of the first. If the reading is back before that one rings, the "over" is said after all. Before this, a
    warning that does not repeat was silent for good when the tent was too warm again hours later.
  A device that never comes back leaves the end in the record and nobody told; switching the rule off, pointing it at
  another reading or a rest in germination drops the message.
- **What counts as out of the buffer** (`isReplayed`): a reading more than 15 s older than the device's readings
  usually are when they arrive steadily one after the other, so a clock that is slow or fast does not matter, and times
  out of the buffer are put right by how far it is off. That usual age moves only after six steady readings in a row:
  a bad link can let a buffer out one message at a time for a moment, and its age is then no clock's. The drawback: once
  a fast clock is put right on a link with uneven delays, an alarm can wait for minutes, until two readings in a row are
  equally old. Moving it for six readings within 15 s of each other as well was tried and does not hold: the first
  messages of a trickling buffer that come at once still fall into that span, and the rest of it is taken for now.
  The usual age is in memory only: after a restart it is learned from the first two readings that are equally old, and
  until then a buffer from a fast clock is recognised only where it is older than that clock is ahead.
- **Time without readings does not count towards `forSeconds`** (`acrossSilence`; Chris, 2026-12-24). A silence
  longer than `VALUE_AGE.liveSeconds` (2 min) moves the start of the duration by its own length, so what was measured
  before and after it adds up; from `GAP_MS` (10 min) on the duration starts again. The same holds where a restarted
  server reads the duration back from the stored series. Before, a rule with 10 minutes of patience rang under
  4 minutes after a device came back from a 6-minute firmware update.
- The health loop (`alarm-health.service.ts`, every 60 s) raises what no reading reports: the `offline` rule every
  device carries (critical, repeating every 30 min) and a camera's stale warning (on unless the camera turns it off).
  Silence counts from `heardAt`, the later of `state.lastSeenAt` and the newest stored sample
  (`shared-types/src/v1/value-age.ts`; the app dates a device row by the same rule), because migrated `lastSeenAt`
  stamps lag - and from the sample where the note was taken within `RECEIPT_SECONDS` (5 s) after it, the message
  that carried it arriving: the device stamps a sample in whole seconds by its clock, the cloud its note by its own,
  and 17:43:59 and 17:44:00 had Start and Meldungen date one silence a minute apart (the eighth whole-app walk). The
  store is asked from that much before the note. A verdict's alert is stamped at the pass whose moment its seconds
  are counted to (`onVerdict` hands it to `turn`), so its start, `startedAt` less `value`, is that last sample: stamped
  when the write came, a second later, a last word in a minute's final second split the minute again (the ninth
  walk). The newest samples are read one device at a time within a budget ([data.md](data.md), InfluxDB); a
  device that could not be asked keeps its state and is never called offline for that.
- Maintenance holds a device's raises and repeats for the window (`state.maintenanceUntil`) plus
  `MAINTENANCE_SETTLE_SECONDS` (10 min, `shared-types/src/v1/maintenance.ts`). A visit entry starts 15 minutes of it
  on every device in the space; a window is stored before it is published. It holds what is said, not an episode
  ending: an alert whose reading comes back in band during the hold ends then, with its true length and its diary
  line, and nothing is sent (`settle(…, told = false)`; the fifth whole-app walk found an alert open over a good
  reading until the settle ran out, recorded 27 minutes long for 18). A silence's raise line carries its seconds
  after the rounded span (`…, last heard 11 min ago, silent=700.25`), from which the diary dates when the device fell
  silent as Meldungen does from the alert's `value`; lines from before are read by their span
  (`webapp/src/i18n/alarm-line.ts`). Its end line, "…, back after 1 h 41 min", counts from when the silence began -
  the alert's start less that `value` - and not from the alert, which is raised ten minutes in: "back after 2 min"
  of a twelve-minute silence understated every outage (the eighth whole-app walk). Silencing a rule only stops the sending -
  it still opens alerts and writes lines.
- **While regulation is off, nearly every alarm rests** (Chris, 2026-12-31): nothing holds a climate then, so a reading
  or an output out of its band is no fault, whoever wrote the rule. `restsWhileOff`
  (`shared-types/src/v1/climate-presets.ts`) rests all but two: the `offline` rule, and one watching CO2 from above
  - a stuck valve lets gas out whether or not anything regulates, and that is dangerous to people (the exception
  is the building agent's choice, Chris named temperature and humidity "etc."). A CO2 rule with both limits goes on with
  the upper one alone (`watchNow`), and an episode open on the lower one goes quiet (`beganOnRestingSide`). It works as the rest in germination
  below does: nothing is written on the rule, an open episode goes quiet with `rested` and no all-clear - at once when
  the switch is saved (`regulationStopped`), at the next reading when it was the device's own menu -, and `forSeconds`
  starts anew once regulation is on. Off is the place's too (`germinationOf` answers `workmode: 'off'`): a lamp module,
  a fan or a socket rests where every controller and fridge module of its place is off, but not a Plantalytix Socket or
  an AIR fan that goes on holding a reading by itself (`holdsItself`); a plug's own work mode `off` says nothing of the
  place. What counts is the stored document: switched off while its controller is offline, the place rests although the
  controller regulates on until it is back, and what a device kept while offline is judged by the mode of now, so one
  switched on again before it reconnects can raise an alarm from the time it was off (both accepted in the review of
  #358, 2026-12-31). A rested episode writes `message-alarm-rested` into the diary, which would otherwise show the
  alarm as open for good. The rules page carries it as
  `regulationOff`.
- Germination rewrites no rule: at every sample the engine asks `restsNow` and `watchNow`
  (`shared-types/src/v1/climate-presets.ts`), so the stage's own "too humid" rests, or watches at germination's 90 %,
  only while the place germinates. Germination is the place's, not the device's (`germinationOf`, read by
  `germinationHere`, `modules/alarm/place-germination.ts`): a controller or fridge module goes by its own work mode
  and choices, a lamp module, a fan or a socket by those of the controller or fridge module of its place that is in
  `breed` - a lamp module's "too humid" fired beside a germinating controller while the switch said it rested (the
  eighth whole-app walk) -, and in a place with no device that has a work mode, a fan by the germination climate it
  was put on (`appliedClimate.stage`). The rules page carries the same judgement (`AlarmRulePage.germination`), which
  the cards read. The hourly plan re-send cannot undo that and nothing is put back afterwards;
  `GerminationAlarmsService` applies a saved choice at once rather than at the next reading, to every device of the
  place. What rests and why: ADR 0007.
- A stage writes its bands on every device of the place (`StageAlarmsService.applyStage`), but only those the device
  can measure: a fan and a lamp module report temperature and humidity and no CO2 (device-protocol.md, 5.4), so they
  get no "CO₂ too high", and one written before is taken away with the next stage (the seventh whole-app walk found it
  on a lamp module claimed into a place in flower). Its "CO₂ too high" rings above `CO2_ALARM_PPM` (8000 ppm, Chris,
  2026-12-04 in #244): a fridge's morning surplus is far above any target, and a warning every morning for it was
  noise. `038-co2-alarm-at-8000` moved stage rules still at 1500; a grower's own lines keep their limit.
- **A place's bands follow the climate written there, by one way** (the redesign session of 2026-11-15, after the
  ninth whole-app walk, and after the tenth, which found a Steuerung preset, "Blüte · jetzt" over a grow recorded in
  Blüte and "Keimung beenden" each writing a climate and leaving another stage's bands; ADR 0001, "One phase
  writer"): every write of a device's settings goes through `DeviceConfigurationService.store`, and a write that puts
  the device on a climate moves the bands of every device standing in its place to that climate there
  (`climateWritten`, `StageAlarms.followClimate`) - a preset taken under Steuerung (the configuration `PUT` that names
  one), a phase with its climate, the stage the grow already stands in included, a preset applied to a place - the
  claim's step -, a plan step that writes a climate with a grow there or without, and a climate waiting for a
  device's first settings (`awaitClimate`). No caller moves a band of its own. **A plan step writes a climate only
  where it writes figures** - targets or light hours - or a dark stage (`climateOf`, `plan-engine.service.ts`; the
  redesign session of 2026-11-16, after the eleventh whole-app walk found a step "Blüte · schreibt nichts" putting
  Blüte's bands under Veg's targets and its hourly re-send undoing a climate written since): its preset where it names
  one, else its stage (`applied: null`); a step that writes nothing but a stage that is not dark leaves the name and
  the bands (`applied` left out), and so does its re-send. **A plan step that ends a germination ends it as "Keimung
  beenden" does** (`endsBare`, `device-configuration.service.ts`; the redesign session of 2026-11-16, after its
  focused critic saw "Keimung · 3 Tage → Sämling", both steps without figures, keep germination's "Zu kalt unter
  20 °C · Kritisch" over a lit day and fire it at the 20 °C night target): a step that writes nothing but a stage, or
  nothing, ending a germination puts the device on the climate the spell came from, else on "Sämling · mit Licht" -
  figures, name and bands; one with figures writes its own climate. A drying spell ended by such a step gives the
  figures, name and bands from before back too, except by a curing step: what dried goes into jars, so that keeps the
  drying room's figures and bands and lights nothing. **Taking a save back puts the bands back** (the same session; the walk found "Widerrufen" of a preset over
  unnamed targets leaving the preset's bands): a save that moved them answers the climate they followed before
  (`bandsBefore`, `StageAlarms.climateHere`, the one most of the place's devices carry), and its undo sends it back as
  `bands`, which decides over `preset` - that climate's bands again, or none (`leaveClimate`) where there were none.
  Steuerung's preset undo does so - also of a preset whose figures already stood, which named them and moved the
  bands, and whose undo sends `preset: null` where none had named them -, and so does the undo of a climate written
  over the phase a grow stands in, which
  reads the climate from the controller's rules before the write (`rulesClimate`). A spell ended by its own button -
  "Keimung beenden", "Trocknung beenden" - ends on the climate it came from: the name the device had when the spell
  began is kept with the figures (`climateBeforeSpell`) and comes back with them, and the bands follow it ("Veg"
  before a germination is "Veg" after it; `namedAfter`; a spell begun at the device's own menu keeps the name too, where
  there is one, `climateBefore`). **Where no climate had a name before it**, a germination begun
  through the cloud ends on "Sämling · mit Licht" - its figures merged in by `store`, its name and its bands (Chris,
  2026-11-16, question 81) - and a drying spell gives the figures back and drops the stage bands until a climate is
  written (the session's analogue). **A spell nudged by hand while it ran ends the same way**, on the climate it came
  from (the same session, after its focused critic: the end throws the spell's figures away anyway); what it put
  aside is let go only when it ends, so neither a figure changed by hand nor a step's re-send forgets it. A
  germination switched off and on again is still the same spell (`inSpell` reads the base mode). Ended while it is
  switched off, it is over with that write: figures, name and bands are back before the device is switched on
  again - the figures from before also where no climate had a name, not "Sämling · mit Licht". The device's control says what ending puts
  it on (`control.endsOn`, `spellEndsOn`), and the end sheet says it before the tap. **A spell ended at the device's own
  menu ends the same way**: the menu changes the work mode and nothing else, so the figures the spell wrote over, the
  climate's name and the bands come back from what the cloud kept, and go to the device (`endedAtMenu`,
  `DeviceConfigurationService.endedAtDevice`). Where nothing had a name, only the rules the spell itself put there go
  (`StageAlarms.leaveSpell`): a drying tried at the menu put none, and once took every stage rule of the place with
  it, a grower's changes included. A figure the same document moved stays the grower's, and a germination
  no climate had a name before gets its night back but no "Sämling", which nobody chose there. "Off" at the menu only
  pauses a drying spell (`inDrying`): dry - off - dry goes on at 18 °C, and any mode that regulates ends it; the app's
  own off ends it at once. A device left at a drying room's figures before the server did this is not put right by
  itself, since what it held is gone: it needs a climate. A stage only recorded, a figure changed by hand and its undo,
  any other setting changed at the menu, a correction and a withdrawal move none -
  but a germination or a drying
  recorded over a place that already runs that mode, set at the device, takes its bands, since that is the climate
  in force (`runsItsMode`). A device put into a place takes the stage its neighbours' bands come from, else the phase
  of the grow standing there longest, else - no climate was written there - drops the stage bands it brought
  (`restateThresholds`, `stageOf`, `dropStage`): a fan claimed "An einem neuen Ort" had first been joined to a tent
  in flower and watched its empty place for 60 %. Which stage that is the rules say themselves (`presetId`,
  `stage[:preset]`, `presetIdOf` / `stageOfPresetId` in `climate-presets.ts`), which is what Steuerung › Alarme heads
  them by. **An alarm's line is the place's**: it names no grow (`AlertService`), and every grow standing
  in the place reads it for the hours it stood there - its diary, Start's "Zuletzt" of it, its export (`linesOfGrow`,
  `diary-entries.ts`); a line from before named the grow begun last there and is read the same way.
- An alert is the record of an episode: it keeps its severity (changing a rule re-grades open alerts only) and a copy
  of the rule's name and watch (`watched`); deleting or disabling a rule, and removing a camera, closes its open alert
  quietly and keeps the rest - nothing would ever close it otherwise, since the engine skips disabled rules and the
  health loop listed cameras only. Giving a device up deletes its alerts and its camera's: the previous owner's bell
  would keep the open one for good, and the next owner would inherit the history. **An open alert stands where its
  device stands** (the redesign session of 2026-11-13; ADR 0001, "Places, rooms and where a device stood"): the
  engine raises it with the device's `spaceId`, and `DevicesService.place` - the one writer of where a device
  stands - moves the device's open alerts along (`CamerasService.update` for a camera moved by itself), so the
  inbox, Start, a place's page and Verlauf, which read by `spaceId`, need no second rule, and a repeat or an
  all-clear goes to the people of the place it stands in now. One that is over keeps its `spaceId`. Access follows
  (`AlertInboxService.subjectOf`): an open alert is its device's or camera's, one that is over is the place's it
  happened in; `GET /alerts?deviceId=` holds a member to the places they see; the unfiltered inbox adds the
  alerts without a place of the caller's own devices and cameras. `Alert.spaceName` is the place's name as it
  is now, an ended place's too. **What is over is listed by when it ended** (the redesign session of
  2026-11-13): `GET /v1/alerts?open=false` sorts and pages by `resolvedAt`, then `id`, so the inbox's "Vorbei"
  is in the order of its label beyond the first page; `open=true` and a list without `open` stay by `startedAt`
  (`AlertInboxService.list`; the cursor keeps its shape). A person deletes an alert that is
  over (`DELETE /v1/alerts/{id}`, `manage` on its subject); an open one is refused (409 `alert_open`). Migration
  `024-orphaned-alerts` cleared what the old paths had left.
- A rule either carries its own e-mail or webhook (`delivery.custom`: `{{placeholder}}` templates in
  `utils/webhookTemplate.ts`, trigger and resolve targets split by `|`, optionally called through the device's tunnel
  to reach a home network; a failure becomes a `message-alarm-webhook-error` line) or is routed by the person's
  settings: `alertCategory` sends critical to `alerts`, warning to `warnings`, info nowhere.
- **Whoever judges does not wait for whoever is told** (the audit of 2026-12-22): a receiver that does not answer
  costs its own message and nothing else. `AlarmDeliveryService.deliver` returns at once and keeps only what one rule
  or camera says in order, the all-clear after its alarm; what has stood in that line for ten minutes is dropped where
  a newer one waits behind it, so the last word is always said. `NotificationService` asks a person's channels, and the
  people of an alert, beside each other, and so does the task announcer. The plan engine sends its mail and its ask to
  confirm the same way (whether an ask is settled depends on who is being kept quiet, not on what became of the
  message). A device or camera whose judging fails does not end
  the pass; devices are counted as `unjudged`, a camera leaves the pass counted as failed.
- **A message nobody waits for is handed to `sendOut`** (`common/outgoing-messages.ts`): its alarm or step is already
  written down as said, so nothing would send it again. A stop waits up to 25 s for those on their way, before the
  tunnels and the database go, and logs the ones it leaves behind.
- **Every message has a limit, and a new sender needs one too.** Push, webhooks and Telegram: 10 s for the whole answer
  (`ANSWER_WITHIN_MS`, `common/answer-limit.ts`). A webhook through the tunnel: 5 min, most of it for its turn behind a
  camera; once it has the tunnel, 30 s without traffic end it. The mail server: 30 s of silence at any step, 2 min a
  mail (`mail.service.ts`). `web-push`'s own `timeout` is not enough: it starts over with every byte, and an answer cut
  off halfway never settles its promise. Because alarms go out beside each other - a whole fleet at once when the
  broker was away - mail takes 5 connections at a time, with 2 more for the mails about an account's access, the
  Telegram bot sends 3 messages, and an account gets 5 pushes at a time and 30 s for all of them. An account keeps 100
  push subscriptions; the oldest goes for a new one, and that browser's switch in the app stays on all the same.
- **A notification is written in the account's language** (Chris, 2026-12-22; `preferences.locale`, times in
  `preferences.timezone`), each person of a place in their own, a rule's own mail and a plan's mails in the device
  owner's. It names the place, the rule and the device as the app does and gives a figure with its unit, never an id:
  "Zelt 1: Zu warm" / "Temperatur 32,5 °C · über 31 °C · Controller". The server's few words are in
  `server/src/common/v1/words.ts`, which `server-words.spec.ts` holds to the webapp's catalogues; what a thing is
  called - the rule's title, "Kompressor" on a fridge - is decided in `shared-types/src/v1/called.ts` for both. A
  message is a function of its reader (`News.words`, `notification.types.ts`) that `NotificationService` calls per
  account; `NamesService` looks the names up. A webhook's fields and `{{placeholders}}` are a contract with somebody's
  automation and stay as they are: only `title` and `body`, the text for people, follow the language.
- A webhook switched on is given no row of the grid by itself - it may drive something at home -, and its card says
  so, as the other channels' cards do.
- The routing rules the alarm screens state too are `shared-types/src/v1/alert-routing.ts`, so a change there reaches
  both: `alertCategory`; `silenceOf` (a mute holds back everything, quiet hours never a critical alarm), with
  `inQuietWindow` on the account's clock; the 30-minute repeat a critical rule is written with; the mail floor (at
  most one mail per rule every 5 minutes, for a rule's own mail delivery only).
- What concerns a grow is told to the people of the places it stands in; its owner is told only while they are one of
  them, or while some of it stands in no place (`RecipientsService.forGrow`). A guest whose access ended hears nothing
  more about the grow they left in a host's place, and a task given to them goes to the
  people of the place (builder's reading of Chris's rule of 2026-12-22, ADR 0001, "Access").
- The login address gets nothing unless the person asks: `POST /v1/me/email-alarms` routes to it in one tap. Channels
  (mail, webhook, Web Push, one Telegram bot per install) are off until configured; a Telegram reply under a message
  about an alert or a task becomes a diary entry - text only. Anything else a linked chat sends (a message of its own,
  a reply to the bot's own answers, a picture) gets a hint saying so rather than silence; the link message once
  promised "reply to anything" and the replies vanished. An unlinked chat gets no answer.
- Alarm lines are stored composed, in English, in `message.params`: a wording change never reaches old lines.

## Device settings and plans
- The settings document is the device's own: the server keeps a copy and decides only the work mode, the per-type
  rules and per-field limits (`work-modes.ts`, `class-rules.ts`, `configuration-fields.ts`, `document-figures.ts` in
  `modules/device-protocol/`). **A figure a person writes is held to the range Steuerung offers** -
  `TARGET_RANGES` in `shared-types/src/v1/configuration-fields.ts` for the temperatures, humidities, the CO2 target
  and the light limit, not the firmware's wider ranges - and refused outside it, 400 `validation_failed` with
  `too_big` / `too_small` per field, on the targets and the plan's step alike (`asSetByHand`,
  `document-figures.ts`; the redesign session of 2026-11-13): nothing clamps a hand's figure; a figure the device
  already holds and what the server writes itself (presets, drying) are not held to it again. A save answers what
  was stored, not what the device runs. It keeps the figures the
  current work mode does not use (`idle-figures.ts`); drying and germination remember what to return to, and one
  function says what is put aside and what comes back for every write, the app's and the menu's, however the two follow
  on each other (`spellTurn`, `dark-spells.ts`): a figure the write brings itself stands, every other comes back - with
  each spell settling its own, drying, then germination, then light left the drying room's day, CO₂ and a lamp at 0 %.
  An AIR fan has no work mode; put on a drying or germination climate with its place, it keeps what it held before
  (`beforeDrying`, `keptByAFan`) and gets it back when the place's controller or fridge leaves the dark, or when the
  fan leaves the place (`lampsFollow`), unless it was given another climate or changed by hand since. In a place without
  such a device the climate stays the fan's. Switched off at the menu while it dries, a device keeps its place's lamp
  modules dark (`darkIn`). Which modes end germination and get the night from before it back is
  `SCHEDULED_MODES` in `day-night.ts`, the modes with a day and a night: a mode added there changes how germination
  ends too. **One write of a device at a time** (`store`, `inTurn`): each reads the document, changes it and stores the whole of it,
  so of two at the same moment one was lost; what a device uploads and what a `fetch` is answered take their turn too. A person's save writes one diary line naming what moved, a save that
  moves nothing writes none; regulation going off or coming on is written down whoever did it - a phase, a plan step,
  the menu (`writeRegulation`) -, since the diary tells the time between the two as one stretch. A light
  window is named whole when either of its times moved - `daynight.day`/`night`, or a LIGHT's own `day`/`night` at
  the top of its document - since one time alone says nothing of 24 hours or none (`withScheduleWhole`). The line's
  parameters are the figures, the work mode where it decides what a figure is (a drying room's or a germination's,
  and a smart socket's, whose `usedaynight` means own switch points at night or, dosing CO2, dosing by day only;
  empty otherwise) and the device's type, because a place can hold something else on another type: a smart socket's
  `daynight` times are when its switch points by night take over, no lamp's. Lines from before carry only the
  figures, or the figures and the mode.
- A person changes figures one at a time with `PATCH /v1/devices/{id}/configuration` and `set`; the table per type,
  with the ranges the server holds them to, is `shared-types/src/v1/configuration-fields.ts` (a choice the firmware
  keeps as a number, such as an AIR's fan mode, is written as its code; the keys are in
  [device protocol §7.1](../device-protocol.md#71-keys-per-hardware-type)). The targets have a write of their own.
- A fridge's document is held to figures nobody sets any more on every write, its own upload included
  (`class-rules.ts`): the dehumidifier tuned from the humidity of the half it holds - below 55 % short runs from the
  target itself, from 55 % a 5-point band - the day gliding into the night, no CO2 at sunset, at least 240 s of
  compressor rest. Plan steps and templates carry none of them (`019-work-modes` cleared the stored ones), the diary
  line never names them (`HIDDEN_FIGURES`), and a controller keeps its own tuning.
- The cloud never invents a first settings document: with `configuration: null` a preset passes the device by and a
  plan with settings is refused (422 `device_sent_no_settings`); a plan for a document that states no targets, such
  as a LIGHT's, is refused with 422 `device_states_no_climate` - the document decides, not the type (`PlanService`).
  Since #141 (2026-10-07) a device sends its running settings with every `fetch`, and the server keeps them while
  it holds none. Otherwise, since 2026-12-17 (Chris), the later copy wins as a whole: the device's where its
  `configuration_age` dates a change it made offline after `configurationChangedAt`, the cloud's in every other case
  ([device-protocol.md 5.3](../device-protocol.md#53-fetch--what-a-device-asks-for-when-it-connects)). Every write
  that changes the stored document moves `configurationChangedAt`; one that leaves it as it was, such as the plan's
  hourly re-send, does not.
- Presets are the table in `shared-types/src/v1/climate-presets.ts`; curing has no row and writes nothing. Plan steps
  and presets merge inside each section, so a figure a step leaves out keeps the controller's value. The plan engine
  re-sends the running step at most hourly, so a step carries only the figures it shows, its light hours keep the
  device's on-time unless the step names one (`plan-steps.ts`), and a client setting figures by hand over a running
  plan pauses it first. **The engine writes a plan only where it still stands as it read it** (`storeWhereItStood`,
  `stands`): a pass walks every plan and sends mail in between, and its write put a plan paused meanwhile back to
  running, or a step over a climate just chosen. **The last step reaches a device that was offline over the plan's
  end**: it is stored for the device before the plan ends or waits, and the device fetches it when it is back; every
  other step is still held until its device answers. A task's line is checked before the plan moves on
  (`requireWritable`), so a refused entry leaves the step waiting. **A plan moves the grow it was started for** (`plans.growId`, served as `Plan.growId`; the
  redesign session of 2026-11-16, after the eleventh whole-app walk found "Hier weitermachen" putting a grow begun
  beside the plan's into its stage): started afresh it takes the grow the start asked for (`growId` on a `resume` or
  `goto` of a plan at rest: the place's lead grow, which the plan screen names before the tap) while that stands
  where its device stands, else the place's lead by the rule every screen follows - the grow standing there longest,
  its placement there begun first (`leadGrowIn`; the focused critic after the eleventh walk's fix round saw a plan
  move a day-old seedling into flower, the one begun last) -, and its steps set that grow's phase while it stands
  there; once it has gone, the lead standing there then (`PlanProgressService.place`). The plan screen names it where
  two stand. A preset applied to a place - the claim's step - still asks for the grow begun last (`growIdIn`).
- **The climate preset a device was put on is kept** (`devices.appliedClimate`, served as `control.preset`,
  `AppliedClimate`: the stage and the preset on it; the redesign session of 2026-11-14), so Steuerung names a
  preset by what was applied and never by figures that happen to equal one. It is written with the figures by a
  configuration `PUT` that names one (`DeviceConfigurationEnvelope.preset`), a plan step that names one, and the
  climate-presets service - a preset applied to a place, a phase with its climate (`applyConfiguration`,
  `DeviceConfigurationService`). **A plan step with figures that names no preset clears it**, whatever the step
  moves and at every hourly re-send, so the device read never carries a stage without a preset from a step (Chris,
  2026-11-14; the third whole-app walk found "Klima-Preset: Veg" over a step's own 25 °C); a step that writes no
  figures leaves the name as it is (the eleventh whole-app walk). The climate of the phase a grow already stands in
  begins no phase line, so it is written down as Steuerung's save of the same figures is ("Einstellungen geändert",
  `applyToSpace`'s `by`, `PhaseWriterService.standsInPhase`; the same walk). Any other write that moves a figure a preset sets without naming one - a target, the light's limit,
  hours or ramps saved by hand - clears it too, since the figures are then the grower's own; one that moves none of
  them - regulation switched, the clock moved - leaves it (`appliedOf`, `device-configuration.service.ts`). A spell
  ended by its own button gives back the name it found with the figures it found (`climateBeforeSpell`, `namedAfter`;
  the tenth whole-app walk). A save taken back from its toast names the preset again: the undo's
  `PUT` carries the name the device had before, `null` where it had none. A device none was applied to since has none.
- **A climate chosen before the device sent its settings waits for them** (the redesign session of 2026-11-14,
  after the fourth whole-app walk found a phase chosen at the claim never written): `applyToSpace` passes a
  controller or a fridge module without a `configuration` by, as ever, and stores what it was asked for on it
  (`devices.awaitedClimate`, with the place). The ingest tells `DEVICE_SETTINGS_SINK` when a device's first
  settings arrive - a fetch's, or a document from its own menu, while the cloud had none - and
  `ClimatePresetsService.settingsArrived` puts it on that climate, named as any applied preset, if it still stands
  in that place; the field is cleared either way. A later preset replaces what waits. The web app sends a stage's
  climate to such a device from "Was wächst hier?" too - the claim's and Start's "Grow starten" - so a phase picked
  before the first settings waits on the device the same way (the fifth whole-app walk).
- **A climate goes into the sections a document carries, and into no other** (`presetConfiguration`,
  `space/climate-presets.ts`; the sixth whole-app walk): a preset written to a place - with a grow's phase, from
  Steuerung, by a plan - reaches every device there that states day and night targets, an AIR fan among them, and a
  fan's document has no `lights` and no `daynight`; written into it, they were sections its firmware never reads,
  and Steuerung drew a light output the fan does not have. A document written flat by an older client carries a
  section by its dotted keys. Step `034-fans-without-a-lamp` took out what was written before (data-operations.md).
- A step's clock - its length (none: it runs until moved on by hand), what it has served across pauses, whether it
  is over, which step follows - is read by `shared-types/src/v1/plan-clock.ts`, by the engine and the plan and task
  screens alike, or a screen offers a Confirm the server refuses. Served time is unclamped: "more time" pushes
  `stepStartedAt` into the future.
- Tasks are derived, never stored, so an id carries all a completion needs (`diary/task-ids.ts`): a one-off
  reminder's id, a repeating one's id and occurrence, or `plan:<device>:<step>:<stepStartedAt>` - without that last
  instant a plan that loops or is restarted finds its old confirmation and never asks again. Which tasks are due and
  which entries completed them is `diary/due-tasks.ts`, for every reader (home, overview, task list, announcer, the
  entry that ticks one off).
- Commands (`POST /v1/devices/{id}/commands`) are a closed union, published at once and never stored or retried; the
  202 says when the command went out and whether anybody was listening, never that the device obeyed. The firmware's
  `test`/`stoptest` bench mode is left out on purpose - why, at the union in `shared-types/src/v1/devices.ts`.
- Times of day stay on the owner's wall clock: the device keeps a `scheduleClock`, and `ScheduleClockService` moves
  the UTC times within a minute of the owner's offset changing (DST, another zone) - once the account chose a zone.
- `targetChanges` records what a device aimed at, written only when targets or the day/night cycle change; bands over
  the past are drawn from it. What a device aims at is what it follows (`aimedAt`, `held-targets.ts`): an AIR fan states
  both targets whatever its mode and follows none at a fixed speed, one in the temperature or humidity mode; and CO2 has
  a target at night where the device doses then (`Cycle.co2AtNight`). Rows from before say neither, so the newest is
  read with what the device runs now (`newestAsHeld`) and older ones stay as they were written. For an hour after a change (`SETTLE_SECONDS`) a reading between the old and the new band
  counts as on target. A preset writes its CO2 target only to a fridge or a device reporting `co2=on` (controller builds
  before 2026-12-22 zero one without a sensor); a device without the key, old firmware, keeps the target it has. A fridge always has its
  sensor - its firmware stops regulating without one - so its `co2` report is not stored (`023-fridge-co2-sensor`
  cleared a stale `off` that had hidden a fridge's CO2 target, readings and alarms). Whoever reads a controller's
  targets out of its document - setpoints, target record, timeline, plans, presets, verdicts - does it with
  `targetsOf` (`modules/v1/phase/phase-targets.ts`).

## Read models
- The server computes what screens judge by - bands (served with the targets), verdicts, value ages on its own clock,
  grow days (`growOriginOf`/`growDayAt` in `feeding.ts`, the stage spans in `grow-days.ts`, both in shared-types) -
  and clients do not re-derive them. Comparing two grows by day of grow is client arithmetic on the `originAt` a grow
  series answers.
- **The Timeline is read at the five seconds a device reports in, as far as that fits** (the redesign session of
  2026-11-12, after Chris's verdict that the curves had lost precision): at most 480 windows per range, so forty
  minutes and less are every sample, an hour every second one, a day three minutes; under a minute the step is a
  whole number of five seconds, so no window holds one sample and the next two. An asked `stepSeconds` is
  honoured down to 5 s until a read would pass 5000 windows (`stepFor`, `timeline-window.ts`, which leaves an
  asked step to the store's `stepFor` in `modules/data/flux.ts`). `GET /v1/spaces/{id}/timeline` takes a window
  named outright (`from` + `to`; `range` then only says which grow its bands and days are of), that step, and the
  panels to answer (`metrics`; VPD and PPFD only where asked, since VPD costs the lamp's switchings).
- **Every point of the Timeline carries the lowest and the highest sample of its window** (`min`, `max` on
  `SeriesPoint`; [data.md](data.md#influxdb) for the read): a mean flattens what was short. They are left out where
  a window held one sample or both are the same figure as the mean. Of VPD they are the lowest and highest deficit of the window's samples, for a window of three
  days at the most and left out beyond ([data.md](data.md#influxdb)); they are never bent towards the mean, so a
  panel's low and high are figures that occurred.
- **A panel is one device's readings, never a mean of two** (the redesign session of 2026-11-12, after its
  critic's walk): the place's own climate - `steeringOf`, the device Start's readings and Steuerung's top are of
  - or the one a reader asked for with `deviceId`; where nothing in the place holds targets, the first device
  that measured in the window (`ownOf`, `timeline-window.ts`). A tent's controller and a fridge module in one
  place are two climates, and their mean is a figure neither read. The answer names the device (`deviceId`,
  null to a reader from outside). The lanes are that device's and those of whatever else in the place is no
  climate of its own - a socket, a lamp, a fan (`actingOn`): another climate's compressor does not act on this
  one's air. A window without curves is dated by the last reading of the device its curves are of
  (`lastReadingAt`), not of whichever device of the place spoke last. The answer carries that device's last
  reading whole (`reading`: its values, their instant, each output on or off with its level in per cent) while
  it stands in the place, so "now" is the same figures for the owner, a member and a link's reader and no
  screen asks `/live` beside it. The lamp's nights are read from each device over its own stay
  (`lampNightsOf`), as the curves are. Every panel carries a line and its lowest
  and highest at every range; of VPD beyond three
  days they are those of means over five minutes ([data.md](data.md#influxdb)), which the help says once.
- **An output's figure is counted from its samples** (rule B of the
  redesign session after the fourth walk of Verlauf, 2026-11-13). A lane answers `points`: for every drawn
  window its device wrote a sample of the output in, how many samples the window held (`heard`), in how many
  the output ran (`on`), and for one driven at a level the mean level over all of them in per cent of full
  output, a sample in which it was off counting as 0 (`level`, to a tenth; null for a switch and for the CO₂
  valve). A window without samples has no point, which is "nothing was heard" and never "off". What a card
  says at a point, the share of the time an output ran, a table's column and how a strip is filled are
  counted from these. A lane's `spans` say only when - the lamp's stretches by the clock, the nights - and no
  figure is taken from one: a span is rounded out to the grain it was found at, so a valve that opens for
  five seconds every two minutes was one run all day and read as open 75 % of it, a heater 19 % for 13.5 %.
  The lane's `level` (the level while running, the valve's dose) and `heardSeconds` are gone from the
  contract; nothing reads them. The read behind it: [data.md](data.md#influxdb).
- **Within three days a lamp's stretch is its samples'** (`history()`, the same session): its switchings, and
  an AIR's own day, are read at five seconds, so "07:02 bis 19:02" is the same on every zoom and the night
  begins where the stretch ends; beyond three days both are to five minutes. **No night shorter than a minute is
  answered** (`nightsOf`, `SHORTEST_NIGHT_MS`, `timeline/timeline-series.ts`; the redesign session of
  2026-11-13): where a backfill met live samples, a sliver of heard time between two silences had made a night of
  three seconds - on the schedule's path and the lamp's alike.
- **What was heard begins and ends with its samples** (`heardStretches`, `edgesQuery`; the redesign session of
  2026-11-13 after the fifth walk). A window says that something was heard in it, not when: a lamp lit
  across a silence ended "17:00" at an hour to the point for a last sample at 16:18, and a device's first
  reading began a step early. The timeline's read asks the windows either side of a silence for their first
  and last sample by their own instants ([data.md](data.md#influxdb)), and a stretch - a lane's span, a night -
  begins with the first of its first window and ends with the last of its last, the same at every step. **A
  device is heard when any of its fields reports** (after the sixth walk): the edges are the device's, of
  whichever field - asked of one field, a heater that began to report later than its controller moved the
  lamp's edges. A read without them keeps the window its first point stands for and its last stamp.
- **A reading is of one instant** (`readingOf`, the same session): the answer's `reading` carries an output
  only if it was heard within the two minutes a reading stays fresh before the reading's own instant - a
  valve that stopped being reported is not "aus" now - and a place of outputs alone has one too, of the one
  such device standing in it: no values, its outputs, their instant.
- **The state a window is found in holds from the window's start.** The switchings read stamps its opening
  state with the first grain a sample fell into, up to a grain after the window began; a night that began there
  left a sliver of day in a window of darkness (`stateStretches`). **A lane runs to the window's end only while
  its device reports by the offline rule** (`VALUE_AGE.staleSeconds` against the newest sample, `heardStretches`):
  measured against the rhythm of a month's windows, a lamp stayed "on" for six hours after its device went
  quiet. **A window named into the future ends now** (`windowOf`), so today's day is read at today's step.
- **A silence is measured by the interval the device was keeping there, and decided once** (`quietLimits`,
  `shared-types/src/v1/cadence.ts`; `breaksOf`, `timeline-series.ts`; the redesign session of 2026-11-13 after
  the seventh and the eighth walk - the fourth had made any empty window a silence, at every range): the
  curve, the lanes and the night break where a device said nothing for more than four and a half of its own
  intervals. **The interval** beside a gap is pooled - the time of the twelve gaps before it by the samples
  that closed them (`DeviceHistory.samples`: the most any output counted in a window, from the counts read the
  Timeline makes anyway), the same of the twelve after it, the slower side counting, a gap more than twice
  the usual one of its run left out as a pause of its own. Read off a single gap it was 12.5 minutes where the
  window held two samples and 25 where it held one, and a pause of an hour was a line at one range and a
  silence at the next; over twelve gaps a steady device is measured to a twelfth, which keeps the limit
  between four intervals and five - hence four and a half: three reports missed are slow, four are a silence,
  and neither verdict hangs on the measuring. A window's first and last gap, with no neighbours on one side,
  stand in for that side by the fewer samples of the two windows they lie between. **It has an upper bound**
  (`SLOWEST_INTERVAL_MS`): nothing reports more slowly than a backfilled history's quarter of an hour, so a
  device that gets three samples through every two hours is silent between them - "four of its own
  intervals" alone took any regular trickle for a rhythm and drew it as an unbroken day. **The gap itself is
  measured by its samples** where the read asked the store for them: every gap in which a window stands empty
  and which, a step to either side of what the stamps say, could be longer than its limit, is asked for the
  last sample before it and the first after it ([data.md](data.md#influxdb)), and judged by those - so one
  pause has one verdict at every step finer than it, and not a line where it fell into three windows and a
  silence where it fell into four. A device that fills every window with its samples is silent wherever one
  stands empty and its pause is longer than the step, as before. Never less than the step, nor than the two
  minutes after which a reading is stale (`VALUE_AGE.liveSeconds`); under a minute to the window never less
  than four windows or half a minute. A device that reports slowly is still reporting within its own limit at
  the window's end. A read that counted no samples takes a device that leaves few windows empty for a fast
  one, as every read did before. **One verdict, carried by the answer**: the panels are handed the device's
  whole read (`panelsOf` takes the history - handed the series alone for a pass, the route's curve broke at
  every empty window under lanes that ran whole, while the unit tests passed the counts by hand; the route's
  own tests are in `test/specs/spaces.spec.ts`), a lane's point says where the device had been silent before
  it (`resumed`), and the Timeline's answer lists the drawn device's silences to the second (`silences`). No
  screen works a silence out again. A device moved away from the place is "still reporting" at its move only by
  the offline rule, never by a slow rhythm of its own, and one that left silent is silent here to the window's end
  (`heardStretches`, `silencesOf`; the ninth walk found a backfilled controller moved away offline drawn on to its
  move). An alarm of a silence is answered with the silence's end (`silenceEnds`): an old restart of the server
  parted one silence into alerts dated from the same last sample, and the window holding the first said its end. A
  window the drawn device was heard nowhere in lies wholly inside one silence, from its last sample here before the
  window to its first after it, or on where it has said nothing since (`heardNothing`, `DataService.samplesAround`:
  two reads of that device, in that case only; the tenth whole-app walk found a Saturday of a weekend outage reading
  "keine Messung" with neither end); a device that never spoke here has none. The raise line of a silence begun
  before the window and going on into it stands in the window's diary, at its start (`raisedBefore`). No query more
  than before for a device without pauses. **A night is shaded only through hours somebody reported in** (`nightsOf`): the schedule's
  nights are cut to what was heard as the lamp's always were, mid-window and after the last word.
- The rail caps machine lines (system, plan) apart from people's lines, so they cannot push the diary out. A
  reader from outside - a share link, a public page - is answered no alarm, no device id, no grow of the place
  and only what people wrote, whichever window, step or panel the request names: the cut is a condition of the
  queries (`writtenFor`, `isOutsider`), not a filter over what a parameter selects.
- A VPD's leaf offset follows the half the device was in; a smart plug, having no lamp, takes its own schedule, else
  the colour of its space's camera stills, else the night ([data.md](data.md#influxdb), ADR 0006).
- The 24-hour climate verdict (`overview.service.ts`) reads 2-minute means (`VERDICT_STEP_SECONDS`): an excursion
  much shorter than that is averaged away. How a switch between day and night is judged: ADR 0006.
- **A morning CO2 surplus is the night's, not a fault** (#244): a closed fridge breathes its CO2 up overnight and
  nothing in a tent takes it out. From where the CO2 band begins until a window first comes down to its top
  (`fromTheNight` in `shared-types/src/v1/steering.ts`), CO2 above the band is not judged - `bandsOverWindows` gives
  those windows no band, so the verdict and the diary's day share skip them. Below the band, and above it once it
  was in, CO2 is judged as before. The live card only sees the newest reading, so where it would say "too high" by
  day `SpaceLiveService.judgedLive` reads the CO2 windows since the band began once and sets the setpoint's
  `fromTheNight`; the tile then says "still from the night" and the Start line passes over it.
- The hold on a controller's or fridge's own light output is what the device last reported (`light_hold`, read
  against `state.lightHoldReportedAt`, served on `GET /v1/devices/{id}/sockets` as `lightHold`), never what the cloud
  last sent: a command is not proof it was taken, and the hold dies with a reboot the cloud does not see (Chris,
  2026-11-13). A build that does not announce `light_hold` in `caps` gets `lightHold: null`, its stale stored value
  included - a device put back on an older build stops announcing it at the next boot.
- A week's light hours are lit time over heard time, refused below a day heard; a report judges each phase against
  the band snapshotted for it, never today's targets; photo totals count the pictures of matched entries, because
  migrated pictures hang on notes. **A report's `entryCount` is the grower's own entries** (`source: 'human'`,
  `totalsOf` in `report.service.ts`; the redesign session of 2026-11-13, after its critic's walk of the
  clearing-up round): an alarm's line is the diary's to tell and no entry, and the owner reads the figure a
  share link reads.
- **A grow's day is a date on its owner's calendar** (the redesign session of 2026-11-12, not yet confirmed by
  Chris; [app-wording.md](app-wording.md), Grow time): `growDayAt(origin, at, zone)` counts dates, day 1 the date
  the grow began on. Whoever counts reads the owner's zone first (`zoneOfOwner`, `zonesOfOwners` in
  `common/v1/owner-zone.ts`; `GrowsService.zoneOf`) and hands it down - the serialiser, the
  overview, the home, the report, Verlauf's day range, the exports, the scheme week a feed is dosed at. A stretch
  ends on the day of its last instant (`growDayUpTo`), so a window closing at midnight has not begun the next date.
- **A grow's diary** (`GET /v1/grows/{id}/diary`, `modules/v1/diary/grow-diary.service.ts`) is computed per read and
  stored nowhere, and is the one read every diary is drawn from - the grow page, the public page, a share link:
  a few weeks a page, each day a date of that calendar (`grow-calendar.ts`). Per day: the lit still nearest midday
  (`diary-pictures.ts`; the day still running takes the newest lit one and no dark one), the means of temperature
  and humidity, the share inside the targets, and what happened that is nobody's line: the lamp, the stretches
  outside the band - each from the first sample outside, after one inside or the first heard after a silence, to
  the first back inside, read from the raw samples around the run's first and last 5-minute window and over the
  whole of a run up to two hours (`edgesOf`, `piecesOfRun` in `day-climate.ts`, `DataService.rawSamples`; one read
  for a week whose readings left their band, at most `MAX_EDGES` stretches, the windows' edges where no sample
  says; the fifth whole-app walk found a rise at 17:08 dated 17:05, the sixth a run begun after a silence dated
  at its window's edge) and parted where the samples stand back inside for three minutes or more (`PARTED_MS`;
  the sixth walk found runs of 2, 3½ and 3½ minutes with six in band between them told as one of 22), each part
  with its own extreme -, and maintenance somebody switched - the lines a device writes when it goes on and off, of
  every device of the place, told as one stretch (`maintenanceRuns`), and regulation switched off and on again -
  the settings line whose work mode goes to `off` and back, a `controlOff` stretch per device, overlapping runs
  merged and one still running left open (the redesign session of 2026-11-13, after the whole-app walk: switching
  it off left no line while maintenance did). A switch-off with no switch-on after it - regulation came back at the
  device's menu, by a phase or by a plan before those wrote a line - ends where the target record first says a mode
  that regulates (`switchedOnAgain`; a socket's record knows none). The lines are read from before the page as well,
  each stretch is kept to the grow's stay, and only the day still running can say it is on. Then the lines: the grow's own - what people
  wrote, and the alarms raised where it stood while it stood there (`linesOfGrow`) - and for the people who
  keep the place the plan's steps there (found by place and kept by placement). **What else a device logs about itself is not
  diary**: restarts, a sensor deviating, a changed setting stay in the device's record and in Verlauf. The last
  page carries what was written to the grow for a moment before the date it began on (`earlier`), which has no
  day. A week's film is the one whose middle falls into the week, named by its days there, and none shorter than
  two seconds.
- **The pictures of a diary** (`GET /v1/grows/{id}/pictures`, `GrowDiaryService.pictures`; issue #208) are the same
  weeks for the same reader - the same calendar, cursor, limit, share-link window and cameras - with only the
  stills, the films and the lines that carry a picture: no read of the measurement store at all. The diary's cost is
  its climate - per week and controller a history read at 5-minute grain with the lamp's switchings at the device's
  rhythm, plus raw samples around up to `MAX_EDGES` runs outside the band, the weeks of a page in parallel - and
  eight weeks of that at once held the server at full load for a long while when Bilder asked for earlier weeks it
  draws none of the climate of. A screen that draws no climate reads the pictures, not the diary.
- **A reader from outside is read the means of a day and nothing else** (`recorded(…, meansOnly)`; 2026-12-24): a
  public grow and a share link show neither events nor the share inside the targets, so their page asks for no lamp,
  no target record and no raw samples. Something new told to them has to be read for them first.
- **A slow diary week is one whose readings cross the band's edge all the time**, and the time goes into the server's
  one thread, not into the store: a public grow took 8 to 20 s where a quiet week took 0.35 s, because each of some
  580 runs of a week walked all of its 94,000 samples (`piecesOfRun`). A run now looks up its own samples; whatever is
  done per run must not walk the week. Profile a slow page before suspecting InfluxDB: its reads were 0.8 s of the 10.
- **Which entries are diary is said once** (`modules/v1/diary/diary-entries.ts`; the redesign session of
  2026-11-12): the diary kinds, the plan's steps, a device's finished firmware update, and maintenance going on
  and off and regulation switched off, parted into lines and stretches by `toldOf`. A day of the grow's diary reads through it, and so does **the diary's tail**
  (`diaryTail`): the newest lines of a place and of the grows standing in it, which the place's overview and the
  home card answer as `entries` with the maintenance stretches among them as `events` - Start's "Zuletzt". One
  query, three entries read for each line answered, because a maintenance is two lines of every device there -
  and a second for each alarm among the newest lines: its other firings of the last day and a half, of that rule
  on that device or camera (`firingsOf`), so Start counts its repeats as the day's card does (the fourth whole-app
  walk). Verlauf's diary lines are parted the same way (`toldOfRecord`), and its answer carries the stretches -
  read across the window's edges (the 50 newest such lines before it, up to 500 from its start on), so a stretch the
  window cuts is told with its true start and end and only one not ended by now runs on (the fifth whole-app walk).
  Lamp and stretches outside the band are a day's and cost a read of the store, so the tail has none.
- **Nothing of a device reaches a reader from outside** (`writtenFor` in `diary-entries.ts`): on a public page and
  through a link onto a grow or a place every read of entries - the diary, its lines from before the start, the
  report's lines and totals, the list of entries and an entry by its id, a shared place's newest lines, the
  diary lines of Verlauf - is answered what people wrote and nothing an alarm, a device or the plan did, as a condition of the
  query so that pages and totals count what is served. Such a reader is answered no events of a day, no alarms on
  Verlauf and no share either. An alarm line carried its alert's and its rule's id, and says when a tent stood
  outside its limits: until 2026-11-12 the diary handed those to anybody with the address.
- **The lamp of a day says only what happened** (`lightOf` in `day-climate.ts`; the redesign session of
  2026-11-12): when it came on and when it last went off - a lamp switched five times while somebody worked in
  the tent is one stretch - and, where it came on again after that, that switching too. A stretch that has not
  ended has no end. `still` is true only of the day still running whose device has reported within the ten
  minutes that call a device online (`isOffline`): after a device fell silent nobody knows whether the lamp burns.
- **An instant from a client's clock is recorded no later than the server's now** (`heldToNow`,
  `common/v1/client-clock.ts`; the redesign session of 2026-11-12). A browser knows the server's time to about a
  second, so a line or a phase written "now" was as often stamped a moment ahead - and missing from every read
  that ends at now, a place's newest lines and the grow as it stands, until that moment had passed: Start showed
  neither the entry just written nor the phase a new grow was started in. Entries, a grow's start and end, a
  phase, a move, a split and a harvest go through it; further ahead than the minute of skew is refused as before.
  The form that starts a grow writes the grow and then its first phase, each held to the now it arrives at, a
  moment apart - so a first phase that follows its grow by no more than that minute begins with the grow
  (`addPhase`): the two are one instant, which is what lets them move with each other.
- **A grow's start moved takes with it what stood on it** (`GrowsService.moveStart`; the redesign session of
  2026-11-12): the first phase - through its own correction, which moves its diary line - and the placement the
  grow was made with. A start put a week earlier left a week with no stage and no place, the days counting from
  the new start under a report whose first chapter began at the old one. A phase or a placement that began later
  than the grow is a fact of its own and stays. The mirror of `startCarriedBy` in the phase writer, which moves
  the start with a first phase that is corrected.
- **A chapter of the Bericht counts the lines of its grow days**, not of the hours since its phase was set
  (`tellsOf`, `diary/report.service.ts`; Chris, 2026-12-22): what was watered in the morning of the day the grow went
  into flower in the evening was in no chapter. Only a day two phases of the same plants began on is divided at the
  moment the second did, so that nothing is counted twice. A line from before the grow's start is in no chapter.
- **What a place, its device and a card say of a grow is about its plants there** (`plantsIn` before
  `growCardOf`, `grow/grow-serialiser.ts`; Chris, 2026-12-22): of a grow split over two places the tent with the
  flowering plants said "Trocknung", the stage of the rest of it elsewhere. Without plants in the record it is the
  whole grow's.
- **That every plant is cut is said as `allCut`, not worked out from the counts**: a reader the owner hides counts
  from - every link by default - gets `standingCount: null` and was told the stage of plants long cut. A link whose
  window has ended is told of the plants as they were at its end (`plantsUpTo`).
- **A day's share is the 24-hour verdict asked of one date** (`day-climate.ts` calls `verdictOf`) over 5-minute
  means, judged by the target record alone: a day before the record's first row has no share (the verdict's own
  fallback, the first row standing for everything before it, is not used here), a day whose record begins inside it
  is judged from there on, and a share is stated only once an hour and half of the day's span were judged. One
  history read per week and controller, begun ten minutes early so a lamp that comes on at midnight is a switching
  and not the state the read opened in. Measured on a development stack on 2026-11-12, medians of 11 runs: the
  first page (three weeks) 91 ms for a grow of four weeks and 103 ms for one of four months with a reading every
  minute, a later page 50 to 130 ms, the whole four months page after page 0.7 s. Density is not what it costs:
  eight days written at a device's own five seconds read in 47 ms.
- **What a silent device has not been handed** (`pending` of `GET /v1/devices/{id}/live`; the redesign session of
  2026-11-12) is computed per read and stored nowhere, so that settings stay changeable while a device is offline
  and a page can say what it has not taken yet. A save is stored at once and published once, a device that was not
  listening is answered the stored document when it next connects, and it acknowledges nothing - so the one thing
  known is when it was last heard (`heardAt`, the rule a device is dated by everywhere): what it holds is what the
  cloud had stored by then. `pending` is null unless the device counts as offline at the read and a setting stored
  since differs from what stood then. Each such setting is named by its dotted place in the document, with what
  stood then (`held`) and when the value of now was stored (`savedAt`); one changed and changed back is not in it.
  Two sources, both kept anyway (`modules/v1/device/pending-settings.ts`): the target record says the targets, the
  light window, the ramps and the work mode, whoever moved them - a person, a plan step, a preset, the clocks
  changing; any other figure is known only from the diary line a person's save writes, whose first since then says
  what the figure was before (`modules/device-protocol/change-lines.ts` writes those lines and reads them back, so
  the two cannot drift). So a figure outside the record that something else moved meanwhile is not known, nor one
  past the twelve a long entry names, and a figure that is no number comes as its line spells it. **A switch is
  compared as the firmware reads it** (`asRead`): a document holds `true` and `false` until a write stores `1`
  and `0` in their place, and the device takes either for the same thing - so the two are one value on the two
  sides of a diary line and against the document. A switch flipped and flipped back while the device was silent
  is not pending, and neither is a write that only spelled it the other way; `held` is still answered as the line
  spells it (unit test "reads a switch as the firmware does", `server/test/unit/pending-settings.spec.ts`). The two reads
  run only for an offline device, each on its collection's index by device and time (`pendingOf` beside
  `recordOf`). Measured on a development stack on 2026-11-12, medians of 11 runs of the live read: 6 ms for a
  device that is heard, 7 ms for a silent one with a change pending.
