---
summary: The diary and the entry sheet in the web app - which lines a day and Start's Zuletzt show and how, one line per silence, folding, phases and films, Eintrag's tiles, dating, correcting, writing offline; read before changing screens/grow/diary, webapp/src/log or a line's words
updated: 2026-12-30
source: Chris (the diary writes itself, 2026-11-11; every line dated and no long press, 2026-10-21/22; a grow entered by its phases, 2026-12-24; the whole grow's film in the Bericht, 2026-12-27; which plants a line names, 2026-11-13; who changed a line, 2026-12-22); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/grow/diary/**
  - webapp/src/log/**
  - webapp/src/ui/entries.ts
  - webapp/src/ui/EntryWords.tsx
---
# The diary and the entry sheet

Part of [app-ux.md](app-ux.md). What a grow's page holds beside the diary: [app-ux-grow.md](app-ux-grow.md); the words
and how days are counted: [app-wording.md](app-wording.md#grow-time); what the server reads and folds:
[read-models.md](read-models.md).

## The days
**The diary writes itself** (Chris, 2026-11-11; `screens/grow/diary/`): a card per day, so it reads alive for somebody
who never types.

- *A day is a date* on the owner's calendar - "Heute" is since midnight - and its number is the day of the grow that
  begins on it. The server cuts and numbers the days (`GET /v1/grows/{id}/diary`); the app names them: Heute, Gestern,
  the weekday while it names one day, then the date - "Heute" by the clock on the grow's calendar (`summary.zone`), not
  the newest day read. Ending or reopening a grow reads its diary and report again (`useUpdateGrow`).
- *The picture* is the camera's of that day, taken in the light nearest midday; today's is the newest lit one and leads
  to the camera, a past day's opens large - and today's too where the camera is not among the reader's own. Without a
  camera the first photo written that day stands there. A day without any has no picture and no frame for one.
- *The climate* is the day's means in one line, and the share of the day inside the targets only where the server states
  one: it judges each window by what the device aimed at then, and says nothing of a day before that record began or one
  heard for less than half of itself. "Im Ziel" is explained once, on the newest card.
  - *What was written for a moment before the grow began* has no day: the last page of the diary shows it as a group
    "Vor dem Start", after the first day.
  - *The newest three days stand open*; the days before fold into a row per week - "Tag 22 bis 26 · Blüte, Woche 2",
    named by the stage most of its days lay in ([app-wording.md](app-wording.md#grow-time)), with its pictures, entries
    and film counted - which opens its days in place. Today's card always stands; a past day with nothing to show is
    left out. "Frühere Wochen" reads eight weeks further back. From 1200 px the newest pictures and the week's film
    stand beside the days.
  - *A grow is entered by its phases* (Chris, 2026-12-24: the first pictures of a long grow were a dozen presses of
    "Frühere Wochen" away, and the films had to be looked for). Over Tagebuch and Bilder stands a row of cards, oldest
    first (`PhaseStrip`, `screens/grow/phases/`): "Ganzer Grow", then each phase with a picture from its middle, its
    days and "Film". Choosing one narrows both tabs to its days; the choice is part of the address (`?chapter=`), goes
    along between the two and is dropped by the tabs about the whole grow. "Film" plays without leaving the page
    (`ui/FilmViewer.tsx`): a phase's own film, and the week films of the stretches it does not cover, one after another
    as if they were one; "Ganzer Grow" plays the grow's own film, else those of its phases
    ([camera-pictures.md](camera-pictures.md)). A link for a stretch of days calls its first card "Alles", which is not
    the whole grow, and ends its last phase on the window's last day: nothing in it is "heute" or "diese Woche". In a
    phase the weeks are named by their days alone - counted from the grow's start, two of them can fall into one week of
    the phase. The Bericht's chapters carry the same "Film" and "Im Tagebuch öffnen", and over them a card "Ganzer Grow"
    does (Chris, 2026-12-27: the film of the whole grow could not be watched there), unless the one chapter there is
    plays the same. A phase nothing filmed has no button, a grow without any picture has cards of words alone, and one
    phase with nothing to play draws no row.

## The lines
- **A grower's own line is never folded behind a device's**: up to six of their own show, then the fold; what the
  devices did fills what is left of four lines, what is out of the ordinary - a reading outside its targets, an alarm, a
  step of the plan - before the lamp (`shownLines`, `diary/days.ts`; not yet confirmed by Chris).
- **"von allein" marks only what a device or the plan did without a person**: maintenance somebody switched is a
  person's line, on and off as one ("Wartung · 2 Min"; "unter 1 Min", never "0 s"), and so is regulation switched off
  and on again, and a line a device wrote of somebody's doing ([app-wording.md](app-wording.md#grow-time)). Lines the
  devices wrote in a row carry the mark once, at the head of the run (`data-marked`, `ui/Lines.module.css`). An alarm
  still open carries no mark: on its red line "von allein" read as over by itself. A phase the grower set is his
  (`source: 'human'`); "von allein" on a phase is what a plan or a preset applied to the place did.
- **A device's support log is not the diary**: restarts, a sensor deviating, a socket lost stay with Meldungen, the
  device and Verlauf. From the devices a day carries the lamp as one line that says only what happened ("Licht
  00:05–12:05"; "Licht an seit 18:10" on the day still running while its device reports, "Licht an um 18:10" otherwise;
  "Licht aus um 12:00 · wieder an um 18:00"), a reading outside its targets as one line however often and on whichever
  side ("Temperatur 3× zu hoch · zusammen 1 Std", leading to Verlauf at that moment), an alarm by its rule's name with
  how often and since when and under it the reading and the edge in words, and the plan's steps. Which of these a day
  holds is decided where the server reads the day, not filtered in the page.
- *Folding*: one line more than a card shows is shown, not folded behind "+ 1 weiterer"; an alarm still open at the
  day's end is never folded (`stands`), a critical alarm is kept before a warning's, and what is folded says how much of
  it was an alarm ("+ 14 weitere · davon 3 Alarme"). An alarm's end, the newer line, is shown before its start, so a
  start never stands without its "behoben".
- *An ended grow's diary ends with the harvest that ended it*: the line stands at the grow's end instant, which its last
  day includes (`linesOf`, `server/src/modules/v1/diary/grow-calendar.ts`; the Bericht's chapters alike).
- *A line about some plants of a grow of several names them* ("Du hast gegossen · B2 · 1,5 L"; `EntryWords`' `plants`) -
  in the diary, on Start's "Zuletzt" and on a share link, whatever the owner's counts switch says (Chris, 2026-11-13: it
  hides how many, not which); a plant deleted since is named "gelöschte Pflanze". **A reading of one plant names its
  plant** on a line about more than it - "pH 6,1 · Haze 1 · pH 6,4 · Haze 2" - and no reading repeats its name as its
  unit. Where two grows run in the place, a line of one names it ("Du hast gedüngt · Haze").
- *A line's pictures are reached from the line*: their count ("2 Bilder") is a control of its own beside the words and
  opens the viewer for every reader; on a share link the line draws them as thumbnails instead (`PictureStrip`,
  `ui/PictureViewer.tsx`; at most four and "+n").
- "›" only ever means "opens something" and is bound to the last word of the line it ends. Every row is a finger high; a
  line's stamp stands at its first line of words (`--first-line`, `ui/Lines.module.css`), and the mark takes room only
  on a line that has one.
- **A repeat is counted, not stacked**: summaries - Start's last lines and a day of the diary - fold a run of identical
  machine lines into one row, "3× seit 21:10" (`foldRepeats`, `ui/entries.ts`), and so does Verlauf's list of its
  window; what a person wrote never folds. Admin's support view folds a device's runs of saves too.
- **Amber is for what needs a person**: in a summary only an alarm that was raised is drawn as a warning (a connection
  lost, a reading past its rule), a critical one in the alarm's red. That an alarm is over, a restart, a step of the
  plan and maintenance going on and off are things that happened and stand as plain lines, whatever severity the device
  sent them with (`warningOf`, `ui/entries.ts`, the one rule both read).
- **"Zuletzt" on Start is the tail of the diary**: the three newest lines as a day's card says them, drawn by the same
  row (`DiaryLine`) from what the server reads by the same rules - no support log, and not the lamp or a reading outside
  its targets, which are a day's. A place without a grow shows what happened there by those rules. A line stands there
  the moment it is written and is gone the moment it is taken back. Start counts an alarm's repeats as the day's card
  does: the server sends each shown alarm's other firings along (`diaryTail`), and Start counts those of the day its
  newest line stands on (`onTheirDay`). A switch-off a silent device has not been handed is said there as stored, not as
  regulation off.
- **An alarm is one line per rule**, its start and its end together ("Zu warm · behoben", "Gerät offline · 2× seit
  01:21"; `alarmLines`, `days.ts`), in the diary as on Start.
- **A rule is its device's**: every device carries "Gerät offline" and a controller and a socket share the stage's
  rules, so lines are grouped by the rule's name on its device or camera, and "behoben" comes only from that rule's own
  newest line - one device's open alarm read "behoben" because another's of the same name was over. Two devices' lines
  of one name each say their device ("Gerät offline · Plantalytix Socket · behoben"), and so does a device's own line -
  an alarm, a restart - wherever its place holds another device; a device the account no longer holds is named by what
  the answer says it was called (`named`).

## A silence is one line
- **However often the cloud raised it** (`silenceRuns`, `days.ts`): a restart of the server ends an offline alert and
  raises it again a minute later, and a Saturday read "8× seit 13. Nov 18:36" of one quiet evening. Its raises are one,
  dated by the earliest start they give, the line that says it ended is its end, and it stands where it began, until
  when it went on - "09:48 Gerät offline · bis 12:07 · behoben".
- **Each silence is a line of its own**: one still going, and two parted by a restart once both are over.
- **Its end is the silence's, not the alert's**: where the lines a window holds stop before a silence ended, the end is
  taken from its alert (`Silences`, from the window's `alarms[].endedAt`), and the server answers a piece of a silence
  an old restart parted - the next alert of its device dated from the same last sample - with the end of the last piece
  (`silenceEnds`, `timeline.service.ts`). Where only the line that says it ended lies in the window, its alert dates its
  start: "Fr 18:35 Gerät offline · bis So 09:44".
- **One silence has one start everywhere, its device's last sample**: the alert is stamped at the pass that counted its
  seconds (`AlarmEngineService.turn`), so its start (`startedAt` less `value`) is that sample, as Start's, Meldungen's,
  the card's and a line's are; a line written before its seconds were keeps its span rounded.
- In the grow's diary a silence stands on the day it began (`filedBySilence`), its end along; a card says a moment of
  its own day by the clock, another day's with its day - "bis 09:44" in Friday's card read as Saturday morning.

## The entry sheet
- **The entry sheet** (`log/LogSheet.tsx`): what the line is about as pills - the places in one row and the chosen
  place's plants in a row of their own under "Welche Pflanze", wrapping rather than cut or scrolled sideways -, seven
  tiles - Gießen, Düngen, Foto, Notiz, Messen, Training, Phase - and at its foot "Wann war das?" with "Ändern". A tile
  opens its view, filled in with what was done last time. Maintenance is not a kind of line: it is started on Start and
  with the device.
  - **No long press, anywhere** (Chris, 2026-10-21/22): a function behind a hold, a right-click or a shift-click
    irritates and stays hidden. A tap on a tile opens its view, filled in with the last can; Save writes it. Pressing
    and holding a stepper's +/- still repeats the step: a tap does the same thing, so nothing is hidden there.
  - **Every diary line shows when it happened, and can be dated** (Chris, 2026-10-21): `log/Moment.tsx` asks it at the
    sheet's foot and sits in the top corner of each kind's view ("heute · 14:32", a pencil beside it); a tap opens a
    pop-up with date and time, nothing after now, which stays inside the window. A photo is dated from the first
    picture's EXIF (`log/taken-at.ts`) unless a moment was said by hand. A backdated phase is dated back in the diary,
    but its climate is written now.
  - *What the line is about* is the grow and then its plants. A place is a pill only where there are several to tell
    apart - one per place, the grow growing there named in it ("Zelt · Blue Dream") - or where nothing grows in it. One
    tent whose grow has no plants recorded is nothing to choose: no pills (`log/targets.ts`).
  - *A kind's view leads back to the tiles* (‹), beside the cross that closes it. "Speichern" stands on the sheet's
    bottom edge and stays in view with the keyboard up. A note that says nothing is not written.
  - *A photo is tagged with what has no entry of its own*: Getoppt, Entlaubt, Umgetopft, Schädlingskontrolle, or a word
    typed. "Gegossen" and "Gedüngt" are gone from there (Chris, 2026-12-22): said on a picture they counted neither in
    the report nor for a rhythm, and each has its own tile. A photo tagged with them before keeps the words.
  - *The litres can be typed* as well as stepped, and under them stands what the field opened on: "Zuletzt vor 2 Tagen ·
    4,5 L" - the last can of that kind poured for the same plants, none being the whole grow, and none at all for a
    plant never poured for on its own (`lastCan`, `log/defaults.ts`; half a litre for one plant opened the whole grow's
    next feed). What is no number is refused with a word and stays in the field, and so is 0 L or less and more than 100
    L, which no tent takes at once (`MAX_LITRES`, `shared-types/src/v1/feeding.ts`, which the route holds as well). The
    keypad for a reading carries the decimal mark of the reader's language.
  - *The doses*: which week of which scheme they are read from stands with what the line is about. The rate beside a
    dose is the scheme's at the grow's strength, so rate times water is the dose. A grow fed by no scheme lists no
    doses. The week follows the flip (Chris, 2026-12-22; [ADR 0001](../adr/0001-app-rewrite-data-model.md), `scheme`):
    the flowering weeks begin with the phase Blüte, and the last week before them holds until then. Düngung says so
    under the grid where the scheme's week is not the grow's ("Schema-Woche 4 ist diese Woche: Blüte, Woche 1.",
    "Schema-Woche 3 gilt, bis der Grow in die Blüte geht."), and the sheet says the second as well. An "Umstellung" that
    is not the scheme's own is said under the grid beside the way back.
  - *No moment before the grow began*: for a line about a grow the pop-up says when the grow began and does not take an
    earlier one; whoever may manage the grow is offered to move its start there ("Start auf den … vorverlegen", which
    writes the grow's `startedAt`). The day fields of the lifecycle sheets offer no earlier day than can be meant
    (`since` of `WhenField`).
  - **A correction starts from what was recorded**: a feed shows and saves the scheme's week and the doses it recorded -
    another can of water keeps them per litre (`keptDoses`, `log/defaults.ts`) -, never the grid's week its date falls
    in now, which the grid or a start moved since may have changed; each reading of a round across plants is a field of
    its own; words left empty stay none. Every kind opened from a stored line and saved unchanged leaves the line as it
    was (`test/log.test.tsx`). Its head names the line's grow and the grow's day it falls on, wherever it was opened
    (`useCorrecting`, `log/corrections.ts`). A photo's words and moment are corrected and the line taken back; the
    pictures stay. A correction and a line taken back are answered by a toast: the line may be days up the page.
  - *A phase set from its tile* goes to the plants the line names, as a split of them (`plantIds`), and to the whole
    grow where it names none or every plant standing - which the view then says ("Die Phase gilt für den ganzen Grow,
    beide Pflanzen"); the stage marked "jetzt" is those plants' (`stageOfPlants`, `log/defaults.ts`). The toast names
    what changed - "Blüte begonnen · Spring run · Zielwerte gesetzt" - with Undo only where the place's targets were not
    written with it; where the grow already stood in that stage no phase begins, and the toast says the climate was set
    or that nothing moved, with no Undo, which would have taken back the phase it stood in (`phaseTold`,
    `screens/grow/phase-climate.ts`). The climate set there offers "Widerrufen" as a preset under Steuerung does
    (`usePlaceTakeBack`), none in the dark. Both phase sheets say it before, over the stage the grow stands in: "Der
    Grow ist schon in dieser Phase, es werden nur die Zielwerte gesetzt." or "… es ändert sich nichts.", and then there
    is nothing to save (`standsInStage`, `screens/grow/phase-effect.ts`).
  - *Written without a connection*, a line keeps the moment it was written at, its toast says that there is no
    connection, and it is sent by itself when the connection returns while the app is open (`log/LogProvider.tsx`). A
    refusal still says its own sentence and offers "Noch einmal versuchen".
  - *A line survives its plant*: a line naming a plant deleted since is corrected as any other, that plant called
    "gelöschte Pflanze". A new line refused because a plant it names was deleted while its sheet stood open is not
    offered again as it was: the sheet opens again on what was typed, without the plants that are gone, and the toast
    says so, with no "Noch einmal versuchen" (`LogProvider`). Eintrag over an ended grow says that the grow takes no new
    lines and where this one goes.
  - *Who may correct*: a diary line is corrected by its author with `log`, anybody else's needs `manage`, machine lines
    never; shared and public rows stay words (`log/corrections.ts`). **A line somebody else changed says "geändert von
    …"** (Chris, 2026-12-22; `ui/EntryWords.tsx`), and the host of a guest's grow corrects a line there and does not
    delete one another person wrote, nor take back a phase another person set.
