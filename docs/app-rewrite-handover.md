---
summary: What the app rewrite (merged 2026-10-04) and the navigation redesign on top of it (merged 2026-11-26) left behind - why the redesign was made and how its look was chosen, what stays built apart on purpose, Chris's answers and the questions still open for him, what nobody has seen on a real stack, and what the rewrite left open; read before picking up one of those items or merging two things that look alike
updated: 2026-12-30
source: Chris (2026-11-11 to 11-16 the redesign, its bar and his answers after each walk; 2026-11-25 and 11-26 the look and the place page; 2026-12-22 the audit); the redesign session's decisions, walks and reports (2026-11-12 to 11-26), its designer and its cockpit build (2026-11-26); the rewrite's own handover (2026-09 to 10-08); reduced on 2026-12-30 to what no other document says, checked against the code that day where an item names code
paths:
  - webapp/src/api/plans.ts
  - server/src/modules/v1/diary/tasks.service.ts
  - webapp/src/screens/camera/add/**
  - firmware/src/wifi.cpp
  - firmware/src_hwtype/**
---
# The app rewrite

The rewrite replaced the Angular web app with the React app in `webapp/`, the server's app-facing routes with the
`/v1` API whose contract is `shared-types/src/v1/`, and the old database shapes with the model of ADR 0001; the
device-facing routes stayed as they were. It was merged on 2026-10-04 (#104), the navigation redesign on top of it on
2026-11-26 (#180); production has run both since December 2026. Internal notes on the product side of both exist
outside this repository. The long lists of what each walk of the redesign found and how it was built are in this
file's git history before 2026-12-30; the rules they led to are in the topic documents.

## Where its knowledge lives

- [ADR 0001](adr/0001-app-rewrite-data-model.md): the data model, the `/v1` API and the migration.
  [ADR 0002](adr/0002-app-rewrite-frontend-stack.md): the web app's libraries and its look.
- [device-protocol.md](device-protocol.md): the frozen contract with the firmware.
- [`server/src/migrations/README.md`](../server/src/migrations/README.md) and the runbook
  [Upgrading an install from before the app rewrite](runbooks/upgrade-a-pre-rewrite-install.md): upgrading an install
  from before the rewrite. The server migrates the database at boot and no command undoes a run, so the way back is a
  backup that has been restored once before the upgrade.
- How the app behaves and what it says: [app-ux](knowledge/app-ux.md), [app-wording](knowledge/app-wording.md); how it
  is built: [webapp](knowledge/webapp.md), [server](knowledge/server.md),
  [server-access](knowledge/server-access.md), [server-engines](knowledge/server-engines.md),
  [read-models](knowledge/read-models.md), [alarms-and-notifications](knowledge/alarms-and-notifications.md),
  [data](knowledge/data.md). The other topics are in the [index](index.md).

## The navigation redesign

Chris asked for it on 2026-11-11 - the diary was hard to find, places and rooms were inconsistent, the charts less
precise and less intuitive than the old app's -, chose the direction the same day and accepted a click prototype on
2026-11-12, which was the specification. New routes needed no redirects from addresses that never reached production,
and a change to the data model came as a migration step (Chris, 2026-11-11). It was built in rounds by one session,
each walked by a critic who had built nothing
([development-workflow.md](knowledge/development-workflow.md#long-runs-and-rounds)), until a walk found no major in any
part (Chris, 2026-11-15).

**The weight it answered.** The audit of 2026-11-11 found the app's weight to be live duplication, not dead code: 22
ideas each built in three to nine places, against one unused export. What exists once since then is listed in
[webapp.md](knowledge/webapp.md); the size of `webapp/src` hardly moved (74,461 lines before, 74,340 after), because
refusals, undo answers and guards took what merging gave back.

**The look.** The redesign first wore "Nebel" (warm paper, Albert Sans light, nothing bold), which Chris had chosen on
2026-11-13 from three proposals. With both side by side he found master's type and colours better, and an overview that
draws less as graphics (2026-11-25). From three new directions he chose **"Marke fein"** (2026-11-26): master's Inter
and palette with a lighter hierarchy, the **desktop rail navy as on master** rather than the light rail the direction
proposed, and a **Start between master's calm Home and the fuller drafts**: a small camera picture and small curves,
the readings as figures. What it is:
[ADR 0002](adr/0002-app-rewrite-frontend-stack.md#the-look-marke-fein).

**The place page.** The same day a colleague's view reached him that the page of one place did not feel as powerful as
master's cockpit. Chris chose **master's tiles back** - one per reading with the big figure, Ø 1 Std, the target, a
24 h curve and what the hardware does -, **VPD inside the humidity tile**, **two tile columns on the phone**, the **big
camera picture with the grow under it**, and Ø 1 Std and the hardware line on the Start cards for several places. Leaf
temperature is only very rarely measured, he added, so the page has to look full with four tiles or three, not like a
page with a gap. How it is built, the grid's rule included:
[app-ux.md §2](knowledge/app-ux.md#2-navigation-and-the-place-page).

### What stays built apart

After the pass that merged what was built twice (2026-11-13), these stayed apart, each with its reason. Read this before
merging one of them; Chris may still want one merged all the same (question 46):

- the two lists of a place's devices: cards with state and actions under Steuerung, plain rows under "Ort bearbeiten",
  as the prototype draws them; both stand on the shared row;
- pausing a plan before a write and resuming it after, in four files: each site decides for itself when a plan must
  pause and which pause is its own to resume; the two transitions are one hook already;
- the stage rows of the phase, split and entry sheets and of the claim: they differ in which stages they offer, in
  their names and in what follows the choice;
- Steuerung's preset sheet, the claim's step and "Was wächst hier?": different questions around one list of climates,
  and two writes with different effects (one device against every device and the grow's phase);
- the selects of "Ort entfernen" and "Neuer Grow", beside the chip row of places: as the prototype draws them;
- rows that open what is loaded under them (the diary's week, an alert card's history), the two blocks on the
  platform's own fold with the app's chevron (settings a device has not taken, the old cloud's move), and "Was du tun
  kannst" twice - a shared part came out longer than the two;
- a plant's chart beside the shared plot (sibling lines without the plot's dots and dashes), and the shared place's
  page, read through a link without a session - only its lines were merged;
- CSS repeated by chance or on selectors that are not one class, and dashed boxes set by hand: frames of a question, an
  offer or a warning.

### Open for Chris

Chris's answers come first, then what is open. What the redesign session decided is built, was merged with the pull
request as a whole and has been in use since; no open item was answered by itself, and each says what stands until he
does. The numbers are the redesign's own and stay, since other notes quote them; the settled ones close the list. "Put
away" as a state of a place of its own is no longer a question: its routes went on 2026-11-13, and an ended place is a
removed one.

**Answered by Chris on 2026-11-13** (asked one by one; the final fix round's second part built what is not marked
otherwise - where it is described now in brackets)
- The amendment to ADR 0001 (places, rooms, where a device stood, and what was added while clearing up) is
  confirmed as written. `PATCH /v1/spaces/{id}` keeps refusing the whole request on an ended place.
- What nothing asks is removed: `GET /v1/spaces/{id}/series`, the climate half of `GET /v1/grows/{id}/series`,
  `PUT /v1/spaces/{id}/devices/{deviceId}`, the archive routes (so "put away" is no state of its own any more),
  `dueTasks` and `layout: 'day_of_grow'` (ADR 0001, "The API"). **Not built**: `AdminLogPage` waits for the
  decision about its route.
- Migration steps 029 and 030 are tested on a local copy of production data before the pull request (done, item
  4 below; step 031 of this part ran in unit tests only).
- The kinds of a place were seven: Zelt, Kühlschrank, Balkon, Trockenbox, Gewächshaus, Raum, Sonstiges - the
  model's four stay and three are added; no place is migrated. "Raum" went again on 2026-11-14 (below).
- The owner may read an ended place's curves, read only (app-ux §2, Meldungen's "Verlauf öffnen" too).
- The unit choice (°F, oz, gal) is removed until views convert (app-ux §2, app-wording). No minimum length for a
  password (superseded: eight characters since #202, 2026-11-27).
- The server names a paired camera "Terp Cam". "Kamera" / "camera" in sentences, "Cam" only in "Terp Cam"
  (app-wording, terp-cam.md). "Phase" is the one word for the growth stage; "automatic" is the English tag for
  "von allein".
- Litres are "L" in both languages. A stage's week counts from the stage's own start (days 1-7 are week 1), not
  the grow's calendar weeks (app-wording, "Grow time"; ADR 0001). A share link's card carries a small logo (ADR
  0002, "The logo"). On a share link a line names its plants whatever the counts switch says (app-ux §10).
- The claim no longer asks the stage first for an account that keeps a diary (app-ux §1).
- A phase taken back gets no "put back the values" button; the question says what the tent holds and leads to
  Steuerung (app-ux §5).
- Phases stored as `preset` before the fix that made a hand-set phase the person's are migrated to the person
  (migration step 031, ADR 0001).
- The one-width "1" is cut narrower; every page is centred in the room beside the rail at wide widths, reading
  pages too; the lamp's straw at 2.4:1 in light mode stays (ADR 0002).
- The first climate chip reads "Lassen, wie sie sind" in the phase and split sheets alike (app-ux §5); a plan step's
  chips are climates that fill in its figures (Chris, 2026-12-22).
- An editor with unsaved hand edits (the feeding scheme's cells) asks before it is left (app-ux §5).
- **Not in the redesign's pull request**: "Erledigt" on an open alert, and what an alert delivered stored when it is
  raised - a small round of their own after the final fix round; a light output's hold reported by the firmware, as a
  smart socket's override is, on every new command - a firmware change of its own (built, #179). The first two are still
  not built.
- Asked again after the second part (2026-11-14): the kind "Raum" went again - a place has six kinds (Zelt,
  Kühlschrank, Balkon, Trockenbox, Gewächshaus, Sonstiges) and "Raum" is only the room that groups places; the
  contract refuses `grow_room`, which no release stored (ADR 0001, app-wording). Any change on Steuerung switches
  regulation back on while it is off, the light limit included, as built, and the switch-off question now says
  so, the banner while it is off in a few words (app-ux §5). A stream camera's address is tested by a route of its
  own that makes no camera, `POST /v1/cameras/test-captures`, which "Test" in the form uses (ADR 0001, terp-cam.md).
  The link "Ort entfernen …" is red like every irreversible way, as the second part built it.
- Asked after the fix round of the second walk (2026-11-14): a watering is bounded at 100 L; Steuerung names the
  climate preset last applied, and a target changed by hand clears that name (then it reads as the grower's own
  values) - built: every write that moves a target or a light setting without naming a preset clears it, a plan
  step without a preset included, and the button then reads "Klima-Preset" alone (app-ux §8, server-engines.md);
  a day film whose every picture is dark is refused at the press, with no route that says so before; a
  grow started today opens on Sämling, and of two grows in one place the newer leads on Start with the other
  named beside it.
- Asked after the fix round of the third walk (2026-11-14): revoking a share link asks first, with the shared
  danger confirm; deleting a plant leaves a shared harvest's typed amounts as they were (only the plant leaves the
  line); a plan step without a preset clears the preset's name at every re-send, so a preset applied while the
  plan was paused loses its name when the plan resumes; a lead device never heard leaves its place "waiting",
  whatever else of it reports - all four built (app-ux §2; ADR 0001, "A plant deleted"; server-engines.md). The
  rest of that round stands as built: a public grow's "Messwert vor …" is a device's last word, a feed corrected
  with another can keeps its recorded doses per litre, a settled toast goes with its page, a link's window says
  its clocks where an end is not at midnight, the dark film's refusal is in the app's own words, and "Wohin kommen
  die Pflanzen?" and "Zeltkamera, Seitenkamera …" stay.
- Asked after the fix round of the fourth walk (2026-11-14): a climate chosen before a device first reports is written
  when its first settings arrive - right; an ended grow's reminders rest rather than being deleted, and come back when
  the grow is reopened (built: `reminders.restingSince` and `resumedAt`, and step
  `032-resting-reminders-of-ended-grows`, renamed from a deleting version that never shipped); `plants.csv` keeps each
  plant's own share while every page shows the harvest lines' typed amounts - fine; naming a preset whose figures
  already stand needs no undo - fine.
- Asked after the fifth walk (2026-11-14): a place takes one controller - the claim no longer offers a place that
  already holds one for a second, and nothing else makes a second climate in a place (sockets, fans and lights
  still join); an ended grow can be reopened from its "⋯", and its resting reminders come back. Both built (ADR
  0001, "Amended after the fifth walk"; app-ux §1, §2).
- Asked after the fifth walk's fix round (2026-11-14): places that already hold two controllers are split by a
  migration step - the second gets a place of its own - rather than kept with a note (built: step
  `033-one-climate-a-place-with-its-past`, ADR 0001, data-operations.md; the note is gone); the CSV export
  keeps an offline line's silence raw (`silent=…`); a grow counts its days from its start before it enters a phase,
  as built. The builder's other questions of that round stand as built (a shared harvest corrected on its line is
  shared out again, `plants.csv` following; a grow reopened after its place was removed stands at "Kein fester Ort"
  from its end).
- Asked after the sixth walk's fix round (2026-11-15): the device type `light` is called "Lampenmodul" / "Lamp
  module", the claim included; a one-plant watering or feed opens on that plant's own last can (empty if it had
  none); an open alarm's run in Verlauf stands at its newest firing with "seit", one that is over says "bis … ·
  behoben" - all as built. The one-tap rule's stored name kept on an untouched save and the admin's words for the
  fridge's server-written settings stand as built.
- Asked after the seventh walk's fix round (2026-11-15): a lamp module joining a germinating place is darkened
  and the claim says so, without asking first - as built; a lamp module is dark during drying as during
  germination and gets its brightness back afterwards - built after the round by the same rule, on the same paths
  and with the same words (ADR 0007; app-ux §2); step 033 takes a split-off controller's own lines (offline, alarm,
  plan) out of the old grow's diary while a person's lines stay - as built. The builder's other questions of that
  round stand as built.
- Asked after the ninth walk (2026-11-15): the walks end when one finds no major in any part - the minors left then
  go to this list and the pull request, rather than walking until only trifles are left; a second grow started where
  another grows records its stage only, and the place's climate and alarm thresholds stay, the form saying so (the
  eighth walk's question 67; A9-1's rule, built); in a place with a second grow the phase sheet's climate choices stay
  offered and each names the other grow and what changes for it (A9-3, built); a device somebody else holds now is
  named by its type alone in Verlauf, and one nobody holds keeps its name (the eighth walk's question 73, built).
- Asked after the tenth walk's fix round (2026-11-16): "Keimung beenden" on a device that had no climate preset's
  name when germination began ends on "Sämling · mit Licht" - its figures, its name and its bands -, and the end
  sheet says so before the tap ("Auf Sämling enden", question 81; built by the fix round after the eleventh walk).

**Asked and not built yet**
- "Erledigt" on an open alert, and storing with an alert what it delivered when it was raised (2026-11-13: a round of
  their own).
- `AdminLogPage` in the contract waits for the decision about its route (ADR 0001, open question 13).

**Place, room and Start**
- 8 - The names of the stage alarm rules are written in the server and in the web app, with no shared constant; a rule
  made by one tap before the redesign is stored under its translated name.
- 11 - Removing a place is several writes: a refusal half-way leaves what was done before it done, the page says what is
  open, and a reload forgets it. Recommendation: leave.
- 13 - A past alert of a device that has since moved opens Verlauf of the old place, where the device no longer stands.
- 20 - A day's picture beyond the camera's retention: only a still that a diary line or a grow's cover names is spared;
  one still per grow day would touch what a plan keeps.
- 53 - A claim into a place where a grow runs asks a diary-keeping account neither the stage nor what grows; the device
  keeps its own targets until a phase or preset is set.
- 69 - Every silence is a line of its own, on Start's Zuletzt too, so a device that drops out often can fill its three
  lines.
- 78, 89 - The grow a place leads with is the one Eintrag was last pointed at in the session, a chip pressed without
  writing included, else the one standing there longest; a reload forgets it.
- 110 - The head's sentence and a tile can read as a contradiction: "Cuttings drying out · 55 % Luftfeuchte" over a tile
  that says "60 %" and "im Ziel". Both are true - the alarm is still open and quotes the value it tripped at. The
  design's walk proposes the sentence say the value of now or none.
- 111 - Fewer dotted words in a tile ("im Ziel", "24 Std", "VPD", "PPFD 600" and the lamp's whole window each carry the
  help's line); the walk proposes dotting "12 Std" alone. The line itself was made fainter (Chris, 2026-12-22).
- 6 - A guest who may manage may rename the owner's place and change its kind; only the owner moves a device, sets the
  room and ends the place. The last place of an account cannot be removed.
- 12 - The owner's "⋯" on Start is a list of two rows ("Mehr" on a desktop): editing a place is two taps for the owner,
  adding a device to it three.
- 72 - A lamp that took over from another is one strip, "Licht", the place's lamp before and after; two that lit the
  place together are two.
- 79 - A device given up keeps the name its owner gave it for that owner's places while nobody holds it.

**Grow**
- 21 - What went with the tab "Wochen": how many of a scheme week's feedings are logged, a reading with its change from
  the week before, the day/night strip and the light hours per week (the report
  has them per phase), the last value on the entry tiles, the days of each stage in the head's bar, strains and plant
  count in the head.
- 22 - What went with the second grow form: several strains, a feeding scheme, a new place and the
  autoflower choice at creation (the last is in the grow's menu, "Name und Art").
- 54 - The guard for unsaved cells of the feeding scheme does not fire on a reload from another tab of the grow.
- 68 - Taking back a stay in the middle of three (A, B, C; B taken back) lets A run on to where C began, while C's move
  line still says "aus B".
- 23 - The climate sentences in the phase, harvest and feed sheets became a line of figures or moved behind the help;
  they were written for the germination and drying rules and want one look.
- 26 - Scrubbing through one day's stills left the camera page for Verlauf's cursor.
- 34 - The day in the camera's address (`?day=`) is the grow's day number, not a date.

**Steuerung and alarms**
- 28 - "Trocknung beenden" returns a fridge to the mode it ran before, "Keimung beenden" always to Standard.
- 32 - A paused plan keeps no instant of its pause, and its reason is stored as words in the language of whoever paused;
  a `pausedAt` and a reason code would need the server.
- 40 - A grow started with a stage writes that stage's climate to every device of the place that states targets, while
  the form asks germination's choices of the place's lead alone.
- 70 - A fan alone in a germinating place rests its "Zu feucht" by the germination climate it was put on; a figure
  changed by hand clears that preset's name, and the rest ends with it.
- 74 - A stage only recorded moves no alarm: a grow put into Blüte with "Lassen, wie sie sind" keeps the bands of the
  climate it runs, and Alarme says "Aus der Phase Veg" over it until a climate is written.
- 75 - Ending germination or drying writes the climate it ends on and the bands follow it (the session's decision of
  2026-11-15).
- 76, 77 - A preset applied to a place writes its stage's bands, also where no grow stands; with two grows the claim's
  step still puts the grow begun last into its stage, while a plan moves the lead grow.
- 83 - A device moved into a place where no climate was written drops its stage bands, also one moved to a shelf of its
  own and back, until the next climate or a neighbour gives it some.
- 90 - A climate written over the stage a grow stands in leaves "Einstellungen geändert" and no line of its own.
- 24, 25 - Maintenance, a restart and an update stand on the card of the place's own device and on every device's page,
  one component; regulation is switched off on Betriebsart's card (Chris, 2026-12-16) and back on wherever a page says
  that it is off.
- 27 - "Update vom …" is offered only to a device without automatic updates; a "now" for a device on a channel needs a
  server route.
- 29, 30 - Moving a device is asked and can be taken back, except into a place made in the same sheet; an output is held
  by choosing its length, two taps where one tap held for an hour.
- 33 - A stand-alone LIGHT stops at 23.5 h of light: it holds two times of day, and two equal ones are no day.
- 35 to 39 - "Manuell" is the off state of the switch for automatic updates; a Plantalytix Socket's and an AIR fan's mode
  and a stream camera's Erweitert are saved with "Speichern", not on the tap; whoever may not manage a device is not
  shown how many sockets it has; the light limit's toast follows its last step by 1.5 s; "Jetzt ein Bild" is answered by
  a toast.
- 84, 85 - Alarme's aside reads the device holding the place's targets, so a lamp module beside a controller says
  "Schwellen folgen dem Klima" by the controller's climate; the place chip's words name the bar's items in the
  language's list form.

**Verlauf, Meldungen and Ich**
- 18 - The e-mail switch routes what can call on the account to mail also where critical alarms already arrive another
  way. Recommendation: leave.
- 19 - Nothing in the app tests a notification channel or edits bio and avatar, though the public page shows both.
- 43 - Humidity to a tenth on Verlauf and whole on Start: two figures for one reading, on purpose.
- 44 - VPD's true extremes exist up to three days of window; storing VPD per sample would make them cheap everywhere and
  is a new stored field.
- 41 - Back leaves Verlauf rather than taking a zoom step back. (Its other half, panning, is built: #277.)
- 42 - Not carried over from the page "Graphen": renaming a saved view (it is deleted and saved again) and the four kinds
  a line was filtered by (two ticks now). A range typed as two dates is back ("Zeitraum wählen", #265).
- 50 - A grow's link for a stretch reaches the curves of each place the grow stood in, clamped to its stay (no overview
  since 2026-12-22); only a link whose window ends shows curves.
- 55 - An ended place's Verlauf offers no saved view, though a view is the account's, not the place's.
- 80 - A silence's "bis" is the alert's end, made up to a minute after the first sample back.
- 91 - A lamp is read at its own rhythm over windows up to eight days; the cost over a week is estimated.

**The look**
- 94 - A card's and a row's heading come in several styles; one per kind needs a pass across the pages.
- 99 - Start's big figures keep Inter's own digits, so their width moves as a reading changes; tabular digits would hold
  it still at the cost of a looser "1".
- 58 - The English pills mix case ("on target", "alarm" beside "Maintenance", "Control off").
- 92, 93, 95, 96 - A silent place says its open alerts by count; the phone's header shows the logo's mark only; a
  sheet's title is in ink, not in the heading blue; a choice chip stays a pill while every button is rectangular.
- 100 to 104 - The designer's part of the place page: the right column's order (Zielwerte, Alarme, the notice, Heute,
  Zuletzt, maintenance), the Alarme card, headings in sentence case, what of master's cockpit stays out, and the grid
  for five to two tiles.
- 105 to 109 - What the build decided where the drawing was silent: the whole tile is the press target; each lamp is a
  tile of its own; CO₂, the leaf and the light that reaches it are the place's whichever device measures them; a tile
  with two outputs at its foot has its curve a line higher; the digit rule over the drawing. All ten are described in
  app-ux.md §2 and §9.

**Settled** - no longer open, listed so that a number quoted elsewhere is found
- 4 - Migration steps 026 to 031 on a copy of production data: done on 2026-11-13 and 14, and production has migrated.
  57, 71 - what steps 031 and 035 did on an upgrade - went with it.
- 5 - `POST /v1/spaces` with a `roomId` by somebody who manages the room makes the room owner's place: stays.
- 45 - Two trifles of Verlauf's walk, let go: the band's help text at 320 px scrolls inside itself, and a read that
  counted no samples takes a device with few empty windows for a fast one.
- 48 - Rows under "Vorbei" that read alike name their rule: built.
- 52 - A plan step's "Klima-Preset" fills in the step's figures (Chris, 2026-12-22; app-ux §5).
- 67, 73 (Chris, 2026-11-15) and 81 (2026-11-16) are among the answers above.
- 82 - A plan step moves the bands only where it writes figures or a dark stage; 86, 87, 88 - a plan step ends a
  germination as its button does, a plan is started for the place's lead grow, a nudged spell ends on its climate: the
  session, 2026-11-16.
- 97, 98 - One status pill on every page; on a phone it stands at the left edge (Chris, 2026-12-22; app-ux §9).

### What the walks could not see

Checked by tests only, or never, when the redesign was merged. Production has run it since, and nobody has gone through
this list again.

- The session's stack had no data for: a camera alert, a leaf alert, a notification by Push or Telegram, a place with two
  devices on a device's page.
- Verlauf: the CSV download in a browser; widths between 900 and 1200 px; whose lamp is read across a change of device
  with different schedules; real slow devices (all were staged); its 7-day read of a lamp per sample on a real store
  (about 150 ms, estimated).
- A select changed by a real keyboard on a phone; an admin page in English.
- Known and left: a silence about one step long can vanish at 30 days; two toasts by keyboard right after the window was
  resized left the older toast's select covered once in seven runs; a guest let in again is shown the once-only layout
  notice again; among two unnamed cameras of a place a guest's tag differs from the owner's, because a guest is not given
  the camera's P2P id.

## Decided by Chris after the audit

An audit of the whole app on 2026-12-22 asked Chris 19 questions. The answers that were built are in the matching
documents; these two were not to be built:

- Daisy-chained plugs are in use and go on working unchanged, wire format and behaviour: a failed sensor travelling
  along the chain as a good value is known and stays.
- Link previews stayed out of this round.

## Left open

Checked against the code on 2026-12-30. Take an item out once it is done.

- **The unit choice is gone from the app until its views convert** (Chris, 2026-11-13); `preferences.units` is still in
  the contract and stored.
- **Plan templates cannot be renamed in the app.** `PATCH /v1/plan-templates/{id}` exists; `webapp/src/api/plans.ts`
  lists, creates and deletes.
- **Two task sources are not derived.** The contract's `taskSource` names `scheme` and `plan_suggestion`, but tasks
  come only from reminders and from plan steps waiting to be confirmed; `server/src/modules/v1/diary/tasks.service.ts`
  says why.
- **A standalone Terp Cam cannot be added.** The app does not offer it any more (Chris, 2026-10-08, for now) and
  `POST /v1/cameras` refuses `terpcam_standalone` with `not_yet`: a Terp Cam is reached over a relay its device
  opens, and one paired at no device has nothing to open it. The kind stays in the model in case it comes back.
- **Firmware behaviour nobody has provoked on a device.** Every type has been installed and updated with
  `/firmware-check` many times since (its "Skill check: ..." comments on the pull requests), which shows that a build
  boots and updates, not that a protection works. Said to be untried in their pull requests, with no later test
  recorded: the fridge's heat pulses from a timer (#109), the controller's heater cut (#110), the fridge's fallback to
  the SCD4x (#111), and the Terp Cam relay on a real AIR or plug (#128); #313, #314 and #321 each list theirs under
  "Not checked". Two server behaviours also want a real device to confirm them: the 24-hour light encoding
  (`ALWAYS_LIT_FROM` in `shared-types/src/v1/day-night.ts`) and the schedule re-sent when the clocks change
  (`server/src/modules/device-protocol/schedule-clock.service.ts`), next due on 2027-03-28.
