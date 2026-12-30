---
summary: Verlauf in the web app - the view in the address, ranges and zoom, the cursor and its card, points and means, output strips, Anpassen and the table, the window's diary, silences and empty windows, full screen, what a share link sees; read before changing screens/timeline or webapp/src/charts
updated: 2026-12-30
source: Chris (one page of curves, 2026-11-11, prototype accepted 2026-11-12; every capability of the old charts, 2026-10-02/04; dots from 40 points, 2026-12-22; two fingers move the window, #274, 2026-12-11; ranges, #262/#265/#268, 2026-12-09/10; dated days, #227; a stamp of the window, #264, 2026-12-10); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/timeline/**
  - webapp/src/screens/Timeline.tsx
  - webapp/src/charts/**
---
# Verlauf: the page of curves

Part of [app-ux.md](app-ux.md). How the server windows, bands and gaps the answer: [read-models.md](read-models.md); the
chart library: [ADR 0002](../adr/0002-app-rewrite-frontend-stack.md).

Verlauf is the one page of curves (Chris, 2026-11-11, and accepted as a prototype on 2026-11-12; the page "Graphen" and
its address went). His verdict on the two pages before it was that they were less precise and less intuitive than the
old app's charts; what follows answers that.

## The view and its address
- **One page, its whole view in the address** (`screens/timeline/view.ts`): which stretch of time, where the cursor
  stands, which curves are ticked, one picture or several, the step, what is laid over, one climate of several. A
  reload, a bookmark and a link open on the same picture, and the page changes its view only by rewriting its address,
  in place: Back leaves Verlauf rather than undoing a zoom - a history entry per zoom would be worse. A bare address
  that draws the ticks remembered in this browser writes them into itself, so a copied address draws the same curves
  anywhere.
- **What an address names in vain is said in a sentence and dropped**, told from what the account already holds, without
  asking the server a question it can only refuse. A grow that stands in no place is sent to its page Messwerte, where
  its hand-measured curves are, and its sentence stands alone, with "Verlauf von Zelt ›": drawn under it, that place's
  curves read as the grow's. `/timeline?device=<id>` is about that device: the page writes the place it stands in into
  the address, and a device that does not stand in the place shown is dropped - one that had left drew its old curve
  under the chosen place's name.
- **Every link into Verlauf names its moment or its day and lands on it, however old**: a diary line, an alert and a
  reading outside its targets open the day around their moment with the cursor on it; a day card's climate line and the
  camera page's "Kurven zu diesem Tag" open that day of the calendar, the camera's with the cursor on the day's picture.
- **CO₂ is among the first curves wherever the place measures it** (`FIRST_READ`, `screens/timeline/model.ts`; Chris
  reported a tent whose Verlauf opened without it, 2026-11-26; his word on the rule itself is still open): where nobody
  chose, Verlauf opens on temperature, humidity, VPD and CO₂, each only if the answer has a panel for it. Behind a tick
  it read as a tent whose CO₂ had gone - the old charts drew it. The leaf and the light stay behind their ticks. Ticks a
  browser remembered (`terp.curves`) and saved views keep what they say. The figure at the head of such a panel is that
  same device's (the server's `withPlaceWide`), with its own instant: a fan leading a tent whose CO₂ a socket measures
  said "CO₂ —" beside a curve that ran on.

## Ranges, arrows, zoom
- **Every stretch of time is three kinds of step away**: the chips; the arrows, back and on by the window's own width
  and never past now; and the zoom through one ladder of widths - 5 and 20 minutes, an hour, 6 hours, a day, 3, 7, 30
  and 90 days, one and three years - so four taps lead from a day to every single sample and four out to the old charts'
  three years. The window is named between the arrows ("Gestern 14:30 bis jetzt"), with the grow's days and how far
  apart its points are. A whole day of the calendar reads as that day, and today is shown from its midnight up to now
  and follows it.
- A window that reaches now follows it and says "jetzt"; one stepped back to stands still, and then - only then - a
  button "Jetzt" leads back to the same width ending now. No chip is hidden and no row scrolls: where the head does not
  fit one row it takes a second. An arrow is named as a person says it: "7 Tage früher", "3 Tage früher", and anything
  else "Zeitraum davor" and "Zeitraum danach", never "4321 Min früher".
- **An axis names a day one way on every line and both ends** (#224, 2026-12-01: an axis of clocks and a bare "Mo" left
  a look back guessing which day it was): by the clock up to a day and a half - its midnight line by its date, "30.
  Nov", its first end with its date -, by the date past that. The cursor's card dates an instant not of today for the
  same reason (`cursorStamp` handed `now`). A day of the month never stands without its month (Chris, on #227: "Mo 30."
  was inconsistent with every other date).
- **The last hour is one tap away, and any stretch two fields away** (#262, a user's report of 2026-12-09 that the day
  was too coarse; Chris asked for a range that is easy to choose rather than one more width): the head offers only "1
  Std", "24 Std" (the default) and "Grow" where a grow stands, "30 Tage" where none does, and after them "Zeitraum
  wählen" opens a sheet. (Chris on #265 had put "Phase" third; an admin's report of 2026-12-10, #268, asked for the grow
  there and for any phase, which a single chip cannot offer.)
  - *"Bis jetzt"* offers the zoom ladder's widths the head leaves out, never one the head already offers; a tap shows
    that stretch up to now and closes the sheet.
  - *"Phase"*, where a grow stands: one button per phase of the whole grow, oldest first, the grow's days added only
    where a stage comes twice, the running one marked "· läuft". The running phase is `range=phase` and follows now; one
    that is over is its two ends (`?from=…&to=…&grow=<id>`, `phaseChosen`), so the grow's days and diary stay beside it.
    A split's phases are not offered.
  - *A start and an end*, each a date and a clock in the account's zone, prefilled with the window on screen. The fields
    know no seconds, so an end in this minute or later shows the window up to now and follows it, and the sheet applied
    as it opened leaves the window as it was; a start after now, a start not before its end, less than 5 minutes or more
    than 3 years is refused under the fields.
  - A chip is lit wherever the window is as wide as it names. The widths that are no ranges of the server's contract
    (`timelineRange` stays 24h · 7d · 30d · Phase · Grow) are the address's `last` (`?last=3600`;
    `chipsFor`/`offeredFor`/`WIDTH_OF`/`chosen` in `view.ts`), which a saved view keeps as `{ kind: 'last' }` and the
    old charts' bookmarks already wrote for their hour, so neither the server nor a saved view had to change.
- *Gestures*: a drag with the mouse marks the stretch to zoom into, two fingers pinch to it, and Ctrl with the wheel
  zooms around the pointer; the wheel up and down is the page's. **Two fingers moved together and the wheel sideways
  move the window** (Chris on #274, 2026-12-11): as wide as it was, keeping under the fingers what lay under them, never
  past now (`onWheelPan`, `Panel.tsx`). Both apply when the fingers lift. The zoom's two buttons stand in the cursor's
  card, which stays in sight while the page scrolls. Arrow keys move the cursor a point, Home and End to the window's
  start and back to rest.
- **A thumb scrolls the page over a plot** (`charts/scrub.ts`): a touch moves the cursor only once it travelled sideways
  or was a tap. A second finger never sets the cursor: it gives back the one the first was moving, and the gesture is a
  pinch, a move of the window or nothing until both have lifted. A mouse reads on its way over a plot and sets the
  cursor down with a click; leaving gives back the one set down.
- **Vollbild gives the curves the whole screen** (#274; a phone held sideways kept header, chips and card and showed no
  plot at all): the button beside the window's label, on the own Verlauf, a link and the demo. It asks the browser for
  its full screen and, where the browser lets it (Chrome on Android), turns to landscape; where it does not (Safari on
  an iPhone) the view still covers the app. It keeps the panels as they were, sharing the height; a slim bar above says
  the window and the cursor's instant and holds the zoom's buttons and "Vollbild schließen". The same element turns
  fixed (`data-full`, `fullscreen.ts`), so nothing is drawn twice. The close button, Escape, Back and the browser
  leaving its full screen all close it; Back closes the view, not Verlauf, and keeps a window zoomed to inside it
  (`keepStanding`, `ui/sheet-back.ts`). Full screen is not in the address: a browser enters it only on a tap.

## The cursor and its card
- **A chart is not finished until it states a number**: each panel's head says the lowest and the highest of the window
  and the reading at the cursor; the scale's two ends stand in a gutter beside the plot, the same for every plot so they
  share one time axis, never on a curve. What is true at the cursor is read in a card that stays put - a tooltip under a
  thumb cannot be read: the camera's still of that moment, the instant, a figure per curve drawn and what each output
  did. On a phone the card stays under the header while the panels scroll; beside the rail it stands right of them. This
  card is the one place a moment's picture inside a day is seen, and it can play the window through its pictures. Once
  one figure of the card needs its name - two in one unit - every figure carries its name.
- **What a stamp names**: a single sample stands at its own time, to the second; a point of a wider step is a mean and
  says so, with its stretch ("Mittel 03:09–03:12"); a point that holds one sample - a device slower than the step - says
  the stretch alone, since the answer does not say when in it the sample was taken. No stretch runs past the window's
  end. **A point never stands inside a silence the card names**: it stands in the middle of the longest heard part of
  its window (`placedOf`, `heardParts`, `model.ts`), and the card names the stretch that was heard (`over`, `meanStamp`,
  `labels.ts`).
- **The cursor keeps its instant through a zoom**, and its place on the screen; resting at the end of a window that
  follows now, a zoom stays at now; in a window that stands still with no cursor set, it keeps the middle. **The cursor
  is what the address says and nothing else remembers it**: with no `at` the card rests, and an `at` in the future or
  outside the window drawn leaves the address. Rest is not a cursor: "Zeitraum abspielen" starts at the window's first
  picture unless the address carries `at`.
- **At rest the card says the last thing that was heard** (`restOf`, `model.ts`): the device's last reading where the
  window holds it - its values, its output levels, its time -, else the window's last drawn point; one function says
  where, for the card and for the head of every panel. The reading is "jetzt, 03:59" while the server calls it fresh and
  "letzter Wert · 03:59" from the moment it is stale (`valueAge`, two minutes), on every range, for the owner and
  through a link. **A window that reaches now rests on the reading at every zoom**: the reading's instant is up to a
  beat past such a window's end, and a cursor clamped to the end read a point's mean under "letzter Wert" in about half
  the loads; only a cursor somebody set is held inside the window. A value older than the reading says its own time
  ("CO₂ 801 ppm · 09:15").
- **A silence is said once, and the card keeps its height under a finger**: where the cursor reads no value and no
  output, the card says "keine Messung" and between which two readings, both the answer's `silences`. Inside a silence
  wider than two steps the cursor snaps to no neighbour's mean (`pointsOf`). A dash is for one value missing among
  present ones, and never stands without its name. Each row of the card, and each head's figure, keeps the room of what
  it says at rest (`data-rest`), so a value and a silence are one height: a wall of named dashes grew the card by a line
  on a phone and moved every plot.
- **One card is one point** (`readAt`): the nearest point on any line drawn, every curve's figure at that same instant -
  a curve that has none there is named with its "—" - and the outputs of that point's window.
- **There is one answer to "no curve"**: an address that names none the place has draws the ones a place starts with,
  and in "Anpassen" the last curve ticked cannot be unticked ("Eine Kurve bleibt immer gewählt.").

## Points and figures
- **A point is the mean of its window with the lowest and highest sample around it**, drawn as a pale area behind the
  line: a door open for forty seconds moves a three-minute mean by a fraction of what it moved the air. "Tief" and
  "Hoch" are those samples, not the means. **Zoomed to 40 points or fewer each point is a dot on its line**
  (`DOTS_UNTIL`, `charts/series.ts`; Chris, 2026-12-22, taking the look as built - it was 130, and a day at half-hour
  means read as a string of beads at a phone's width), and a reading with a silence on either side is a dot at any zoom.
  Every dot is a point of the answer, never drawing. A curve that has its plot to itself has a soft fall of its own
  colour under it, which breaks where the line breaks; two curves on one plot, a run laid over and a row of single
  readings have none. The small curves of the tiles and of Start's cards have the same fall (`DayCurve`).
- **A dot on the plot's edge is whole**: the canvas reaches 5 px past its plot at either side (`INSET`, `Panel.tsx`),
  and the cursor still stands on its time.
- **One figure for one thing.** A reading is written here as every screen writes it (`figure()`), with one exception:
  **a humidity is read to a tenth on Verlauf** ("Hoch 75" stood over a highest sample of 74,6), while Start rounds the
  same reading to whole per cent (the session's word, asked of Chris and unanswered). "Jetzt" is the device's last
  reading, which the answer carries for every reader alike (`reading`), drawn as the curve's last point on every range -
  not the mean of a month's last hour and a half - and only while the server calls it fresh: stale, the head and the
  card read "letzter Wert · 16:17", and the band and the night end there. The mean of the window that reading fell into
  gives way to it.
- **A figure of VPD is a VPD that occurred**, at every range ([data.md](data.md#influxdb)): its "Tief" and "Hoch" are of
  the deficit of single samples up to three days and of means over five minutes beyond, which the help says in one
  sentence and the head beside the figures ("aus 5-Min-Mitteln"). Beyond three days every step is a whole number of five
  minutes; temperature and humidity keep the samples' extremes on every range.
- **A reading taken plant by plant is read plant by plant**: the head, the cursor card and the dots at the cursor say
  each plant's own figure under its label ("pH B1: 6,1 · B2: 7,4"), and the table has a column for each, in the grow's
  order, a plant deleted since after them and a reading of the grow as a whole last as "Ganzer Grow" (`plantsOf`,
  `model.ts`) - as one list, two plants of one round were one figure. Of more than five plants (`PLANTS_NAMED`) the head
  and the card say what they lie between and how many were read, "5,5 bis 7 · 20 Pflanzen": twenty names were a thousand
  pixels of a phone. A plant not read near the cursor is left out, and a grow of one plant names none.
- **A place with several climates draws one**: its own, the device Steuerung leads with, and the head names it in a
  choice that leads to another; no curve is a mean of two devices. **Each lamp is a strip of its own**, named as
  Steuerung names it (`lampName`; one that has left the account by what the answer says it was called,
  `SpaceTimeline.devices`; a link's numbered "Licht 1", "Licht 2"), its words ending at its own last value
  (`TimelineOutputLane.reading`, `stripsOf`). A strip is keyed by its place among the lamps, never by a device a link is
  not told. A lamp that took over from another - a controller swapped - is one strip, since the two never lit the place
  together (`lampsApart`). While the drawn device is silent the card says the silence and beside it each other lamp
  heard meanwhile.

## Output strips
- **An output is a strip under the curve it acts on**, on that curve's own time axis: the heater under temperature, the
  dehumidifier (a fridge's compressor) under humidity, the CO₂ valve under CO₂; the lamp and what acts on no curve
  drawn - fans, a socket's relay - in a card of their own on a phone and under the last panel beside the rail. A strip's
  name stands over it: left of it, the strip no longer lines up with the curve above.
- **An output's figure is counted from its samples**: for every drawn point the answer says how many samples the window
  held, in how many the output ran, and its mean level over all of them, off counting as 0. Everything said about an
  output comes from these and nothing from a run rounded out to the step - a valve that opens five seconds every two
  minutes read "75 % der Zeit an" where its samples said 3 %. A point of the strip is tinted by the share of its samples
  the output ran in, which keeps what Chris asked of the lanes on 2026-10-12 - a compressor cycling all week reads as
  how often it ran, not as one solid bar -, and one driven at a level is filled to its mean level, so a sunrise is a
  ramp. "x % der Zeit an" is a share of the time the device was heard, each drawn stretch by its width (`overTime`):
  counted by samples, a day of live samples outweighed a week of history and a 12/12 lamp read 61 %.
- *The label* is facts in one order at every range (`Facts`): the output's name, its share, and for one driven at a
  level its mean over the time it was heard ("Heizung · 38 % der Zeit an · im Mittel 12 %"); the lamp's stretches by the
  clock, its share, how bright. At the cursor one form per output: a level in per cent, "aus" at none; a switch "an" or
  "aus", and over a point it ran in part of "33 % an". Where no sample was heard the strip is blank and the card says
  "—", never "aus".
- *The lamp's stretches* are its samples' within three days, the same on every zoom, and to five minutes beyond; one
  that ended because the device fell silent, or was moved away silent, is named by its last reading ("06:02 bis letzter
  Wert 09:59"); one cut by a silence that has ended says the gap instead, said once between two stretches ("Lücke bis
  17:00 · an bis 19:07"). "an seit 06:00" is said only of a lamp heard now whose switch lies in the window; lit through
  the whole of it the lamp is "durchgehend an". A lamp on in all that was heard drops "100 % der Zeit an" and names its
  level only below 100 %.
- *What a gap is follows the interval the device was keeping there*, and the server decides it once for curve, band,
  lanes, nights, the lamp's line and the table: a device that reports more slowly than it is drawn has a whole strip and
  an unbroken band. One heard less often than a quarter of an hour keeps no rhythm: dots and ticks with silence between.
  One sample is said as what it was ("Licht · 70 %"), never as a share of the time.
- **Dimming does not shorten the day**: light hours and Verlauf count a window as lit above `out_light` 0.5 %, so 12 h
  at 40 % is 12 light hours; the light panel says so where the level is set.
- **Not every mode has a day and a night** (Chris, 2026-10-03): drying, germination and 24 or 0 h of light are drawn as
  one band without night shading; a fridge gliding between halves says "Ziel gerade 23,3 °C · gleitet zur Nacht" on
  Start. Screens follow the server's held/settling answer instead of assuming day and night. What the band, the grey and
  the pale area mean is behind the (i) of the first panel.

## Anpassen, table and Messwerte
- **"Anpassen" holds what the page has no room for** - one sheet: a tick per curve the place has, the lamp, the outputs,
  the diary's lines and the devices' own; all curves in one picture, each against its own scale and named with its
  figure, in a plot that grows with its curves up to half the window (`.plot[data-many]`); another run laid over as a
  dashed line - an earlier grow of the place on the same grow days, or another place at the same hours; the views kept
  in the account, each with everything the sheet had set (a view kept before December 2026 does not say the ticks of the
  diary and the devices, what is laid over and the half of VPD, and opens without); a day of the calendar to jump to;
  the step; VPD of the day, the night or both; a link; the table. A tick is in the address at once, and the last choice
  is remembered in the browser for an address that names none. The reading a link was about is drawn whatever is ticked.
  A place that measures nothing is offered only what applies to it.
- **The page keeps every capability of the old charts**, better rather than a copy (Chris, 2026-10-02). Not carried over
  (Chris, 2026-10-04): curated and user chart presets (saved views stand in), the timelapse in place of the still, the
  navigator strip, ctrl-drag. Not carried over from the page "Graphen", waiting for Chris's word: renaming a saved view,
  and the four kinds a line could be filtered by (people's lines and the devices' are two ticks). A range typed as two
  dates came back with "Zeitraum wählen" (#262).
- **A grow's hand measurements have their curve on its page Messwerte**, with or without a place: one small curve per
  measurement switched on, over the grow, drawn by Verlauf's plot (`measurementCurve`, `plotOption`), and there as on
  Verlauf a line for each plant where it is read per plant - one line through all was a zig-zag nobody measured. Of more
  than five plants the lines are thin and without dots and only how many they are is said. A target from its higher end
  down and a name another measurement of the grow has are refused under their field and by the server, by one rule
  (`shared-types/src/v1/measurement-rules.ts`): only what a change brings, so a list stored before that holds back
  nothing else.
- **The page is met in the order it is seen**: the markup follows the layout (`useTwoColumns`, `Timeline.tsx`), no CSS
  `order`. A page read through a link stands in a narrower column and keeps the phone's rows at any width.
- **The table is one row per drawn point**: every curve with the lowest and highest of its window beside its mean, and
  every output as its mean level over that window's samples in per cent (one that only switches as the share of them it
  ran in) - a switching adds no row, and nothing is written where nothing was heard. Its last row is the device's last
  reading where the curves end on it, in place of the mean of the window it fell in. Copied out it has semicolons and
  decimal commas where the reader's figures have commas, a byte-order mark, one number of decimals to a column, and a
  deficit's column named as worked out.
- **A comparison the place does not offer says so without guessing why**: "Dieser Vergleich geht hier nicht." comes
  after a stale link and after a saved view opened at another place alike.

## The window's diary
- **The diary of the window is told as the diary tells it** (`DiaryLine`, `DiaryCard`;
  [app-ux-diary.md](app-ux-diary.md#the-lines)), oldest first, as the curves run. A run of the same device line stands
  folded at its first, "3× bis 01:03" (`dayLines` folds newest first whatever it is handed, `forwardsOf` turns the
  lines). An alarm still open has no end to say: it stands at its newest firing and says since when it fired; "bis" its
  newest read as over. A silence begun before the window and going on into it stands at its start (`raisedBefore`).
- *Stamps*: an instant outside the window is always said with its day (`cursorStamp`), and the next midnight a day's
  window ends with is the next day's. A maintenance or regulation off the window cuts is told whole, standing at its
  true start with its true length; its stamp is of the window, not of the span the list reaches back to (Chris,
  2026-12-10, #264: every line of a Thursday's 24 hours read "Do …" after a regulation off since the Thursday before)
  and sets the cursor where the window begins; only one not ended by now "läuft".
- A line's stamp sets the cursor on its moment; its words open its correction for whoever may correct it. Once the
  cursor was set down, "Notiz zu 03:10 schreiben" writes a note dated to it, offered only for a moment the place existed
  (`Space.createdAt`). Where the window's lines are of two grows each names its grow, on a place's share link too
  (`lineGrow`, `ui/entries.ts`).
- **A change of the measuring device is a line**: "Ab hier misst Controller B", marked "von allein", here and in the
  grow's diary on that day (`changesOf`, `server/src/modules/v1/timeline/place-history.ts`). It is not told to a reader
  from outside; a move taken back inside five minutes leaves none ([ADR 0001](../adr/0001-app-rewrite-data-model.md),
  "Places, rooms and where a device stood").

## Nothing to draw, and failed reads
- **Nothing to draw is said as what it is**: a device that has sent nothing "wartet auf erste Werte"; a window nothing
  was measured in - or one that keeps a lamp's strip or hand readings but lost its climate - is dated by the last
  reading, however many months ago, and leads to it: its age in a window that ends now, its time in one that is past; a
  past window wholly inside a silence says the silence, "In diesem Zeitraum kamen keine Klimawerte · Fr 18:35 bis So
  09:44" (`silenceAcross`, `silenceAt`); a place no device measures in says so and lists what was written.
- **A device's past is found where it is looked for**: "letzter Wert" is a reading taken in this place, and where the
  window reaches back before a device came a dashed note says so: "Controller kam am 15. Nov 10:20 hierher · frühere
  Werte unter Verlauf von Zelt ›", the link opening that place at the moment it left; a reader who may not read that
  place is told it without a name or a link (`SpaceTimeline.arrivals`, `arrivalOf` in
  `server/src/common/v1/device-placements.ts`). A device that has measured nothing here yet says "Seit dem Umzug kam
  hier noch kein Wert".
- An ended place whose window holds no curve says that it has ended and promises no curves; an address naming an ended
  grow alone opens the place it stood in last where that place has ended with it.
- **No target band and no night where nobody reported**: not in a silence, not before a device's first reading, not on
  to "jetzt" under a reading gone stale.
- While another window is on its way the one before it stays, dimmed.
- **A window whose read fails keeps the last picture**: the chips, the arrows and "Anpassen" stay, a notice says that
  this window could not be loaded and whether the server answered or there is no connection (`refusalText`), and its
  retry says that it is trying. While it stands the label names the window that is drawn. A first load that fails says
  one sentence and offers no zoom on a plot that is not there.

## Through a share link
- **A reader from outside is shown the tent and not the hardware**: through a place's link - and a grow's link for a
  stretch, over the grow's stay in each place - the curves, the band, the night and the strips; no alarm, no line of a
  device, no grow to choose, no camera page, no view, no link, no note - the server answers none of it and the page
  offers none. **A link whose window ends shows that window and nothing else**: it opens on the whole window, names it
  in dates (`windowLabel(…, dated)`), ends its axis there and never says "jetzt"; it has no range chips, no sheet, no
  arrows and no way back to now, and the zoom and a day of "Anpassen" stay, held inside the window (`bounds` of
  `SharedTimeline`, `linkBounds` in `screens/public/window.ts`, `inside` in `view.ts`). A window with nothing ever
  measured offers no zoom and no "Anpassen".
