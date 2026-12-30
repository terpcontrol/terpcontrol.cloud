---
summary: What every screen of the web app keeps in detail - waiting and failed reads, how a value ages, which controls are offered to whom, refusals, toasts and Widerrufen, asking before a change or a loss, target sizes, screen readers; read when building or changing any control, sheet, form or read
updated: 2026-12-30
source: Chris (value ages, 2026-09-16; help for every term, 2026-09-24; the screen-reader check, 2026-10-15; the demo shown every form, 2026-11-30; a sheet asks before typed input goes, 2026-12-22); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/ui/**
  - webapp/src/log/Toasts.tsx
  - webapp/src/log/toast-room.ts
  - webapp/src/api/read.ts
---
# States and controls in detail

Part of [app-ux.md](app-ux.md), whose sections 3 to 6 and 12 hold these rules in short.

## Waiting, failed and stale reads
- **A pending or failed read is never drawn as a fact** ("nothing measured", "nothing set yet"): ask a read's state
  before its data, since an empty list is also what a pending or failed read leaves. A skeleton stands only until the
  first failure (`api/read.ts`), then the screen says it is waiting; a failed refresh keeps the last answer and says
  "Aktualisieren fehlgeschlagen · Stand vor 3 Min"; a network failure keeps its retry (`ui/PageState.tsx`).
- **A page that could not be read keeps its title and says what Start says**: `LoadFailed` with the page's read and
  title draws the heading, "Keine Verbindung zum Server" - or "Der Server meldet einen Fehler" where it answered with a
  fault -, that the devices regulate on (only to an account this browser last saw with a device: `useSteersAsLastSeen`,
  `app/shell/shape.ts`), that they show their values again only on a page that shows values (`LoadFailed values`), and
  one retry, "Noch einmal versuchen", the one wording for a retry everywhere. A part of a page passes no title and is
  one line. **Every page fails into it under its own title, and waits under it** (`Waiting` with `title`). Ich says a
  failed read once, over its rows, and leaves the rows that needed it without a line.
- **A refresh that fails ages the page, not the device.** While a place's read cannot be renewed (`failingSince`,
  `api/read.ts`: it failed, or the browser is offline and the read waits), the place is judged as the last answer left
  it (`judgedAt`, `screens/start/attention.ts`): what was heard then ages to "veraltet" and no further, and no box says
  the device has fallen silent, because nobody asked it. Every read on screen is asked again the moment the browser says
  it is online (`api/query-client.ts`).
- **Every refused write says why, under the control that asked** (`Refused`, `ui/refusal.ts`): the server's sentence for
  an English reader, else the catalogue's words by problem code or status - never a bare "saving failed". Refusals are
  told apart: a rate-limited sign-in (429) is not a wrong password.
- **A sentence about a device names only what that device does**: only a fridge and a tent controller park outputs in
  maintenance (`ui/maintenance.ts`); a controller without a CO₂ sensor has no valve to stop. A firmware quirk left as it
  is ([firmware-regulation.md](firmware-regulation.md#quirks)) is said where it shows: the light plan warns when a tent
  controller will switch the lamp on without its morning ramp (`targets.plan.hardStart`).
- **A partial picture is said as partial**: curves, lanes, nights and bands stop where a device went silent instead of
  joining across the gap; a lamp nobody has heard from is said in the past ("War an"); a verdict worked out over part of
  its window names the span it rests on.
- **A gap names its reason**: a device whose settings document has not arrived is waited for by name; a missing target
  says why ("kein Ziel · Trocknung"; CO₂ "um diese Zeit kein Ziel").
- **Machine output is never the explanation**: a failed camera capture is named as one of the causes in
  `shared-types/src/v1/capture.ts`, translated; the raw ffmpeg text is for the owner only.
- **Only what is true for this install**: "Server in der EU" and the Premium tag only where `premium.enforced`, the
  Premium door only with a camera of the account's own.
- **Migrated data is ordinary data**: every flow has to work for the shapes listed in
  [webapp.md](webapp.md#device-data-a-screen-must-not-assume) (a grow without a plant list: Harvest offers to end it).

## Ages and verdicts
- **Live under 2 min, stale 2-10 min, offline after 10 min; old values are dimmed, never hidden** (Chris, 2026-09-16).
  The seconds are `VALUE_AGE` (`shared-types/src/v1/value-age.ts`). A screen re-judges a value while it draws it
  (`valueAge`, `ui/age.ts`) and may only age the server's verdict, never freshen it; ages run on the server's clock
  ([webapp-time-and-language.md](webapp-time-and-language.md#the-servers-clock)). A camera is aged by the stills it has
  missed instead ([terp-cam.md](terp-cam.md#health-diary-app)).
- **A silence is dated wherever it is a sentence** - "Offline seit 10:19", "Das Gerät meldet sich seit 10:19 nicht."
  (`offlineLabel`, from `heardAt`) - so the words do not change while somebody reads them; the pill beside a place's
  name counts it instead. A reading no longer live says "letzter Wert 10:19" instead of a verdict.
- **One freshness clock per screen**: the pill at the head of what it dates (`ui/LivenessPill.tsx`; a fleet screen's
  says how old its read is, `AdminHead`). The shell draws none. A place whose devices have sent nothing yet is none of
  live, stale and offline: "wartet auf erste Werte". The pill is green while live, amber once late and the quiet grey
  once offline: how loudly a silence asks for somebody is said by the box, a card's edge and the alerts', so a place is
  never louder for being silent.
- **Countdowns round up and carry the unit** (59 min 30 s left is "1 Std"); elapsed ages floor (`ui/age.ts`).
- **A reading is judged as written** (`asWritten`, `ui/units.ts`): against 21 ± 1 °C "1,0 zu hoch" is in target and
  "1,1" is not, so the verdict never disagrees with the figure beside it. The band is one tolerance per metric, not the
  controller's hysteresis, and CO₂ has none at night: `TARGET_BAND`, `STEERED` and `DAY_ONLY` in
  `shared-types/src/v1/steering.ts`, which card, verdict, tiles and chart bands all read.

## What a reader is offered
- **No control that goes nowhere**: a control is not drawn before what it opens exists.
- **A control the reader may not use is absent, not disabled or refused after the tap.** The ladder is view < log <
  manage < own, from `space.youMay` (`ui/session-access.ts` lists the need per kind of control). Places the reader
  cannot write to are left out of pickers; where hiding leaves a hole the screen says once what the role may do. A
  read-only session has no Log button and no Done.
- **The demo is shown every form and saves none of them** (Chris, 2026-11-30: whoever has the demo view should see all
  the editing masks, only saving is not possible). It is the one exception to the rule above: a tour without the forms
  showed only half of the app. In its places it is drawn as `manage` (`DEMO_SHOWN`, applied in `api/spaces.ts`), so it
  gets Eintrag, Steuerung, the place's menu and every settings page; the API client refuses each write before sending it
  (`api/client.ts`, `demo_is_read_only`), and the form says so where any refusal is said. What is the owner's (`own`:
  claiming, releasing, members, publishing) and what is the account's (settings, links, saved views, notifications,
  adding hardware) stays closed to it, since it has no account those would belong to.
- **Offer only what exists**, derived from the hardware the device reports, never stored or asked: a setting for
  optional hardware only when `hardwareInfo` reports it (PPFD factor only with `ppfd: on`, CO₂ rows only with a sensor,
  the humidifier choice only with a socket paired as humidifier); without a camera no Premium door, Cam-Bild tab or
  weekly film; without the diary no grow films, tasks, Eintrag or feeding schemes; rooms only from a second place. A
  command the device's build has not announced (holding the light) is not drawn, and a line says why
  (`screens/devices/LightOutputRow.tsx`). An unknown device type keeps its alarm rules readable and switchable and is
  offered no new one (`Device.type` is an open string).
- **Irreversible actions wait for the server** instead of the Log sheet's offline queue (`api/lifecycle.ts`: phases,
  moves, harvests, splits, preset applications). Consequences are said before the tap (a phase correction as the change
  of the day counter, a harvest as how the total is shared and when the grow ends), and a refusal is turned into the
  action it asks for.
- Opening the demo replaces the grower's session, so it asks first.

## Help instead of sentences
- **Nothing is explained above a control.** A sheet states what it sets as figures - "Neu: Licht aus · 21 °C · 50 %"
  under a phase's climate, "Der Grow endet am 14. Aug 2026." before the last harvest - and what is worth knowing beyond
  that stands behind the help button beside the label. Under a field stand only states (a login already in the address,
  a carrying device that is quiet). A paragraph over a button was read by nobody and pushed the button off a short
  screen. **A setting-up flow says one sentence where it said paragraphs**: the plan editor's "Was du leer lässt, behält
  das Gerät.", a plan at rest's "In Ruhe schreibt er nichts; gestartet beginnt er bei Schritt 1."; Lichtzeiten never
  names UTC to a grower.
- One primitive, `ui/Help.tsx`: `Help` is the (i) beside a control, `Term` a word with a dotted underline; both open
  `help.<topic>` as a toggletip ([topics and their test](webapp-time-and-language.md#help-topics)). One too tall for the
  side it opens on scrolls inside itself and is cut between two lines of its text (`placeBubble`).
- A term is explained where it first appears on a screen - not inside a link, not where a sentence already explains it,
  not on admin-only screens. A help text must be true of the code: the first check of them all found eleven places where
  copy and behaviour disagreed, so writing one is an audit.

## Targets for a finger
- **What a finger is offered is 44 px high** where it is tapped: a toast's buttons, the chips of a sheet, a tab, a
  filter, the links of a notice, the ways and the lengths of a hold, an alert's actions, every switch (`.switch::after`,
  `ui/ui.module.css`). Where a row must not grow by it, the control reaches into the row's own air through its
  `::after`. A tab is at least a finger wide, and a page's row of tabs fits from 320 px and so has no veil at its edge:
  the veil's own width made a row that fits scroll sideways into nothing.
- **That reach ends where an ancestor cuts**: a row of `Facts` clips what leaves its box (the clip that hides a line's
  leading "·"), so the link under a device's name was 33 px high behind an `::after` of 45. The row takes the room as
  padding it gives back as margin (`.facts > span`, `screens/devices/DevicePage.module.css`), and two reaches must not
  share one gap. Measure a hit area by what `elementFromPoint` answers 21 px from the control's middle, not by the
  boxes.
- A grid cell, a dotted term (`ui/Help.module.css`) and the small actions of a dense row are at least 36 px. A term is a
  box of its own - 9 px above and below its words, held out of its line by a margin as deep - so its line does not grow;
  a reach drawn around it had left "98 % im Zielband" 19 px high. **Where one stands alone it is a finger high**
  (`Report.module.css`). Eintrag's tiles are one grid of four equal cells: a last row that is not full is not stretched.
- A label's (i) stays with the label's last word, so it never stands apart at 320 px (`Named`, `ui/Help.tsx`).

## Saving, asking and taking back
- **A sheet asks before it throws away what was typed** (Chris, 2026-12-22), every sheet with the one sentence "Was du
  hier eingegeben hast, ist noch nicht gespeichert." and "Verwerfen" / "Abbrechen" in the place of its buttons, and only
  where something was typed: opened and closed, or typed and put back, it goes at once. The slips ask - a tap beside it,
  Escape, Back, the cross, the pull at its handle, a link in it, a tapped push; a button of the sheet's own
  ("Abbrechen", "Fertig") is an answer and asks nothing (`ui/Sheet.tsx`).
- **Every question is answered by one part** (`Answer`, `ui/Asking.tsx`): the yes - danger-filled, primary or `quiet` -
  with "Abbrechen" beside it. **An ask has one filled green button**: where the button that asked stays filled beside
  its question, the yes is `quiet`, outlined; where the question replaces the button, its yes is the one filled.
- **"Widerrufen" answers, in the toast it stood in, and says what holds now** (`log/LogProvider.tsx`): once its way back
  has landed, the toast stays where it stood, without a button, and reads "Zurückgenommen · <what holds again>" - one
  form, composed in one place (`undoneLabel`, `log/lines.ts`), since repeating the label ("Widerrufen: Alarm … aus")
  said the opposite of what held. The toast's type (`Told`, `log/log-context.ts`) takes no undo without what holds
  again; the words are in [app-wording.md](app-wording.md#one-word-per-thing). This holds for every undo in the app; no
  page writes a second toast of its own. A way back that was refused says so with "Noch einmal versuchen".
- **A toast never stands over the control it answers** (`log/toast-room.ts`, `log/Toasts.tsx`), whatever activated it -
  a tap, Space on a focused switch, a select changed by keyboard. A toast keeps the control that was used last when its
  write began (`lastUsed`, heard from `click` and `change`), and whenever a toast arrives or the toasts' box grows, the
  page is scrolled until every standing toast's control is clear of the box (`clearOf`). While toasts stand at the
  window's foot the page is longer by their box, and the room it was scrolled into stays until it is scrolled back out,
  so nothing jumps when a toast leaves.
- **Toasts do not pile up**: at most two stand. A control that may be used again at once names itself (`from` of `tell`)
  and its next answer takes the place of its last - five steps of the light limit are one toast. Beyond that the oldest
  settled toast goes, never a line still on its way or one that failed: its toast is the only place that is said. **A
  toast stands on the page it was raised on**: a settled one goes when the page changes - unless it was raised a moment
  before, by what led to the new page -, and a toast taken back takes every settled one raised after it along, which may
  have built on what no longer holds. **No toast lies on an open sheet**: while one is open the toasts stand outside its
  box, and where neither side has the room, in the sheet's foot above the button row (`besideSheet`); a window too short
  for that as well lays them over the sheet's head.

## Screen readers and the keyboard
- **A page is named and arrived at**: the shell titles the window after the page's `<h1>` ("Blue Dream tent · Terp
  Control"; `data-title` where the heading also holds a picker) and moves focus to that heading after a navigation,
  unless the pressed control is still on the page (`app/shell/page-title.ts`).
- **A reading is said as it is drawn, in words**: a tile is one link named after its reading, the figure is read with
  its unit and its last hour ("65 %, Mittel der letzten Stunde 64 %"), the target line says the verdict, and the curve
  between what the day ran (`Tiles.tsx`). The verdict is in words, never in the colour alone (`verdictSaid`,
  `screens/start/place.ts`).
- **Short forms are drawn, long forms are read** (`ui/Spoken.tsx`): screen readers spell "Ø" as "Durchmesser", drop the
  dash of "08:00–20:00" and read "3 d" letter by letter. `Spoken` pairs the two, `Dot` reads " · " as a comma's pause,
  `spokenAgo` writes an age out ("vor 3 Tagen"), `spoken.*` in the catalogues holds the sentences.
- **Live regions stay mounted and say a change once**: a region inserted together with its text is often missed, and one
  holding a ticking age ("vor 20 s") is re-read every ten seconds, so ages stay out of them. What happened is said
  through the app's one live region (`ui/live-region.ts`, `<Announce>`). A stepper's − and + keep the focus and say the
  figure they set.
- **A control at the end of its range is `aria-disabled`, not `disabled`**: disabling the focused button drops focus to
  the body.
- A field's name carries its unit where the unit is drawn elsewhere (`spokenUnit`); a switch's note is its
  `aria-describedby`; repeated "Ändern" links name their section.
- **Focus never falls to the body.** A control that is swapped, removed or disabled under the focus hands it to the
  nearest control left where it stood (`ui/focus-rescue.ts`, on in the shell): the first control after the place the
  lost part stood in, else the last before it. A focus the page placed itself opens nothing: an explanation opens for
  somebody who tabbed onto it (`focusIsRescued`). A question (`Asking`) and a sheet's answer (`Answered`) take the focus
  themselves. **A question is in view when it is asked**: the whole box, question and yes, is brought into view before
  it takes the focus, and Escape closes the question and not the sheet under it.
- **A control is not disabled while its own write is on its way**: disabling the focused control drops the focus, the
  rescue hands it to the nearest control - an explanation's button - and the reader is no longer where the hand was. The
  control shows what was asked at once and ignores a second tap until the first is answered.
- **A sheet makes the page behind it inert** (`ui/modal-focus.ts`): `aria-modal` alone does not keep VoiceOver on iOS or
  TalkBack inside it. It is `aria-hidden` as well, because a tool that reads the markup does not know `inert`. The live
  region is left out of that.
- **Focus is never under a bar**: below 900 px a focused control scrolls clear of the tab bar and the top bar
  (`scroll-padding` on `html`, `src/styles/global.css`). **A toast's way back is the next tab stop after the control it
  answers**, and after it focus returns to that control (`useTabOrder`, `log/Toasts.tsx`). **Focus never lands on a
  control that writes on Enter**: a one-tap alarm rule leaves it on the rule's card it made, which only opens a sheet
  (`made`, `screens/control/alarms/Alarms.tsx`).
- The place chooser's button says that it opens a dialog and whether it is open (`aria-haspopup="dialog"`,
  `aria-expanded`). A group of a list is a heading, and a help button stands beside its heading, not inside it: a
  heading's name is its words alone.
- **A button that shows a value has the value in its name.** An `aria-label` that says only what the tap does hides what
  stands on the button; the deed follows as hidden words after the content (`, Correct this line`).
- A stepper or a slider moved step by step is sent once it rests (1.5 s), not on every step. Closing the plan editor
  with edits asks first, since screen reader users press Escape out of habit. A field a save is refused for is
  `aria-invalid` and described by why, and so is the Save it disables. A shell skip link leads past the navigation to
  `<main>`.
- A diary row says its kind as hidden words before the line (`ui/EntryWords.tsx`), so a line whose text is its kind word
  is read twice ("Gegossen, Gegossen"). Accepted for now (2026-10-15); the fix is to leave the kind out where the line's
  text already says it.

## Forms
- **A value a form cannot read is refused with a word, never dropped**: the field is `aria-invalid`, and the sentence
  describes it and the Save it disables; a moment the pop-up refuses keeps Save disabled. A disabled Save says beside it
  what it still waits for.
- **A number field keeps what is typed, an empty field included**, and Save waits for a figure it can take. Put right on
  every key, "every 3 days" could not be cleared: backspace and 7 made 17.
- **A form closes when its save is stored, not when it is sent**: closed before, a refused save takes what was typed
  with it (the webhook and the e-mail address, `done` in `screens/notifications/write.ts`).
