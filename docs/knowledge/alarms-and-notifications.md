---
summary: How the server's alarms and notifications work - judging, durations, silences, maintenance, excursions, offline and stale devices, stage rules, routing, delivery by mail, push, Telegram and webhook, tasks and the weekly recap
updated: 2026-12-30
source: split out of server-engines.md on 2026-12-30, its sources with it: a silence is no part of an alarm's duration (Chris, 2026-12-24); the later of two settings copies wins after an offline change (Chris, 2026-12-17); the focused critic's list after the eleventh walk's fix round built - a plan step ending a germination as its button does, a nudged spell ending on its climate, a plan started for the place's lead grow, a preset that only named the figures taken back (the redesign session's fix round of 2026-11-16, questions 86 to 88 settled by the session); the eleventh whole-app walk's lists built - a plan step without figures moves no band, an undo puts the bands back, a germination from no name ends on Sämling, a plan's own grow, a line for a climate over the standing phase (the redesign session's fix round of 2026-11-16; Sämling: Chris, 2026-11-16); the tenth whole-app walk's lists built - every climate written moves the place's bands by one way, a spell ended on the climate it came from, a device in a place where no climate was written without bands, a silence across a whole window (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a place's bands follow the climate written, an alarm line every grow's there, a silence stamped at the pass, one silence of split alerts, a device moved away silent (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - germination judged by the place, a silence from its last sample, "back after" from the silence (the redesign session's fix round of 2026-11-15); the seventh whole-app walk's lists built - stage rules by what a device measures (the redesign session's fix round of 2026-11-15); the sixth whole-app walk's lists built - excursions after a silence, a climate only into the sections a document carries (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - an alarm ending during maintenance, a silence's seconds, an awaited climate from a grow's phase, excursions from the samples, Verlauf's stretches across its edges, today's done tasks (the redesign session's fix round of 2026-11-14); a climate that waits for a device's first settings, an alarm's firings beside the tail (the redesign session's fix round after the fourth whole-app walk, 2026-11-14); a plan step without a preset clears the preset's name, built as Chris answered (the third whole-app walk's fix round, 2026-11-14); a target changed by hand clears the preset's name (Chris, 2026-11-14); the climate preset a device was put on, kept (the redesign session's fix round of 2026-11-14); no night shorter than a minute, alarm limits that contradict each other refused (the redesign session's final fix round, second part, 2026-11-13); regulation off as a stretch of the day, a device's rules counted on their page (the redesign session's final fix round, 2026-11-13); Verlauf's eighth list - the interval pooled and bounded, four and a half of them, one verdict carried by the answer (the redesign session of 2026-11-13, not Chris); Verlauf's seventh list - a silence by the interval the device was keeping (the redesign session of 2026-11-13, not Chris); a device heard by any of its fields (the redesign session of 2026-11-13, after Verlauf's sixth walk); Chris (fridge tuning and germination, 2026-10-01..04); app-rewrite sessions and their critics 2026-09..10; commit history up to #141 (2026-10-07); codebase cleanup (2026-10-08); checked against the code on 2026-10-08; the diary read of the navigation redesign (2026-11-12); the redesign session of 2026-11-12, a pending switch read as the firmware reads it included; the Timeline's step, extremes and named window (the redesign session of 2026-11-12, measured on a session stack); Verlauf's walk and its fixes (the redesign session of 2026-11-12); alerts listed by when they ended: the redesign session's clearing-up round of 2026-11-13; the report's count of entries (the redesign session after its critic's walk of the clearing-up round, 2026-11-13)
paths:
  - server/src/modules/alarm/**
  - server/src/modules/v1/notification/**
  - server/src/modules/v1/diary/**
  - shared-types/src/v1/alert-routing.ts
  - shared-types/src/v1/alarm-figures.ts
  - shared-types/src/v1/called.ts
---
# Alarms and notifications

The rules behind what rings and who hears of it. What a device is set to and the plans that change it are in
[server-engines.md](server-engines.md), what screens show of both in [read-models.md](read-models.md).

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
- Germination rewrites no rule: at every sample the engine asks `restsInGermination` and `watchNow`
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
