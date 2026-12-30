---
summary: How the web app's screens are built - Start, Grow, Steuerung, device and camera pages, the chosen place, Verlauf's modules, and the list of what exists once (which helper, hook or component to use before writing a second); read before changing or adding a screen
updated: 2026-12-30
source: the redesign session's rounds and consolidation passes of November 2026; one view for every reader and films per phase (Chris, 2026-12-24); split out of webapp.md on 2026-12-30
paths:
  - webapp/src/screens/**
  - webapp/src/ui/**
  - webapp/src/log/**
---
# The web app's screens, and what exists once

Part of [webapp.md](webapp.md). How each screen must behave is in [app-ux.md](app-ux.md) and its topic files.

## How the screens are built

- **Start** is `src/screens/start/`: `Start.tsx` decides what `/` is - one place (`PlaceStart.tsx`, also the page of
  `/spaces/:spaceId`), a grow that stands in no place (`GrowStart.tsx`), the cards of several (`Places.tsx`) or the
  empty Start - and `place.ts` holds what all of them decide before drawing: the status sentence, a reading's verdict,
  the lamp's window. `card-status.ts` is the same sentence for a place's card and the header's choice of place, so the
  three never disagree about a tent.
- **Grow** is `src/screens/grow/`: `CurrentGrow.tsx` (the bar's item) and `GrowPage.tsx` (a grow by its id) draw the
  same `GrowScreen` - `GrowHead`, `GrowMenu` and the tab the address names (`grow-tabs.ts`: the diary is the address
  itself, an unknown segment leads there). The diary reads `GET /v1/grows/{id}/diary` (`useGrowDiary`, a few weeks a
  page), the pictures the same weeks without their climate, `GET /v1/grows/{id}/pictures` (`useGrowPictures`), which
  costs the server no time series: `diary/days.ts` puts a day's answer into the words and the order a card draws -
  titles, the climate line, the folded lines, the pictures of a day - and `diary/Diary.tsx`, `diary/DayCard.tsx` and
  `pictures/Pictures.tsx` draw them. A line is `ui/Lines.tsx`, the row Start's last lines are too. `Grows.tsx` is the
  list at `/grows`. The days are drawn by `Days` for whoever reads (`DiaryReader` in `diary/days.ts` says what the diary
  gives them the way to): the grow's own page hands it the sheet that corrects a line and the curve of a moment, the
  public page (`screens/public/Diary.tsx`) neither. Each tab is a component that reads as a member and a view that only
  draws (`DiaryView`, `PicturesView`, `ReportView`, `PlantRows`, `SchemeView`); the public page feeds the views from
  `PublicAddress` (`api/public.ts`), the one thing that differs between a slug and a link. A view uses no hook that
  needs a session (`useCorrecting`, `useLog`, `useOwnSchemes`). A grow's days are counted in the owner's zone, which a
  grow carries as `summary.zone`; a client that counts a day itself - the day a line is dated to - hands it to
  `growDayAt`.
- **Steuerung** is `src/screens/control/`: `Control.tsx` draws the page and the pages behind its rows. `PageRows.tsx` is
  the one assembly of those rows - which of Alarme, Grow-Plan and Ausgänge a list of devices has something on, and what
  each row says (`rows.ts`, which also dates what a silent device is said to do, `standOf`) - drawn for a place by
  Steuerung and for one device (`alone`, its links carrying `?device=`) by that device's own page. `ByDevice.tsx` draws
  a page behind a row device by device, and the sentence of a page with nothing (`NothingHere`); `lead.ts` says which
  device is the place's climate and the order of the others (`inOrder`). `climate/` is the light and the targets of one
  device: `Climate.tsx` (the targets, each write through one `write()` that pauses a plan where it has to and answers
  with the toast), `LightCard.tsx` with `LightSheet.tsx`, `PresetSheet.tsx`, `ValueSheet.tsx` (the sheet any figure of a
  device is changed on), `Pending.tsx` (the note on what a device has not been handed) and `saved.ts` - **the one save
  path**: `useSaved(device).say(what, undo, from, also, state)` answers a write with the toast - with `state`, a state
  switched said as the state ("Regelung aus") where the device is heard -, `useSettings(device)` writes the settings
  beyond the targets and reads what is pending of them. `devices/Settings.tsx` holds the lines every such setting is
  drawn with (`SettingsBlock`, `NumberSetting`, `ChoiceSetting`, `SwitchSetting`), of which the panels of a Plantalytix
  Socket, a LIGHT, an AIR fan and a fridge's fans are made. `Outputs.tsx` is a page of its own, `ModeCard.tsx`
  Betriebsart's card over the climate with its sheet of modes, `DevicesHere.tsx` the cards and rows of what stands in
  the place, `held-light.ts` the one reader of a lamp held by hand, `alarms/use-silence.ts` the hour of silence an
  alert's card shares. `OwnSettings.tsx` draws what one device is set to, for the lead on Steuerung and for every other
  device on its own page. **A device's pages** are `src/screens/devices/`: `DevicePage.tsx` (the page, `advanced` and
  `details` under it), `DeviceSettingsSheet.tsx` (rename and move), `Firmware.tsx` with `FirmwarePin.tsx` and
  `firmware-builds.ts`, `DeviceActions.tsx` (maintenance, restart, update - shared with Steuerung's card),
  `Maintenance.tsx` (the maintenance control, also Start's, and the restart sheet), `ControlSwitch.tsx`,
  `SocketPage.tsx`, `SocketSheets.tsx` (the pairing row, the change and remove sheets) and `HandHold.tsx` (the one
  control for an output held by hand, also under Ausgänge). **The camera page** is `src/screens/camera/CameraPage.tsx`
  with `days.ts` (the slider's days, from the grow's diary read), `Films.tsx` and `CameraSettings.tsx`; the day it shows
  and the diary it leads to share `?day=` (`screens/grow/diary/read-back.ts`). **Start** reads the place's lamp once for
  the page and its card (`useLamp`, `screens/start/reads.ts`). What a silent device has not been handed is `pending` of
  `useDeviceLive` ([read-models.md](read-models.md)), read through `climate/figures.ts`.

## The chosen place

- **The chosen place** (`src/app/places.ts`) is what `/grow`, `/timeline` and `/control` show: the place their address
  names in `?space=`, else the one chosen (`terp.place` in this browser, a store the header's chip and the page both
  follow), else the first of Start's order (`sortedByAttention`), which is then kept. `usePlaceChoice` is the one
  resolver - the pages read it through `useCurrentPlace`, the chip (`shell/PlaceChoice.tsx`) and the entry sheet's aim
  (`log/underneath.ts`) directly. The chip stands back while the address names a place that is none of the places in
  use - an ended one, read only -: it named the chosen place beside that place's curves. A page that belongs to one
  place says so with `usePageOfPlace` (a grow's pages with `usePageOfGrow`): that chooses the place and tells the chip
  where a choice leads, as [app-ux.md §2](app-ux.md#2-navigation-and-the-place-page) lists it. A choice made on one of
  the four is a navigation to the item's address with `?space=` - on a page below Steuerung to that page's address -,
  kept once that address is on screen. The effect that keeps a pick does not write over a choice made since its render:
  the page mounted with it may have chosen first. `useCurrentPlace` takes a `?space=` the account has not got out of the
  address, but not while the home is being read again - a link names a place made a moment ago before the home lists it.
  `timelinePath` and `controlPath` build the links that name a place - `controlPath(spaceId, page, { device })` the one
  that opens a page behind Steuerung's rows with a device unfolded -, `devicePath`, `socketPath` and `cameraPath` those
  to a device, one of its sockets and a camera. The way back is no part of a link: the head's arrow steps back in
  history (`ui/BackLink.tsx`, [app-ux.md §2](app-ux.md#2-navigation-and-the-place-page)), and only a socket's row under
  Ausgänge hands its page an address (`leadingBackTo`), for the page to put in its own place once the socket is removed.
  Verlauf's view is read and written only in `src/screens/timeline/view.ts` (below), through which `app/old-charts.ts`
  maps old bookmarks too.

## What exists once

Look here before writing a second: the audit before the redesign had found such ideas built three to nine times.

- **places**:
  - where a thing may be put is `placesFor` (the places the session may manage), an owner's places in use `placesOf`,
    both in `app/places.ts`.
  - the grow a place leads with where two stand `placeAim` (`log/targets.ts`), asked by `usePlaceGrow`
    (`log/underneath.ts`, the sheet's last chip from `useLastAim`) for Start, Grow and Verlauf.
  - the grow Grow shows `growShown` (`app/places.ts`), which Eintrag over it aims at (`openingOf`, `log/underneath.ts`).
  - whether a phase set again begins nothing `standsInStage` (`screens/grow/phase-effect.ts`).
  - the way back from a climate written to a place `usePlaceTakeBack` (`screens/grow/phase-climate.ts`), and the climate
    a device's stage rules follow `rulesClimate` / `readRulesClimate` (`api/alarm-rules.ts`), which Alarme heads its
    group by.
  - the bar items a place chip holds `usePlaceItems` (`app/shell/tabs.ts`).
  - the grows running in a place besides one `alsoIn` (`screens/space/movable-grows.ts`), which a climate chosen in a
    phase sheet names by `useGrowsBeside` (`screens/grow/phase-climate.ts`).
  - a link's address - an invite's, a share link's - set to break only after a slash `LinkAddress`
    (`screens/space/members/InviteTerms.tsx`).
  - the kinds of a place `PLACE_KINDS` and the kind a device's new place gets `placeKindOf` (`ui/naming.ts`).
  - the chip row that chooses a place in a sheet `ui/PlaceChoices.tsx` (what a sheet offers beyond places - "+ Neuer
    Ort" - is its children; "Ort entfernen" and "Neuer Grow" keep selects, as the prototype draws them).
  - a device is moved by one write, `PATCH /devices/{id}` (`useUpdateDevice`, `api/devices.ts`), from its sheet, from
    the claim and from "Ort entfernen".
- **leaving and ending**: `leaveUnderSheet` and `hasLeft` (`app/places.ts`), the place the open page belongs to
  `usePagePlace` (`app/places.ts`), which `LostSight` (`app/shell/LostSight.tsx`) watches to lead to Start when it goes
  out of sight, `PlaceEnded`, and `PlaceGone` for a page about one place at an address its places in use do not hold
  (`screens/place/PlaceTitle.tsx`), `useEndPlace` (`api/spaces.ts`).
- **what a line is written against**:
  - the entry sheet's targets `targetsOf` (`log/targets.ts`), each grow of a place a target of its own (the home's card
    names the newer alone, `alsoIn` the others), which Verlauf's note reads too.
  - the grow a line names on Start, in Verlauf and on a place's link `lineGrow` (`ui/entries.ts`).
  - what a phase written from a sheet says it did, `phaseTold` (`screens/grow/phase-climate.ts`).
  - what a recorded feed is corrected with `keptDoses` (`log/defaults.ts`).
- **names**:
  - a device's settings by the one table that names a device document's figures, `settingWords` and
    `configurationChange` (`i18n/configuration-change.ts`), for the diary's change lines and admin's support view -
    which reads what the cloud keeps beside the document (`settings`, `control`) by the same table.
  - a camera's newest picture and when it was taken by `useLatestStills` / `useLatestStillTimes` (`api/cameras.ts`, one
    query).
  - a device by `deviceName` / `deviceTitle` among `standingWith`, and a line's or an alert's device among those of its
    place - or of its stretch, a diary day's or Verlauf's window's (`stood`) - by `calledIn` - one an answer names that
    the account may hold no longer from what the answer says (`TimelineDevice`: Verlauf's `SpaceTimeline.devices`, the
    overview's and the diary page's `devices`) -, a camera by `cameraTitle`, `camerasCalled` and `useCameraCalled`, the
    tail that tells two apart by `camTag` (`ui/naming.ts`, `ui/camera-name.ts`).
  - the outputs a kind of hardware drives by `outputsOf` (`ui/climate-hardware.ts`), which an alarm rule may watch and a
    light output is believed by.
  - the lamps of a place by `lampsAmong`, each by `lampName` where there are several, what a climate does to each -
    whose light it sets, what the others keep, germination's or drying's dark for all - by `lampsSaid` (with
    `lampsLeft`, and `lampsBack` for what a darkened lamp module gets back when the spell ends), a lamp that burns where
    the place germinates or dries by `litInTheDark`, a lamp module where the lamp itself is shown - its page, its card,
    a move - by `lampInTheDark` (`screens/control/held-light.ts`), and the spell that darkens a place by `darkSpellOf` /
    `darkStage`, of a place's devices by `darkSpellAmong` (`ui/climate-hardware.ts`).
  - the germination a device's "too humid" goes by - its own or its place's - by `germinationOf`
    (`shared-types/src/v1/climate-presets.ts`), which the rules page serves as `germination`.
  - the calendar mark on what a running plan writes back is `PlanMark` (`screens/control/climate/PlanMark.tsx`).
  - the lamps Start reads by `useLamp` (`screens/start/reads.ts`).
  - a grow's day beside its name by `growDay` (`screens/grow/progress.ts`).
  - a work mode by `modeWord` (`screens/control/rows.ts`).
  - a reading by the catalogue group `home.metric`.
  - an alarm rule by `ruleTitle` (`i18n/alarm-line.ts`).
- **a diary line**:
  - `DayLine`s are `dayLines` (`screens/grow/diary/days.ts`), newest first whatever order they are handed, and
    `forwardsOf` turns them oldest first for Verlauf, an alarm still open standing at its newest firing.
  - one silence is one line however often it was raised (`silenceRuns`), filed under the day it began
    (`filedBySilence`), and one row of Vorbei (`silenceLeads`, `screens/alerts/inbox.ts`).
  - a grow split into stages is named by `splitWords` (`screens/grow/progress.ts`).
  - a harvest's weights are corrected in `HarvestWeights` (`screens/grow/`, with the sheet's words in `harvest.ts` and
    the write `useWeighAgain`, `api/lifecycle.ts`), which `openWeights` of the log context opens from a harvest's line.
  - `DiaryLine` (`screens/grow/diary/DiaryLine.tsx`) on `ui/Lines` wherever lines of a diary are listed - Start, the day
    cards, Bericht, Verlauf, a shared place - and `Line` with `EntryWords` on a device's diagnosis.
  - a line's words are composed in `ui/EntryWords.tsx` alone, the plants it is about named by its `plants`. A line's
    pictures are its own control: the count opens `ui/PictureViewer`, and where a share link shows them `PictureStrip`
    (`ui/PictureViewer.tsx`) draws them in the line, as the correction sheet does.
  - a grow's bar is `GrowBar` (`screens/grow/GrowBar.tsx`), on the grow page alone.
- **a figure's range**:
  - the ranges a person's figure is held to are the contract's `TARGET_RANGES`
    (`shared-types/src/v1/configuration-fields.ts`), which `FIGURES` (`screens/control/climate/figures.ts`) and the plan
    editor read.
  - a figure outside one is said by `rangeRefusal` / `rangeSaid` and a server's refusal of it recognised by
    `refusedForRange` (`screens/control/climate/range.ts`), and the stepper passes on what was typed, never a clamped
    figure (`targets/Stepper.tsx`).
- **a device and its climate**:
  - regulation is switched off and on by Betriebsart's card (`ModeCard`, `screens/control/ModeCard.tsx`) and on by
    `ControlOff` beside it for a device with no work modes and on a leading device's page, and `useSwitchOn`
    (`screens/devices/switch-on.ts`) says the toast.
  - maintenance is begun, told and ended by `MaintenanceControl` (`screens/devices/Maintenance.tsx`), whose `standing`
    form under Alarme never offers a start.
  - whether a device is heard is worded by `livenessWords` (`ui/age.ts`) for the pill and for a card's line, and a place
    by its lead device - the controller or the fridge module, heard or not (`leadOf`), its figures (`leadValuesOf`, both
    `screens/control/lead.ts`), the climate a second one would meet there `climateHeldBy` (a place takes one), and its
    silence - by `judgedBy` and a lead heard whose first values are coming by `comingOf` (`screens/start/attention.ts`),
    for Start, its card, the header's choice of place and Steuerung's head.
  - a plan step's name by `stepTitle` / `ownStepName`, with `usePlanWords` fetching the catalogue a stored name or
    reason is in, a step's rest in words `leftWords` - on `timeWords` (`ui/age.ts`), the one family of words for a span,
    which an episode's length in Meldungen is said in too (`lastedWords`) - and a step that writes nothing
    `stepWritesNothing` (`screens/control/plan-labels.ts`).
  - the devices of a place that wait for their first settings `usePlaceClimate().awaiting`
    (`screens/grow/phase-climate.ts`), which a stage's climate is sent to as well.
  - the climates of one stage are the chip row `StageClimates` (`screens/grow/ClimatePick.tsx`) with `keptPreset`
    (`ui/presets.ts`), in the phase and split sheets and the plan editor, and what a device holds in their figures
    `heldNow` / `useHeldNow` (`screens/grow/phase-climate.ts`).
  - a device's count of alarm rules is the server's (`counts` on the rules page, `useAlarmRulesOf`,
    `api/alarm-rules.ts`), never the length of the page read.
  - "Erweitert" as a fold is `ui/advanced/AdvancedFold.tsx`, and what a server said in its own words `Raw`
    (`screens/camera/Film.tsx`).
- **which alert leads**:
  - `worstFirst` (`screens/alerts/inbox.ts`) orders Meldungen's open list, Start's sentence and the cards' rank.
  - a place's alerts with the device each is about are `placeAlerts` (`screens/start/place.ts`), read by
    `usePlaceAlerts` (`screens/start/reads.ts`) from the bell's own read.
- **asking and answering**:
  - an inline question is `ui/Asking.tsx` (it brings itself into view and takes Escape; with `danger` its yes is the one
    danger style, `.dangerFilled`; with `quiet` its yes is outlined, where the button that asked stays filled beside
    it), and every question's yes with "Abbrechen" beside it is `Answer` there, which the asks that are not inline use
    too. Typed input is not thrown away unasked (`Unsaved` there): `ui/Sheet.tsx` asks it by itself on every way out
    that is not a button of the sheet's own - cross, backdrop, handle, Escape, Back, the arrow to the step before, a
    link in it, a tapped push - once a field in it reads differently than when it was entered (`ui/typed.ts`). A new
    sheet does nothing for it.
  - it passes `dirty` only where its fields do not tell (pictures picked, a keypad, a draft compared as a whole), and
    marks a field that is no draft - saved as it is stepped, a handle typed to confirm - with `data-no-draft`. A form
    that goes on standing once it is saved says so with `typingSaved(<its element>)`, or its fields hold a new release
    until the page is left. Edits on a page are guarded by `LeaveGuard` (`screens/grow/scheme/LeaveGuard.tsx`: the
    router's `useBlocker` and `beforeunload`).
  - a sheet opened from an admin table's row renders outside the row (`OutOfTheRow`, `screens/admin/parts.tsx` - the
    pinned actions cell is a stacking context, and a sheet inside it lay under the later rows' pinned cells), a name put
    right `ui/NameSheet.tsx` (a grow's, a plant's, a firmware build's; `refused` says under the fields why a name is not
    saved), a handle typed to confirm `HandleField` (`ui/SheetParts.tsx`), a label with its (i) kept to its last word
    `Named` (`ui/Help.tsx`), whether a link can carry camera pictures `picturesPossible`
    (`screens/me/sharing/links.ts`), a switch's 44 px target `.switch` (`ui/ui.module.css`).
  - a setting of the account is saved, answered and taken back by `useSaveAccount` (`screens/me/save.ts`), which the
    notification settings wrap (`useWriteNotifications`, `screens/notifications/write.ts`), a setting of a device by
    `useSaved` (`screens/control/climate/saved.ts`), a write of the grow pages by `useAnswered`
    (`screens/grow/told.ts`), what came down as the harvest lines say it `useHarvests` (`api/lifecycle.ts`), anything
    else by `tell` (`log/log-context.ts`). An undo's answer is composed once (`undoneLabel`, `log/lines.ts`), and `Told`
    takes no undo without what holds again.
- **what is due**: `useDue` with `duePlaces` (`screens/start/due.ts`) for Start's order and counts, the inbox and the
  bell.
- **nothing here**:
  - `NothingHere` (`ui/PageState.tsx`) is the dashed note that says so, with a way on where there is one.
  - a page that could not be read is `LoadFailed` with its read and its title (Start's `StartFailed` is it, with when
    the page last loaded under it), a page waiting for its whole read `Waiting` with its `title`, an address that names
    nothing `NoLongerHere`, and an address the app has no page for `screens/NotFound.tsx`. A read as a page holds it is
    `Read` (`api/read.ts`) - `useSocketTables` and `usePlaceDevices` hand it over too -, and several a page waits for
    fail as one with `together(...reads)`.
  - an "as of" under ten seconds is `isJustNow` (`ui/age.ts`).
- **a stream address**: `isStreamAddress` (`screens/camera/stream.ts`), the server's own rule (`rtsp://` or `rtsps://`
  with a host).
- **units**:
  - a dose's or a litre's unit is drawn through `unitShown` (`ui/figures.ts`), which writes the litre "L" and leaves the
    stored unit alone.
  - a dashed box that frames a question, an offer or a warning is no empty state and sets `ui.cardDashed` itself.
- **layout**:
  - a column with a gap (`stack1` to `stack4`), a page's column (`page`), a list without its bullets (`list`), the list
    of what a change will do (`effects`), a row that wraps (`wrap`, `wrapRow`), a row (`row2`, `row3`, `rowTop`), a head
    row with its ends apart (`headRow`), the text column beside a control (`textColumn`), two halves (`halves`), a
    picture that fills its frame (`cover`), a line cut at its end (`cut`), the redesign's card, its heading, its row,
    its wide button and its pill button (`panel`, `cardHeading`, `rowCard`, `wide`, `pill`) are classes of
    `ui/ui.module.css`, set in the markup beside a screen's own class.
  - a module declares only what is its own. `main.tsx` imports `ui.module.css` right after the global sheet, so it
    stands first in the built stylesheet and a screen's rule wins over a shared class by order. The "+ …" row that adds
    something is `.add` of `ui/Rows.module.css`. The room a page keeps under the toasts is theirs alone
    (`log/toast-room.ts`: `lastUsed`, the control a toast answers; `roomFor` and `clearance`, how much room and how far
    to scroll), set as `--toast-room` by `log/Toasts.tsx`, whose `clearOf` scrolls every standing toast's control clear
    of the box.

What stays apart, each with its reason, is in [the handover](../app-rewrite-handover.md#the-navigation-redesign).

## Verlauf

- **Verlauf** is `src/screens/timeline/`. `view.ts` is its address and nothing else: `viewOf` reads it, `viewParams`
  writes a change of it, and the arithmetic of a window lives beside them - `windowOf` (a chip, a width ending now, a
  window that stands still, a window named past now - today - which ends now and follows it, the day around a moment the
  chip does not reach), `askOf` (what the server is asked: a chip by its name, so Start's two curves and Verlauf share
  one cached answer; any other window by its two ends, today's by its own midnight so its answer keeps one key all day),
  `stepped`, `toNow`, `zoomed` over the ladder `WIDTHS`, `selected` for a stretch marked or pinched to, `dayHolding` /
  `dayWindow`, and `definitionOf` / `appliedOf` for a view kept in the account. The parameters: `range` (`24h` left out,
  `7d`, `30d`, `phase`, `grow`), `from` + `to` (a window that stands still), `last` (seconds of a width ending now that
  no chip names), `at` (the cursor), `grow`, `device`, `show` (the keys ticked: metrics, `m.<key>` for a grow's own
  measurement, `light`, `outputs`, `diary`, `machine`), `one`, `step`, `vpd`, `compare` (`grow:<id>` or `space:<id>`),
  `focus`. `model.ts` turns one answer into what is drawn - which curves the place offers and which are ticked, each
  panel as a `Plot` with its figures, the strips and the curve each stands under (`ACTS_ON`), what a cursor reads, the
  table - so `Timeline.tsx` holds the view and the reads and nothing of the arithmetic. An output is read from the
  answer's `points` alone (`figureAt`, `blocksOf`, and `overTime` for its share and mean level, each drawn stretch by
  its width; where a stretch begins is `startsOf`, by the lane point's `resumed` - the server's verdict on a silence, of
  which the page works out none; the card reads the silence a cursor stands in from the answer's `silences`
  (`silenceAt`); a lane's `spans` only name the lamp's stretches by the clock, in `Strip.said`, the words beside its
  name), `restOf` says where the cursor rests - the device's last reading, else the window's last drawn point - and
  `readAt` what it reads: one point for every figure and output of the card and of each panel's head
  ([app-ux-timeline.md](app-ux-timeline.md)). `Panel.tsx`, `Strips.tsx`, `CursorCard.tsx`, `DiaryCard.tsx` and
  `Adjust.tsx` draw, in the order the layout shows them, so the keyboard meets them as they are seen (`useTwoColumns`,
  the page's own 1200 px breakpoint); `labels.ts` says when; `window.ts` holds the bands by day and night and the
  picture of a moment. One read answers the page, `GET /v1/spaces/{id}/timeline` (`useTimeline`, `src/api/timeline.ts`),
  asked for every panel a place can have so the sheet offers a tick only for what is there; a second one of the same
  route is what is laid over, and a grow's own measurements come from `useMeasurementSeries`. What the place reads now
  comes with the answer (`reading`), so the page asks no `/live`: `panelsOf` closes each curve of a window that holds
  that reading with it, which is what "jetzt" is, for a share link's reader as for the owner. The cursor is the
  address's `at` and nothing else: only while it is dragged, and from being set down until the address has followed, is
  it held in state, which every change of `at` clears. A read that fails for a new window leaves `data` empty in
  TanStack Query - `keepPreviousData` holds only while pending - and, asked again, goes back to "pending" with no error;
  so `usePage` keeps the last answer and which window was refused with what itself, and hands them on as `failed` and
  `refusal` until a read succeeds. What an address names is looked up first in what the account holds (`Vain`): a device
  it has not got and a grow that stands in no place are said and dropped without asking, and a grow is looked up in the
  account's list of grows before it is asked by itself (`useNamedGrow`, `api/grows.ts`) - a deleted one is said gone
  ("gibt es nicht mehr"), and nothing answers 404. Gone is only what the whole list was read without, or what answers
  404 asked by itself: a read that fails otherwise - a 500, no connection - leaves `grow=` in the address, the server is
  asked for the window as the address names it, and the page says the grow could not be loaded (`unread`; the ninth
  whole-app walk found an existing grow called deleted and dropped from the address while `/v1/grows` answered 500); a
  device of the account that never stood in the place is told by the server's refusal (`device_not_here`). A change of
  the view is a `setSearchParams` with `replace`, which React Router applies as a transition: what has to show at once -
  a tick in the sheet, the cursor under a thumb - is held in state beside it. `terp.curves` remembers the last ticks for
  an address that names none. The page a share link shows (`SharedTimeline`) is the same screen without the account's
  half (`Own`), its head in rows at any width, held inside a link's window where it ends (`bounds`, through `inside` of
  `view.ts`; [app-ux-timeline.md](app-ux-timeline.md)).
