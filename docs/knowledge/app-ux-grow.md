---
summary: Grows in the web app - the grow page and its tabs, starting a grow and the stage it opens on, phases and the climate they do or do not write, moving, harvest, ending and reopening, two grows in one place, Bilder, Alle Grows; read before changing screens/grow
updated: 2026-12-30
source: Chris (guests' grows, a plant page's one button, leaving edits by hand, 2026-12-22; deleting #211; reopening and one yield, 2026-11-14; 'Lassen, wie sie sind', 2026-11-13); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/grow/**
---
# Grows: the grow page, start, phases, harvest

Part of [app-ux.md](app-ux.md). The diary, its lines and the entry sheet: [app-ux-diary.md](app-ux-diary.md). What a
phase, a stay and a harvest are in the data: [ADR 0001](../adr/0001-app-rewrite-data-model.md).

## The grow page
- **The head** (`screens/grow/GrowPage.tsx`): the name (two lines at most), "Alle Grows" and the menu ⋯ - on a desktop
  "Phase" and "Teilen" as buttons of their own and the rest under "Mehr" - then "Tag 29 · Blüte, Woche 3" with the place
  opposite, over the bar of how far the grow has come. A grow that has ended says how long it ran, the date it ended and
  where it stood. The menu holds what happens to a grow rather than in it (`GrowMenu.tsx`): phase, sharing, what it
  measures, moving, splitting, harvesting, its name, and tips for the stage - each offered only to who may do it. Tabs:
  **Tagebuch · Bilder · Pflanzen · Düngung · Bericht**; the diary is the page's own address.
- **Somebody else's grow says "von @…" in its head**, with the rule behind it (`help.guestGrow`), wherever a grow is
  named. The owner of the place it stands in, who manages it, finds in one line at the menu's foot and in the report who
  can delete, share and export it (after Chris's decision of 2026-12-22): on their own place they would look for a
  button that is not there.
- The page is **one column beside the rail until two fit** (a day card was squeezed to a letter's width between 900 and
  1200 px): the newest pictures stand beside the days only from 1200 px. A day card is headed by the camera's picture of
  the day, else by the first picture of its first line with any (`headPicture`, `diary/days.ts`), a plant's page by its
  newest line's first picture; that page counts the pictures of its lines, "3 Fotos", not the lines.
- **Every write of the grow pages answers** (`useAnswered`, `told.ts`) with a toast that names what holds now and the
  way back; a scheme deleted from the shelf has none, since making it again would make another. A plant's name that
  another plant of the grow has is refused under the field. Ending a grow lands on its report with a toast that says so.
- On Düngung and in the scheme editor a dose is written in the language's format ("2,5") and typed with either sign, and
  **a scheme that is not saved says so in view**: the bar "nicht gespeichert · Verwerfen · Speichern" at the window's
  foot, for cells typed by hand. "Auf dieses Schema wechseln" writes at once. Bericht's "Einträge" are the grower's own,
  as a share link counts them - an alarm's line is told by the diary and is no entry; every chapter's "% im Zielband"
  carries its help.
- **Edits by hand ask before they are left** (Chris, 2026-11-13): cells changed and not saved ask in the unsaved bar
  before another page of the app, a reload, a closed tab or a typed address takes them (`LeaveGuard`,
  `scheme/LeaveGuard.tsx` - the router's blocker and `beforeunload`); the grow's own tabs keep the cells and ask
  nothing.
- *A grow's bar means one thing* (`GrowBar.tsx`, on the grow page only): with a scheme one track of the days gone of the
  days planned, which are the days gone and what is left of the scheme from the week the grow is on in it; without one
  the six stages as segments, the reached ones filled - never a fill by stage (67 % on the first day of Blüte). A
  harvested plant is counted as harvested, not among the stages ("2 Veg, 1 geerntet").
- **Bilder** (`pictures/`): Alle · Deine Fotos ("Fotos" for a reader from outside) · Kamera - "Kamera" only where a
  camera watches the grow or once pictured it, and the choice is part of the address (`?show=`); the newest week film on
  top, then week by week the camera's picture of each day and the photos; "+ Foto aufnehmen" opens the photo entry. A
  picture opens large with what can be made of it: the camera's picture of a day becomes a line of the diary and stays a
  camera picture, and any picture the grow's cover. Where the newest weeks have no picture - the grow is long over, the
  camera is gone - the weeks before are read until one has. A week's film belongs to the week most of its days lie in
  and names only those; one shorter than two seconds is not offered.
- *One secondary button*: "Früher", "Frühere Wochen", "+ Erinnerung", "+ Alarm" are the app's ghost button. **A plant's
  page has one button, its next step** - "Diese Pflanze ernten" while it stands, the weights once it is down - **and
  what is done to it now and then is behind the menu beside its name**: moving, splitting off, renaming, deleting
  (`plant/PlantPage.tsx`; Chris, 2026-12-22, taking the look as built - six equal buttons in a ragged wrap had delete
  beside rename). "Frühere Wochen" is one control for Tagebuch, Bilder and the public diary (`ui/EarlierButton.tsx`):
  while it asks it reads "lädt" beside a turning ring, is busy for a screen reader and takes no second click (#208), and
  is not disabled, which would lose the focus.
- **Alle Grows** at `/grows` (`Grows.tsx`): the running grows as cards with their picture, day, phase and place (also
  placeless ones and those in shared places), the finished ones as rows that lead to their report, a new grow from the
  button beside the title, and under "Dazu" the doors to Düngeschemas, Freigabelinks, Abonniert, whose pages stand under
  `/grows/` and keep Grow lit. It lists every grow the session can open. Starting a grow switches the diary on for an
  account that had switched it off.

## Starting a grow
- **One form starts a grow** (`WhatGrows`, `new/`): "Was wächst hier?" stands behind every "Grow starten" and "+ Neuer
  Grow" - setup's last step, Start's card, Grow, Alle Grows, the entry sheet, `/grows/new`. It asks what cannot wait: a
  name, since when, how many, where - only where it was opened for no place - and the phase. The kind of plant, the
  strains and the scheme are the grow page's. A grow nobody named takes the name it suggests, and its plants keep no
  strain and are numbered under that name.
  - **It never proposes a place a grow runs in** (with none free, "Kein fester Ort"); a place chosen where one runs asks
    first - "Zelt Eins: Hier wächst schon Gelato – trotzdem einen zweiten Grow starten?" with "Zweiten Grow starten" and
    "Abbrechen".
  - **A stage it only opened on is recorded and moves nothing; a stage the grower chose puts the place's controller on
    its climate, and then the button says so** ("Starten · Klima: Sämling · mit Licht") - except beside a grow already
    running there, where any stage is only recorded and the form says why: Veg chosen beside flowering plants would put
    them back on an 18-hour day (`recordsOnly`). A place whose one climate device is a fan has its button say what it
    sets ("Starten · Zielwerte für Lüfter: Blüte"), since the server writes a fan its day and night and no lamp (ADR
    0001).
  - Where that climate is germination's, the form asks germination's two choices (`GerminationChoices`; [ADR
    0007](../adr/0007-germination-in-the-dark.md)) of the device the climate preset is taken on (`usePlaceClimate`,
    `phase-climate.ts`); nothing is asked where the stage is only recorded. As a sheet its button stays in view while
    the questions scroll, and choosing germination brings its two switches into view: at 390x600 they stood behind the
    foot.
- **It opens on the stage the place is on, never on germination by default** (`usePlaceStage`,
  `screens/start/stage.ts`), and waits for that answer rather than choosing before it. Nothing stores the stage of a
  place without a grow (a climate preset leaves the device's settings and nothing else), so it is read off those
  (`stageOn`): the work mode for germination and drying, else the stage whose preset the day's and the night's figures
  are exactly - never the length of the day, which read a factory controller's 12 hours of light as "Blüte". Where
  nothing says, a grow started today opens on Sämling - a tent that already regulates rarely holds seeds - and one
  started earlier on no stage, its button held with "Wähl die Phase, in der der Grow gerade ist.": one tap must not
  record a grow on its first day as flowering.
- *Where a grow goes*: "+ Neuer Grow" proposes the place in view where nothing grows there, else the first place where
  nothing grows - and is left out where the page's own card offers "Grow starten"; "Grow ohne Gerät starten" opens on
  "Kein fester Ort" (`/grows/new?space=none`; Chris, 2026-12-22, as it proposed the tent with the device in it); "Grow
  hierher" chooses the only candidate; where the chosen place grows nothing, the bar's Grow shows a grow standing in no
  place rather than "Hier wächst noch nichts".
- **Where nothing grows** in the chosen place, Grow offers to start a grow, and to move one there only where one runs
  somewhere else. After a harvest it says "Hier wächst gerade nichts", that the grow has ended, and leads to its report.

## Phases and their climate
- **A phase without its climate writes no device, whatever the stage** (Trocknung under "Lassen, wie sie sind" once put
  the tent into drying and its light off): "Lassen, wie sie sind" is a record, on the route as in the sheet, and drying,
  like germination, starts and ends only with its climate (`server/test/specs/germination.spec.ts` asks every stage).
  **The first climate chip reads "Lassen, wie sie sind"** in the phase and split sheets (Chris, 2026-11-13; `keep` of
  `StageClimates`, `ClimatePick.tsx`), under a "Klima-Preset" label; a split writes a climate only with a preset. The
  phase correction keeps the climates' own names, since it writes none.
- **Taking a phase back writes no device either**: its question says what the device goes on holding (`heldNow`,
  `phase-climate.ts`) and, where it dries or germinates under the phase left, that it goes on doing so, with the way to
  "Trocknung beenden" under Steuerung. It offers no "put back the values" (Chris, 2026-11-13): "Trocknung beenden"
  already brings back the targets from before drying. Entering, correcting and taking back a phase answer with a toast,
  with the way back where one call takes it (a phase that wrote targets, and a take-back, have none).
- **In a plan step a climate chip fills in the step's figures** - targets, light limit, light hours - which stay the
  grower's to change (Chris, 2026-12-22; `withPreset`, `screens/control/plan-edit.ts`): it used to name the phase and
  set nothing. "Lassen, wie sie sind" empties the figures so that the step changes the phase alone; a drying step has no
  such chip, since it dries by its stage alone. Where the figures differ from the phase's climate or the chosen one, a
  line says so and that a tap takes them over. A phase changed after a climate brings its own climate with it
  (`movedToStage`), as long as no figure was changed since: a step filled in for "Veg" and moved on to "Blüte" kept 18
  hours of light. Germination has no chips there, and an AIR fan's step is given no light and no CO₂.
- What the devices hold is said in figures with each half's own humidity ("Tag 25 °C · 60 % · Nacht 21 °C · 55 %"), and
  under "Lassen, wie sie sind" every other lamp of the place with the times it keeps (`lampsLeft`). **A climate is the
  place's**: where another grow stands there, every chip that writes a climate names that grow and what it had ("Das
  gilt auch für Blue Dream in der Phase Blüte – bisher: Licht an 07:00–19:00 · …"), in the phase sheet and the entry
  sheet's phase alike, and the sheets start on "Lassen, wie sie sind" there; the choice stays offered, since a grower
  may want the tent to follow the newer grow (`useGrowsBeside`, `phase-climate.ts`).
- **The same words never sit on two controls with opposite effects**: "Keimung · dunkel" / "Sämling · mit Licht" only
  where choosing the stage sets the device's climate (Steuerung's chips, claim, plan editor, a new grow in a place it
  steers); where a stage is only recorded (phase sheet, correction, Eintrag, split) it keeps its plain name. No device
  goes dark by itself.

## Moving, harvesting, ending
- **A grow's place is put right in the move sheet's rows** ("Bisherige Orte"), and the sheet offers no move into the
  place the whole grow already stands in - also not after a move was taken back in the same sheet, when the destination
  falls back to the first place it does not stand in. The server refuses such a move too (409 `grow_already_there`): it
  had ended the stay and begun it again in the same place, and the diary said the grow had been put there. Taking back a
  move reopens the stay it closed, and the sheet says so before anything is sent; only the stay a grow first stood in,
  with nothing before it, cannot go: the sheet says why and offers "Grow erst auf „kein fester Ort“ setzen, dann
  zurücknehmen" (ADR 0001, "A lifecycle fact").
- *Plants after the start*: "Pflanze hinzufügen" on the Pflanzen tab, "Pflanze löschen" on its page after a question. A
  plant deleted takes its harvest line along - a harvest of several keeps the others, its typed amounts as they were
  (Chris, 2026-11-14) -, and its page's address opens its grow's Pflanzen.
- **One yield everywhere, what was weighed**: the Bericht, the grows list, the public page and the harvest sheet read
  the harvest lines' typed amounts, as the diary does - never the plants' shares added up, which a deleted plant took
  its share off (`harvestOf`, `server/src/modules/v1/grow/grow-serialiser.ts`; `useHarvests`). **A harvest's weights are
  added and corrected later**: a harvested plant's page offers "Gewicht nachtragen" while a weight is empty, else
  "Gewicht korrigieren", and a harvest's line opens the same sheet from any diary (`HarvestWeights`,
  `log/corrections.ts`); it corrects the line's typed amounts, shared over its plants again by the server, or the
  plant's own weight where no line names it. On a plant's own page a harvest cut with others names them beside its
  total.
- **An ended grow is reopened under its ⋯** (Chris, 2026-11-14): "Grow wieder öffnen" asks first, then it runs on where
  it stood and its resting reminders come back; one whose place was removed with it runs on at "Kein fester Ort". **A
  running grow with nothing standing is ended by hand**: the harvest sheet of a grow whose plants have all come down, or
  that has none recorded, offers "Grow beenden" with its day (`EndByHand`, `HarvestSheet.tsx`); without it a reopened
  grow could never be ended again.
- **Every grow is offered to its owner to delete under ⋯** ("Grow löschen", #211), running or ended, whatever its diary
  holds. The question says what goes - plants, phases, entries with their photos, harvests, links, the public page, its
  followers - and what the place keeps: its readings and camera pictures. One `DELETE /v1/grows/{id}` takes it all; a
  grow already gone answers 404, which the sheet takes as deleted. No undo.
- *Every write answers*: the start moved, a phase, a move, a split, a grow started with a climate, and a harvest that
  leaves the grow running, whose undo stands the plants up again and takes the harvest's line back
  (`useTakeHarvestBack`, `api/lifecycle.ts`); the harvest that ends the grow has none.

## Two grows in one place
- **A place leads with one grow everywhere**: the grow the entry sheet was last pointed at in this session, else the one
  standing there longest (`placeAim`, `log/targets.ts`; `usePlaceGrow`, `log/underneath.ts`) - Start's picture and first
  card, the place's page, Grow, Eintrag over it, and Verlauf without `grow=`, whose line names it where two stand ("Tag
  28–29 · Amnesia"), as it always does where the address names a grow. The other is a card of its own, leading to
  `/grows/:id`; a place's card among several names both, the lead first; every grow page says "Hier wächst auch: Amnesia
  ›" (`AlsoHere`, `screens/space/AlsoHere.tsx`); a due task names its grow while its place holds two (`twin`,
  `screens/start/due.ts`).
- **An entry goes to the grow it was written for**: the entry sheet offers each grow of such a place as a pill of its
  own ("Zelt Eins · Amnesia"). **Opened over a page about one grow it writes to that grow** - the grow's own pages, Grow
  and its tabs, and Verlauf narrowed to a grow (`openingOf`, `log/underneath.ts`). Where it opens on a place it is the
  grow the place leads with: seeds sown beside flowering plants are not where most lines go (`openingTarget`). From a
  task's "Eintragen" it writes to the task's grow and ticks that task (`taskId`), from Verlauf's note to the grow the
  view shows. It offers nothing to tap until the list of grows is read, and holds the pill it opened on until somebody
  presses another: a start moved from its foot made the other grow the newer, and the line went there.
