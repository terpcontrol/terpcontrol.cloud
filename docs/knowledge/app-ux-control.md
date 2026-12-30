---
summary: Steuerung in the web app - the page and its rows, climate and light cards, presets, work modes (Betriebsart), lamps, holds by hand, grow plans, alarm rules, maintenance and switching regulation off; read before changing screens/control
updated: 2026-12-30
source: Chris (Steuerung as the one place of what a place is held at, 2026-11-11; day and night side by side, 2026-10-03; Betriebsart as a card with off among its modes, 2026-12-16; every lamp of a place on its own; a preset's name cleared by a change by hand, 2026-11-14; plan step chips, 2026-12-22; greenhouse on a tent controller, #333, 2026-12-23); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/control/**
  - webapp/src/ui/climate-hardware.ts
---
# Steuerung: climate, light, modes, plans and alarms

Part of [app-ux.md](app-ux.md). A device's own page, firmware and what an offline device is told:
[app-ux-devices.md](app-ux-devices.md). How the server writes presets, spells and plans:
[server-engines.md](server-engines.md#device-settings-and-plans).

## The page
- **Steuerung is the chosen place's climate, then its devices** (Chris, 2026-11-11; `screens/control/Control.tsx`). It
  always opens on the light and the targets of the device the server names as the place's climate (`leadOf`,
  `screens/control/lead.ts`) - where no device has reported yet the server names none, and the controller or fridge
  module leads, not whatever joined last; a running plan does not take the page. Over them stands Betriebsart, the card
  of the work mode. Under them a row each for Alarme, Grow-Plan and Ausgänge, every one a page in the address
  (`/control/alarms|plan|outputs`; `/control/mode` leads to Steuerung) with a line that says its state, amber only where
  a person is needed (`PageRows.tsx`, the lines in `rows.ts`). Then the devices standing in the place.
  - *A row whose page would hold nothing, or only what the card over the rows says, is not drawn.* A plan is offered
    only to a device that could follow one as it runs (`followsPlan`, `rows.ts`): an AIR fan at a fixed speed holds no
    target and gets no Grow-Plan row; a plan a device carries all the same keeps its row. A fan that leads the place has
    no Ausgänge row: its speed is its card. A page reached by its address all the same says what is missing and leads
    back (`NothingHere`, `ui/PageState.tsx`, the one dashed note for "nothing here").
  - *What the rows say.* Ausgänge says each output with what it does - "Licht 80 % · Abluft an · Pumpe aus", a fridge's
    fans by their figures, the outputs of a further device led by its name -, each lamp's words one fact the line does
    not break apart (`RowLine.facts`), and "alle Auto" only of a list made of sockets, since a lamp reports no hold.
    What is held by hand is amber, and it alone (`RowLine.needs`, `LineFacts.tsx`). Alarme counts the rules that are on
    against those there are once one is off ("1 von 7 Regeln an"), and says in amber that the offline rule is among
    those off: nobody is told when that device falls silent. Grow-Plan says a paused plan as "<Schritt> pausiert ·
    <reason>" in amber; the plan's state keeps no instant of the pause (`pause` clears `stepStartedAt`), so the row
    cannot say since when. Without a plan it says "aus", and "Zielwerte stellst du von Hand ein" only while something
    there holds targets and only to whoever may set them.
  - **One rule for a line that sums up a device** (`rows.ts`). What the device reported - a lamp's level, a socket's
    state - is dated once it has gone quiet (`standOf`: "Stand 13:49 · Licht 80 %"). A setting is what is stored and
    carries no date; one the silent device has not been handed is said as that, in amber (`notTaken`: "Klemmlüfter 45 %
    gespeichert um 18:22, noch nicht am Gerät") - never behind the "Stand" of a report, a moment at which the device
    held another. Ausgänge, the socket rows and a device's own page read the same two functions.
  - *The devices*, under "Geräte · <Ort>" (`DevicesHere.tsx`): the card of the place's own device - how it is heard
    (`livenessWords`, `ui/age.ts`), its firmware, an update where one is offered, "Wartung · 15 Min" and "Neu starten",
    "<Name>: alles Weitere ›" - and for every further device a short card: its name, how it is heard, what it is set to
    and the way to its page. So Steuerung stays short in a place with five devices. Then a row per camera and per smart
    socket (a camera's picture only beside the rail, since a phone is not sent a picture it does not draw) and one
    button, "+ Gerät oder Kamera hinzufügen", for whoever may steer the place: Gerät, Terp Cam, Andere Kamera (RTSP).
    **This is where a device is found**: the bar has no item for them.
  - *The head's pill* says what the regulation is doing while the place's own device is heard ("Regelung an", "Regelung
    aus", "Wartung bis …", or the work mode away from standard). **A work mode has one word** (`modeWord`, `rows.ts`):
    Betriebsart, this pill and Start's line name it by the same function. A lead nobody hears is not said to regulate in
    green: its state stands as of when it was last heard, in amber ("Regelung an · Stand 13:49"). A lead with no
    regulation of its own - a socket, a lamp - and one waiting for its first values leave the place's age in the pill
    (`stateOf`, `Control.tsx`). **Offline is said once**: while the box over the climate says since when the leading
    device has been quiet, the head has no pill and that device's card no "offline · seit" (`silenceSaid`).
  - *The place is named once*: beside the title on a desktop once the account has several, the columns headed "Klima"
    and "Geräte"; with one place "Klima · <Ort>" and "Geräte · <Ort>".
  - One column until 1200 px, then the climate left and the devices right, and the rows two by two beside the rail, the
    last of an odd count spanning both. The scroll is put back once the socket rows at the page's foot are there.
  - A place with nothing to steer, and an account with no place, read "Hier gibt es noch nichts zu steuern: Zielwerte
    und Alarme kommen mit dem ersten Gerät." A guest, who has no Steuerung in the bar, reads the figures as text at its
    address and is offered nothing.
- **A page behind one of Steuerung's rows leads with the place's own device** (`ByDevice`,
  `screens/control/ByDevice.tsx`): the devices stand in Steuerung's order (`inOrder`, `lead.ts`), the first open, every
  further one a row that says what Steuerung's row would say of it alone and unfolds in place, kept for the history
  entry. A device with nothing for the page is not listed. `?device=<id>` opens the page with that device unfolded and
  brought under the header once per visit, and on Alarme the device holding the rule an alert linked to is unfolded for
  it. One device alone has no name over it. These pages are one reading column in the middle of the room, as every page
  is (Chris, 2026-11-13; `ControlTab`'s `.reading`).
- **A reader's card keeps no room for what they are not offered**: no band where the buttons would stand, no empty line
  under its name, no height in the Zielwerte heading for the preset button.

## Targets, light and presets
- **Day and night side by side, no switching** ("direction B", Chris, 2026-10-03), and only where the mode has them:
  Standard and Energiespar two columns; Gewächshaus temperature only (humidity is not regulated); Keimung one dark
  column (temperature, plus humidity where a humidifier holds it); Trocknung one column without light or CO₂; Regelung
  aus no table, a sentence and the way to switch on; 24 h or 0 h one column. An absent half stays as stored. A figure
  carries its reading's decimals, so "25,0 °C" stands beside "21,5 °C" (`figureText`,
  `screens/control/climate/figures.ts`).
- **The light has a card of its own over the targets**: when it comes on, for how long and when it goes off, "Ändern"
  opening the day's plan - "Licht an um" (account wall clock, any minute, kept across DST) and "Dauer" - and the light
  limit as a stepper (`climate/LightCard.tsx`, the card of a controller's, a fridge's and a stand-alone LIGHT's lamp). A
  running plan marks the light hours it sets, and a lamp held by hand says so over its times. Presets change the
  duration, never the on-time. Late flower still enriches CO₂, to 600 ppm against flowering's 1000 (Chris, 2026-10-08;
  `shared-types/src/v1/climate-presets.ts`).
- **Nothing on Steuerung is a draft, and every write is answered.** A figure, the light's times and a preset each have a
  sheet with one button; the light limit is stepped in place and sent once it rests (1.5 s, `useResting`), since the
  first step would already pause a running plan. **No panel is a form**: a figure opens the value sheet
  (`climate/ValueSheet.tsx`), one of a few its sheet of choices, a switch is written on the tap
  (`devices/Settings.tsx`), and a place led by a Plantalytix Socket, a LIGHT or an AIR fan is built from the same parts
  as a controller's. One sheet holds several figures only where they make sense together: a socket's two switch points,
  a timer window's start and length. The camera's settings are the exception, a form with one Save, and so are the
  firmware card's switch and channel.
  - **A figure outside its range is refused, never clamped** (a critic typed 99 and saw 35,0 °C written): under the
    field in words that name the range, Speichern waiting, and nothing but what was typed is ever sent - from the
    contract's `TARGET_RANGES` (`rangeRefusal`, `climate/range.ts`; `targets/Stepper.tsx`), the server's 400 in the same
    words. A figure a plan step already carried is not held to it again. **A refusal stands once the field is left or
    Speichern is pressed**, never on the first digit of a figure on its way to a valid one.
  - The answer is the toast that names what changed ("Temperatur am Tag 24,0 °C gespeichert", for an offline device "…
    gespeichert, noch nicht am Gerät"), with "Widerrufen" where taking it back is real - it also resumes a plan the save
    paused. **"Widerrufen" writes back only what that save moved**: the route replaces the device's document whole, so
    the way back reads the document as it stands at the tap and puts the figures from before into it - a setting saved
    in between stays (`write`, `climate/Climate.tsx`; `readConfiguration`, `api/devices.ts`). A preset into germination
    is taken back that way with the dark ended; one out of it by two such writes, since the dark keeps the day it finds
    and remembers the night it replaces: the figures from before in the light with the night germination had kept, then
    germination with its own. A preset that starts or ends a drying spell has no way back, nor has a spell ended by
    itself or a germination left while its humidifier rested: the server keeps and returns more than one write puts
    back.
- **Saving a figure a running plan writes** (a target, the light limit) pauses the plan first - it would put the step's
  figure back within the hour - with its reason ("Zielwerte von Hand gesetzt"), and says so in the sheet from the first
  keystroke (said on blur, a tap on Speichern skipped it); the toast names the pause. The server stores the reason as
  words, in the language of whoever paused; the row and the plan page say one the app wrote itself in the reader's
  language (`pauseReasonOf`, `screens/control/plan-labels.ts`,
  [webapp-time-and-language.md](webapp-time-and-language.md#translations)) and any other as it was stored.
- **A preset is taken in its sheet** (`climate/PresetSheet.tsx`): the chips, of which the one the device was put on is
  marked, what the chosen one moves - each figure from and to, the spell it starts or ends - and "Übernehmen", before
  which nothing applies. The button over the targets reads "Klima-Preset: <name>" for the preset the device was last put
  on (`control.preset`) - a drying or germination preset only while that spell runs, any other only while none does. **A
  target or a light setting changed by hand clears that name**, as a plan step without a preset does (Chris,
  2026-11-14): the figures are then the grower's own. **A preset is never named by figures that happen to match one.**
  One whose figures already stand can be taken all the same where the button names none: it names them without a write,
  and where that moved the place's alarm thresholds its toast offers "Widerrufen". Every screen reads the one preset
  table, `shared-types/src/v1/climate-presets.ts`, whose figures are deliberately conservative.
- **Keimung and Trocknung are set and ended in the preset sheet and nowhere else** ([ADR
  0007](../adr/0007-germination-in-the-dark.md): the stage decides the work mode). A spell ends by taking another
  preset - or by a phase or a plan step that writes one -, or by itself, with the chip the sheet shows last while a
  spell runs: "Trocknung beenden", "Keimung beenden" (without that chip a grower who dries with no next climate had no
  way out but a preset that was not theirs). The device then goes back to the mode it ran - standard out of
  germination - and gets back what the spell wrote over, which the sheet names figure by figure before "Übernehmen"
  (`control.afterDrying`, `afterGermination`), and the climate it ends on (`control.endsOn`): "Danach gilt das Klima
  Sämling · mit Licht mit seinen Zielwerten, und die Alarme richten sich nach ihm" - a germination where no climate had
  a name ends there (Chris, 2026-11-16) -, or for a drying spell without one that the climate's alarms go until a
  climate is set again. A running plan is paused first, since its step would begin the spell again. Germination's two
  choices are changed in this sheet while it runs.

## Work modes
- **"Regelung an/aus"**: a device on off - the factory default - must be switchable on, and screens must say that it is
  off (Chris, 2026-10-02). A device with no work modes that is off is the amber sentence `ControlOff` with the same tap.
  Every state away from the standard day and night (off, drying, another mode, a paused or waiting plan, maintenance,
  offline) is said where it is seen, with the one way out beside it. A device page says a switch-off stored but not yet
  taken once, in its switch-on box; a switch-on stored but not yet taken is "Regelung an" there and in the climate
  card's pending note, never "Betriebsart: Standard".
- **Betriebsart is the first card over the climate** (Chris, 2026-12-16, choosing it among three drawn designs after
  growers did not find a fridge's off; `screens/control/ModeCard.tsx`). It stands over the light and the targets of a
  fridge or a tent controller, and on the own page of such a device that does not lead its place: the mode's sign, its
  name, what it does, and "Wechseln" - or, while off, "Regelung einschalten". "Wechseln" opens one sheet with every mode
  of the hardware as a tile, off first, each saying what it does. Standard is written on the tap and answered by the
  toast; Aus asks first (`ControlOffSheet`, `screens/devices/ControlSwitch.tsx`); Keimung and Trocknung say "Startet mit
  dem Klima-Preset" and open the preset sheet on that chip. While a spell runs the sheet leaves only Aus beside it and
  ends the spell through the preset's end chip.
- **Work modes come from one list** (`WORK_MODES_BY_TYPE`, `shared-types/src/v1/configuration-fields.ts`; Chris,
  2026-10-06: a value both sides use is defined once): a fridge and a tent controller Standard, Gewächshaus, Keimung,
  Trocknung; plug, fan, light none. The tent controller's Gewächshaus was left out until 2026-12-23 (#333), although its
  display offers it: a controller set to it there showed a mode the app would not offer back. On a controller the
  dehumidifier and exhaust sockets cool, as in dark germination, and the note on the tile says so.
- **Fridges have no "Kleine/Große Pflanzen"** (Chris, 2026-10-01): small-plant behaviour by default and an
  "Energiespar-Modus" switch (the firmware's `full`: the back-wall fan rests with the compressor) in Betriebsart's
  sheet, in the standard mode only; its help says to try it with big plants and switch it off when the fridge runs too
  long or the lamp dims.
- **Keimung (dark) and Sämling (with light) are two stages on every device** (Chris, 2026-10-03). Wherever Keimung is
  set the grower chooses "Warnen, wenn es zu feucht wird" (default off) and "Luftfeuchte mit dem Befeuchter halten"
  (default on, offered only with a socket paired as humidifier) - "Der Nutzer soll die Wahl haben" (Chris).
- **"Regelung aus" stops everything and pauses a running plan**, whose next step would switch it on again; on is one
  tap. Switching off is confirmed in the danger style. Both are said as the state they put the device in ("Regelung aus
  · Plan pausiert"; [app-wording.md](app-wording.md#one-word-per-thing)); taking off back switches on again and resumes
  the plan the switch paused. **While it is off, Steuerung keeps the light and the targets**: one line above the cards
  says they hold once regulation is on again, and saving any of them - a figure, the light, a preset, the light limit -
  switches it on, which the sheet and the toast say; its undo puts the figures back and switches off again. **The
  switch-off question says exactly that** (Chris, 2026-11-14: any change on Steuerung switches it back on, the light
  limit included): "Jede Änderung an Licht, Lichtgrenze, Zielwerten oder Klima-Preset unter Steuerung schaltet die
  Regelung wieder ein – oder du schaltest sie hier ein." The banner's list of what stands still is the question's, fans
  included (a catalogue test holds the two alike).

## Lamps and holds by hand
- **An output held by hand is said wherever its state is said**: the Licht card ("von Hand aus bis 13:05", with "Zurück
  auf Auto ›" leading to Ausgänge, where the hold's one control is), Ausgänge's row, the lamp's tile on Start - which
  then promises no switch by the schedule -, a line under the status sentence, so "Alles im Ziel" never stands alone
  over a lamp somebody holds off, and a place's card among several. One reader for all of them, `useHeldLight`
  (`screens/control/held-light.ts`): the light output's hold as this browser asked for it (`useLightHold`), else a light
  socket the device's table reports held. The device reports no hold of its own lamp, so another browser knows nothing
  of one.
- **Each lamp of a place is named where its light is shown or set** (Chris: each light is controlled on its own and the
  screen makes that obvious; [ADR 0001](../adr/0001-app-rewrite-data-model.md)). Where a place holds more than one lamp
  (`lampsAmong`, `held-light.ts`: a controller's or a fridge module's light output, a lamp module), Steuerung's light
  card and its sheet name the device they set, Ausgänge's row and Start name each lamp alike (`lampName`: "Licht ·
  Controller", "Licht · Lampenmodul"), and a climate - a preset, the climate beside a phase (`ClimatePick`), the grow's
  start (`WhatGrows`) - says whose light it sets and what each other lamp keeps ("Es setzt das Licht des Controllers.
  Das Lampenmodul bleibt bei 07:00 bis 23:00."; `lampsSaid`, `lampsLeft`). A lamp's label is no noun in a sentence: a
  sentence names a lamp as "Das Lampenmodul" or by its quoted name, and all of them as "Beide Lampen" or "Alle 3
  Lampen". A place with one lamp keeps its short "Licht".
- **Germination is dark for every lamp of the place** (ADR 0007), **and so is drying** (Chris, 2026-11-15): the server
  puts each lamp module to nothing, the preset and the grow's start say "Beide Lampen bleiben aus, bis die Keimung
  endet.", and the claim and a device's move into such a place say it before a lamp module is put there.
  - *A lamp that burns all the same is never shown as if it kept the dark* (`litInTheDark`): "trotz Keimung" with why -
    held on by hand, its brightness set since its spell darkened it, or the dark not yet arrived - in amber in Ausgänge;
    "Keimung · dunkel" can then be taken again and darkens every lamp again.
  - *A darkened lamp module says so where the lamp itself is shown* (`lampInTheDark`): "dunkel, solange der Ort keimt ·
    danach wieder 100 %" (`limitBeforeDark`) instead of a limit of 0 or a window it does not keep, and the sheet that
    ends the spell says what each gets back (`lampsBack`).
  - A fan at a fixed speed is told at the grow's start that it keeps it: a stage writes its targets, which it follows
    only once it regulates by temperature or humidity.
  - A light output is the hardware's: a stored brightness speaks for one only on a kind of device that drives a light
    (`lightOutputOf`, `screens/devices/lights.ts`; `outputsOf`, `ui/climate-hardware.ts`), so an AIR fan that a climate
    once gave a lamp's limit draws no "Licht" row.
- **An output held by hand has one control** (`HandHold`, `screens/devices/HandHold.tsx`), on a socket's page and on the
  light output's row under Ausgänge: Auto · An · Aus, and under An or Aus, once tapped, the lengths of a hold under a
  head that names the way ("An halten für"). A length is the tap that sends and Auto sends at once: nothing sends a way
  it does not name, and no hold starts without its length. The asked way is marked at once ("wird geschaltet …") and
  named in a toast; a second tap sends nothing while the request is on its way; the line over the control stays the
  device's report until its table agrees, and after a minute without it the control says that the device has not
  confirmed. The way that already holds is not sent again with another length, because the firmware reports a hold only
  when its way changes ([smart-sockets.md](smart-sockets.md#in-the-app)). Where no hold can be asked for, the control is
  not drawn and one sentence says why.
- **A fridge's fan speeds are changed as often as the climate** (Chris, 2026-10-11): Klemmlüfter (`fans.external`) and
  Innenlüfter (`fans.internal`) stand under Steuerung › Ausgänge as two figures, each with its sheet
  (`screens/control/devices/FridgeFansPanel.tsx`), not in Erweitert. An AIR fan's mode and speed are the fan's own
  control - the top of its place, or its own page (`FanPanel.tsx`); Ausgänge says them of a fan standing beside the
  place's own device and leads to its page.
- **Ausgänge** (`Outputs.tsx`) holds what the devices drive beside the climate: the controller's own lamp with its hold,
  a fridge's fans, an AIR fan beside the place's own device, and the smart sockets as rows to their pages.

## Grow plans
- Skipping, stopping, extending or removing a plan, and going on at a step of one's own choosing ("Plan bei Schritt
  fortsetzen"), ask first with the shared `Asking`; so does "Fortsetzen" or "Plan starten" on a plan paused by
  regulation off, since the step it sends switches regulation on, which the toast says too (`PlanPanel.tsx`,
  `ContinuePlan.tsx`). A paused plan is continued and stopped on the plan page alone.
- A plan's moves name what happened: "„Plan“ pausiert" is taken back by continuing; a plan continued, started,
  confirmed, extended, skipped, stopped, removed or continued at a step sends or ends something and is only said
  (`told`, `PlanPanel.tsx`).
- **What a plan step says**: one that writes nothing says "Dieser Schritt ändert nichts: Das Gerät behält seine
  Einstellungen." - "Hier weitermachen" too - and moves neither the preset's name nor the alarm thresholds; one that
  only ends the germination before it ends it as "Keimung beenden" does, and says so, with the climate the end puts the
  device on. A step owed to an offline device goes to it "sobald es sich wieder meldet". A plan's head says "Schritt 1
  von 2" once; a step whose name is its number is said by its number in the reader's language (`stepTitle`,
  `ownStepName`, `usePlanWords`, `plan-labels.ts`).
- **Which grow a plan moves is said** where two stand ("Der Plan setzt Amnesia in die Phasen seiner Schritte",
  `Plan.growId`; the place's lead unless asked otherwise); an account without the diary sees no "Ins Tagebuch schreiben"
  and no "setzt den Grow hier" in the plan editor.
- **A plan's time is in one family of words and true to the hour** - "noch 6 Tage 8 Std", "1 Tag 2 Std in diesem
  Schritt": whole days with the hours beyond them, what is left rounded up and what was served floored -, on Steuerung
  as on Start (`leftWords`, `servedWords`).
- What a running plan writes back every hour carries the calendar mark on the light card as on the targets, each card
  with the legend "setzt der laufende Plan „…“ – jede Stunde neu." under it.
- The offline box of a lead whose regulation was off when it last reported says it stays off, not that it regulates with
  what it held; one read by somebody who may not steer says only what the device does until it reports again
  (`control.offline.reader`). One Terp Cam picture carries one time on the place and on Steuerung
  (`useLatestStillTimes`).

## Alarm rules
- **One-tap alarm templates in everyday words** ("Zu warm" from the targets, "CO₂-Flasche leer", ...) each write an
  ordinary rule and are not offered where one on the same reading and edge exists
  (`screens/control/alarms/templates.ts`); "Gerät offline" is the cloud's rule for every device and stands under
  "Eingebaut" - not "Immer an", over a rule whose switch may be off.
- **The group "Aus dem Klima …" names the climate its bands were written for**, from the rules' own `presetId` ("Alarme
  des Klimas" where a rule does not say) - never the newest stage of the place: a second grow recorded in Veg beside a
  flowering one writes no climate, and the bands stay Blüte's. Its aside says "Schwellen folgen dem Klima" only where
  the device holding the place's targets is still named by that climate, "Zielwerte seither geändert" where it is named
  by none, "Klima seither: Veg" where by another (`climateHeld`, `Alarms.tsx`). A rule of the group is tagged "Klima ·".
- A stage's "Zu feucht" resting while the place germinates leads to where the rest ends: Steuerung, where a controller
  or fridge module germinates, and for a fan alone the grow opened on its phase sheet (`/grows/<id>?phase=1`), since
  Steuerung offers a fan no such choice.
- **Alarme answers too**: a rule's switch ("Alarm „Zu warm“ aus"), a one-tap rule ("Alarm „Zu trocken“ angelegt"), an
  hour of silence ("„Zu feucht“ 1 Std stumm") each with the way back; "wieder laut" has nothing to take back.
- **Silencing a rule for an hour is one tap in two places** (`useSilence`, `alarms/use-silence.ts`): behind the ⋯ of an
  open alert's card ("Diese Regel 1 Std stumm") and on the rule's own card under Steuerung › Alarme, where it is offered
  on a rule that has raised or is silenced.
- **An alarm rule whose limits contradict each other is refused** ("über 70, unter 80" rang at every value): from the
  moment both limits are typed, a sentence under them, both fields invalid and Save waiting (`boundsContradict`,
  `alarms/rules.ts`); the server refuses the same (422 `limits_contradict`) in the same words.
