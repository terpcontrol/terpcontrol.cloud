---
summary: The web app's technology - layout of webapp/, routes, build and dev server, the shared contract, API client and session (401 vs unreachable), charts, media URLs, PWA and push, lint and tests, device data and leftovers to expect; read before changing webapp/
updated: 2026-12-24
source: AI assistants over MCP (Chris, 2026-12-24); the same view for readers from outside, a grow entered by its phases, films per phase (Chris, 2026-12-24; the form - strip, tabs, player - by the agent that built it); Betriebsart as a card over the climate, its page gone (Chris, 2026-12-16); API tokens and the sign-in flow (Chris, 2026-12-16); the service worker hiding the API docs under /api (2026-12-15); usage statistics through the website's Umami (Chris, 2026-12-04); the demo drawn as managing its places, its writes refused in the client (Chris, 2026-11-30); the look "Marke fein" built, Inter's digit face back (2026-11-26); the eleventh whole-app walk's lists built - one lead grow, the take-back of a climate written, a phase set again (the redesign session's fix round of 2026-11-16); the tenth whole-app walk's lists built - the grow a page shows, a phase's toast, the bar items a place chip holds, a line's grow and device among its stretch's (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a device called among its place's, one family of time words, the grows beside, a grow unread (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - a device called by id, name and type, a grow by address, the lamps in the dark, the plan's mark (the redesign session's fix round of 2026-11-15); a lamp module dark while its place dries too (Chris, 2026-11-15); the seventh whole-app walk's lists built - the lamps of a place, a toast beside a short sheet (the redesign session's fix round of 2026-11-15); the sixth whole-app walk's lists built - outputs by kind of hardware, the lamps of a place, a correction's head, an open alarm's run (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - one order for a day's lines, the harvest weights sheet, a place's one climate, a release's draft, a split's words, a heard lead, one title separator, a step's rest (the redesign session's fix round of 2026-11-14); the fourth whole-app walk's lists built - the lead heard or not, a link's address, the harvest lines (the redesign session's fix round of 2026-11-14); the third whole-app walk's lists built - the entry sheet's targets, a place judged by its lead device, a step's name, `PlaceGone`, `Named` (the redesign session's fix round of 2026-11-14); the second whole-app walk's lists built - one failed read of several, an ask's quiet yes, a state said (the redesign session's fix round of 2026-11-14); the final fix round's second part - every page centred (Chris, 2026-11-13), a range refused in one place, one guard for unsaved edits, a page leading to Start when its place goes, a sheet out of an admin table's row, Verlauf's keyboard order (the redesign session of 2026-11-13); the final fix round after the whole-app walk - a line's pictures and plants, the grow's bar, one failed state, units, the toast's tab order, a rule count from the server (the redesign session of 2026-11-13, not Chris); Verlauf's eighth list - strips and the card take the answer's verdict on a silence (the redesign session of 2026-11-13, not Chris); what exists once after the consolidation pass (the redesign session's consolidation pass of 2026-11-13); Verlauf's seventh list - strips cut by the shared silence rule, a wide page centred (the redesign session of 2026-11-13, not Chris); a root wider than a page of text (Verlauf's sixth walk, the redesign session of 2026-11-13); Ich, Meldungen and the screens behind Verwaltung, and the window title of a page under another (the redesign session of 2026-11-13); Chris (PR reviews and sessions 2026-08..10); React rewrite sessions 2026-09..10 (#104, merged 2026-10-04) and follow-ups to #143; codebase cleanup (2026-10-08); checked against webapp/ on 2026-10-08; navigation redesign, bar, addresses, chosen place and Start (2026-11-12); the build dropping `backdrop-filter`, found on a built bundle (2026-11-12); Steuerung, device and camera pages, shared rows and page head (the redesign session of 2026-11-12); the one save path, pages by device, the arrow that steps back and the toasts after that session's critic's walk (2026-11-12); Verlauf as one page, its address, the plot and its gestures (the redesign session of 2026-11-12); where the toasts stand while a sheet is open, and the one name of an alarm rule (the same session after its critic's second walk, 2026-11-12); Verlauf's walk and its fixes (the redesign session of 2026-11-12); what exists once: the redesign session's clearing-up round of 2026-11-13; the one order of alerts, the undo answer, the grow pages' answers and the toast room (the redesign session after its critic's walk of the clearing-up round, 2026-11-13)
paths:
  - webapp/**
---
# The web app

`webapp/` is the React app that replaced the Angular/Ionic one (#104, merged 2026-10-04). This is how it is built
and what to know before changing it. Times, dates, numbers and translations have their own document,
[webapp-time-and-language.md](webapp-time-and-language.md). Elsewhere: the library choices and the look in
[ADR 0002](../adr/0002-app-rewrite-frontend-stack.md); how the app must behave and look in [app-ux.md](app-ux.md),
its words in [app-wording.md](app-wording.md); running it in README "Development" and `CLAUDE.md`; the API in
[server.md](server.md); tests in general in [testing.md](testing.md), CI in [ci-and-release.md](ci-and-release.md);
rules learnt during the rewrite in [app-rewrite-handover.md](../app-rewrite-handover.md).

## Layout

| Path | What |
| --- | --- |
| `src/main.tsx` | keeps the install prompt, loads the catalogues, renders |
| `src/app/` | `routes.tsx`, `shell/` (bars, rail, the choice of place, notices), `RequireSession.tsx`, `OldAddresses.tsx` + `old-charts.ts`, `places.ts` (deep links, the chosen place), `install.ts` |
| `src/api/` | one module per resource with its TanStack Query hooks and query factories; plumbing: `client.ts`, `session.ts`, `clock.ts`, `read.ts`, `write.ts`, `pages.ts`, `problem.ts`, `config.ts`, `query-client.ts` |
| `src/ui/` | shared primitives (`Sheet`, `SheetParts`, `NameSheet`, `Menu`, `Lines`, `Rows`, `PageHead`, `OfflineHelp`, `Switch`, `Asking`, `BackLink`, `Help.tsx` `Help.tsx`, `advanced/`) and one-place helpers (`zone.ts`, `days.ts`, `wall-clock.ts`, `age.ts`, `figures.ts`, `units.ts`, `naming.ts`, `stored.ts`, `session-access.ts`, `refusal.ts`) |
| `src/log/` | the entry sheet, its send queue and undo toasts, `corrections.ts`, the moment a line is dated to (`Moment.tsx`, EXIF in `taken-at.ts`) |
| `src/charts/`, `src/i18n/` | ECharts binding, a plot as data, the gestures of a plot, the time axis; i18next setup, the device-message resolver and what an alarm rule is called (`ruleTitle`, `alarm-line.ts`) |
| `src/theme/`, `src/styles/`, `src/sw.ts` | `tokens.css`, `ThemeProvider`, `global.css`; the service worker |
| `public/` | manifest, icons, catalogues `assets/i18n/`, feeding schemes `assets/schemes/` |
| `test/`, `test/live/` | Vitest suites; the live ones need a running stack |

## Routes and addresses

- `src/app/routes.tsx`: the public routes (sign-in/up, recover, activate, `/privacy`, `/g/:slug/:tab?`,
  `/shared/:token/:tab?`, `/join`, `/:handle`) sit outside `RequireSession`, so a stranger never meets the sign-in page. `/g/:slug` and
  `/:handle` restore a stored session themselves, only to offer a signed-in reader Follow; `/shared/:token` restores
  none and draws no Follow. `/@handle` is routed as `/:handle` (React Router reads a parameter only after a
  slash) and ranks below every named route.
- The pages behind the session, and the item of the bar marked on each (`src/app/shell/tabs.ts`):

  | Address | Page | Bar item |
  | --- | --- | --- |
  | `/` | Start: the one place, the places by room, or the empty Start | Start |
  | `/spaces/:spaceId` | Start of one place | Start |
  | `/spaces/:spaceId/edit`, `.../remove`, `.../members` | "Ort bearbeiten", which the ⋯ on Start opens; "Ort entfernen" under it; who is let in, for a member who may not manage the place (whoever may is sent to `edit`) | Start |
  | `/grow/:tab?` | the grow running in the chosen place - its diary, and `pictures`, `plants`, `feeding`, `report` - else the offer to start one | Grow |
  | `/grows`, `/grows/new`, `/grows/:growId/:tab?`, `.../plants/:plantId`, `.../measurements` | every grow ("Alle Grows"); one grow with the same tabs | Grow |
  | `/grows/schemes`, `/grows/share-links`, `/grows/following` | what belongs to growing without being a grow, behind the doors of "Alle Grows" | Grow |
  | `/log` | opens the entry sheet | - |
  | `/timeline` | Verlauf of the chosen place, its whole view in the query (below) | Verlauf |
  | `/control/:page?` | Steuerung of the chosen place, and the pages behind its rows: `alarms`, `plan`, `outputs`, `mode` | Steuerung |
  | `/devices/:deviceId/:page?`, `/devices/:deviceId/sockets/:socket` | a device's own page with `advanced`, `details` under it; one smart socket | Steuerung |
  | `/devices` | names nothing: the not-found page inside the shell | Steuerung |
  | `/cameras/add` | adding a camera (`?kind=rtsp` opens the page on its address form, `?space=` with that place chosen) | Steuerung |
  | `/claim` | adding a device: **outside the bar** (`handle: BARE` on the route; `AppShell` then draws the page alone, with the toasts and the window's title), as `/spaces/:spaceId/edit` and `.../remove` are; `?space=` claims into a place, `?device=&ask=&at=&made=` picks a flow up | - |
  | `/connect` | the consent screen of the API sign-in flow ([ADR 0008](../adr/0008-api-tokens-and-the-sign-in-flow.md)), outside the bar like `/claim`: `GET /oauth/authorize` sends the browser here with the client's request in the query, the answer goes to `POST /v1/api-tokens/authorizations` and the browser to the `redirectTo` it gets back (through `screens/connect/leave.ts`, because jsdom cannot replace `window.location`). Whether the address may be used is the server's to judge | - |
  | `/cameras/:cameraId` | a camera | none |
  | `/alerts`, `/tasks` | Meldungen (`screens/Alerts.tsx`) and the task list reached from it | none |
  | `/me`, `/me/notifications`, `/me/account`, `/me/api-tokens`, `/me/assistants`, `/me/appearance`, `/me/diary`, `/me/privacy`, `/me/premium`, `/me/about` | Ich and the page behind each of its rows (`screens/me/`; `MePage` in `parts.tsx` is their frame, `save.ts` how a setting is saved and answered) | none |
  | `/admin/fleet`, `/admin/firmware`, `/admin/users`, `/admin/demo`, `/admin/devices/:deviceId` | the screens behind Ich › Verwaltung, tabs of one head (`AdminHead`, `screens/admin/parts.tsx`); one device, read for support | none |

- **Start** is `src/screens/start/`: `Start.tsx` decides what `/` is - one place (`PlaceStart.tsx`, also the page of
  `/spaces/:spaceId`), a grow that stands in no place (`GrowStart.tsx`), the cards of several (`Places.tsx`) or the
  empty Start - and `place.ts` holds what all of them decide before drawing: the status sentence, a reading's
  verdict, the lamp's window. `card-status.ts` is the same sentence for a place's card and the header's choice of
  place, so the three never disagree about a tent.
- **Grow** is `src/screens/grow/`: `CurrentGrow.tsx` (the bar's item) and `GrowPage.tsx` (a grow by its id) draw
  the same `GrowScreen` - `GrowHead`, `GrowMenu` and the tab the address names (`grow-tabs.ts`: the diary is the
  address itself, an unknown segment leads there). The diary reads `GET /v1/grows/{id}/diary` (`useGrowDiary`, a
  few weeks a page), the pictures the same weeks without their climate, `GET /v1/grows/{id}/pictures`
  (`useGrowPictures`), which costs the server no time series: `diary/days.ts` puts a day's answer into the
  words and the order a card draws - titles, the climate line, the folded lines, the pictures of a day - and
  `diary/Diary.tsx`, `diary/DayCard.tsx` and `pictures/Pictures.tsx` draw them. A line is `ui/Lines.tsx`, the row
  Start's last lines are too. `Grows.tsx` is the list at `/grows`. The days are drawn by `Days` for whoever reads
  (`DiaryReader` in `diary/days.ts` says what the diary gives them the way to): the grow's own page hands it the
  sheet that corrects a line and the curve of a moment, the public page (`screens/public/Diary.tsx`) neither.
  Each tab is a component that reads as a member and a view that only draws (`DiaryView`, `PicturesView`,
  `ReportView`, `PlantRows`, `SchemeView`); the public page feeds the views from `PublicAddress` (`api/public.ts`),
  the one thing that differs between a slug and a link. A view uses no hook that needs a session (`useCorrecting`,
  `useLog`, `useOwnSchemes`).
  A grow's days are counted in the owner's zone, which a grow carries as `summary.zone`; a client that counts a
  day itself - the day a line is dated to - hands it to `growDayAt`.
- **Steuerung** is `src/screens/control/`: `Control.tsx` draws the page and the pages behind its rows.
  `PageRows.tsx` is the one assembly of those rows - which of Alarme, Grow-Plan and Ausgänge a list
  of devices has something on, and what each row says (`rows.ts`, which also dates what a silent device is said to
  do, `standOf`) - drawn for a place by Steuerung and for one device (`alone`, its links carrying `?device=`) by
  that device's own page. `ByDevice.tsx` draws a page behind a row device by device, and the sentence of a page
  with nothing (`NothingHere`); `lead.ts` says which device is the place's climate and the order of the others
  (`inOrder`). `climate/` is the light and the targets of one device: `Climate.tsx` (the targets, each write
  through one `write()` that pauses a plan where it has to and answers with the toast), `LightCard.tsx` with
  `LightSheet.tsx`, `PresetSheet.tsx`, `ValueSheet.tsx` (the sheet any figure of a device is changed on),
  `Pending.tsx` (the note on what a device has not been handed) and `saved.ts` - **the one save path**:
  `useSaved(device).say(what, undo, from, also, state)` answers a write with the toast - with `state`, a state
  switched said as the state ("Regelung aus") where the device is heard -, `useSettings(device)` writes the
  settings beyond the targets and reads what is pending of them. `devices/Settings.tsx` holds the lines every
  such setting is drawn with (`SettingsBlock`, `NumberSetting`, `ChoiceSetting`, `SwitchSetting`), of which the
  panels of a Plantalytix Socket, a LIGHT, an AIR fan and a fridge's fans are made. `Outputs.tsx` is a page of
  its own, `ModeCard.tsx` Betriebsart's card over the climate with its sheet of modes, `DevicesHere.tsx` the cards and rows of what stands in the place, `held-light.ts` the one
  reader of a lamp held by hand, `alarms/use-silence.ts` the hour of silence an alert's
  card shares. `OwnSettings.tsx` draws what one device is set to, for the lead on Steuerung and for every other
  device on its own page. **A device's pages** are `src/screens/devices/`: `DevicePage.tsx` (the page, `advanced`
  and `details` under it), `DeviceSettingsSheet.tsx` (rename and move), `Firmware.tsx` with `FirmwarePin.tsx` and
  `firmware-builds.ts`, `DeviceActions.tsx` (maintenance, restart, update - shared with Steuerung's card),
  `Maintenance.tsx` (the maintenance control, also Start's, and the restart sheet), `ControlSwitch.tsx`,
  `SocketPage.tsx`, `SocketSheets.tsx` (the pairing row, the change and remove sheets) and `HandHold.tsx` (the
  one control for an output held by hand, also under Ausgänge). **The camera page** is
  `src/screens/camera/CameraPage.tsx` with `days.ts` (the slider's days, from the grow's diary read), `Films.tsx`
  and `CameraSettings.tsx`; the day it shows and the diary it leads to share `?day=`
  (`screens/grow/diary/read-back.ts`). **Start** reads the place's lamp once for the page and its card (`useLamp`,
  `screens/start/reads.ts`). What a silent device has not been handed is `pending` of `useDeviceLive`
  ([server-engines.md](server-engines.md#read-models)), read through `climate/figures.ts`.
- **The chosen place** (`src/app/places.ts`) is what `/grow`, `/timeline` and `/control` show: the place
  their address names in `?space=`, else the one chosen (`terp.place` in this browser, a store the header's chip and
  the page both follow), else the first of Start's order (`sortedByAttention`), which is then kept. `usePlaceChoice`
  is the one resolver - the pages read it through `useCurrentPlace`, the chip (`shell/PlaceChoice.tsx`) and the entry
  sheet's aim (`log/underneath.ts`) directly. The chip stands back while the address names a place that is none of
  the places in use - an ended one, read only -: it named the chosen place beside that place's curves (the eighth
  whole-app walk). A page that belongs to one place says so with `usePageOfPlace` (a
  grow's pages with `usePageOfGrow`): that chooses the place and tells the chip where a choice leads, as
  [app-ux.md §2](app-ux.md#2-navigation-and-the-place-page) lists it. A choice made on one of the four is a navigation
  to the item's address with `?space=` - on a page below Steuerung to that page's address -, kept once that
  address is on screen. The effect that keeps a pick does not write over a choice made since its render: the page mounted
  with it may have chosen first. `useCurrentPlace` takes a `?space=` the account has not got out of the address, but
  not while the home is being read again - a link names a place made a moment ago before the home lists it.
  `timelinePath` and `controlPath` build the links that name a place - `controlPath(spaceId, page, { device })`
  the one that opens a page behind Steuerung's rows with a device unfolded -, `devicePath`, `socketPath` and
  `cameraPath` those to a device, one of its sockets and a camera. The way back is no part of a link: the head's
  arrow steps back in history (`ui/BackLink.tsx`, [app-ux.md §2](app-ux.md#2-navigation-and-the-place-page)), and
  only a socket's row under Ausgänge hands its page an address (`leadingBackTo`), for the page to put in its own
  place once the socket is removed. Verlauf's view is read and written
  only in `src/screens/timeline/view.ts` (below), through which `app/old-charts.ts` maps old bookmarks too.
- **What exists once - look here before writing a second** (the redesign session's clearing-up round and its
  consolidation pass of 2026-11-13; the audit before the redesign had found such ideas built three to nine times):
  - *places*: where a thing may be put is `placesFor` (the places the session may manage), an owner's places in
    use `placesOf`, both in `app/places.ts`; the grow a place leads with where two stand `placeAim`
    (`log/targets.ts`), asked by `usePlaceGrow` (`log/underneath.ts`, the sheet's last chip from `useLastAim`) for
    Start, Grow and Verlauf; the grow Grow shows `growShown` (`app/places.ts`), which Eintrag over it aims at
    (`openingOf`, `log/underneath.ts`); whether a phase set again begins nothing `standsInStage`
    (`screens/grow/phase-effect.ts`); the way back from a climate written to a place `usePlaceTakeBack`
    (`screens/grow/phase-climate.ts`), and the climate a device's stage rules follow `rulesClimate` /
    `readRulesClimate` (`api/alarm-rules.ts`), which Alarme heads its group by; the bar items a place chip holds `usePlaceItems`
    (`app/shell/tabs.ts`); the grows running in a place besides one `alsoIn`
    (`screens/space/movable-grows.ts`), which a climate chosen in a phase sheet names by `useGrowsBeside`
    (`screens/grow/phase-climate.ts`); a link's address - an invite's, a share link's - set to break only after a slash `LinkAddress`
    (`screens/space/members/InviteTerms.tsx`); the kinds of a place `PLACE_KINDS` and the kind a device's new
    place gets `placeKindOf` (`ui/naming.ts`); the chip row that chooses a place in a sheet `ui/PlaceChoices.tsx`
    (what a sheet offers beyond places - "+ Neuer Ort" - is its children; "Ort entfernen" and "Neuer Grow" keep
    selects, as the prototype draws them); a device is moved by one write, `PATCH /devices/{id}` (`useUpdateDevice`,
    `api/devices.ts`), from its sheet, from the claim and from "Ort entfernen";
  - *leaving and ending*: `leaveUnderSheet` and `hasLeft` (`app/places.ts`), the place the open page belongs to
    `usePagePlace` (`app/places.ts`), which `LostSight` (`app/shell/LostSight.tsx`) watches to lead to Start when it
    goes out of sight, `PlaceEnded`, and `PlaceGone` for a page about one place at an address its places in use do
    not hold (`screens/place/PlaceTitle.tsx`), `useEndPlace` (`api/spaces.ts`);
  - *what a line is written against*: the entry sheet's targets `targetsOf` (`log/targets.ts`), each grow of a
    place a target of its own (the home's card names the newer alone, `alsoIn` the others), which Verlauf's note
    reads too; the grow a line names on Start, in Verlauf and on a place's link `lineGrow` (`ui/entries.ts`); what a
    phase written from a sheet says it did, `phaseTold` (`screens/grow/phase-climate.ts`); what a recorded feed is corrected with `keptDoses` (`log/defaults.ts`);
  - *names*: a device's settings by the one table that names a device document's figures, `settingWords` and
    `configurationChange` (`i18n/configuration-change.ts`), for the diary's change lines and admin's support view -
    which reads what the cloud keeps beside the document (`settings`, `control`) by the same table; a
    camera's newest picture and when it was taken by `useLatestStills` / `useLatestStillTimes` (`api/cameras.ts`, one
    query); a device by `deviceName` / `deviceTitle` among `standingWith`, and a line's or an alert's device among those
    of its place - or of its stretch, a diary day's or Verlauf's window's (`stood`) - by `calledIn` - one an answer names that the account may hold no longer from what the answer says
    (`TimelineDevice`: Verlauf's `SpaceTimeline.devices`, the overview's and the diary page's `devices`) -, a camera by `cameraTitle`,
    `camerasCalled` and `useCameraCalled`, the tail that tells two apart by `camTag` (`ui/naming.ts`,
    `ui/camera-name.ts`); the outputs a kind of hardware drives by `outputsOf` (`ui/climate-hardware.ts`), which an
    alarm rule may watch and a light output is believed by; the lamps of a place by `lampsAmong`, each by `lampName` where there are several, what a
    climate does to each - whose light it sets, what the others keep, germination's or drying's dark for all - by
    `lampsSaid` (with `lampsLeft`, and `lampsBack` for what a darkened lamp module gets back when the spell ends), a
    lamp that burns where the place germinates or dries by `litInTheDark`, a lamp module where the lamp itself is
    shown - its page, its card, a move - by `lampInTheDark` (`screens/control/held-light.ts`), and the spell that
    darkens a place by `darkSpellOf` / `darkStage`, of a place's devices by `darkSpellAmong`
    (`ui/climate-hardware.ts`); the germination a device's "too humid" goes by - its own or its place's - by
    `germinationOf` (`shared-types/src/v1/climate-presets.ts`), which the rules page serves as `germination`; the
    calendar mark on what a running plan writes back is `PlanMark` (`screens/control/climate/PlanMark.tsx`); the lamps Start reads by `useLamp`
    (`screens/start/reads.ts`); a grow's day beside its name by `growDay` (`screens/grow/progress.ts`); a work mode by
    `modeWord` (`screens/control/rows.ts`); a reading by the catalogue group `home.metric`; an alarm rule by
    `ruleTitle` (`i18n/alarm-line.ts`);
  - *a diary line*: `DayLine`s are `dayLines` (`screens/grow/diary/days.ts`), newest first whatever order they are
    handed, and `forwardsOf` turns them oldest first for Verlauf, an alarm still open standing at its newest firing;
    one silence is one line however often it was raised (`silenceRuns`), filed under the day it began
    (`filedBySilence`), and one row of Vorbei (`silenceLeads`, `screens/alerts/inbox.ts`);
    a grow split into stages is named by `splitWords`
    (`screens/grow/progress.ts`); a harvest's weights are corrected in `HarvestWeights` (`screens/grow/`, with the
    sheet's words in `harvest.ts` and the write `useWeighAgain`, `api/lifecycle.ts`), which `openWeights` of the log
    context opens from a harvest's line; `DiaryLine` (`screens/grow/diary/DiaryLine.tsx`) on `ui/Lines` wherever lines of a diary are
    listed - Start, the day cards, Bericht, Verlauf, a shared place - and `Line` with `EntryWords` on a device's
    diagnosis; a line's words are composed in `ui/EntryWords.tsx` alone, the plants it is about named by its
    `plants`. A line's pictures are its own control: the count opens `ui/PictureViewer`, and where a share link
    shows them `PictureStrip` (`ui/PictureViewer.tsx`) draws them in the line, as the correction sheet does;
    a grow's bar is `GrowBar` (`screens/grow/GrowBar.tsx`), on the grow page and under Start's picture;
  - *a figure's range*: the ranges a person's figure is held to are the contract's `TARGET_RANGES`
    (`shared-types/src/v1/configuration-fields.ts`), which `FIGURES` (`screens/control/climate/figures.ts`) and
    the plan editor read; a figure outside one is said by `rangeRefusal` / `rangeSaid` and a server's refusal of
    it recognised by `refusedForRange` (`screens/control/climate/range.ts`), and the stepper passes on what was
    typed, never a clamped figure (`targets/Stepper.tsx`);
  - *a device and its climate*: regulation is switched off and on by Betriebsart's card (`ModeCard`, `screens/control/ModeCard.tsx`) and on by
    `ControlOff` beside it for a device with no work modes and on a leading device's page, and `useSwitchOn` (`screens/devices/switch-on.ts`) says the
    toast; maintenance is begun, told and ended by `MaintenanceControl` (`screens/devices/Maintenance.tsx`),
    whose `standing` form under Alarme never offers a start; whether a device is heard is worded by
    `livenessWords` (`ui/age.ts`) for the pill and for a card's line, and a place by its lead device - the controller or the fridge module, heard or not (`leadOf`), its figures
    (`leadValuesOf`, both `screens/control/lead.ts`), the climate a second one would meet there `climateHeldBy` (a place takes one), and its silence - by `judgedBy` and a lead heard whose first values are coming by `comingOf` (`screens/start/attention.ts`), for
    Start, its card, the header's choice of place and Steuerung's head; a plan step's name by `stepTitle` / `ownStepName`, with `usePlanWords` fetching the catalogue a stored
    name or reason is in, a step's rest in words `leftWords` - on `timeWords` (`ui/age.ts`), the one family of words
    for a span, which an episode's length in Meldungen is said in too (`lastedWords`) - and a step that writes nothing `stepWritesNothing` (`screens/control/plan-labels.ts`); the devices of a place that wait for their first settings `usePlaceClimate().awaiting` (`screens/grow/phase-climate.ts`), which a stage's climate is sent to as well; the climates of one stage are the chip row
    `StageClimates` (`screens/grow/ClimatePick.tsx`) with `keptPreset` (`ui/presets.ts`), in the phase and split
    sheets and the plan editor, and what a device holds in their figures `heldNow` / `useHeldNow`
    (`screens/grow/phase-climate.ts`); a device's count of alarm rules is the server's (`counts` on the rules
    page, `useAlarmRulesOf`, `api/alarm-rules.ts`), never the length of the page read; "Erweitert" as a fold is `ui/advanced/AdvancedFold.tsx`, and what a server said
    in its own words `Raw` (`screens/camera/Film.tsx`);
  - *which alert leads*: `worstFirst` (`screens/alerts/inbox.ts`) orders Meldungen's open list, Start's
    sentence and the cards' rank; a place's alerts with the device each is about are `placeAlerts`
    (`screens/start/place.ts`), read by `usePlaceAlerts` (`screens/start/reads.ts`) from the bell's own read;
  - *asking and answering*: an inline question is `ui/Asking.tsx` (it brings itself into view and takes
    Escape; with `danger` its yes is the one danger style, `.dangerFilled`; with `quiet` its yes is outlined,
    where the button that asked stays filled beside it), and every question's yes with "Abbrechen" beside it is
    `Answer` there, which the asks that are not inline use too. Typed input is not thrown away unasked
    (`Unsaved` there): `ui/Sheet.tsx` asks it by itself on every way out that is not a button of the sheet's own -
    cross, backdrop, handle, Escape, Back, the arrow to the step before, a link in it, a tapped push - once a field in it reads differently than
    when it was entered (`ui/typed.ts`). A new sheet does nothing for it; it passes `dirty` only where its fields do
    not tell (pictures picked, a keypad, a draft compared as a whole), and marks a field that is no draft - saved as
    it is stepped, a handle typed to confirm - with `data-no-draft`. A form that goes on standing once it is saved says so with
    `typingSaved(<its element>)`, or its fields hold a new release until the page is left. Edits on a page are guarded by `LeaveGuard`
    (`screens/grow/scheme/LeaveGuard.tsx`: the router's `useBlocker` and `beforeunload`); a sheet opened from an admin table's row renders outside the row (`OutOfTheRow`,
    `screens/admin/parts.tsx` - the pinned actions cell is a stacking context, and a sheet inside it lay under the
    later rows' pinned cells), a name put right `ui/NameSheet.tsx` (a grow's, a plant's, a firmware build's; `refused` says under the
    fields why a name is not saved), a
    handle typed to confirm `HandleField` (`ui/SheetParts.tsx`), a label with its (i) kept to its last word
    `Named` (`ui/Help.tsx`), whether a link can carry camera pictures `picturesPossible`
    (`screens/me/sharing/links.ts`), a switch's 44 px target `.switch` (`ui/ui.module.css`); a setting of the account is saved, answered and
    taken back by `useSaveAccount` (`screens/me/save.ts`), which the notification settings wrap
    (`useWriteNotifications`, `screens/notifications/write.ts`), a setting of a device by `useSaved`
    (`screens/control/climate/saved.ts`), a write of the grow pages by `useAnswered` (`screens/grow/told.ts`), what came down as the harvest lines say
    it `useHarvests` (`api/lifecycle.ts`),
    anything else by `tell` (`log/log-context.ts`). An undo's answer is composed once (`undoneLabel`,
    `log/lines.ts`), and `Told` takes no undo without what holds again;
  - *what is due*: `useDue` with `duePlaces` (`screens/start/due.ts`) for Start's order and counts, the inbox
    and the bell.
  - *nothing here*: `NothingHere` (`ui/PageState.tsx`) is the dashed note that says so, with a way on where
    there is one; a page that could not be read is `LoadFailed` with its read and its title (Start's
    `StartFailed` is it, with when the page last loaded under it), a page waiting for its whole read `Waiting`
    with its `title`, an address that names nothing `NoLongerHere`, and an address the app has no page for
    `screens/NotFound.tsx`. A read as a page holds it is `Read` (`api/read.ts`) - `useSocketTables` and
    `usePlaceDevices` hand it over too -, and several a page waits for fail as one with `together(...reads)`;
    an "as of" under ten seconds is `isJustNow` (`ui/age.ts`);
  - *a stream address*: `isStreamAddress` (`screens/camera/stream.ts`), the server's own rule (`rtsp://` or
    `rtsps://` with a host);
  - *units*: a dose's or a litre's unit is drawn through `unitShown` (`ui/figures.ts`), which writes the litre
    "L" and leaves the stored unit alone; a dashed box that frames a question, an offer or a warning is no empty state and sets
    `ui.cardDashed` itself;
  - *layout*: a column with a gap (`stack1` to `stack4`), a page's column (`page`), a list without its bullets
    (`list`), the list of what a change will do (`effects`), a row that wraps (`wrap`, `wrapRow`), a row (`row2`,
    `row3`, `rowTop`), a head row with its ends apart (`headRow`), the text column beside a control
    (`textColumn`), two halves (`halves`), a picture that fills its frame (`cover`), a line cut at its end
    (`cut`), the redesign's card, its heading, its row, its wide button and its pill button (`panel`,
    `cardHeading`, `rowCard`, `wide`, `pill`) are classes of `ui/ui.module.css`, set in the markup beside a
    screen's own class; a module declares only what is its own. `main.tsx` imports `ui.module.css` right after
    the global sheet, so it stands first in the built stylesheet and a screen's rule wins over a shared class
    by order. The "+ …" row that adds something is `.add` of
    `ui/Rows.module.css`. The room a page keeps under the toasts is theirs alone (`log/toast-room.ts`: `lastUsed`,
    the control a toast answers; `roomFor` and `clearance`, how much room and how far to scroll), set as
    `--toast-room` by `log/Toasts.tsx`, whose `clearOf` scrolls every standing toast's control clear of the box.
  What stays apart, each with its reason, is in
  [the handover](../app-rewrite-handover.md#the-navigation-redesign).
- **Verlauf** is `src/screens/timeline/`. `view.ts` is its address and nothing else: `viewOf` reads it, `viewParams`
  writes a change of it, and the arithmetic of a window lives beside them - `windowOf` (a chip, a width ending
  now, a window that stands still, a window named past now - today - which ends now and follows it, the day
  around a moment the chip does not reach), `askOf` (what the server is asked: a chip by its name, so Start's two
  curves and Verlauf share one cached answer; any other window by its two ends, today's by its own midnight so
  its answer keeps one key all day), `stepped`, `toNow`, `zoomed` over the ladder `WIDTHS`, `selected` for a
  stretch marked or pinched to, `dayHolding` / `dayWindow`, and `definitionOf` / `appliedOf` for a view kept in
  the account. The parameters: `range`
  (`24h` left out, `7d`, `30d`, `phase`, `grow`), `from` + `to` (a window that stands still), `last` (seconds of a
  width ending now that no chip names), `at` (the cursor), `grow`, `device`, `show` (the keys ticked: metrics,
  `m.<key>` for a grow's own measurement, `light`, `outputs`, `diary`, `machine`), `one`, `step`, `vpd`,
  `compare` (`grow:<id>` or `space:<id>`), `focus`. `model.ts` turns one answer into what is drawn - which curves
  the place offers and which are ticked, each panel as a `Plot` with its figures, the strips and the curve each
  stands under (`ACTS_ON`), what a cursor reads, the table - so `Timeline.tsx` holds the view and the reads and
  nothing of the arithmetic. An output is read from the answer's `points` alone (`figureAt`, `blocksOf`, and
  `overTime` for its share and mean level, each drawn stretch by its width; where a stretch begins is `startsOf`,
  by the lane point's `resumed` - the server's verdict on a silence, of which the page works out none; the card
  reads the silence a cursor stands in from the answer's `silences` (`silenceAt`); a lane's `spans` only name the lamp's stretches by the clock, in `Strip.said`, the words beside
  its name), `restOf` says where the cursor rests - the device's last reading, else the window's last drawn
  point - and `readAt` what it reads: one point for every figure and output of the card and of each panel's
  head ([app-ux.md §7](app-ux.md#7-verlauf-day-and-night)). `Panel.tsx`, `Strips.tsx`, `CursorCard.tsx`, `DiaryCard.tsx` and `Adjust.tsx` draw, in the order the layout
  shows them, so the keyboard meets them as they are seen (`useTwoColumns`, the page's own 1200 px breakpoint);
  `labels.ts` says when; `window.ts` holds the bands by day and night and the picture of a moment. One read
  answers the page, `GET /v1/spaces/{id}/timeline` (`useTimeline`, `src/api/timeline.ts`), asked for every panel a
  place can have so the sheet offers a tick only for what is there; a second one of the same route is what is
  laid over, and a grow's own measurements come from `useMeasurementSeries`. What the place reads now comes with
  the answer (`reading`), so the page asks no `/live`: `panelsOf` closes each curve of a window that holds that
  reading with it, which is what "jetzt" is, for a share link's reader as for the owner. The cursor is the
  address's `at` and nothing else: only while it is dragged, and from being set down until the address has
  followed, is it held in state, which every change of `at` clears. A read that fails for a new
  window leaves `data` empty in TanStack Query - `keepPreviousData` holds only while pending - and, asked
  again, goes back to "pending" with no error; so `usePage` keeps the last answer and which window was refused
  with what itself, and hands them on as `failed` and `refusal` until a read succeeds. What an address names
  is looked up first in what the account holds (`Vain`): a device it has not got and a grow that stands in no
  place are said and dropped without asking, and a grow is looked up in the account's list of grows before it is
  asked by itself (`useNamedGrow`, `api/grows.ts`) - a deleted one is said gone ("gibt es nicht mehr"), and nothing
  answers 404. Gone is only what the whole list was read without, or what answers 404 asked by itself: a read that
  fails otherwise - a 500, no connection - leaves `grow=` in the address, the server is asked for the window as the
  address names it, and the page says the grow could not be loaded (`unread`; the ninth whole-app walk found an
  existing grow called deleted and dropped from the address while `/v1/grows` answered 500); a device of the account that never stood in the place is told by
  the server's refusal (`device_not_here`). A change of the view is a
  `setSearchParams` with `replace`, which React Router applies as a transition: what has to show at once - a tick
  in the sheet, the cursor under a thumb - is held in state beside it. `terp.curves` remembers the last ticks for
  an address that names none. The page a share link shows (`SharedTimeline`) is the same screen without the
  account's half (`Own`), its head in rows at any width, held inside a link's window where it ends (`bounds`, through `inside` of `view.ts`;
  [app-ux.md §7](app-ux.md#7-verlauf-day-and-night)).
- The old Angular app's addresses still work (`OldAddresses.tsx`, `old-charts.ts`, redirects at the end of
  `screens`): `/login?recovery=|?code=` from old mails, `/demo` (website buttons; a signed-in user goes straight in),
  `/list`, `/account`, `/shares`, `/diagnostics`, `/device/<id>/<page>` (the same page of the device's place) and
  old chart bookmarks. Old share links (`?share=`) and `/link-expired` say the link ended. The addresses the
  rewrite gave up since - a place's own tabs, `/grows/archive` - get no redirect (Chris, 2026-11-11).
- nginx answers every path with `index.html`; the `*` route renders NotFound under the typed address.

## Build, configuration, dev server

- `npm run start:public` (`vite --mode public`) listens on all addresses and accepts any host name
  (`allowedHosts: true`) - the wildcard Chris asked for instead of a hardcoded host (#104 review, done in #133). It
  switches off Vite's DNS-rebinding guard, which is why plain `npm start` does not.
- The build-time configuration is read in `src/api/config.ts`. `VITE_API_URL` is compiled in: `scripts/set-env.mjs`
  (pre-hook of every start, dev, build and test:live script) writes `webapp/.env.local` from the root `.env`'s
  `API_URL_EXTERNAL`, and leaves a `.env.local` alone whose generated first line was deleted. The image turns the
  build args `API_URL_EXTERNAL`, `CUSTOM_LINKS_HTML` (an install's own links under the sign-in form, as HTML),
  `PRIVACY_URL` (linked from sign-up as information, not agreed to; empty: the app's own `/privacy`), `TERMS_URL`
  (empty: no terms checkbox; the server reads the same variable and records the acceptance) and `CUSTOM_SCRIPT_TAG`
  into `VITE_API_URL`, `VITE_CUSTOM_LINKS_HTML`, `VITE_PRIVACY_URL`, `VITE_TERMS_URL` and `VITE_CUSTOM_SCRIPT_TAG`.
- `CUSTOM_SCRIPT_TAG` is markup a plugin in `vite.config.ts` writes before `</body>` of `index.html`, not something
  React renders: a third-party snippet is a `<script src>` that must be parsed with the page, and a script set via
  `innerHTML` never runs. terpcontrol.cloud's dev and prod use it for the BugDrop feedback widget (see "Feedback
  widget" below).
- The About page (*Me › About*) and a feedback report name the commit the bundle is built from, as
  `v0.0.1 · a1b2c3d · production build` (issue #191): `package.json`'s version never changes, so only the commit
  tells two builds apart. `vite.config.ts` takes `APP_COMMIT` from the environment, else `git rev-parse HEAD`, and
  keeps its first 7 characters; anything that is not a hex hash counts as none, and then both lines read as before,
  without an empty separator. The image's build context has no `.git` (`.dockerignore`), so `up.sh` passes the
  checkout's commit as the `APP_COMMIT` build arg; a plain `docker compose up --build` names no commit unless
  `APP_COMMIT` is set. A deploy copies no `.git/` either ([ci-and-release](ci-and-release.md)).
- `vitest.config.ts` and `vitest.live.config.ts` spread `shared` from `vite.config.ts` (the `__APP_VERSION__` and
  `__APP_COMMIT__` defines and the `@` alias): a new define or alias goes there, or the tests compile differently from the app -
  `npm run test:live`, which CI does not run, once broke that way.
- `webapp/nginx.conf`: `index.html`, `sw.js` and `registerSW.js` are `no-store`; hashed `*-<8 chars>.js|css|woff2`
  are immutable; `/assets/` is `no-cache`, because those names stay the same across releases. `/.well-known/` never
  gets the app's page: what describes an API under a path of the same host is redirected there, the rest is 404
  ([ADR 0010](../adr/0010-ai-assistants-over-mcp.md)).

### The shared contract

- Types only from `@fg2/shared-types/v1`, imported type-only (`verbatimModuleSyntax`, lint rule
  `consistent-type-imports`), so the package never reaches the bundle. Runtime values only from the schema-less
  modules `@fg2/shared-types/v1-schemas/<module>.js`; never the index or a module with schemas, which pull in zod.
- A schema-less module names zod and the contract's schemas with `import type` only (`import type { z } from 'zod'`),
  which compiles away; a value import makes it a module with schemas. At runtime it may import another schema-less
  module (`day-night.ts` reads `configuration-fields.ts`). The simulator loads them too
  ([testing.md](testing.md#the-simulator-beyond-claudemd)).
- **Every such module must be listed in `optimizeDeps.include` in `vite.config.ts`.** They are CommonJS written by
  `npm run generate`; an unlisted one makes the dev server hand the browser a module without named exports - a
  blank page - while the production build and `npm test` pass. After adding one, open a screen on the dev server.
- The `followContract` plugin in `vite.config.ts` keys Vite's pre-bundle cache on a hash of
  `shared-types/v1-schemas/*.js` and restarts a running dev server after a generate; before it, a dev server left
  running served the previous contract.
- A value both sides need is defined once in `shared-types/src/v1/` and used by server and app (Chris, 2026-10-06,
  after drying was missing from the work-mode picker because the modes were defined twice): e.g. `WORK_MODES` /
  `workModesOf`, `VALUE_AGE` and `heardAt` (`value-age.ts`), the VPD formula (`vpd.ts`), the climate presets,
  `CAPTURE_FAILURES`, quiet hours and alarm routing (`alert-routing.ts`), the plan step clock (`plan-clock.ts`), the
  steered metrics and bands (`steering.ts`).

## API client and reads

- `src/api/client.ts` is the only way to call the API: it attaches the bearer token, retries a 401 once behind a
  fresh token, turns every failure into an `ApiError` carrying the problem document (`fieldErrors` for forms) and
  aborts each attempt after 30 s - a server that accepted and never answered held screens in "refreshing" - with, on
  top, the time what it carries needs at 128 kbit/s, so a photo on a slow uplink is not cut off. Only
  `src/api/` imports it, and every query key lives there: a read used in several places is a query factory
  (`devicesQuery`, `camerasQuery`, ...), so a second key cannot split the cache.
- A list in a query goes out as its name repeated (`metrics=a&metrics=b`), as the series routes read it
  (`test/client.test.ts`); `/entries` takes `kinds` as one comma-joined string, so its callers join that list.
- Query defaults (`query-client.ts`): `staleTime` 30 s, refetch on window focus, no retry below status 500, two
  retries otherwise. Reads of what devices report refetch on `LIVE_BEAT_MS` (30 s, `src/api/read.ts`); the shell's
  shape reads spread `FOLLOWED` (no beat) over the screens' query factories and so share their cache entries.
- Writes are `useWrite` / `useWriteSettled` (`src/api/write.ts`): what `then` returns is what `mutateAsync` waits
  for, so return the `invalidate(...)` to finish only once the re-reads are back.
  What changes a device or a camera returns `placeChanged` there: a place's Start draws both, under keys of its own.
- Every read goes through `useRead` / `useReadPages` (`src/api/read.ts`): a read that failed once is no longer a
  first load (`hasFailed`, `isFirstLoad`, via `errorUpdateCount`, which survives the retry that clears the error),
  and the last error is kept to tell a 404 from a dropped connection. What a screen then says: app-ux.md §3.
- To keep the last good answer drawn while the next window is read: `placeholderData: keepPreviousData`
  (`useTimeline`), with the screen dimming what it still shows. The lint rejects keeping it by hand: a ref read or
  written during render (`react-hooks/refs`) and setState in an effect (`react-hooks/set-state-in-effect`).
- `noLongerThere()` (`problem.ts`) is the 404 test: `access()` answers 404 to a reader who may not see a subject and
  403 to a refused write. Not every 404 is a subject gone: `GET /v1/devices/{id}/plan` answers 404 `plan_not_found`
  for a device that runs no plan (`isMissing`, `src/api/plans.ts`). Refusals are worded by `refusalText()`
  (`src/ui/refusal.ts`). `readProblem()` makes up code `unexpected` when a proxy answers HTML, so key on the HTTP
  status where it matters (sign-in's 429).
- An export zip is the browser's own download, by an address with a token for that one file (`src/api/exports.ts`): a
  link cannot carry the bearer header, and a zip can be gigabytes.
- Lifecycle mutations (`src/api/lifecycle.ts`) re-read the grow after the server answers instead of patching the
  cache, because the server works out day counter, stage and placements; the entry sheet's queue
  (`src/log/LogProvider.tsx`) confirms first and sends after.
- `useUpdateDevice` and `useConfigure` write the answered device into the device list as well as under its own
  key, so a new name, place or setting is on screen before the list is read again. `socketsKey` and `liveKey`
  (`src/api/devices.ts`) are the keys a device's socket table and live values are read under, for whoever reads
  one again by hand - `answerSoon` after a command (`screens/devices/sockets.ts`).

## Session

`src/api/session.ts` is a store outside React (`useSession()`):

- `POST /v1/sessions` answers a user token (5 min), a refresh token (30 min; 30 days with "stay logged in") and a
  media token (30 days). Only the refresh token is stored, under `terp.session`: `localStorage` with "stay logged
  in", else `sessionStorage` (the demo too).
- The user token is refreshed 30 s before it dies, one refresh in flight for all callers. At boot the stored refresh
  token is always tried; the browser's clock does not judge its expiry.
- **Opened cold, the refresh and the home do not wait for the first render**: `warmUp()` (`src/app/warm-up.ts`, from
  `main.tsx`) starts the refresh beside the catalogues and prefetches `['home']`, which every screen in the shell
  reads, as soon as it succeeds - only where the address matches the route `SESSION_ROUTE`, so public pages keep
  deciding for themselves, and never without a live session, as a failed first read stays drawn as failed. The API
  answers preflights with `Access-Control-Max-Age` (a day; Chrome keeps two hours), because every call carries a
  bearer token and Chrome otherwise keeps a preflight five seconds - a round trip more per request on a cold start.
- **Only a 401 on the refresh ends a session** (`forget(true)`; sign-in then says the session ended). No answer, a
  5xx or a proxy's 502 set `unreachable` and keep the tokens: `RequireSession` shows "cannot reach the server" with
  Try again and a way to the sign-in form, so an outage signs nobody out (Chris already ruled in the old app,
  2025-11, that a failed refresh must not sign out).
- While the stored session is being checked `RequireSession` draws nothing for a second and then says that it is
  (`.late`, `RouteError.module.css`): a server slow to answer left a blank page for as long as the request ran.
- `RequireSession` carries the whole address (`pathname + search + hash`) through sign-in and `SignIn` replays it,
  so deep links keep their subject. Sign-out forgets locally first, then sends `DELETE /v1/sessions/:id`.
- **The query cache belongs to one account.** Query keys carry no user (`['home']`, `['me']`), so the store empties
  the cache whenever the account it holds answers for changes or ends - sign-out, a 401 on the refresh, a sign-in or
  the demo over another account, a restore that brings back someone else's stored session - and never on a refresh
  or an unreachable server. Before this, a second account signing in in the same tab saw the first one's places,
  bell and address until each query went stale. `RequireSession` keys the shell by `user.id`, because opening the
  demo from the home replaces the session without passing `/sign-in`: an observer mounted over a cleared cache
  keeps drawing what it held, and the entry sheet's lines would be retried with the demo's token.
- `queryClient.clear()` under a mounted observer whose fetch is in flight cancels that fetch silently and leaves the
  observer pending until its component re-renders (checked against TanStack Query 5.103). So a cache that held no
  session's answers is not cleared: a stored session refused at boot on `/g/:slug`, whose read waits on that very
  refresh, could otherwise leave the public grow loading.
- The demo is `POST /v1/sessions/demo` and has no account: account routes (`/v1/me` and its kin) answer 403
  `no_account`, so account reads are gated - `useAccountMe()` in `src/api/account.ts` - and
  the server answers it `view` in every place and refuses its writes. The app draws its places as `manage`
  (`DEMO_SHOWN` in `src/api/spaces.ts`, a `select` - the cache keeps the server's answer), so every form shows, and
  `src/api/client.ts` refuses each of its non-GET calls before sending (`demo_is_read_only`; `/sessions` stays open);
  why: app-ux.md §5. Account-level questions (`useMayIn` without a place) stay no for it. Leaving the demo
  only forgets its session: `session.logOut()` sends no `DELETE /v1/sessions/{id}` for it, which the server
  refuses a session that may write nothing - a refused request on the way from the demo to sign-up. Public pages fire no
  session-bound read for a stranger or the demo; only a signed-in reader's Follow reads its follows.
- Access in a place is the server's `space.youMay`, read through `src/ui/session-access.ts` (`useMayInSpace`,
  `useMayManage`, `useMayLogIn`, `useMayWith`, ...); never derive it from owner ids. What to draw for which role:
  app-ux.md §5.
- Browser storage holds per-browser conveniences only (`terp.language`, `terp.theme`, `terp.place`,
  `terp.shape.<user>`, `terp.loaded.<user>` - when Start last had an answer, for a Start that cannot load -
  `terp.lightHold.<device>` - the last light hold sent, `{ state, until }`: all a build without `light_hold` leaves
  to show, since only a newer one reports its hold back; read and written in `screens/devices/lights.ts` alone, whose
  `useLightHold`/`useLightHolds` answer the reported hold first, from the socket tables a screen already holds -,
  `terp.curves` - the curves last ticked in Verlauf - ...); whatever has to follow the account (zone, diary layer,
  notices seen, the language for text the server writes) lives in `me.preferences`. `localStorage` is read and
  written through `src/ui/stored.ts`, which answers null and keeps nothing where storage is blocked; only
  `src/api/session.ts` has its own, as it uses `sessionStorage` too.

## Charts

- ECharts through `echarts/core`, with the pieces drawn registered in `src/charts/Chart.tsx` - a line chart, the
  grid and mark areas; a new chart type is a line there. The binding is an effect, a `ResizeObserver` and
  `dispose`, and redraws when `data-theme` or the system scheme changes. Colours come from `src/charts/tokens.ts`,
  which reads the CSS variables - a canvas cannot.
- A plot is described as data (`Plot`, `src/charts/series.ts`) and turned into an option in one place,
  `plotOption`: each line against a scale of its own, so several units share a picture; the nights, the bands and
  an alarm's stretch as mark areas of the first line; and behind a line the stretch between its points' lowest
  and highest as two stacked series (`stackStrategy: 'all'`, or a low below zero would not stack). From 40 points
  down each point is a symbol (`DOTS_UNTIL`; Chris, 2026-12-22 - it was 130), and a line alone on its plot has an
  area under it that falls from the line's colour to nothing (`fillUnder`; app-ux.md §7).
- ECharts' own axes are hidden; the figures app-ux.md §7 asks for are DOM around the plot (`screens/timeline/
  Panel.tsx`). The cursor is an HTML overlay with the gestures of `useScrub` (`src/charts/scrub.ts`): a chart is
  drawn once per answer and scrubbing costs no redraw. The overlay claims sideways gestures only
  (`touch-action: pan-y`) and holds a touch back until it travelled sideways or lifted as a tap, so the page
  scrolls over a plot; two pointers are a pinch; a mouse reads while it moves and marks a stretch by dragging.
  Ctrl + wheel needs a listener of its own that is not passive (`Panel.tsx`), or the browser zooms the page.
- Axis bounds come from `niceScale()` in `src/charts/series.ts`, with both corners snapped to the step's decimals:
  a corner one ULP above a round number (169 × 0.2 = 33.800000000000004) trips an ECharts assert that exists only
  in development builds, i.e. under the dev server.
- Gridlines fall on the account's clock and calendar (`src/charts/ticks.ts`); a label that would stand on another
  is left out where the axis is drawn (`Axis`, `Panel.tsx`).
- A point of the server's is stamped where its window closes; the page draws it at the window's middle
  (`pointsOf`, `screens/timeline/model.ts`), which is where a mean belongs and what lines a curve up with the
  strip of the output under it.

## Media URLs

- `mediaUrl(id, width?)` in `src/api/session.ts` is the only place a token goes into a URL: `/v1/media/{id}/content`
  with the media token and an optional width in the query. The server shrinks, never enlarges; ask for twice the
  drawn size (`THUMBNAIL_WIDTH`).
- A media URL must stay the same between renders, or the browser downloads the picture again: keep timestamps and
  other changing values out of it. So a refresh keeps a media token with more than a day left (`MEDIA_MARGIN_MS`);
  swapping it on every refresh re-fetched every picture every ~4.5 min, 90 frames per Timeline replay. A sign-in
  never takes over another account's media token.

## Usage statistics (Umami)

- Chris wants to see how the app is used and how many of the website's visitors open the demo (2026-12-04). The
  website already counts with an Umami of its own, so the app counts with the same one as a second website in it:
  `UMAMI_SCRIPT_URL` and `UMAMI_WEBSITE_ID` (build args, `VITE_UMAMI_*`, read in `src/api/config.ts`); without both
  nothing is loaded. `src/app/analytics.ts` adds the tracker in `main.tsx` rather than through `CUSTOM_SCRIPT_TAG`,
  because what it sends has to be rewritten with the app's own routes.
- Umami's tracker follows `pushState` itself; a `beforeSend` (`window.umamiConfig`) writes every address as the route
  it matched before it leaves: recovery, activation, share and invitation tokens and every id are params of the
  routes, so they become `:token`, `:deviceId`; `page` and `tab` keep their value, a fixed word of the app. Of the
  query only `utm_*` stays - that is how the website's demo links say which button was clicked. A referrer from
  another site is cut to its origin, the window title (which carries grow and profile names) to `Terp Control`. A
  new route with a secret in an address needs nothing: it is a param, so it is replaced. A secret in the query
  would be dropped too.
- The visitor is described with `umami.identify({ visitor })` as `guest`, `demo`, `user` or `admin`, and never by
  account - the session property separates the demo's visitors from real use. `data-do-not-track` is on.
- The two websites are separate in Umami, so a visitor's walk from the website into the app is not one session:
  the website counts the click on a demo link as an event, the app the arrival at `/demo` with its `utm_*`.
- terpcontrol.cloud sets `UMAMI_SCRIPT_URL=/stats/script.js` and its host's reverse proxy passes `/stats/script.js`
  and `/stats/api/send` on to Umami, as the website does (Chris, 2026-12-04): the app asks no other domain, which the
  privacy statement can then say. The tracker takes its collector from the script's own address, so a path is all it
  needs. On another host the collector is cross-origin: its preflight must then allow `Content-Type`,
  `x-umami-website-id`, `x-umami-hostname` and `x-umami-cache`, or the browser sends nothing.
- `.env.sample` describes the variables for any install and recommends nothing that only terpcontrol.cloud's own
  setup does, such as the `/stats/` path behind its proxy (Chris, 2026-12-04); that belongs here.
- The app's own `/privacy` page (shown where an install names no `PRIVACY_URL`) lists the statistics only when both
  variables are set (`keptKinds`, `src/screens/privacy-kept.ts`).

## Feedback widget

- terpcontrol.cloud (dev and prod) shows [BugDrop](https://bugdrop.dev/)'s feedback button through `CUSTOM_SCRIPT_TAG`
  in the host's env file; a self-hosted install without the variable shows nothing. Each report becomes an issue in
  `terpcontrol/terpcontrol.cloud`, created by the BugDrop GitHub App installed on that repository alone.
- The hosted service cannot be told which labels to set: every issue gets `bugdrop` plus `bug`, `enhancement` or
  `question` by the category picked. `bugdrop` is the label that marks user feedback - filter on it. Custom labels
  (`data-category-labels`) only work on a self-hosted BugDrop worker.
- The repository is public, so a report, its screenshot (committed to the `bugdrop-screenshots` branch) and anything
  the screenshot shows are public too. The app holds Contents write on the repository for those screenshots;
  branch protection must leave `bugdrop-screenshots` writable or screenshots are dropped silently.
- The widget's own floating button is off (`data-button='false'` in the tag): by default it sat over the tab bar and
  the sheets' buttons, and Chris found it in the way. He wants it as a small button beside the alerts bell, on every
  page: the top bar on a phone, the rail above Alerts on a wide screen (a row on Me was tried first and was too far
  out of reach). It calls `BugDrop.open()` (`src/app/feedback.ts`) and is drawn only once `window.BugDrop` exists - it may arrive after React
  drew, announced by `bugdrop:ready` on `window` (not `document`: the event does not bubble). So an install whose tag
  loads no BugDrop has no such row; another widget needs its own hook there.
- A report starts with debug context: `data-prefill-provider='terpcontrolFeedback'` in the tag names a global that
  `src/app/feedback-context.ts` defines (registered in `App.tsx` with the router's state). BugDrop calls it when the
  form opens and puts its `descriptionTemplates` into the description - under room for the reporter's words: user id
  and handle, the page with its query, the route's place/grow/plant/device/camera ids (Verlauf and Steuerung carry the
  place as `?space=`), every device of that place from the query cache (id, type, firmware id, channel, last seen),
  app version, commit, build, API host, language and browser zone. Chris asked for this so a ticket needs no question back.
  It sits in the visible text rather than hidden metadata because the hosted BugDrop takes no custom metadata for the
  standard form, and because the issue is public the reporter should see and be able to delete it. Tokens and codes
  from an address are masked. The provider must answer synchronously (BugDrop ignores a promise), so it reads only
  what is cached.
- AI assistants report to the same place without the widget: the server reads `data-repo` and the widget's address from
  the same `CUSTOM_SCRIPT_TAG` and posts to BugDrop's API (`server/src/modules/v1/feedback/`, ADR 0010). BugDrop takes
  calls without an `Origin`, read in its source on 2026-12-24; its limit per address then counts all of them together.
  A tag that names an auth-token provider works in the browser only.
- The tag pins a widget version (`widget.v<x.y.z>.js`); raise it deliberately. The hosted service limits a visitor to
  20 reports per 15 minutes and the repository to 50 per hour.

## PWA, install, push

- Manifest: `public/manifest.webmanifest` (the plugin's own is off). SVG icons first (`assets/icons/icon.svg`,
  `icon-maskable.svg` inside the maskable safe zone), PNGs as fallback; Android caches an installed app's icon, so a
  new icon shows only after a reinstall.
- The service worker is hand-written, `src/sw.ts` (vite-plugin-pwa `injectManifest`), because a generated one has no
  push handler. It precaches the shell (js, css, html, woff2 without the non-latin font subsets) and both
  catalogues, answers navigations with `index.html` - except `/v1/` and, where `VITE_API_URL` is on the app's own
  origin under a path (`/api` on the hosted cloud), everything below that path (`src/app/api-navigations.ts`) -, caches `/assets/` stale-while-revalidate once fetched, shows a
  push and opens its target (`src/screens/notifications/push-route.ts`). A tap leads an open page on by its own router:
  the worker asks it (`handOver`), the page answers and goes there (`src/app/push-taps.ts`), past the open sheet's
  question (`ui/leave-sheet.ts`); only a page that does not answer within 5 s is loaded anew at the address, which
  is one from before this.
- **A page the API serves itself on the app's origin is invisible to a browser that has opened the app** unless the
  worker leaves its path to the network: until December 2026 `/api/api-docs` showed the sign-in screen there, and a
  fresh browser the docs - so check such a page in a browser that has the app installed. After a release changes
  the worker, the first visit to such a page still gets the app (the old worker answers it) and the next the page.
- A precache entry without a revision is never fetched again. vite-plugin-pwa leaves the revision off everything
  under `assets/` by default, assuming Vite hashed it - but `public/assets/` (catalogues, help pages) keeps its names.
  Until October 2026 that froze the catalogues at the first release a browser saw: new code, old words, raw keys
  (`operatingMode.drying`). `dontCacheBustURLsMatching` in `vite.config.ts` now exempts only
  hashed names; `grep -o '{"revision":null[^}]*}' dist/sw.js` after a build must list hashed files only.
- A new release takes over at once. `src/sw.ts` calls `skipWaiting()` and `clients.claim()` itself - the plugin adds
  them only to a generated worker, and `registerType: 'autoUpdate'` does nothing without them: until October 2026 a
  release waited for every window of the app to close, so an installed app or a tab left open kept the old one
  until somebody emptied the browser's cache. `followReleases()` (`src/app/update.ts`, from `main.tsx`) reloads the
  page once when a new worker claims it - not when the very first one does - and asks for an update whenever the app
  comes back to the front, since a page that never navigates never looks - which is when a half-filled form is
  waiting, so the reload waits while one is open (`releaseHeld`, `ui/release-hold.ts`): an open sheet, a field
  typed into on any page, a line still on its way, and a page form answered by taps that says so with
  `useHoldsRelease`. After ten seconds the page and the open sheet say "Neue Version bereit" with a button that
  reloads at once (`ui/ReleaseWaits.tsx`). An address the cached release does not know may be one a newer release brings - `/connect`, where
  the API page and the Garmin widget send people, met "Seite nicht gefunden" on the first visit after a release and
  worked on a reload (2026-12-16) - so `NotFound` first asks the worker for an update (`useLookingForRelease`, same
  file) and stays empty while a new one installs; `followReleases` then reloads onto it. No newer release, a failed
  one or five seconds, and it says the address is nothing. The injected `registerSW.js` only
  registers the worker. Check it on two builds in a real browser (the browser pane refuses service workers):
  load one, build again with another `VITE_API_URL`, bring the page to the front, and it must reload once onto the
  new bundle.
- The dev server runs no worker (`devOptions.enabled: false`): try push on a build (the image, or
  `npm run build && npm run preview`), in a secure context.
- `catchInstallPrompt()` in `main.tsx` keeps Chromium's `beforeinstallprompt`, which fires once at load, for Me ›
  Appearance to replay. iOS has no prompt and gets the steps; Safari delivers web push only to a web app added to the
  home screen.

## Styling, Erweitert, small helpers

- Between a phone and the rail (600-899 px) the top bar's ends stand over the page's column. A route whose page is as
  wide as the window says `handle: WIDE` (`app/shell/bare.ts`), as Verlauf's does, and the bar goes out with it.
- The theme is the `data-theme` attribute on `<html>` (`ThemeProvider`; `terp.theme` in `localStorage`, absent means
  follow the system), so colours switch in CSS alone; only the chart canvas redraws. Tokens and look: ADR 0002 and
  app-ux.md §9.
- **The built stylesheet drops the unprefixed `backdrop-filter`.** Where a rule writes it beside
  `-webkit-backdrop-filter`, the build's minifier keeps the prefixed one alone, which Chromium does not read: the
  dev server blurs and the production bundle does not. The header and the tab bar were translucent over that blur,
  and in the built app the page's text showed through them (found 2026-11-12), so both are solid now
  (`app/shell/TopBar.module.css`, `TabBar.module.css`). Do not bring the blur back, and judge anything translucent
  on a build (`npm run build && npm run preview`), not on the dev server. The photo caption (`ui/ui.module.css`)
  still writes the pair and is equally unblurred when built.
- While a sheet is open the page behind it does not scroll: every open `Sheet` counts itself in `ui/held-page.ts`,
  which sets `data-held` on `<html>` from the first sheet until the last one closes, and `html[data-held]` in
  `src/styles/global.css` answers with `overflow: hidden`. It used to be `html:has([data-scrim])`, the rule finding
  the backdrop itself; in Safari the page then stayed still after a sheet was closed (#210), so the lock is counted,
  not looked for. `data-scrim` still marks the backdrop, for the toasts. The place sheet is portalled to `<body>`,
  because the header it is opened from is a layer of its own under the tab bar.
- Running `npm run generate` in `shared-types` while a Vite dev server runs can leave its dependency pre-bundle
  broken ("does not provide an export named …"): delete the server's dependency cache and start it again.
- `src/theme/inter-tabular-digits.woff2`, the digits-only face behind `--font-figure`, is cut by
  `scripts/tabular-digits.py` (needs `fonttools` and `brotli`); run it again after upgrading
  `@fontsource-variable/inter`. `logo-reverse.png` is
  derived from the colour logo by `scripts/derive-logo.mjs`.
- An Erweitert item is a file `*.advanced.tsx` exporting `items` built with
  `advancedItem({ scope, id, order, shows, Item })`, found by `import.meta.glob` in `src/ui/advanced/registry.ts`.
  One scope, `device`, drawn open on the device's page `/devices/:id/advanced`
  (`screens/devices/DevicePage.tsx`). The fast-refresh lint rule is off for these files. A device item's
  settings are the lines of `screens/control/devices/Settings.tsx` on `useSettings` (`climate/saved.ts`), named as
  `CONFIGURATION_FIELDS` names them per type (`shared-types/src/v1/configuration-fields.ts`, the AIR fan and the
  LIGHT included): a figure opens the value sheet, a switch is written on the tap, both through `useConfigure`
  (`PATCH /v1/devices/{id}/configuration` with `set`) and answered by the toast; a line then shows what the
  server stored. A stream camera's Erweitert is no item: it is a fold of the camera's settings sheet, saved with
  it (`screens/camera/StreamOptions.tsx`).
- On a desktop the shell centres every screen's root in the room beside the rail, a reading-width page as much as
  a wide one (`.main > *` in `src/app/shell/AppShell.module.css`, `margin-inline: auto`; Chris, 2026-11-13 - a
  reading page had stood on the left edge of the page-wide frame so titles would not move between pages). A root that sets `width: 100%` therefore also needs a `max-width`
  (`--page-width`, `--reading-width`), or the margin pushes it past the window's right edge and the page scrolls
  sideways from about 1400 px - a place's page at `/spaces/:id` did, until it took `--page-width` itself. The
  margin is a text page's: a root wider than `--page-width` - Verlauf's, by 200 px - sets its own, by its own
  width (`.screen.screen` in `Timeline.module.css`, named twice to stand over `.main > *`), or it runs out of
  the window between about 1590 and 1795 px and, held back only, stands up to 200 px off the middle.
- The window's title follows the page's `<h1>` inside the shell (`app/shell/page-title.ts`). Outside it nothing
  does, so the card every such page stands in names it: `Door` (`src/screens/Door.tsx`) takes `page` - or the
  step's `title` - and sets "… · Terp Control", composed by `windowTitle` (`app/shell/page-title.ts`) with the one separator every title has, in the app and on its public pages. A tab that came from the demo carried the demo place's name over
  the sign-up form until it did. An address that names nothing has its `<h1>` from `NoLongerHere`
  (`ui/PageState.tsx`).
- A toast is the entry sheet's (`src/log/LogProvider.tsx`): a line on its way to the server, with Undo. `tell({
  label, undo, from })` says something already done - an offer declined on Start, a setting saved, a command
  taken - with the caller's own way back; nothing is sent for it. `from` names the control where it may be used
  again at once, and its next toast takes the last one's place: `<device>:<setting>` through the save path's
  `say`, `firmware-<device>`, `maintenance-<devices>`, `device-<device>` (rename and move), `plan-<device>`,
  `rule-<rule>`, `silence-<rule>`. `useTabOrder` (`log/Toasts.tsx`) makes a toast's actions the next tab stops
after the control it answers (`lastUsed`, or what held focus when it came) and hands focus back to that control
after its way back, or when it times out holding the focus. `log/toast-room.ts` keeps the toasts to two and says where they stand while a
  sheet is open (`besideSheet`: under its box, over it, in its foot, or - a window too short for the foot as
  well - over its head). `Toasts.tsx` draws them through a
  portal into an element of its own and puts that element there: on `<body>`, fixed, or into the place every
  sheet keeps for it between its body and its button row (`[data-toasts]`, `ui/Sheet.tsx`), where the sheet's
  flex column gives it the room. It measures the top sheet (`[data-scrim] [role=dialog]`) by `offsetTop` and
  `offsetHeight`, which a transform does not move, so neither the sheet's rise nor a pull misplaces a toast; the
  room toasts already take in the foot is counted back out, or the answer would flip between foot and outside.
  It follows the page with a `MutationObserver` and the sheet's box with a `ResizeObserver` only while a toast
  is shown. The element carries the live region's mark (`ANNOUNCER`, `ui/live-region.ts`), so a sheet opening
  does not make a toast inert. `complete(taskId, label, { changed })` reads again
  what a tick changed beyond the diary - `planMoved` (`src/api/plans.ts`) for a plan step, whose plan and device
  reads would otherwise say the step that was left until their next beat.
- Copy through `useCopied()` (`src/ui/clipboard.ts`): it falls back to `execCommand` where `navigator.clipboard` is
  missing (plain HTTP) and answers `copied` or `failed` for the button to say.
- Webhook templates (`src/screens/control/alarms/webhook-templates.ts`: Home Assistant, Discord, Telegram, ntfy)
  only fill in a plain webhook. A stored rule is recognised again (`templateOf(rule).read`), so editing one field
  keeps the others - rebuilding from an empty draft once wiped a Telegram bot token. A template sets the tunnel
  itself: Home Assistant goes through the device when its address is at home (`isLocalAddress`), the public services
  never.

## Lint and tests

- `eslint.config.mjs` is the server's flat config plus `react-hooks` 7 `recommended-latest`, which carries the React
  Compiler's rules (`refs`, `set-state-in-effect`, `purity`, ...) although the compiler does not run in the build,
  and `react-refresh/only-export-components`. Prettier reads the one `.prettierrc` at the repository root, as the
  server does. `tsconfig.json` is `strict`: the contract spells "none" as `null`.
- Vitest in jsdom (`vitest.config.ts`; `test/setup.ts` stubs `ResizeObserver`). Tests share their helpers rather than
  define their own: `test/session.ts` the sessions (`SIGNED_IN`, `ON_THE_DEMO`, `SIGNED_OUT`, `meWith`,
  `spaceWhere(youMay)`), `test/fixtures.ts` a device (`deviceWith`), `test/place-wire.ts` a place as the server
  answers it and the wire it is read through (the Start suites), `test/harness.tsx` the drawing (`drawAt`,
  `testClient`, `json`, `NOT_FOUND`), `test/translations.ts` the shipped catalogues (`catalogue`, `translate`). Screen
  tests mock `@/api/session` and stub `fetch`. Off a terminal only failures are printed, and console output from a
  passing test is a fault to fix. `npm run test:live` (node environment) signs in with `AGENT_TESTING_*` from the root
  `.env` against a running stack.
- A chart is a canvas, which jsdom has not got: a screen test mocks `@/charts/Chart` with an element that carries the
  plot's label, and what a plot draws is held as data by the model's tests (`test/timeline-model.test.ts`, which
  reads `plotOption`'s series). jsdom has no `matchMedia` either, so `useWideWindow` answers "wide" under test; a
  test of a phone's layout stubs it (`test/timeline.test.tsx`). A gesture is fired as a `MouseEvent` given a
  `pointerType` and `pointerId`, and a mouse leaving as `pointerout` with a `relatedTarget`, which is what React
  works a leave out from (`test/scrub.test.tsx`).
- `test/toast.tsx` (`Toast`) is the seam for a screen that answers through `tell`: Alarme, the plan panel, an
  alert's card and the device pages need it, or `LogProvider`. `test/toasts.test.tsx` holds the toasts' limit and
  their place beside a sheet; jsdom lays nothing out, so it hands the sheet its `offsetTop` and `offsetHeight`.
  In every other suite a sheet measures nothing high and the toasts stay on `<body>`, outside the dialog.
- A memory router keeps no entries on the window's history, so in it every page is one opened by its address and
  the head's arrow leads to its parent. `test/back-arrow.test.tsx` draws in a browser router on jsdom's history
  instead, stubs `window.scrollTo` (jsdom has none and says so on the console) and disposes its routers after
  each test - a router left behind keeps listening to `popstate` and throws into the next test.
- Tests that read the source or the assets: `zone.test.ts`, `figures.test.ts`, `help.test.tsx`,
  `device-message.test.ts` (see [webapp-time-and-language.md](webapp-time-and-language.md)) and `schemes.test.ts`
  (the feeding schemes in `public/assets/schemes/` against the contract, `flipWeek` = first flowering week; they are
  maintained with the `feeding-schemes` skill).

## Device data a screen must not assume

- `Device.type` is an open string: never filter by a list of known types where all devices are meant. Hardware of a
  type this build does not know stays listed and readable (its alarm rules too) and is offered nothing type-specific.
- `device.configuration` is `null` until the device has sent its settings (current firmware on every connect, older
  firmware only after a change on its own menu); `device.control` is `null` for plug, light and fan;
  `device.state.hardware` is the raw hardware report (e.g. `ppfd: 'on'`).
- Decide what a screen shows from these facts of the device itself, not from flags handed down or stored profiles
  (Chris, 2026-06-30, against a `hideFanSettings` prop in the old app).
- Migrated data: grows carry no plant list, `lastSeenAt` is older than the truth, accounts sit on UTC until
  adopted, and machine lines may carry no key ([data.md](data.md) has the legacy shapes).

## Left behind by the Angular app

Its addresses still work (see Routes), and its catalogues keep the keys a screen reads and every `message-*` key,
which devices and the server store. Its browser storage (`id_token`, `refresh_token`, `image_token`, `user`) is not
read.
