---
summary: The answers screens judge by - Start, place, timeline, diary, chapters, report, live values and their age, curves and their windows, silences, nights and light lanes - and the rules every such read keeps
updated: 2026-12-30
source: split out of server-engines.md on 2026-12-30, its sources with it: a silence is no part of an alarm's duration (Chris, 2026-12-24); the later of two settings copies wins after an offline change (Chris, 2026-12-17); the focused critic's list after the eleventh walk's fix round built - a plan step ending a germination as its button does, a nudged spell ending on its climate, a plan started for the place's lead grow, a preset that only named the figures taken back (the redesign session's fix round of 2026-11-16, questions 86 to 88 settled by the session); the eleventh whole-app walk's lists built - a plan step without figures moves no band, an undo puts the bands back, a germination from no name ends on Sämling, a plan's own grow, a line for a climate over the standing phase (the redesign session's fix round of 2026-11-16; Sämling: Chris, 2026-11-16); the tenth whole-app walk's lists built - every climate written moves the place's bands by one way, a spell ended on the climate it came from, a device in a place where no climate was written without bands, a silence across a whole window (the redesign session's fix round of 2026-11-15); the ninth whole-app walk's lists built - a place's bands follow the climate written, an alarm line every grow's there, a silence stamped at the pass, one silence of split alerts, a device moved away silent (the redesign session's fix round of 2026-11-15); the eighth whole-app walk's lists built - germination judged by the place, a silence from its last sample, "back after" from the silence (the redesign session's fix round of 2026-11-15); the seventh whole-app walk's lists built - stage rules by what a device measures (the redesign session's fix round of 2026-11-15); the sixth whole-app walk's lists built - excursions after a silence, a climate only into the sections a document carries (the redesign session's fix round of 2026-11-15); the fifth whole-app walk's lists built - an alarm ending during maintenance, a silence's seconds, an awaited climate from a grow's phase, excursions from the samples, Verlauf's stretches across its edges, today's done tasks (the redesign session's fix round of 2026-11-14); a climate that waits for a device's first settings, an alarm's firings beside the tail (the redesign session's fix round after the fourth whole-app walk, 2026-11-14); a plan step without a preset clears the preset's name, built as Chris answered (the third whole-app walk's fix round, 2026-11-14); a target changed by hand clears the preset's name (Chris, 2026-11-14); the climate preset a device was put on, kept (the redesign session's fix round of 2026-11-14); no night shorter than a minute, alarm limits that contradict each other refused (the redesign session's final fix round, second part, 2026-11-13); regulation off as a stretch of the day, a device's rules counted on their page (the redesign session's final fix round, 2026-11-13); Verlauf's eighth list - the interval pooled and bounded, four and a half of them, one verdict carried by the answer (the redesign session of 2026-11-13, not Chris); Verlauf's seventh list - a silence by the interval the device was keeping (the redesign session of 2026-11-13, not Chris); a device heard by any of its fields (the redesign session of 2026-11-13, after Verlauf's sixth walk); Chris (fridge tuning and germination, 2026-10-01..04); app-rewrite sessions and their critics 2026-09..10; commit history up to #141 (2026-10-07); codebase cleanup (2026-10-08); checked against the code on 2026-10-08; the diary read of the navigation redesign (2026-11-12); the redesign session of 2026-11-12, a pending switch read as the firmware reads it included; the Timeline's step, extremes and named window (the redesign session of 2026-11-12, measured on a session stack); Verlauf's walk and its fixes (the redesign session of 2026-11-12); alerts listed by when they ended: the redesign session's clearing-up round of 2026-11-13; the report's count of entries (the redesign session after its critic's walk of the clearing-up round, 2026-11-13)
paths:
  - server/src/modules/v1/device/**
  - server/src/modules/v1/space/**
  - server/src/modules/v1/timeline/**
  - server/src/modules/v1/diary/**
  - server/src/modules/v1/overview/**
  - server/src/modules/v1/home/**
  - server/src/modules/v1/grow/**
  - server/src/modules/data/**
---
# Read models

What the server works out so that no screen has to. The engines behind it: [alarms and
notifications](alarms-and-notifications.md), [device settings and plans](server-engines.md#device-settings-and-plans).

- The server computes what screens judge by - bands (served with the targets), verdicts, value ages on its own clock,
  grow days (`growOriginOf`/`growDayAt` in `feeding.ts`, the stage spans in `grow-days.ts`, both in shared-types) -
  and clients do not re-derive them. Comparing two grows by day of grow is client arithmetic on the `originAt` a grow
  series answers.
- **The Timeline is read at the five seconds a device reports in, as far as that fits** (the redesign session of
  2026-11-12, after Chris's verdict that the curves had lost precision): at most 480 windows per range, so forty
  minutes and less are every sample, an hour every second one, a day three minutes; under a minute the step is a
  whole number of five seconds, so no window holds one sample and the next two. An asked `stepSeconds` is
  honoured down to 5 s until a read would pass 5000 windows (`stepFor`, `timeline-window.ts`, which leaves an
  asked step to the store's `stepFor` in `modules/data/flux.ts`). `GET /v1/spaces/{id}/timeline` takes a window
  named outright (`from` + `to`; `range` then only says which grow its bands and days are of), that step, and the
  panels to answer (`metrics`; VPD and PPFD only where asked, since VPD costs the lamp's switchings).
- **Every point of the Timeline carries the lowest and the highest sample of its window** (`min`, `max` on
  `SeriesPoint`; [data.md](data.md#influxdb) for the read): a mean flattens what was short. They are left out where
  a window held one sample or both are the same figure as the mean. Of VPD they are the lowest and highest deficit of the window's samples, for a window of three
  days at the most and left out beyond ([data.md](data.md#influxdb)); they are never bent towards the mean, so a
  panel's low and high are figures that occurred.
- **A panel is one device's readings, never a mean of two** (the redesign session of 2026-11-12, after its
  critic's walk): the place's own climate - `steeringOf`, the device Start's readings and Steuerung's top are of
  - or the one a reader asked for with `deviceId`; where nothing in the place holds targets, the first device
  that measured in the window (`ownOf`, `timeline-window.ts`). A tent's controller and a fridge module in one
  place are two climates, and their mean is a figure neither read. The answer names the device (`deviceId`,
  null to a reader from outside). The lanes are that device's and those of whatever else in the place is no
  climate of its own - a socket, a lamp, a fan (`actingOn`): another climate's compressor does not act on this
  one's air. A window without curves is dated by the last reading of the device its curves are of
  (`lastReadingAt`), not of whichever device of the place spoke last. The answer carries that device's last
  reading whole (`reading`: its values, their instant, each output on or off with its level in per cent) while
  it stands in the place, so "now" is the same figures for the owner, a member and a link's reader and no
  screen asks `/live` beside it. The lamp's nights are read from each device over its own stay
  (`lampNightsOf`), as the curves are. Every panel carries a line and its lowest
  and highest at every range; of VPD beyond three
  days they are those of means over five minutes ([data.md](data.md#influxdb)), which the help says once.
- **An output's figure is counted from its samples** (rule B of the
  redesign session after the fourth walk of Verlauf, 2026-11-13). A lane answers `points`: for every drawn
  window its device wrote a sample of the output in, how many samples the window held (`heard`), in how many
  the output ran (`on`), and for one driven at a level the mean level over all of them in per cent of full
  output, a sample in which it was off counting as 0 (`level`, to a tenth; null for a switch and for the CO₂
  valve). A window without samples has no point, which is "nothing was heard" and never "off". What a card
  says at a point, the share of the time an output ran, a table's column and how a strip is filled are
  counted from these. A lane's `spans` say only when - the lamp's stretches by the clock, the nights - and no
  figure is taken from one: a span is rounded out to the grain it was found at, so a valve that opens for
  five seconds every two minutes was one run all day and read as open 75 % of it, a heater 19 % for 13.5 %.
  The lane's `level` (the level while running, the valve's dose) and `heardSeconds` are gone from the
  contract; nothing reads them. The read behind it: [data.md](data.md#influxdb).
- **Within three days a lamp's stretch is its samples'** (`history()`, the same session): its switchings, and
  an AIR's own day, are read at five seconds, so "07:02 bis 19:02" is the same on every zoom and the night
  begins where the stretch ends; beyond three days both are to five minutes. **No night shorter than a minute is
  answered** (`nightsOf`, `SHORTEST_NIGHT_MS`, `timeline/timeline-series.ts`; the redesign session of
  2026-11-13): where a backfill met live samples, a sliver of heard time between two silences had made a night of
  three seconds - on the schedule's path and the lamp's alike.
- **What was heard begins and ends with its samples** (`heardStretches`, `edgesQuery`; the redesign session of
  2026-11-13 after the fifth walk). A window says that something was heard in it, not when: a lamp lit
  across a silence ended "17:00" at an hour to the point for a last sample at 16:18, and a device's first
  reading began a step early. The timeline's read asks the windows either side of a silence for their first
  and last sample by their own instants ([data.md](data.md#influxdb)), and a stretch - a lane's span, a night -
  begins with the first of its first window and ends with the last of its last, the same at every step. **A
  device is heard when any of its fields reports** (after the sixth walk): the edges are the device's, of
  whichever field - asked of one field, a heater that began to report later than its controller moved the
  lamp's edges. A read without them keeps the window its first point stands for and its last stamp.
- **A reading is of one instant** (`readingOf`, the same session): the answer's `reading` carries an output
  only if it was heard within the two minutes a reading stays fresh before the reading's own instant - a
  valve that stopped being reported is not "aus" now - and a place of outputs alone has one too, of the one
  such device standing in it: no values, its outputs, their instant.
- **The state a window is found in holds from the window's start.** The switchings read stamps its opening
  state with the first grain a sample fell into, up to a grain after the window began; a night that began there
  left a sliver of day in a window of darkness (`stateStretches`). **A lane runs to the window's end only while
  its device reports by the offline rule** (`VALUE_AGE.staleSeconds` against the newest sample, `heardStretches`):
  measured against the rhythm of a month's windows, a lamp stayed "on" for six hours after its device went
  quiet. **A window named into the future ends now** (`windowOf`), so today's day is read at today's step.
- **A silence is measured by the interval the device was keeping there, and decided once** (`quietLimits`,
  `shared-types/src/v1/cadence.ts`; `breaksOf`, `timeline-series.ts`; the redesign session of 2026-11-13 after
  the seventh and the eighth walk - the fourth had made any empty window a silence, at every range): the
  curve, the lanes and the night break where a device said nothing for more than four and a half of its own
  intervals. **The interval** beside a gap is pooled - the time of the twelve gaps before it by the samples
  that closed them (`DeviceHistory.samples`: the most any output counted in a window, from the counts read the
  Timeline makes anyway), the same of the twelve after it, the slower side counting, a gap more than twice
  the usual one of its run left out as a pause of its own. Read off a single gap it was 12.5 minutes where the
  window held two samples and 25 where it held one, and a pause of an hour was a line at one range and a
  silence at the next; over twelve gaps a steady device is measured to a twelfth, which keeps the limit
  between four intervals and five - hence four and a half: three reports missed are slow, four are a silence,
  and neither verdict hangs on the measuring. A window's first and last gap, with no neighbours on one side,
  stand in for that side by the fewer samples of the two windows they lie between. **It has an upper bound**
  (`SLOWEST_INTERVAL_MS`): nothing reports more slowly than a backfilled history's quarter of an hour, so a
  device that gets three samples through every two hours is silent between them - "four of its own
  intervals" alone took any regular trickle for a rhythm and drew it as an unbroken day. **The gap itself is
  measured by its samples** where the read asked the store for them: every gap in which a window stands empty
  and which, a step to either side of what the stamps say, could be longer than its limit, is asked for the
  last sample before it and the first after it ([data.md](data.md#influxdb)), and judged by those - so one
  pause has one verdict at every step finer than it, and not a line where it fell into three windows and a
  silence where it fell into four. A device that fills every window with its samples is silent wherever one
  stands empty and its pause is longer than the step, as before. Never less than the step, nor than the two
  minutes after which a reading is stale (`VALUE_AGE.liveSeconds`); under a minute to the window never less
  than four windows or half a minute. A device that reports slowly is still reporting within its own limit at
  the window's end. A read that counted no samples takes a device that leaves few windows empty for a fast
  one, as every read did before. **One verdict, carried by the answer**: the panels are handed the device's
  whole read (`panelsOf` takes the history - handed the series alone for a pass, the route's curve broke at
  every empty window under lanes that ran whole, while the unit tests passed the counts by hand; the route's
  own tests are in `test/specs/spaces.spec.ts`), a lane's point says where the device had been silent before
  it (`resumed`), and the Timeline's answer lists the drawn device's silences to the second (`silences`). No
  screen works a silence out again. A device moved away from the place is "still reporting" at its move only by
  the offline rule, never by a slow rhythm of its own, and one that left silent is silent here to the window's end
  (`heardStretches`, `silencesOf`; the ninth walk found a backfilled controller moved away offline drawn on to its
  move). An alarm of a silence is answered with the silence's end (`silenceEnds`): an old restart of the server
  parted one silence into alerts dated from the same last sample, and the window holding the first said its end. A
  window the drawn device was heard nowhere in lies wholly inside one silence, from its last sample here before the
  window to its first after it, or on where it has said nothing since (`heardNothing`, `DataService.samplesAround`:
  two reads of that device, in that case only; the tenth whole-app walk found a Saturday of a weekend outage reading
  "keine Messung" with neither end); a device that never spoke here has none. The raise line of a silence begun
  before the window and going on into it stands in the window's diary, at its start (`raisedBefore`). No query more
  than before for a device without pauses. **A night is shaded only through hours somebody reported in** (`nightsOf`): the schedule's
  nights are cut to what was heard as the lamp's always were, mid-window and after the last word.
- The rail caps machine lines (system, plan) apart from people's lines, so they cannot push the diary out. A
  reader from outside - a share link, a public page - is answered no alarm, no device id, no grow of the place
  and only what people wrote, whichever window, step or panel the request names: the cut is a condition of the
  queries (`writtenFor`, `isOutsider`), not a filter over what a parameter selects.
- A VPD's leaf offset follows the half the device was in; a smart plug, having no lamp, takes its own schedule, else
  the colour of its space's camera stills, else the night ([data.md](data.md#influxdb), ADR 0006).
- The 24-hour climate verdict (`overview.service.ts`) reads 2-minute means (`VERDICT_STEP_SECONDS`): an excursion
  much shorter than that is averaged away. How a switch between day and night is judged: ADR 0006.
- **A morning CO2 surplus is the night's, not a fault** (#244): a closed fridge breathes its CO2 up overnight and
  nothing in a tent takes it out. From where the CO2 band begins until a window first comes down to its top
  (`fromTheNight` in `shared-types/src/v1/steering.ts`), CO2 above the band is not judged - `bandsOverWindows` gives
  those windows no band, so the verdict and the diary's day share skip them. Below the band, and above it once it
  was in, CO2 is judged as before. The live card only sees the newest reading, so where it would say "too high" by
  day `SpaceLiveService.judgedLive` reads the CO2 windows since the band began once and sets the setpoint's
  `fromTheNight`; the tile then says "still from the night" and the Start line passes over it.
- The hold on a controller's or fridge's own light output is what the device last reported (`light_hold`, read
  against `state.lightHoldReportedAt`, served on `GET /v1/devices/{id}/sockets` as `lightHold`), never what the cloud
  last sent: a command is not proof it was taken, and the hold dies with a reboot the cloud does not see (Chris,
  2026-11-13). A build that does not announce `light_hold` in `caps` gets `lightHold: null`, its stale stored value
  included - a device put back on an older build stops announcing it at the next boot.
- A week's light hours are lit time over heard time, refused below a day heard; a report judges each phase against
  the band snapshotted for it, never today's targets; photo totals count the pictures of matched entries, because
  migrated pictures hang on notes. **A report's `entryCount` is the grower's own entries** (`source: 'human'`,
  `totalsOf` in `report.service.ts`; the redesign session of 2026-11-13, after its critic's walk of the
  clearing-up round): an alarm's line is the diary's to tell and no entry, and the owner reads the figure a
  share link reads.
- **A grow's day is a date on its owner's calendar** (the redesign session of 2026-11-12, not yet confirmed by
  Chris; [app-wording.md](app-wording.md), Grow time): `growDayAt(origin, at, zone)` counts dates, day 1 the date
  the grow began on. Whoever counts reads the owner's zone first (`zoneOfOwner`, `zonesOfOwners` in
  `common/v1/owner-zone.ts`; `GrowsService.zoneOf`) and hands it down - the serialiser, the
  overview, the home, the report, Verlauf's day range, the exports, the scheme week a feed is dosed at. A stretch
  ends on the day of its last instant (`growDayUpTo`), so a window closing at midnight has not begun the next date.
- **A grow's diary** (`GET /v1/grows/{id}/diary`, `modules/v1/diary/grow-diary.service.ts`) is computed per read and
  stored nowhere, and is the one read every diary is drawn from - the grow page, the public page, a share link:
  a few weeks a page, each day a date of that calendar (`grow-calendar.ts`). Per day: the lit still nearest midday
  (`diary-pictures.ts`; the day still running takes the newest lit one and no dark one), the means of temperature
  and humidity, the share inside the targets, and what happened that is nobody's line: the lamp, the stretches
  outside the band - each from the first sample outside, after one inside or the first heard after a silence, to
  the first back inside, read from the raw samples around the run's first and last 5-minute window and over the
  whole of a run up to two hours (`edgesOf`, `piecesOfRun` in `day-climate.ts`, `DataService.rawSamples`; one read
  for a week whose readings left their band, at most `MAX_EDGES` stretches, the windows' edges where no sample
  says; the fifth whole-app walk found a rise at 17:08 dated 17:05, the sixth a run begun after a silence dated
  at its window's edge) and parted where the samples stand back inside for three minutes or more (`PARTED_MS`;
  the sixth walk found runs of 2, 3½ and 3½ minutes with six in band between them told as one of 22), each part
  with its own extreme -, and maintenance somebody switched - the lines a device writes when it goes on and off, of
  every device of the place, told as one stretch (`maintenanceRuns`), and regulation switched off and on again -
  the settings line whose work mode goes to `off` and back, a `controlOff` stretch per device, overlapping runs
  merged and one still running left open (the redesign session of 2026-11-13, after the whole-app walk: switching
  it off left no line while maintenance did). A switch-off with no switch-on after it - regulation came back at the
  device's menu, by a phase or by a plan before those wrote a line - ends where the target record first says a mode
  that regulates (`switchedOnAgain`; a socket's record knows none). The lines are read from before the page as well,
  each stretch is kept to the grow's stay, and only the day still running can say it is on. Then the lines: the grow's own - what people
  wrote, and the alarms raised where it stood while it stood there (`linesOfGrow`) - and for the people who
  keep the place the plan's steps there (found by place and kept by placement). **What else a device logs about itself is not
  diary**: restarts, a sensor deviating, a changed setting stay in the device's record and in Verlauf. The last
  page carries what was written to the grow for a moment before the date it began on (`earlier`), which has no
  day. A week's film is the one whose middle falls into the week, named by its days there, and none shorter than
  two seconds.
- **The pictures of a diary** (`GET /v1/grows/{id}/pictures`, `GrowDiaryService.pictures`; issue #208) are the same
  weeks for the same reader - the same calendar, cursor, limit, share-link window and cameras - with only the
  stills, the films and the lines that carry a picture: no read of the measurement store at all. The diary's cost is
  its climate - per week and controller a history read at 5-minute grain with the lamp's switchings at the device's
  rhythm, plus raw samples around up to `MAX_EDGES` runs outside the band, the weeks of a page in parallel - and
  eight weeks of that at once held the server at full load for a long while when Bilder asked for earlier weeks it
  draws none of the climate of. A screen that draws no climate reads the pictures, not the diary.
- **A reader from outside is read the means of a day and nothing else** (`recorded(…, meansOnly)`; 2026-12-24): a
  public grow and a share link show neither events nor the share inside the targets, so their page asks for no lamp,
  no target record and no raw samples. Something new told to them has to be read for them first.
- **A slow diary week is one whose readings cross the band's edge all the time**, and the time goes into the server's
  one thread, not into the store: a public grow took 8 to 20 s where a quiet week took 0.35 s, because each of some
  580 runs of a week walked all of its 94,000 samples (`piecesOfRun`). A run now looks up its own samples; whatever is
  done per run must not walk the week. Profile a slow page before suspecting InfluxDB: its reads were 0.8 s of the 10.
- **Which entries are diary is said once** (`modules/v1/diary/diary-entries.ts`; the redesign session of
  2026-11-12): the diary kinds, the plan's steps, a device's finished firmware update, and maintenance going on
  and off and regulation switched off, parted into lines and stretches by `toldOf`. A day of the grow's diary reads through it, and so does **the diary's tail**
  (`diaryTail`): the newest lines of a place and of the grows standing in it, which the place's overview and the
  home card answer as `entries` with the maintenance stretches among them as `events` - Start's "Zuletzt". One
  query, three entries read for each line answered, because a maintenance is two lines of every device there -
  and a second for each alarm among the newest lines: its other firings of the last day and a half, of that rule
  on that device or camera (`firingsOf`), so Start counts its repeats as the day's card does (the fourth whole-app
  walk). Verlauf's diary lines are parted the same way (`toldOfRecord`), and its answer carries the stretches -
  read across the window's edges (the 50 newest such lines before it, up to 500 from its start on), so a stretch the
  window cuts is told with its true start and end and only one not ended by now runs on (the fifth whole-app walk).
  Lamp and stretches outside the band are a day's and cost a read of the store, so the tail has none.
- **Nothing of a device reaches a reader from outside** (`writtenFor` in `diary-entries.ts`): on a public page and
  through a link onto a grow or a place every read of entries - the diary, its lines from before the start, the
  report's lines and totals, the list of entries and an entry by its id, a shared place's newest lines, the
  diary lines of Verlauf - is answered what people wrote and nothing an alarm, a device or the plan did, as a condition of the
  query so that pages and totals count what is served. Such a reader is answered no events of a day, no alarms on
  Verlauf and no share either. An alarm line carried its alert's and its rule's id, and says when a tent stood
  outside its limits: until 2026-11-12 the diary handed those to anybody with the address.
- **The lamp of a day says only what happened** (`lightOf` in `day-climate.ts`; the redesign session of
  2026-11-12): when it came on and when it last went off - a lamp switched five times while somebody worked in
  the tent is one stretch - and, where it came on again after that, that switching too. A stretch that has not
  ended has no end. `still` is true only of the day still running whose device has reported within the ten
  minutes that call a device online (`isOffline`): after a device fell silent nobody knows whether the lamp burns.
- **An instant from a client's clock is recorded no later than the server's now** (`heldToNow`,
  `common/v1/client-clock.ts`; the redesign session of 2026-11-12). A browser knows the server's time to about a
  second, so a line or a phase written "now" was as often stamped a moment ahead - and missing from every read
  that ends at now, a place's newest lines and the grow as it stands, until that moment had passed: Start showed
  neither the entry just written nor the phase a new grow was started in. Entries, a grow's start and end, a
  phase, a move, a split and a harvest go through it; further ahead than the minute of skew is refused as before.
  The form that starts a grow writes the grow and then its first phase, each held to the now it arrives at, a
  moment apart - so a first phase that follows its grow by no more than that minute begins with the grow
  (`addPhase`): the two are one instant, which is what lets them move with each other.
- **A grow's start moved takes with it what stood on it** (`GrowsService.moveStart`; the redesign session of
  2026-11-12): the first phase - through its own correction, which moves its diary line - and the placement the
  grow was made with. A start put a week earlier left a week with no stage and no place, the days counting from
  the new start under a report whose first chapter began at the old one. A phase or a placement that began later
  than the grow is a fact of its own and stays. The mirror of `startCarriedBy` in the phase writer, which moves
  the start with a first phase that is corrected.
- **A chapter of the Bericht counts the lines of its grow days**, not of the hours since its phase was set
  (`tellsOf`, `diary/report.service.ts`; Chris, 2026-12-22): what was watered in the morning of the day the grow went
  into flower in the evening was in no chapter. Only a day two phases of the same plants began on is divided at the
  moment the second did, so that nothing is counted twice. A line from before the grow's start is in no chapter.
- **What a place, its device and a card say of a grow is about its plants there** (`plantsIn` before
  `growCardOf`, `grow/grow-serialiser.ts`; Chris, 2026-12-22): of a grow split over two places the tent with the
  flowering plants said "Trocknung", the stage of the rest of it elsewhere. Without plants in the record it is the
  whole grow's.
- **That every plant is cut is said as `allCut`, not worked out from the counts**: a reader the owner hides counts
  from - every link by default - gets `standingCount: null` and was told the stage of plants long cut. A link whose
  window has ended is told of the plants as they were at its end (`plantsUpTo`).
- **A day's share is the 24-hour verdict asked of one date** (`day-climate.ts` calls `verdictOf`) over 5-minute
  means, judged by the target record alone: a day before the record's first row has no share (the verdict's own
  fallback, the first row standing for everything before it, is not used here), a day whose record begins inside it
  is judged from there on, and a share is stated only once an hour and half of the day's span were judged. One
  history read per week and controller, begun ten minutes early so a lamp that comes on at midnight is a switching
  and not the state the read opened in. Measured on a development stack on 2026-11-12, medians of 11 runs: the
  first page (three weeks) 91 ms for a grow of four weeks and 103 ms for one of four months with a reading every
  minute, a later page 50 to 130 ms, the whole four months page after page 0.7 s. Density is not what it costs:
  eight days written at a device's own five seconds read in 47 ms.
- **What a silent device has not been handed** (`pending` of `GET /v1/devices/{id}/live`; the redesign session of
  2026-11-12) is computed per read and stored nowhere, so that settings stay changeable while a device is offline
  and a page can say what it has not taken yet. A save is stored at once and published once, a device that was not
  listening is answered the stored document when it next connects, and it acknowledges nothing - so the one thing
  known is when it was last heard (`heardAt`, the rule a device is dated by everywhere): what it holds is what the
  cloud had stored by then. `pending` is null unless the device counts as offline at the read and a setting stored
  since differs from what stood then. Each such setting is named by its dotted place in the document, with what
  stood then (`held`) and when the value of now was stored (`savedAt`); one changed and changed back is not in it.
  Two sources, both kept anyway (`modules/v1/device/pending-settings.ts`): the target record says the targets, the
  light window, the ramps and the work mode, whoever moved them - a person, a plan step, a preset, the clocks
  changing; any other figure is known only from the diary line a person's save writes, whose first since then says
  what the figure was before (`modules/device-protocol/change-lines.ts` writes those lines and reads them back, so
  the two cannot drift). So a figure outside the record that something else moved meanwhile is not known, nor one
  past the twelve a long entry names, and a figure that is no number comes as its line spells it. **A switch is
  compared as the firmware reads it** (`asRead`): a document holds `true` and `false` until a write stores `1`
  and `0` in their place, and the device takes either for the same thing - so the two are one value on the two
  sides of a diary line and against the document. A switch flipped and flipped back while the device was silent
  is not pending, and neither is a write that only spelled it the other way; `held` is still answered as the line
  spells it (unit test "reads a switch as the firmware does", `server/test/unit/pending-settings.spec.ts`). The two reads
  run only for an offline device, each on its collection's index by device and time (`pendingOf` beside
  `recordOf`). Measured on a development stack on 2026-11-12, medians of 11 runs of the live read: 6 ms for a
  device that is heard, 7 ms for a silent one with a change pending.
