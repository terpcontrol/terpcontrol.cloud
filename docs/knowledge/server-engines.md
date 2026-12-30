---
summary: What the server decides about a device's settings and the plans that change them - work modes, class rules, climate presets, plan steps, tasks, commands, the target record; alarms and read models have documents of their own
updated: 2026-12-30
source: a silence is no part of an alarm's duration (Chris, 2026-12-24); the later of two settings copies wins after an offline change (Chris, 2026-12-17); the focused critic's list after the eleventh walk's fix round built - a plan step ending a germination as its button does, a nudged spell ending on its climate, a plan started for the place's lead grow, a preset that only named the figures taken back (the redesign session's fix round of 2026-11-16, questions 86 to 88 settled by the session); the eleventh whole-app walk's lists built - a plan step without figures moves no band, an undo puts the bands back, a germination from no name ends on Sämling, a plan's own grow, a line for a climate over the standing phase (the redesign session's fix round of 2026-11-16; Sämling: Chris, 2026-11-16); the tenth whole-app walk's lists built - every climate written moves the place's bands by one way, a spell ended on the climate it came from, a device in a place where no climate was written without bands, a silence across a whole window (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a place's bands follow the climate written, an alarm line every grow's there, a silence stamped at the pass, one silence of split alerts, a device moved away silent (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - germination judged by the place, a silence from its last sample, "back after" from the silence (the redesign session's fix round of 2026-11-15); the seventh whole-app walk's lists built - stage rules by what a device measures (the redesign session's fix round of 2026-11-15); the sixth whole-app walk's lists built - excursions after a silence, a climate only into the sections a document carries (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - an alarm ending during maintenance, a silence's seconds, an awaited climate from a grow's phase, excursions from the samples, Verlauf's stretches across its edges, today's done tasks (the redesign session's fix round of 2026-11-14); a climate that waits for a device's first settings, an alarm's firings beside the tail (the redesign session's fix round after the fourth whole-app walk, 2026-11-14); a plan step without a preset clears the preset's name, built as Chris answered (the third whole-app walk's fix round, 2026-11-14); a target changed by hand clears the preset's name (Chris, 2026-11-14); the climate preset a device was put on, kept (the redesign session's fix round of 2026-11-14); no night shorter than a minute, alarm limits that contradict each other refused (the redesign session's final fix round, second part, 2026-11-13); regulation off as a stretch of the day, a device's rules counted on their page (the redesign session's final fix round, 2026-11-13); Verlauf's eighth list - the interval pooled and bounded, four and a half of them, one verdict carried by the answer (the redesign session of 2026-11-13, not Chris); Verlauf's seventh list - a silence by the interval the device was keeping (the redesign session of 2026-11-13, not Chris); a device heard by any of its fields (the redesign session of 2026-11-13, after Verlauf's sixth walk); Chris (fridge tuning and germination, 2026-10-01..04); app-rewrite sessions and their critics 2026-09..10; commit history up to #141 (2026-10-07); codebase cleanup (2026-10-08); checked against the code on 2026-10-08; the diary read of the navigation redesign (2026-11-12); the redesign session of 2026-11-12, a pending switch read as the firmware reads it included; the Timeline's step, extremes and named window (the redesign session of 2026-11-12, measured on a session stack); Verlauf's walk and its fixes (the redesign session of 2026-11-12); alerts listed by when they ended: the redesign session's clearing-up round of 2026-11-13; the report's count of entries (the redesign session after its critic's walk of the clearing-up round, 2026-11-13)
paths:
  - server/src/modules/device-protocol/**
  - server/src/modules/v1/plan/**
  - server/src/modules/v1/phase/**
  - server/src/modules/v1/device/**
  - server/src/modules/v1/space/**
  - server/src/modules/v1/diary/task-ids.ts
  - shared-types/src/v1/configuration-fields.ts
  - shared-types/src/v1/climate-presets.ts
  - shared-types/src/v1/plan-clock.ts
---
# Server engines

The work the server does for a device without a person asking. What it rings for is in
[alarms-and-notifications.md](alarms-and-notifications.md), the answers screens judge by in
[read-models.md](read-models.md). How the server is put together - process, configuration, the contract, media serving
- is in [server.md](server.md); cameras, the poller and timelapses in [terp-cam.md](terp-cam.md); the stored data in
[data.md](data.md); what a device sends in [the device protocol](../device-protocol.md). Decisions behind the engines:
times of day on the wall clock ([ADR 0005](../adr/0005-device-times-on-the-wall-clock.md)), day and night by the
device's clock ([ADR 0006](../adr/0006-day-and-night-by-the-device-clock.md)), germination ([ADR
0007](../adr/0007-germination-in-the-dark.md)).

## Alarms and notifications

In [alarms-and-notifications.md](alarms-and-notifications.md).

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

In [read-models.md](read-models.md).
