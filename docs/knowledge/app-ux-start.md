---
summary: Start in the web app - a place's page as tiles, picture and cards, what its status sentence says and in which order, which device a place is judged by, the cards of several places, Heute; read before changing screens/start
updated: 2026-12-30
source: Chris (a place's Start as master's cockpit, 2026-11-26; the newest picture and the picture on a card, 2026-11-30; each lamp's level on the card, 2026-12-01; the look's second pass, 2026-12-22; one climate a place, 2026-11-14); the designer's and the critic's walks of November 2026; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/start/**
---
# Start: a place's page and the cards of several

Part of [app-ux.md](app-ux.md). What "Zuletzt" lists and how a line reads is in
[app-ux-diary.md](app-ux-diary.md#the-lines). **Start changes no setting**: the targets and the alarms are summaries
that lead to Steuerung.

## The page of a place
- **A place's Start is master's cockpit on the new structure** (`screens/start/PlaceStart.tsx`; Chris, 2026-11-26: a
  colleague found the redesign's onboarding and places better, but its page of one place not as powerful as master's
  cockpit in how it shows the values). From the designer's drawings he chose master's tiles with VPD inside the
  humidity's, the big camera picture with the grow under it, two tile columns on a phone. In this order:
  - *The head*: the place's name with its menu, the one sentence that says how the place is, the pill "online · vor 20
    s". On a phone a sentence that does not fit beside the pill takes the row and the pill goes under it. Then the
    offline box, the work mode's line, a lamp held by hand.
  - *The tiles* (`Tiles.tsx`), one per thing the place measures, always in the order Temperatur, Luftfeuchte, CO₂, each
    lamp, Blatt & Licht. A tile is its name with an icon and a chevron, the figure, "Ø 1 Std 25,5 °C" (`useHourMeans`,
    `api/devices.ts`), the target of the half the device holds with the verdict ("Tagesziel 25 °C · im Ziel", broken
    between target and verdict rather than cut, since an ellipsis cut "6,5 °C zu ho…"), the last day as a curve with the
    night, the band and the newest value as a dot (`DayCurve`, `useLastDay`), and under a hairline what the hardware
    does about it ("Kompressor läuft seit 12 Min · Heizung aus", `outputs.ts`; a fridge's dehumidifier is its compressor
    under both readings it moves).
  - *VPD stands in the humidity's tile* as a dotted term with its value, and has no tile or curve of its own here
    (Verlauf has it); a VPD that is not live is not there.
  - *Each lamp is a tile*: "An 100 %" or "Aus", its window "07:00–19:00 · 12 Std" and the day as a bar with now on it,
    "aus um 19:00" - or why it keeps to no window: held by hand, burning despite germination, dark for the work mode.
    The leaf's tile (rare) is the leaf against the air, "2,0 °C kühler als die Luft", and the light that reaches it,
    left out while the lamp is dark. The first curve says "24 Std" at its foot ("seit 09:12" for a record younger than a
    day) as the dotted term that explains the curve.
  - *The picture card* (`Picture.tsx`) where a camera watches the place: the newest still, lamp on or off, at 16:9 (a
    portrait picture whole between bands), its time stamped in the corner - "letztes Bild von …" and stepped back while
    nothing is heard -, leading to the camera; under it the grow: name, strains, what was last done ("Gedüngt vor 3
    Tagen") and what is left where a scheme says, and day, phase and week as the stage's green pill. Without a camera
    the grow is its row (`Rows.tsx`), a second grow a row under either; where nothing grows, the card that offers a grow
    stands there.
  - *The right column*, on a phone the rest of the page: "Zielwerte", "Alarme", the notice that alarms reach nobody,
    "Heute", "Zuletzt" (not while nothing has happened), "Wartung · 15 Min", the offer of a device, "+ Ort hinzufügen".
  - *Left out against master*: the day chip on the picture, "Meine Grows" and "Alle Aufgaben" under the grow, switching
    control off and "Erweitert" (Steuerung has them), banners over the tiles - a state is said once.
  - Without a grow there are the tiles alone and the card that offers the diary; a diary kept without hardware is the
    grow's row with its newest photo, and a card that offers a device.
- **The page is drawn whole**: it waits in its shape until the place, its devices, each lamp's own report, the day, the
  hour's means and the alarm rules are in, all asked for at once by the page rather than by the parts that show them -
  drawn part by part, the tiles re-formed as the reads landed. A read that fails lets it draw with that part's room
  kept, and so does a page that cannot reach the server, which shows what it last knew. Once drawn it does not go back
  to waiting.
- **The grid is a rule from the tiles present, never fixed positions** (Chris, 2026-11-26: leaf temperature is rarely
  measured, so the page is designed for the usual place without a leaf sensor - four tiles, or three without CO₂ - and
  five is the exception). How many stand in a row goes by the width of their column, a container query and not the
  window: three from 630 px, two from 330 px, one below. Rows are filled evenly, the fuller row first, and a row always
  fills the width: four are two and two, never three and one; five are three and two; a lone tile spans its row
  (`Tiles.module.css`). A tile lays itself out by its own width: under 300 px the curve stands under the text, from
  there beside it. An empty foot keeps its height in the narrow layout, so the curves of a row stand on one line.
- **A curve keeps air round its line**: 4 px above and below, and its range is the band's and the day's together with at
  least a quarter of a band's height above and below, so a reading held outside its band all day is a line above or
  below the band and a young record held inside it is no edge-to-edge green block (`DayCurve`). A screen reader hears
  the lowest and highest sample it ran between. A figure off its target takes the warning's ink, and its line says how
  far off in words.
- **One name per place**: the head is the place's name, also where it holds nothing but a grow. A grow that stands in no
  place is titled by itself (`GrowStart.tsx`).
- **Every reading leads to its curve**: a tile is one link named after its reading, stretched over the whole tile, and
  opens that reading's panel of Verlauf, marked and scrolled to - the leaf's on the leaf, or on lux where nothing
  measures the leaf (`curvePath`, `screens/start/readings.ts`); the dotted words in it keep their own press. The picture
  opens the camera, the grow under it Grow.
- **Two columns from 1100 px**; between the rail's 900 px and that the page stays one column, because the left one
  collapsed until its readings ran into each other. The head wraps before anything in it overlaps.
- **"Heute" is what is due today or overdue, each with the one tap that settles it** (`screens/start/Today.tsx`): a
  watering or a feeding opens the entry sheet on that kind ("Eintragen") and the line written there closes the task; a
  chore is ticked ("Erledigt"), and the toast names what was ticked (`tickedLabel`). A step of the grow plan waiting for
  its word is a row titled with the step's name, with "Bestätigen" beside it for whoever may steer the place, after
  being asked; the plan and the devices are read again once it has landed. What was ticked off today stays under
  "Erledigt" when its grow ends. A session that may write nothing is not shown the card.

## What the status says
- **A state is said over the figures**: a place gone quiet says since when in a box over them, keeps the last readings
  and the camera's last picture, dimmed, and offers what to try behind "Was du tun kannst"; its targets card says that
  changing them works all the same - or what is stored and not at the device yet - and which half the schedule puts the
  device in. From stale on a tile's figure steps back, and once the place is silent its line says as of when its value
  is ("letzter Wert 13:49"), with no outputs nobody reports and no hour's mean.
- **A device that has sent no value yet is not offline**: the pill says "wartet auf erste Werte", no box calls it silent
  and no maintenance is offered that it could not hear; only a device heard long ago is offline since it was last heard
  (`silenceOf`, `screens/start/attention.ts`).
- **Start that cannot be read tells its two causes apart** - "Keine Verbindung zum Server" or "Der Server meldet einen
  Fehler", which is not the reader's connection - and says when this browser last had an answer (`terp.loaded.<user>`).
- An account with nothing is asked "Womit fängst du an?" - a device, a grow without one, the demo where the install has
  one, an invitation. A member let into somebody's place is told whose it is and what they may do ("von @… · du darfst
  eintragen").
- **A place is one climate on Start** (Chris, 2026-11-11): its readings, its sentence and its targets are those of the
  device the server names first as the place's climate; whatever else stands there is listed under Steuerung. **A place
  takes one controller or fridge module** (Chris, 2026-11-14: "Zweiten nicht anbieten" - a second was written to by
  nothing, paused by no maintenance and raised its own alarms under the first one's figures): the claim offers such a
  device no place that holds one, "Gerät hierher holen" lists it unopenable, and "umziehen" refuses the place under its
  chips (`climateHeldBy`, `screens/control/lead.ts`; the server's `place_holds_a_climate`). Fans, sockets and lamps
  still join. A place that held two climates from before was split (Chris, 2026-11-14) by migration step
  `033-one-climate-a-place-with-its-past` ([data-operations.md](data-operations.md#migrations-in-operation)); the new
  place holds the device's whole stay, readings, alarms and lines before the split included.
- **Start says of a place what Meldungen leads with**: the status sentence of a place's Start and of its card names the
  place's first open alert in Meldungen's order and how many more there are ("Lüfter offline · seit 13:04 · +2", leading
  to Meldungen). The order exists once (`worstFirst`, `screens/alerts/inbox.ts`), read by Meldungen, Start's sentence
  (`statusOf` over `placeAlerts`, `screens/start/place.ts`), the cards' rank (`attentionOf`) and the bell. The alerts
  are joined with the device each is about (`usePlaceAlerts`, `screens/start/reads.ts`), so a second device gone silent
  is named; where a place holds a second device measuring what an alarm watched, the sentence names the device the
  reading is of.
- **A status that outranks the alert sentence** - offline, waiting for first values, regulation off, maintenance and its
  settling, a work mode the grow's phase contradicts - says the open alerts in words, "· 3 Meldungen offen", counted as
  Meldungen, the bell and the rail count them, in the alarm's colour and saying so when one is critical ("3 Meldungen
  offen, 1 kritisch"), and leads to Meldungen; "+2" is only for the rest behind an alert's own sentence (`openWords`).
  The demo is answered no alerts and is told of no device.
- **Start never contradicts what the device runs** (a tent left drying read "Blüte · Alles im Ziel"):
  - Regulation off is said before maintenance and before the minutes the alarms rest after it. An offline box over a
    device that reported regulation off before it went silent says "Die Regelung war aus". A switch-off or switch-on
    stored after it went silent is said as stored and not at the device yet (`offNotTaken`, `onNotTaken`), and the
    targets that hold till then stay.
  - A device that dries or germinates under a grow whose phase is another says so in amber, leading to Steuerung ("Das
    Gerät trocknet, der Grow ist in der Phase Blüte", `contradictedModeOf`).
  - One state is said once: during maintenance its amber control alone says it, and the notice that alarms reach nobody
    waits until they can fire again. A late device is said by the pill's "veraltet · vor 2 Min" alone.
  - Every reading on target but one between day and night is "Temperatur im Übergang bis 18:16", never "Alles im Ziel".
- **A place lives and falls silent with its lead device**, whatever else of it still reports (`judgedBy`,
  `screens/start/attention.ts`, for Start, its card and the header's choice): a socket still reporting kept "online"
  over a silent controller. **The lead is the controller or the fridge module, whether or not it has been heard**
  (`leadOf`, `screens/control/lead.ts`; Chris's answer): a lead never heard leaves its place waiting, "wartet auf erste
  Werte · Controller", and the place's figures are the lead's alone (`leadValuesOf`) - under a waiting lead no socket's
  figure is drawn as the place's. The box names the silent device where the place holds several. A lead heard whose
  first values have yet to reach the read is "online · vor 13 s · erste Werte kommen" (`comingOf`).
- **Settings a device has not sent yet** are waited for in one sentence on Steuerung and in Start's Zielwerte
  (`unsentSettings`, `screens/control/unsent-settings.ts`), with the climate chosen for the place before then ("Veg wird
  gesetzt, sobald sie da sind"; `DeviceState.awaitedClimate`,
  [server-engines.md](server-engines.md#device-settings-and-plans)); neither page offers a change until they arrive, and
  neither sends anybody to the device, since a current one sends them on connect.
- **A lamp module whose sensor delivers nothing waits for none**: its firmware keeps the lamp dark, since without a
  reading it cannot protect the plants from the lamp's heat. The place, its card and the light's tile say "Sensor
  ausgefallen · Licht bleibt aus" and lead to the device; its light card says why and what to check (`sensorFailed`,
  `ui/climate-hardware.ts`: a light output at 0 that goes on being reported while the temperature has aged past it). It
  stands after "Regelung aus", maintenance and the alerts, and not at all while the place is dark for germination or
  drying. It is no alert: nothing is sent for it.
- **A Plantalytix Socket that measures nothing** is told apart by what it is set to (`airlessPlugOf`): on its timer, or
  switched off, it needs no sensor, so the place is online and says "Plantalytix Socket: Zeitschaltung"; in a mode that
  switches by a reading the place says "Kein Sensorwert · Plantalytix Socket bleibt aus", or "läuft trotzdem" where its
  relay is on, as older firmware leaves it. A place that has never measured anything is not sorted up as one gone
  silent.
- **A grow's stage on Start** is that of its plants still standing (`summary.stage`). One split into stages is said by
  the stage at its head with how many plants stand in it, "Blüte · 1 von 2 Pflanzen" (`splitWords`, `insteadOfPhase`,
  `screens/grow/progress.ts`) - on its head, Start, a card, Alle Grows and, where the owner shows the counts, the shared
  pages. A running grow whose plants are all harvested says "Alle Pflanzen geerntet". A place kept by hand whose grow
  ended offers "Was wächst hier?" again.
- The sentence says a deviation younger than 10 min as "gerade … zu hoch" (a door opened for a look), an older one with
  "seit 14:20".
- **Alarms must reach the grower**: while no channel delivers critical alarms, Start shows "Alarme erreichen dich nicht"
  with one tap "Per E-Mail benachrichtigen" (to the login address), "Andere Kanäle" and "Später" (a week, on every
  browser of the account); device setup offers the same tap (`screens/notifications/NotifyNotice.tsx`).

## The cards of several places
- **A place's card says what its Start says, shorter - master's Home card** (`screens/start/Places.tsx`; Chris,
  2026-11-26): the name; a pill (`pillOf`): "im Ziel", "nicht im Ziel", "Alarm", "offline", "veraltet", "Wartung",
  "Regelung aus" or the work mode the grow's phase contradicts, none for a place that waits or has nothing to judge; the
  status sentence where the place asks for somebody; the readings as big figures with their names - temperature,
  humidity, and VPD and CO₂ where the climate device measures them, then each lamp's level; under each climate figure
  the last hour's mean ("Ø 1 Std 25,5"); in one line what goes with the lamps and what the hardware does ("Licht an bis
  19:00 · Heizung aus"), the hardware's part not for a silent or waiting place; and under a hairline what grows there.
  No share of the day in band: no read model gives a card one.
- **From 1100 px a card carries its place's last day** (`CARD_DAY_FROM`, `CardDay`; Chris, 2026-12-22): temperature and
  humidity as two small curves. That is one more read per place on a desktop Start - the 24-hour timeline the place's
  own Start and Verlauf open on, shared through the cache - and none below that width. A silent place, one without a
  device and a day too young to draw have no curve.
- **Each figure steps back by its own age**: the climate device's last values stay on the card of a silent place,
  dimmed, while a lamp still reporting keeps its level bright. Figures that do not fit one row share the rows evenly:
  four two by two below 360 px, five three and two below 430 px, six three by three on a phone.
- **A card that asks for somebody has an edge inside its left side**, amber or the alarm's red by the tone of its
  status, and its sentence in that colour. A silent place is as loud as the worst alert open there, since offline alone
  is no alarm; the pill "offline" itself is the quiet grey it has on the place's own page.
- **A card shows the camera's newest picture small at its foot** (Chris, 2026-11-30; `latestStill`, lamp on or off), 96
  px wide at 16:9 (80 px below 360), dimmed while the place is silent. Never in the head: there the thumbnail pushed one
  card's name out of line with the others' and wrapped it at 320 px. The picture has no text of its own; the words
  beside it say it.
- **Each lamp is a big figure of its own after the climate's**, named where there are several ("Licht · Controller 100
  %"; `useLamp`, `lampName`), and the line under them says only what goes with it - when it switches, a hold by hand,
  why it burns in the dark -, not its level a second time (Chris, 2026-12-01). The lamp is the climate device's own
  light output and every lamp module in the same place that reports a level (Chris, 2026-10-13).
- Each room's cards pair up in one grid (`minmax(420px, 1fr)`; a room's lone card keeps its half); a place in no room
  that follows a room's cards stands under "Ohne Raum". Under the cards stand "Heute" across the places, each row saying
  where and since when it is due, and "+ Ort hinzufügen" (in the title's row on a desktop). **What is due is seen
  without scrolling**: a card says itself that something is due there ("1 Aufgabe fällig"), because on a phone "Heute"
  stands under the cards.
