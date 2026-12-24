---
summary: How the app speaks - du-form and plain words, one name per thing in English, German and Spanish, grow days and weeks, numbers, dates and units; read before writing or changing a string in the i18n catalogues
updated: 2026-12-24
source: AI assistants over MCP (Chris, 2026-12-24); Spanish (asked for by Chris, 2026-12-23; its variety, tú and terms chosen by the agent that wrote it); API tokens and the sign-in flow (Chris, 2026-12-16); the picture of a place now is its newest, lamp on or off (Chris, 2026-11-30); which open alerts are critical, said where the red would not say why (the fix round after the critic's walk of "Marke fein", 2026-11-26); German written as German, never calqued (Chris, 2026-11-16), and the calques the read of the whole German catalogue found (the redesign session's wording round of 2026-11-16); the eleventh whole-app walk's lists built - "Klima" on a climate's alarm rows, no day counter promised by a phase (the redesign session's fix round of 2026-11-16); the tenth whole-app walk's lists built - "Aus dem Klima" over a climate's alarm rules, a device named among the devices of its stretch (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - spans in hours and minutes, a device named alike everywhere (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - a label no noun in a sentence, a name as given, under 1 Min (the redesign session's fix round of 2026-11-15); the seventh whole-app walk's lists built - plan time in one unit family, the lamp named alike (the redesign session's fix round of 2026-11-15); the sixth whole-app walk's lists built - the lamp module, an ended grow's length, a one-tap rule's name, a per-plant reading (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - a split named by its plants, days before a phase, a deleted plant, one role wording, one title separator (the redesign session's fix round of 2026-11-14); the fourth whole-app walk's lists built - "Phase" for a stage's alarm rules, a move "umgezogen" (the redesign session's fix round of 2026-11-14); the third whole-app walk's lists built - one word for regulation on, the camera's silence, a brief window, the removal page and the move, a link's end, a placeholder, the water (the redesign session's fix round of 2026-11-14); the second whole-app walk's lists built - an undo's answer, a state said as the state, a span of days forwards, a part harvested, the watering's bound (the redesign session's fix round of 2026-11-14); Chris's answers of 2026-11-14 - six kinds of a place, "Raum" only the room; Chris's answers of 2026-11-13 - "Kamera" in sentences and "Cam" only in "Terp Cam", a stage's week from its own start, litres as "L", more kinds of a place, no unit choice; the final fix round's second part - one toast form for a save, range refusals, "Weiter · <noun>", "Speichern" everywhere (the redesign session of 2026-11-13, not Chris); after the whole-app walk - "L" for a litre, one caption form, the move line from and to no place, regulation off as a line, the refusals, open alerts in words (the redesign session of 2026-11-13, not Chris); Chris (naming decisions 2025-11 to 2026-10-12; the diary's day cards 2026-11-11); app sessions and redesign review 2026-08-24 to 2026-10-04; codebase cleanup (2026-10-08); checked against webapp/public/assets/i18n on 2026-10-08; online, Klima-Preset against Vorlage and the English of Steuerung (the redesign session of 2026-11-12, after its critic's walk); one English word for the regulation, "von allein" against "auto" and "Eingebaut" (the same session after its critic's second walk); one name per alarm rule (the same session, 2026-11-12); the one wording pass over both catalogues - phase, Meldung and Alarm, Start and Home, typography (the redesign session of 2026-11-13); hinzufügen for adding a device, abgeben, löschen against widerrufen and the English its critic read as translated (the same session after its critic's walk; "Gerät hinzufügen" is the word of the prototype Chris accepted on 2026-11-12); the one form of an undo's answer (the same walk)
paths:
  - webapp/public/assets/i18n/**
  - webapp/src/ui/figures.ts
  - webapp/src/ui/zone.ts
  - webapp/src/ui/naming.ts
---
# How the app speaks

The rules for the words on screen. How the catalogues are loaded and figures and dates are formatted is in
[webapp-time-and-language.md](webapp-time-and-language.md); how the app behaves is in [app-ux.md](app-ux.md). Every
string exists in English, German and Spanish, with no English left in the other two, and so does every change note
([changelog/README.md](../../changelog/README.md#languages)); the rules name the English and
German words, [Spanish](#spanish) holds its own. Paths are under `webapp/src/`.

## Voice
- German speaks to the reader as **du** ("Ihre" and "Sie" only for third persons). Text is written the way a grower
  would say it, not in spec voice: "Ein Tipp trägt sofort ein und lässt sich 5 Sekunden lang zurücknehmen", not "Ein
  Tipp schreibt den Eintrag mit sinnvollen Vorgaben"; "auf diesem Server nicht verfügbar", not "diese Installation hat
  keinen Push-Schlüssel".
- No machine key reaches the screen: slugs, type keys (`fridge`), model codes (`terp_cam`), firmware setting keys.
  The fleet names a device by the name it was given, else by its type in words ("Controller"; `givenName`,
  `ui/naming.ts`). A switched-off e-mail channel names the address it would send to ("aus · An <Adresse>"), never
  "nicht eingerichtet" (the redesign session of 2026-11-14).
- Diary lines read "Du hast gegossen" / "<Name> hat gegossen"; one's own words stand without a name. A watering says
  how much, a feed also the week of the scheme it was dosed by: "Du hast gegossen · 1,5 L", "Du hast gedüngt · 5 L ·
  Schema-Woche 5" (`amountOf`, `ui/entries.ts`); a line about some plants of a grow of several names them ("Du hast
  gegossen · B2 · 1,5 L"), and so does a harvest of some of them while others still grow ("B2 geerntet"; the
  grow's own is "Geerntet", [app-ux.md §2](app-ux.md#2-navigation-and-the-place-page)). A move names from where to where: "Du hast von Zelt Eins nach Zelt 1 umgezogen"
  (`home.entryDone.moveFromTo`; the redesign session of 2026-11-12); from no fixed place it reads "Du hast nach
  Zweitzelt gestellt", into none "Du hast aus Zelt genommen" - no fixed place is never named in the line (the same
  session after the whole-app walk). Regulation switched off is one line for off and on, like maintenance:
  "Regelung aus · 12 Min", while it is off "Regelung ist aus". The line of a change of
  the measuring device does not repeat its stamp's hour: "Ab hier misst Controller B" (`grow.diary.measuredBy`;
  the redesign session of 2026-11-13).
- **A place's name stands by itself**, never behind a preposition glued to it: "Zelt: Lüfter hängt jetzt hier",
  "Was wächst hier?", "<Name>: Was wächst hier?" as a sheet's title - not "in Zelt", which reads wrong for half
  the names people give (the redesign session of 2026-11-13). The forms in use: the name in front with a colon
  ("Zelt: Grow starten", "Zelt: das neueste Bild"), behind a noun that says what it is ("Den Ort Zelt gibt es
  nicht mehr", "über den Raum Keller"), behind a colon or a dot as a fact ("neuer Ort: Zelt", "Klima · Zelt"), or
  the sentence says "hier" and "dieser Ort". A room is called a room where its name is said. The sentences that
  keep their prepositions are the diary's move line below, which names two places, and the destinations of "Ort
  entfernen", where a place that exists is named by its name ("nach B2 Zweit", "… zieht nach B2 Zweit um") and
  "neuer Ort" / "bekommt einen neuen Ort" is said only of a new one (the redesign session of 2026-11-14). English follows the same
  forms, and nothing "stands in" a place there: a device "is in" it, a grow "grew there".
- A machine line says only what is known: the firmware's update line is "Update angefordert" - the device was told;
  whether it took is a line of its own ("Firmware-Update abgeschlossen", "Update kam nicht an").
- Thresholds are written in words ("über 28 °C"), not with arrows or "›", since every link ends in one; metric names
  are written out (Temperatur, Luftfeuchte; not Temp, rF).
- **One word for one button**: a form is saved with "Speichern" everywhere ("Sichern" went from "Ort bearbeiten" and
  Verlauf's saved views); a step of a flow goes on with "Weiter · <noun>" ("Weiter · Klima", "Weiter · Steckdosen
  und Kamera", "Weiter · Benachrichtigungen", "Weiter · Grow"); a plan is kept with "Als Vorlage speichern". A
  page that edits a thing is titled by what it does, "Ort bearbeiten", with the name in its field rather than in
  the title. A thing is named once in a line: a plan step with only its default name is "Als Nächstes · Schritt
  2", not "Schritt 2, Schritt 2".

## One word per thing

| Thing | English | German |
| --- | --- | --- |
| where a grow or device stands | place | Ort ("Raum" only for a real room; never Bereich) |
| the bar's first page | Home | Start (never Startseite) |
| where the plants are, from germination to curing | phase | Phase (never Stadium) |
| the page behind the bell, and a card on it | Alerts; alert | Meldungen; Meldung (never Posteingang, inbox) |
| what is set up under Steuerung › Alarme | alarm | Alarm |
| adding a device with its code | add | hinzufügen (never übernehmen or beanspruchen; English never "claim") |
| letting a device go; removing an entry for good | give up; delete | abgeben; löschen ("Widerrufen" / "Undo" is the toast's way back only) |
| writing into the diary; what is written | log; entry | eintragen; Eintrag (never loggen) |
| readings where the targets are | on target | im Ziel ("in band" / "im Zielband" only for the share of a day) |
| the account | account | Konto, also in sign-in and activation |
| the name others see | username | Benutzername (`handle` only in the code, never Handle on screen) |
| the page of curves | Timeline | Verlauf; what it draws are Kurven, not Graphen, Charts or Diagramme |
| what a device holds | targets | Zielwerte, not Sollwerte |
| a stage's climate in one tap; a saved plan | climate preset; template | Klima-Preset; Vorlage |
| a place, a device or a camera that reports | online | online (never "live"; "verbunden" only in "Verbunden über") |
| the automatic schedule | plan | Plan, never Rezept; old message keys stay and read the new way |
| the lamp's ceiling | light limit | Lichtgrenze |
| maintenance | Maintenance · 15 min | Wartung · 15 Min ("Regelung und Alarme pausiert" while it runs; never Wartungsmodus) |
| the built-in offline rule | Device offline | Gerät offline |
| a fridge's fans | clip fan, internal fan, back-wall fan | Klemmlüfter, Innenlüfter, Rückwandlüfter |
| a fridge's dehumidifier output | compressor | Kompressor (a tent's dehumidifier keeps its name) |
| the valve, apart from the reading | CO₂ valve | CO₂-Ventil |
| what the valve's dosing counter counts | ticks | Takte, never Öffnungen |
| a Tasmota plug a controller or fridge switches | smart socket | smarte Steckdose, short Steckdose; never Smart-Steckdose |
| the stand-alone device type `plug` | Plantalytix Socket | der Plantalytix Socket |
| the stand-alone device type `light`; the light a lamp gives | lamp module; light | Lampenmodul; Licht |
| the brand | Terp Control, Terp Cam | Terp Control, Terp Cam |
| a camera, in a sentence | camera | Kamera ("Cam" only in "Terp Cam") |
| what a place is | tent, fridge, balcony, drying box, greenhouse, other | Zelt, Kühlschrank, Balkon, Trockenbox, Gewächshaus, Sonstiges |

- The brand is two words in every user-visible text (Chris, 2026-06-25). **A camera is "Kamera" / "camera" in a
  sentence, and "Cam" stands only in the product's name "Terp Cam"** (Chris, 2026-11-13): "Kamera prüfen",
  "Kamerabilder an", "Die Terp Cam in der Nähe einstecken"; the firmware's own display words ("connect cam",
  "cam ready") are quoted as the display shows them. The server names a camera paired from then on "Terp Cam"
  (`PAIRED_CAMERA_NAME`, `server/src/modules/device-protocol/hardware-report.service.ts`), so an unnamed one no
  longer reads by a fragment of its id; the claim says "Terp Cam gekoppelt" or "keine Kamera".
- **The six kinds of a place** (Chris, 2026-11-13 and 2026-11-14; `PLACE_KINDS`, `ui/naming.ts`) are named in that
  order; "Anderer Ort" became "Sonstiges". "Raum" / "room" is only the room that groups places, never a kind of
  place: a kind "Raum" was added on 2026-11-13 and taken out again the next day. Factual references to the original product
  (where the app came from, the privacy text) keep its name.
- "Abluft", "Umluft" and "Lüfter" are only roles a smart socket is given (an AIR is the Lüfter); the fan device
  type is "Lüfter" everywhere.
- **The device type `light` is the "Lampenmodul" / "lamp module"; "Licht" is the light a lamp gives** - a light
  output, a light socket's role, a card (after the sixth walk). Both were "Licht", so a place with a lamp module
  beside its controller read "Licht 100 % · Licht 100 %"; where a place has more than one lamp each is named alike,
  "Licht · Controller", "Licht · Lampenmodul" (`lampName`, app-ux.md). Whose light a climate sets is said in the
  genitive by the type ("Es setzt das Licht des Controllers", `control.preset.lampSetOf`) and by a name of its own
  quoted ("das Licht von „Zelt-Ctrl“"): German has no genitive for a name it does not know the gender of. A label
  is no noun in a sentence (the eighth whole-app walk read "Licht · Lampenmodul bleibt bei 07:00 bis 23:00"): a
  sentence names a lamp by its type with its article ("Das Lampenmodul bleibt …", `control.preset.theLamp`) or by
  its quoted name, says "bleibt unverändert" rather than "wie es ist" - whose pronoun would need the gender -, and
  names all of them by their count ("Beide Lampen", "Alle 3 Lampen").
- "Smart socket" and "Steckdose" mean only the Tasmota plugs a controller or a fridge switches, the ones Terp Control
  sells included. The stand-alone device type `plug` is the "Plantalytix Socket" in every language, masculine in
  German ("der Plantalytix Socket", "er"), and never a "Steckdose", because the two sat side by side under one word
  (Chris, 2026-10-12). A device a grower named keeps the name they gave it.
- An output is named through `outputWord` (`ui/climate-hardware.ts`), never by its raw key, so a fridge's
  dehumidifier is the compressor on every screen.
- The CO₂ dosing counter is in "Takte": the firmware adds up how long the valve was open, in ticks of its clock
  ([device-protocol.md 5.4](../device-protocol.md#54-which-keys-each-hardware-type-reports)), and counts no openings;
  `help.chartOutputs` says so beside the chart, and the CO₂ report card and the rule sheet's note count in them too
  (`co2Report.*`, `alarms.sheet.ticksNote`).
- A share link's actions are "Ändern" (a change may widen a link as well as narrow it), "Zurückziehen", and "Löschen"
  only once it is revoked or expired - the server refuses to delete a working one (409 `share_link_live`).
- An API token is "das Token" ("API-Token" where the kind matters), and is ended with "Zurückziehen", as a share link is. The API docs are "die API-Seite" everywhere, also as the client the consent screen names; the client words in the token list are "hier erstellt", "für die API-Seite", "für das Garmin-Widget"
- A program that connects over MCP is a "KI-Assistent" / "AI assistant", and it is "verbunden", never "installiert" or
  "autorisiert". What it may do is "Nur lesen" or "Lesen und ändern" / "Only read" or "Read and change". "MCP" and
  "Connector" stand only where somebody has to find the place in the assistant's own settings.
- Shared texts say "das Gerät", not "der Controller". A device is called by its type alone unless the account has two
  of a kind, then with its id tail (`ui/naming.ts`). A line or an alert of a place names its device alike in Verlauf,
  on Start, in the diary and in Meldungen: among the devices of that place - where the line is read over a stretch,
  a diary day or Verlauf's window, among those that stood there in it, so a lamp given up that day is still told
  from the controller beside it (`calledIn`'s `stood`; the tenth whole-app walk) -, with the tail beside another of its kind
  ("Lampenmodul · B8L3"), also once it has left or nobody holds it - by the name its owner gave it, or by its type
  where somebody else holds it now (`calledIn`; the ninth whole-app walk found Meldungen without the tail and a
  member's Zuletzt and the diary without any name). A new place gets a name a person would write, numbered past the
  existing ones, the first without a number ("Zelt", "Zelt 2", "Kühlschrank"; the redesign session of 2026-11-12), never
  the raw type key.
- "Keimung · dunkel" and "Sämling · mit Licht" name the stage only where choosing it sets the climate (see
  [app-ux.md §5](app-ux.md#5-controls)).
- **What reports is "online"** (the redesign session of 2026-11-12): on the pill ("online · vor 20 s"), a
  device's card and a camera's row. A device's page says it on the pill and nowhere else. "live" is said of
  none of them, and "verbunden" only of how a camera or a socket is reached ("Verbunden über").
- **A stage's climate is never a "Vorlage"** (the redesign session of 2026-11-12): the button over the targets,
  its sheet say "Klima-Preset", and the group the alarm rules a climate wrote stand under names the climate ("Aus
  dem Klima Blüte" - it was "Aus der Phase", until the tenth whole-app walk found the bands following the climate
  written, never a phase recorded), their tag "Klima" ("Klima · für 10 Min", in every account; it read "Phase" until
  the eleventh whole-app walk). "Vorlage" is a saved plan - and a ready-made measurement on a grow's Messwerte page -, and
  the ready-made form of a webhook is "Dienst für den Webhook" (`alarms.sheet.template`, `help.webhookTemplate`).
- English: the page is "Control" and so is the regulation (`climateControl.*`) in every string, the pill
  included: "Control on" / "Control off" (`control.state.*`; the redesign session of 2026-11-12 after its critic's
  second walk - "Regulating" was a second word for it). An output held by hand is "held on", never "forced on"
  (`devices.socket.forced`). A device's sheet has a block "Place"; a place's name stands by itself there as
  everywhere. One AIR fan
  is "Fan", and a build is "Firmware from <day>" on the card as on the device's page.
- The cloud's own alarm rule is grouped and tagged "Eingebaut" / "built in": it can be switched off, so it is
  not "immer an" (the redesign session of 2026-11-12).
- A place with nothing to steer and an account with no place read one sentence at Steuerung's address: "Hier gibt
  es noch nichts zu steuern: Zielwerte und Alarme kommen mit dem ersten Gerät." (`place.control.nothing`).
- **The growth stage is a "Phase" / "phase"** (the redesign session of 2026-11-13, in the one wording pass;
  waiting for Chris's confirmation): the tile, the sheet, the film and the range said Phase, while the field in
  that sheet, the plan step and the help said "Stadium" / "stage" for the same thing - two words, and a help text
  to tell them apart. Germination to curing are phases; entering one writes it on the grow with its date. The
  contract and the code keep `stage` (the value) and `phase` (the stretch); a firmware rollout's "Stufe" /
  "stage" is another thing and keeps its word.
- **Meldungen is the page, a Meldung what stands on it; an Alarm is what is set up under Steuerung › Alarme** and
  what it raises ("Kritische Alarme erreichen dich per ..."). "Regel" / "rule" names the same alarm only where a
  sentence has to tell it from the Meldung it raised - "Regel bearbeiten" on a card, "7 Regeln · alle ruhig" as
  a count. The page is never "Posteingang" or "inbox" (the redesign session of 2026-11-13).
- **Page names are names in every language**: Start, Grow, Eintrag, Verlauf, Steuerung, Meldungen, Ich - Home,
  Grow, Log, Timeline, Control, Alerts, Me, capitalised in a sentence too ("on Home", "in the Timeline"), and a
  way through them is written with "›" ("Ich › Konto"), as a way through somebody else's app is.
- **Adding a device is "Gerät hinzufügen"** - the page, the button under the code ("Hinzufügen"), what a device
  is afterwards ("Hinzugefügt"), what somebody else may do with one given up ("kann von jemand anderem
  hinzugefügt werden"), and an operator's "noch von niemandem hinzugefügt". It is the word of the prototype Chris
  accepted on 2026-11-12; the wording pass had written "übernehmen", which the redesign session corrected on
  2026-11-13 after its critic's walk. English says "add" throughout and "claim" nowhere on screen (the code is
  "the code on the display"); the code and the contract keep `claim`. "Übernehmen" stays for what it means
  elsewhere: applying a preset or a choice, a device taking a setting.
- **A line somebody else changed says "geändert von …"** / "changed by …", "von dir" for the reader (Chris,
  2026-12-22). Whose grow it is, is "von @…" / "by @…", as whose place it is.
- **A plant deleted after a line named it is "gelöschte Pflanze"** / "deleted plant" - in the correction sheet, and
  in the diary for the plant the line is about ("2 gelöschte Pflanzen" for several) and beside its reading, "pH 5,9 · gelöschte Pflanze", as a living plant's reading is "pH 6,1 · Haze 1";
  a unit that only repeats the reading's name is not said. **A guest's role is said as what they may do**: "wer … steuern
  darf" on Start, Steuerung and Aufgaben alike, as the role is "darf steuern". **Every window title ends "· Terp
  Control"**, in the app and on its public pages (`windowTitle`). (The fifth whole-app walk.)
- **Giving a device up** asks "Gerät abgeben?", answers yes with "Abgeben" and says "… ist abgegeben und kann
  von jemand anderem hinzugefügt werden" - one verb, no "entfernen". **Deleting an entry** is "Eintrag löschen"
  with "Löschen": "Widerrufen" is the word of an undo and of nothing that is final (the same session).
- **An undo's answer has one form and says what holds now**: "Zurückgenommen · <what holds again>", English
  "Undone · …" (`undoneLabel`, `webapp/src/log/lines.ts`; the same session, and the opening word since
  2026-11-14) - never the button's own word "Widerrufen", which read as a second button, and never the thing undone
  behind a colon, which is the opposite of what holds ("Widerrufen: Alarm … aus" of an alarm that is on again). A
  setting names its value again ("Zurückgenommen · Sprache: Deutsch"); an entry taken back is "nicht mehr im
  Tagebuch" (`log.gone`), a task unticked "Aufgabe wieder offen" (`log.reopened`), a thing just made "… gibt es
  nicht mehr" (`log.noMore`), a phase begun "wieder die Phase davor" (`log.phaseBefore`), and where the earlier
  words are not at hand "… wie zuvor" (`log.asBefore`). **A save has one form** (the redesign session of
  2026-11-13, after the third critic read it with and without a "·"): "Temperatur am Tag 26,0 °C gespeichert", for a
  device not heard "… gespeichert, noch nicht am Gerät" (`control.saved`, `useSaved`), and what else the save did
  follows after " · ": "· Plan pausiert", "· Plan läuft wieder", "· Regelung an". **A state switched is said as
  the state** (the redesign session of 2026-11-14; `useSaved().say(…, state)`): "Regelung aus", "Regelung an",
  "Trocknung beendet", "Keimung beendet", "Lüfter wird nicht mehr gedrosselt" - not "… gespeichert"; for a device
  not heard it stays "… gespeichert, noch nicht am Gerät". The offline suffix holds on the
  undo's answer too. An undo that fails says "Das ließ sich nicht widerrufen"; an entry's
  delete that fails has its own sentence.
- **One word for one state, wherever it stands** (the third whole-app walk): regulation on is "Regelung an" - the
  pill, a toast, the plan - never "Regelung ein"; a firmware channel is capitalised, "Stabil", "Beta", "Alpha"
  ("Nicht auf Stabil", English "Stable"); admin names a device class by its type in words. A camera's silence is
  "Terp Cam ohne Bild" in the diary and on Start as in Meldungen. A sentence opening with a reading's or an
  output's word capitalises it ("Luftfeuchte zu hoch"); a device's or a camera's own name stands as it was given,
  "c8 Lampe offline", never "C8 Lampe" (the eighth whole-app walk). A window ended within its first minute is
  "Wartung · unter 1 Min" or "Regelung aus · unter 1 Min", a line of its own like a longer one's, never "· 0 s" and
  no longer "Wartung beendet" (the eighth whole-app walk). The removal page names a place one way in both
  selects ("nach Zelt"; "Wohin kommen die Pflanzen?"); the grow's move speaks of its time at a place ending and a
  new one beginning, never of a place that ends. A share link's card says how long it lasts once, by its end
  date. A placeholder is an example that trails off ("Zeltkamera, Seitenkamera …"), never a word that reads as a
  value. Düngung names the water with its unit ("Leitungswasser · EC").
- English, from the same walk: what applies at a time "applies" or is "in effect now" - a device "holds" its
  targets, figures do not "hold"; whoever may change a place "manages" it, as the role "can manage" says, and
  nobody "steers"; a grow or a device "is in" a place; a setting made while a device is offline "reaches the
  device" later; the rolling films are the daily, weekly and monthly film, one of one's own a custom film; a
  report counts waterings and feedings; the plan's questions are "plan questions".
- Superseded names: "Pflegemodus" (Chris, 2025-11-07, the old app) and the rewrite's "Reingehen" / "Alarme aus"
  became "Wartung" (2026-10-04); "Bereich" (2026-09-23) became "Ort" (Chris, 2026-10-01), and English "space" became
  "place" (2026-10-04).

## Grow time
- **One day count: the calendar's** (the redesign session of 2026-11-12, told to Chris and not yet confirmed by
  him; it replaces the count of 24 hours from the hour the grow began, which filed a morning's watering under
  yesterday and had the head of the grow page one behind its own diary). A grow's day is a date on its owner's
  calendar everywhere - the head, Start, Verlauf, the report, the day cards, the entry sheet, the exports: day 1 is
  the date the grow began on, and every midnight there adds one - whether it entered a phase or not (the server
  counted none before the first phase until the fifth whole-app walk). Counted, never stored (`growDayAt` in
  `shared-types/src/v1/feeding.ts`, in dates because a day of the calendar is 23 or 25 hours long twice a year; the
  server knows the owner's zone, and tells a member's app in `summary.zone`). A stretch ends on the day of its last
  instant (`growDayUpTo`): a window that closes at midnight has not begun the next date. A grow's progress reads
  "Tag 29", a finished one "126 Tage · beendet 14. Aug 2026"; a grow counts its days from its origin with or without
  a phase, so no sheet promises a counter that begins with the first phase or ends with the last one withdrawn
  ("Noch keine Phase" alone; the eleventh whole-app walk). "Noch keine Phase" is said only of a grow still
  running: one that ended without a phase is said by its length - its head and bar, its plants, its Bericht ("19
  Tage ohne Phase · der Bericht hat darum keine Kapitel") and its share page (the sixth whole-app walk).
- **The diary is told in those dates** (Chris, 2026-11-11, with the day cards): a card is called "Heute",
  "Gestern", the weekday while it names one day ("Montag"), then the date, each with its number - "Heute ·
  Tag 29". A diary that has ended, and one read from outside past its window, has no today: its cards are dates.
  A line of a card carries its hour and no day. Weeks of the diary are seven of those dates: "Tag 22 bis 26 ·
  Blüte, Woche 2".
- **A grow whose plants went their own ways is named by the stage at its head with how many stand in it**: "Blüte ·
  1 von 2 Pflanzen", on its head, Start's phase line, a place's card, Alle Grows, the shared pages (where the owner shows the counts) and its chapter of the Bericht - not "Blüte, Woche 1 · 1 Blüte,
  1 Veg", which read as if the whole grow flowered (`splitWords`; the fifth whole-app walk).
- **A stage is counted in weeks from its own start** (Chris, 2026-11-13): days 1 to 7 of the stage are "Blüte,
  Woche 1", day 8 begins week 2 - the server counts it (`stageWeek`, from `stageWeekOf` in
  `shared-types/src/v1/grow-days.ts`) and no client counts it again; it replaced counting the grow's weeks the
  stage had touched, which said "Woche 3" on a stage's 13th day. A week of the diary stays seven days of the grow,
  named by its days; the week as a whole (Bilder, its film) carries the stage at its middle, today's for the week
  still running. **A row of folded days carries the stage most of its days lay in**, with that stage's week at
  their middle, read from each day's own stage (the redesign session of 2026-11-14, after "Tag 11 bis 8 · Veg,
  Woche 1" for days that were Sämling; `GrowDiaryDay.phase`, `stageOfDays` in `screens/grow/diary/days.ts`). A
  feeding scheme's own week is always "Schema-Woche": it follows the flip and is often not the grow's week.
- What a device or the plan did without a person is marked "von allein" (English "automatic" as a tag; "by
  itself" read translated there and stays only inside a sentence - the redesign session of 2026-11-13) - not what somebody
  switched, such as maintenance ("Wartung · 2 Min"), nor a line a device wrote of somebody's doing: maintenance
  started at the device or in the app, a restart from the app (`DONE_BY_SOMEBODY`, `screens/grow/diary/days.ts`;
  the redesign session of 2026-11-14) -, in a diary line, as the author of an entry a plan or a
  preset wrote and as the tag on a phase they set in the grow's head: "auto" was a second word for it and reads
  as autoflower (the redesign session of 2026-11-12); a share of a day inside its targets reads "96 % der Zeit im
  Ziel". An alarm is named by its rule, and the edge it crossed is said in words - "Luftfeuchte über 60 %",
  "unter 20 °C" (`i18n/alarm-line.ts`): "›" only ever means that something opens. **A rule has one name in the
  reader's language wherever it is named** (the redesign session of 2026-11-12, after its critic read "Too hot"
  on a German Start beside "Zu warm" under Alarme): the four rules a stage applies - Zu warm, Zu kalt, Zu
  feucht, CO₂ zu hoch - and the cloud's "Gerät offline" are named by one function (`ruleTitle`,
  `i18n/alarm-line.ts`) on Steuerung › Alarme, Meldungen, in Start's sentence, "Zuletzt" and a line of the
  diary. The server stores them under English names and composes its lines with them
  ([server-engines.md](server-engines.md)); nothing stored is changed - a stored name is read as the rule it
  names, so a rule somebody called exactly "Too hot" reads as the stage's wherever only its line is in hand. A
  rule a person or the firmware named keeps its name. The rule's sheet opens its name field on that title - one
  set up in one tap ("Mit einem Tipp einrichten") as one a stage wrote -, and a name left as it opened is saved
  under the name it is stored by, so the rule goes on reading in every reader's language (`RuleSheet.tsx`). A rule
  saved without a name is named after what it watches: one climate edge as those rules are, anything else by the
  reading or the output alone. **A notification uses the same words** in the account's language: a word changed here
  for a reading, an output, a device type or a rule is changed in `server/src/common/v1/words.ts` too, and
  `server-words.spec.ts` fails until it is.
- Films: Tagesfilm, Wochenfilm, Film der Phase, Film des Grows, Eigener Film. A picture's caption has one form,
  "Bild von 18:17" (`start.picture.takenAt`), with what makes it not the newest in front: "letztes Bild von 18:17".
- Open alerts behind a status that is not an alert's own sentence are said in words, "3 Meldungen offen", and
  which of them are critical with them - "3 Meldungen offen, 1 kritisch", "1 kritische Meldung offen" - since that
  is what draws them red; "+2" is only for the rest behind an alert's own sentence. A device running a mode its grow's phase does not is said as
  that: "Das Gerät trocknet, der Grow ist in der Phase Blüte". A start with a climate is "Starten · Klima:
  Sämling · mit Licht".

## Numbers, dates and units
- Figures follow the app's language (`ui/figures.ts`): decimal comma in German and Spanish ("26,0 °C", "1,5 L"), no thousands
  grouping (one language's separator is the other's decimal point), each metric at its own decimals, rounded before
  writing - never "-0", "NaN" or "1.8599999"; "—" where there is no value. i18next interpolates with a point, so a
  figure is formatted before it goes into a string.
- One date shape per language, decided only in `ui/zone.ts`: "19. Sep 2026" in German, "19 Sep 2026" in English, "19 sept 2026" in Spanish, never
  the US "Oct 23, 2026". Times and day boundaries are in the account's zone (Ich › Konto).
- German units: T for days, Std, Min, and Uhr after a time of day ("06–24 Uhr"); English d, h, min. Spans the server
  writes ("5 d 10 h") are rewritten into the reader's units. The symbol stands beside a figure in a tile or a pill;
  **in a line of words the day is written out** - "Tag 23" in front of a line of the report, "vor 1 Tag" under a
  measurement (`spokenAgo`, `ui/age.ts`) - because "T 23" and "vor 1 T" ask to be worked out (the redesign session
  of 2026-11-12). A plan's time is one family on a line: the days written out, then Std and Min - "1 Tag 2 Std in
  diesem Schritt · noch 22 Std" (`leftWords`, `servedWords`; after the seventh walk, which read "1 T in diesem
  Schritt · noch 22 Stunden"). **How long an episode in Meldungen stood is never rounded down by most of an hour**:
  over an hour it keeps its minutes, "Luftfeuchte 4 Std 39 Min zu hoch", over a day "1 Tag 3 Std", in the same
  family, and so does a folded row's "zusammen …" (`lastedWords`, `screens/alerts/inbox.ts`, on `timeWords`,
  `ui/age.ts`; the ninth whole-app walk read "4 Std zu hoch" for 4 h 39 min). An age under ten seconds is "gerade eben" (`isJustNow`, `ui/age.ts`): the admin screens say
  "Stand: gerade eben" and "Zahlen von gerade eben", never "vor 0 s".
- **A litre is "L" in every language**, alone and in a dose ("1,5 L", "2 ml/L", "0,4 g/L"; the redesign session of
  2026-11-13, after the whole-app walk read "4 l" as "4 I" in Albert Sans, whose small "l" is a capital "I" and a
  text cursor to the eye). The catalogues write it so; a scheme's own unit stays stored as published (`ml/l`) and is
  drawn through `unitShown` (`ui/figures.ts`). The Messen keypad, the Düngen sheet's doses and the Bericht's
  weights go through the one number format too.
- A span of days runs forwards everywhere: "Tag 1 bis 18" / "Day 1 to 18", as "Tag 19 bis heute" is.
- A refusal names the field and says what it takes: "pH: Das ist keine Zahl.", "Mehr als 0 L.", "Höchstens
  100 L." (`MAX_LITRES`, [app-ux.md §2](app-ux.md#2-navigation-and-the-place-page)), "Ein Gewicht ist
  0 g oder mehr.", "Eine Dosis ist 0 oder mehr. Die Zelle bleibt, wie sie war.", "Pflanzen: eine ganze Zahl ab 1.";
  a disabled Save says "Zum Speichern fehlt noch …". A reminder to water or feed is called by its kind ("Gießen")
  until it is named. **A figure out of its range names the range** (the redesign session of 2026-11-13, after the
  third critic saw 99 written as 35,0 °C): "Temperatur am Tag: Das geht nur zwischen 15 und 35 °C." under a
  target's field (`rangeRefusal`, `screens/control/climate/range.ts`), "Schritt 1 – Tag · Temperatur: zwischen 15
  und 35 °C, oder leer lassen." in the plan editor, "Ein anderes Gerät an diesem Ort heißt schon „…“." for a
  device's name, and a stream address that is none says what one looks like (rtsp://192.168.1.40:554/stream1) -
  "rtsp://" without a host is "Das ist noch keine Stream-Adresse: Es fehlt die Kamera, etwa
  rtsp://192.168.1.40:554/stream1.", and "Trag zuerst die Stream-Adresse ein." is said of an empty field alone.
- **No figure stands on a line without what it counts** (the redesign session of 2026-11-12): a figure is bound to
  its unit (`unbroken`, `ui/fact-text.ts`), and a sentence made of facts with "·" between them is set as those
  facts (`Facts`, `factsOf`), so it breaks between two of them and "3 l" or "1 Bild" stays whole - a toast, the
  line under a field, a chapter of the report, the count of a line's pictures.
- Not localised: CSV cells, ids, ISO instants, the `yyyy-MM-dd` of a date field, firmware versions.
- **No unit choice** (Chris, 2026-11-13): the views write °C, grams and litres, so Ich › Darstellung offers no
  °F, oz or gal; the preference stays stored with the account, and nothing reads or writes it until the views
  convert.
- **"Erledigt" is the tasks' word** - the tick of a task and the group of ticked ones. An alert that is over is
  "Vorbei" (English "Resolved"), never "Erledigt"; the way to the notification settings is "Benachrichtigungen
  einstellen" wherever it is offered; English "Log" is the verb for "Eintragen" (the redesign session of
  2026-11-13, after its critic's walk).

## Typography
One set in the English and German catalogues (the redesign session of 2026-11-13; the `timeline.*` keys were left for the page's
own last pass): a dash in a sentence is a spaced en dash (" – "), never a hyphen or an em dash; "—" alone is a
missing value. An ellipsis is one character with a space before it ("Speichert …", "Saving …"; a placeholder
that trails off keeps it tight). Quotes are „…“ in German and “…” in English, the apostrophe is ’. CO₂ carries
its subscript. No arrows: a range is "bis" / "to" or an en dash between two dates, a change is said in words
("zeigt dann Tag 14 statt Tag 12"). English spells as in Britain (litres, mould, colour).

## German slips to check for
**German strings are written as German, never calqued from the English catalogue** (Chris, 2026-11-16): an English
sentence structure, noun chains and literal idioms translated word by word are faults, as much as a wrong plural is.
A German string is written from what it has to say, in the order and the words a German grower would use, and then
checked against the English for meaning only.

The calques the read of the whole catalogue found (the redesign session's wording round of 2026-11-16), each with
the German it became:
- **The server is "Server"**, never "Installation": "Auf diesem Server ist nichts gesperrt", "dieser Server behält
  höchstens 90 Tage Rohwerte", "Darf diesen Server verwalten" - not "Diese Installation schaltet nichts ab".
- **Values are set, not written**: a plan step, a climate or a preset "setzt", "stellt ein" or "ändert nichts" -
  not "schreibt" / "schreibt nichts", which is the English "write". "Schreiben" stays for words a person writes and
  for a line in the diary.
- **A device out of reach is "nicht erreichbar"**: "Das Gerät war nicht erreichbar. Es wurde nichts geändert." -
  never "Niemand hat zugehört" / "hört gerade nicht zu". A plan that cannot run "kann nicht laufen", not "hat nichts
  zu laufen"; a stopped plan is "Gestoppt", not "In Ruhe".
- **A failure is said as the failure**: "Laden fehlgeschlagen.", "Speichern fehlgeschlagen.", "Die Messwerte ließen
  sich gerade nicht laden" - not "Konnte nicht laden." or "konnte nicht gelesen werden" for something the app fetches.
- **Conditions lead with the verb or "wenn"**, not a participle: "Bleibt das Feld leer, schreibt der Plan an …",
  "Wählst du eine, öffnet sich der Plan …" - not "Leer gelassen schreibt …", "Eine auszuwählen öffnet …".
- **The reader is spoken to**: "Du dürftest hier eintragen …", "Willst du ihn später wieder nutzen, speichere ihn
  vorher als Vorlage" - not a passive with no one in it ("Wird es bearbeitet, ändert das …").
- **The device's restart reasons say what happened**: "Dein Gerät hat neu gestartet, weil es kurz ohne Strom war
  (POWERON)" - not "Der Grund war ein Stromzyklus". A link in the address bar is "der Link", not "die Adresse"
  ("Der Grow aus dem Link …"); "Einblendungen" and "Erstellen" stand for a film's overlays and its render.
- Short labels that read as German already stay ("Grow hierher", "Hier wächst noch nichts" - "Hier wächst gerade nichts" once a grow has ended there), and so does a name the
  old app printed that a migration keeps on purpose (`server/src/migrations/measurements.ts`).

From the redesign review (2026-08-24), the ones a native reader notices first: wrong plurals ("1 Einträge" - use the
`_one`/`_other` forms), a decimal point beside a decimal comma, "gerade jetzt" where German says "gerade eben", "Maß"
(a litre of beer) where "Messwert" is meant.

## Spanish

Spanish is that of Spain (`es`, dates and figures as `es`), said with **tú**, never "usted" or "vosotros". The rules
above hold for it in the same spirit: written the way a grower in Spain would say it, from what the line has to say,
never calqued from the English or the German. Sentence case everywhere, page names included when they stand in a
sentence with a capital ("en Inicio", "Yo › Cuenta"); "¿…?" and "¡…!" with both marks; quotes are «…»; a dash is
avoided. A figure has a comma and a space before its unit ("25,5 °C", "60 %"). The reader's gender stays open
("¿Seguro que quieres …?", "te damos la bienvenida"). Verbs on buttons are infinitives ("Guardar", "Añadir
dispositivo"), instructions in a sentence are tú-imperatives ("Pulsa …"). `_you` keys hold the second person ("Has
regado"), the plain key the third behind a name ("{{name}} ha regado").

| English | Spanish |
| --- | --- |
| Home, Grow, Log, Timeline, Control, Alerts, Me (pages) | Inicio, Cultivo, Registrar, Historial, Control, Avisos, Yo |
| place; room; device; camera; Terp Cam | lugar; sala; dispositivo; cámara; Terp Cam |
| tent, fridge, balcony, drying box, greenhouse, other | armario, frigorífico, balcón, caja de secado, invernadero, otro |
| controller; fridge module; lamp module; fan; Plantalytix Socket | controlador; módulo de frigorífico; módulo de lámpara; ventilador; Plantalytix Socket (el) |
| smart socket (Tasmota) | enchufe inteligente, short enchufe |
| grow; plant; phase; strain | cultivo; planta; fase; variedad |
| germination, seedling, veg, flowering, drying, curing | germinación, plántula, crecimiento, floración, secado, curado |
| diary; entry; to log; note | diario; entrada; registrar; nota |
| water; feed; feeding scheme, scheme week | regar, riego; abonar, abonado; tabla de abonado, semana de la tabla |
| defoliate, top, tie down; training | defoliar, podar el ápice, atar; entrenamiento |
| alert (what came in); alarm (what is set up); rule | aviso; alarma; regla |
| target; on target; limit | objetivo, valor objetivo; en objetivo; límite |
| climate preset; template | preajuste de clima; plantilla |
| plan; step; paused | plan; paso; en pausa |
| control on / off (regulation) | control activado / control desactivado |
| light limit; sunrise, sunset; to dim | límite de luz; amanecer, atardecer; atenuar |
| maintenance | mantenimiento |
| heater, cooler, humidifier, dehumidifier, compressor | calefactor, refrigeración, humidificador, deshumidificador, compresor |
| exhaust; circulation; fan | extracción; circulación de aire; ventilador |
| clip fan, internal fan, back-wall fan | ventilador de pinza, ventilador interior, ventilador trasero |
| CO₂ valve; cylinder; ticks | válvula de CO₂; botella; pulsos |
| temperature, humidity, leaf temperature, VPD | temperatura, humedad, temperatura foliar, VPD |
| reading; measurement; curve | lectura; medición; curva |
| online; offline; Device offline | en línea; sin conexión; Dispositivo sin conexión |
| add; give up; delete; remove | añadir; ceder; eliminar; quitar |
| save; cancel; discard; edit; change; done; next | guardar; cancelar; descartar; editar; cambiar; listo; siguiente |
| Undo; "Undone · …" | Deshacer; «Deshecho · …» |
| account; username; e-mail; password; sign in / out | cuenta; nombre de usuario; correo electrónico; contraseña; iniciar / cerrar sesión |
| share link; revoke; public page | enlace para compartir; retirar; página pública |
| API token; webhook; push notification | token de API; webhook; notificación push |
| AI assistant; only read, read and change | asistente de IA; solo leer, leer y cambiar |
| settings; appearance; language; time zone | ajustes; apariencia; idioma; zona horaria |
| timelapse, film; still | timelapse, vídeo; foto |
| phone; wifi; browser | móvil; wifi (el); navegador |
| units: s, min, h, d; day 34; week 2 | s, min, h, d; día 34; semana 2 |

- An ellipsis stands tight to its word ("Guardando…"), unlike in German and English. Quotes around a label a help
  text names («…») hold the label's exact words, and a reworded label is reworded there too.
- "las {{time}}" only where the value is always a clock; where it can be a date (`sinceLabel`) it is "desde {{time}}".
- A name filled in has no known gender: "{{lamp}}: luz apagada", not "{{lamp}} apagada".
- An alarm at rest during germination is "en pausa", never "desactivada", which is what a person switches off.
