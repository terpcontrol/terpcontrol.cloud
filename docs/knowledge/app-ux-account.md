---
summary: Ich, Meldungen, tasks, Verwaltung, share links, public pages, privacy and sign-up in the web app - what each page holds, how an alert is said, what a reader from outside sees; read before changing screens/me, screens/alerts, screens/tasks, screens/admin, screens/public or a sign-in page
updated: 2026-12-30
source: Chris (Ich as one card of rows, 2026-11-12; the firmware screen as the old fleet page, 2026-12-01; one page for every reader, 2026-12-24; the export found again, 2026-12-10; privacy as the default, 2026-10-08; a username changed without a redirect, 2026-12-01; deleting asks for the password, 2026-12-22); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/me/**
  - webapp/src/screens/alerts/**
  - webapp/src/screens/tasks/**
  - webapp/src/screens/admin/**
  - webapp/src/screens/public/**
  - webapp/src/screens/notifications/**
---
# Account, Meldungen, administration, sharing

Part of [app-ux.md](app-ux.md). Sessions, links and what the server answers a reader from outside:
[server-access.md](server-access.md); how alarms are raised and sent:
[alarms-and-notifications.md](alarms-and-notifications.md).

## Ich
- **Ich is one card of rows, each opening a page with one subject** (`screens/Me.tsx`; the prototype Chris accepted on
  2026-11-12): who is signed in, then Benachrichtigungen, Konto, KI-Assistenten, API-Tokens, Darstellung, Grow-Tagebuch,
  Privatsphäre und Profil, Premium (with a camera of one's own), Neuigkeiten, Über and - for an administrator, tagged
  "nur Admin" - Verwaltung, then "Abmelden". A row says under its title what its page holds today, read from the server
  (`screens/me/doors.ts`). **Every setting of the account has one page.** "Alle Grows" is a row only for an account that
  has grows and no Grow in its bar; adding a device is Start's. The demo is shown the two rows that work without an
  account and one sentence for the rest, and asks the server for nothing.
  - *A setting is written on the tap and answered* (`useSaveAccount`, `screens/me/save.ts`; the notification settings
    through `useWriteNotifications`): the toast names what holds now ("Zeitzone: Europe/Berlin") and takes it back.
    `PATCH /me` replaces each object it is given, so the way back puts the one field back into the object as it stands
    then. A narrower climate window, a password, a session ended, a reminder deleted and an alert deleted cannot be
    taken back and say so by having no "Widerrufen".
  - *A setting says where it holds and claims nothing it does not do.* The theme is "nur in diesem Browser". A language
    chosen on Darstellung is that browser's choice and is told to the account; a browser in which nobody chose one
    follows the account's ([webapp-time-and-language.md](webapp-time-and-language.md#translations)). No unit is offered
    (Chris, 2026-11-13): the views write °C, grams and litres, and the stored preference waits for views that convert.
  - *A refusal is said where it belongs*: a wrong current password under its field, a taken, unchanged or malformed
    address under the address field, and the session stays. Deleting the account asks for the username typed out and the
    current password (Chris, 2026-12-22), says in its question that everybody who sees the account's places loses them,
    forgets the session without asking a server that has already ended it, and lands on the sign-in page under "Dein
    Konto ist gelöscht.".
  - *The login address is changed like the password* (`EmailRow`, `screens/me/account/Account.tsx`; #254): the new
    address and the current password, and a line says what follows - the new address signs in, every other browser is
    signed out, the old address gets a note. Whether it moved or waits is read from the answer, not from the install's
    settings; a waiting address stands in the row with "Verwerfen". The code is redeemed on `/confirm-email/:code` on
    the tap, never on arrival (mail previewers open links). The address the server is set up with has no button and says
    why.
  - *E-mail is switched on one way* (`mailOn`, `screens/notifications/write.ts`): the card's switch and the notice's
    "Per E-Mail benachrichtigen" send the same request - what can call on the account, critical alarms and due tasks -
    and are answered by the same toast, whose way back removes only what that tap set. **What e-mail carries is said in
    one wording, read off the grid** (`inWords`, `screens/notifications/settings.ts`; `mailSaid`, `reach.ts`), whole
    rows as the server routes them.
  - *A quiet-hours time is saved on a pause, on leaving the field and on leaving the page*, never per keystroke; a
    window of no length is refused in place, beside which the title keeps the window that is saved.
  - *The export is found again* (Chris, 2026-12-10), here and at the end of a grow's report (`ui/Export.tsx`): the last
    file is on offer until a new one is asked for ("Neu erstellen" beside it); a build under way is said on arrival,
    with "Export abbrechen".

## Verwaltung
- *The screens of whoever runs the install are behind Verwaltung*: the row opens the fleet, its screens are tabs of one
  head whose arrow leads back to Ich, and the page of one device leads back to the fleet. A window narrower than the
  rail's 900 px is told that, with the way back to Ich. Between that width and a table's own, the table scrolls sideways
  inside its card, its pinned last column opaque and shaded on its edge.
  - *The firmware screen is the old fleet page, function for function* (Chris, 2026-12-01: "map the old page one by one
    onto the new page"; the old one is `webapp/src/app/classes/` before commit `3bede43c`). Per class: name,
    description, pace and channels, then a table of its builds - by registration oldest first, as it was, the headings
    Build, Registered and Devices sorting it - with online, total, installing, gave up, the average and longest update
    in seconds, the devices on firmware nobody registered as the last row, one step to put a build on Stable, Beta or
    Alpha (asked first), and the row tinted by the channel on it. "Only what growers can pick", on by default (Chris,
    2026-12-01), narrows the tables to what the manual channel offers. A build is called and renamed by its version,
    with every build of that version (`ci-and-release.md`, "Version"); it can be deleted only while no channel points at
    it and no device runs, installs or failed to install it (`screens/admin/Firmware.tsx`, `firmware-rows.ts`). The
    screen registers no build, as the old page did not (Chris, 2026-12-01, removing the form): builds come from
    `fgcli.py create-fw` or `POST /v1/admin/firmwares`.
- The support view says a device's configuration in the app's words - also what the server writes into a fridge's
  document (`co2.sunsetOff`, the dehumidifier's tuning) and what the cloud keeps beside it: the leaf offsets where the
  device's VPD is read (a fridge's and a tent controller's always, an AIR fan's where it leads its place or stands in
  none, as the specification of #275 approved on 2026-12-11, and since 2026-12-22 a lamp module's and a socket's on the
  same terms), the lux factor where its light sensor reports lux (`sensorFactorsOf`, `ui/climate-hardware.ts`),
  `control.*` -, the stored path small under each name and a time on both clocks, and of a device nobody owns whether
  its owner gave it up or deleted their account (`DeviceState.released`). Admin's "+ Konto", the fleet's filter chips
  and search field and "Pausieren" are 36 px targets.

## Meldungen and tasks
- **Meldungen is what is open, what is due and what is over** (`screens/Alerts.tsx`, `screens/alerts/`; the session's
  rules, not Chris's). The head carries "Alles 1 Std stumm" / "Wieder laut" - every channel of this account for an hour.
  "Offen": a card per alert still standing, the worst first, and one per update that waits for somebody's word (for a
  device whose updates are off). "Aufgaben", where the diary is kept or a plan step waits: the rows of Start's "Heute"
  (`DueList`, `screens/start/Today.tsx`) and "Alle Aufgaben und Erinnerungen ›". "Vorbei": the alerts that are over as
  rows, more behind "Früher"; a row opens the whole of it in a sheet, with its curves and "Löschen". At the foot,
  "Benachrichtigungen einstellen ›" - its one place.
  - *An alert is a sentence*: "Luftfeuchte zu hoch", a reading by its full name, a device gone quiet and a camera
    without pictures by their names; under it since when, where and how far out ("seit 23:09 · Zelt · 68 % · über 60
    %"); then the rule, the severity as a word and what the alarm will do. An open alert is dated, never aged, so its
    words hold still. **A reading of a device that is itself silent says so** ("55 % · zuletzt 22:54 · unter 65 %") and
    stands under everything that is about now.
  - *A card says about delivery only what is true* (`willTell`, `screens/control/alarms/rules.ts` - the one function for
    a rule's card and an open alert's): what the alarm will do with the account's grid, its mute and its quiet hours -
    "geht an dich per E-Mail", "stumm bis 07:04", "erreicht dich nicht", "kommt trotz Ruhezeit durch". The server drops
    a message it holds back rather than sending it later, so "nach deiner Ruhezeit, ab 08:20" is promised only of a rule
    that repeats. What did happen is said nowhere: an alert records no delivery, and today's grid read backwards would
    be a guess.
  - *A card's actions are one row*: "Verlauf öffnen" - for everybody who sees the place, opened on the reading, the
    moment and the device - and a ⋯ (`ui/Menu`, from two items on; one item is a button in the row) with what is
    occasional: the device's page for one gone quiet, "Diese Regel 1 Std stumm", which holds for everybody who sees the
    place, and "Regel bearbeiten" for whoever manages it, and the notification settings where the alarm reaches nobody.
    A device gone quiet offers what to try behind "Was du tun kannst". Maintenance is not started here.
  - *An alert is shown under the place name it carries* (`Alert.spaceName`): an open alert stands where its device
    stands and moves with it, and one that is over keeps the place it happened in, an ended place by the name it had.
    "Verlauf öffnen" opens the place the device stood in when the alert began (`Alert.startedIn`), where that instant is
    drawn, and says so where it is another ("Verlauf von Zelt 2 öffnen"). No card, row or sheet shows an id. The ⋯ and
    "Löschen" need `manage` there, looked up among the places in use and the account's ended places; "Verlauf öffnen" is
    offered for a place in use and, to its owner, for one of the reader's own that has ended (Chris, 2026-11-13;
    `placed`, `screens/Alerts.tsx`).
  - *"Vorbei" stands in the order of its label*: what ended last, first, in the server's order; the same thing happening
    again and again in one place on one day is one row ("8× seit 04:59", `foldSame`, `screens/grow/diary/days.ts`), and
    one silence is one row however often it was raised, outages folded saying how long they came to (`silenceLeads`,
    `screens/alerts/inbox.ts`). **A row folds one rule's alerts, and a fold is whole before it is counted or deleted**:
    a day the loaded pages end in is held back and read on until it is whole, and only then states a count or offers "n
    Meldungen löschen" (a critic deleted 45 of a row that came back as "13×"). The sheet says how far it went against
    which bound; "seitdem wieder im Ziel" is said only while the same rule on the same device is not open again. Coming
    back from "Verlauf öffnen" finds the rows that were unfolded, the open sheet and the scroll (`ui/kept.ts`).
  - *The bell counts what the page lists* (`app/shell/bell.ts`): the alerts still standing and the updates waiting; with
    nothing open, what is due for the reader. **What is due for me is one list** (`useDue`, `screens/start/due.ts`): the
    task list's "Heute" under "Meine", less what the reader may not settle - `log` where a reminder stands, `manage` for
    a plan step. Start's "Heute", a place card's "n Aufgaben fällig", the inbox's "Aufgaben" and the bell read it, and
    `/tasks` decides a tick by the same answer (`useSubjects`). A task with somebody else's name on it is on `/tasks`
    under "Alle" only. The diary's reminders come with the diary, a waiting plan step also without it, to whoever steers
    a place. It is read on the alerts' beat and on focus.
  - *Not built: "Erledigt" on an open card.* The prototype keeps an alert that got better under "Offen" until somebody
    ticks it. The server knows open and over and nothing between, so such an alert stands under "Vorbei" at once;
    keeping it open needs a stored field and is Chris's to decide.
- **The task list answers and names** (`screens/Tasks.tsx`, `screens/tasks/`): a reminder made, changed or deleted is
  answered by a toast that names it - deleted without the way back, because one made again would count from a new day;
  who ticked a task is named by handle once the place's members have answered. A done task's line says who and when
  before where (`DoneCard`). The demo is shown no task list.

## Share links and public pages
- **One page for every reader** (Chris, 2026-12-24: cutting the public page down made little sense): the public page and
  a share link have the grower's own tabs - Tagebuch, Bilder, Pflanzen, Düngung, Bericht - drawn by the same views
  (`DiaryView`, `PicturesView`, `PlantRows`, `SchemeView`, `ReportView`), without whatever changes something, the export
  included. So whatever is added to one of those tabs goes into its view, and is there for both unless it writes. A tab
  with nothing the reader may see is left out: Pflanzen where the owner hides the counts, Düngung without a scheme. An
  own scheme is only "Eigenes Schema", never its name. The five counts stand in the Bericht alone.
- **A reader from outside is handed no way into the account** - no line opens, today's picture leads to no camera,
  nobody is named - and is answered neither what the devices did nor the share of a day. A diary that has ended, or one
  a link stopped short of, has no "Heute". The public page and a link open on the grow's cover, else its newest picture,
  else no picture box at all (`screens/public/Diary.tsx`).
- **A link made for a stretch shows its curves**: a link onto a grow whose window ends draws "Verlauf · <Ort>" for each
  place the grow stood in during it, held inside the grow's stay there within the window (`LinkCurves`,
  `screens/public/SharedRoute.tsx`; [app-ux-timeline.md](app-ux-timeline.md#through-a-share-link)); a link onto a
  running grow is its diary. **A part of a grow is named as a part**: a harvest of some plants while others still grow
  is theirs - "B2 geerntet", "Teilweise geerntet" where the page has not got their names - and the grow's, "Geerntet",
  once the last plant is cut (`GrowHarvest.plantIds`, `harvestWord`, `diary/days.ts`); a split plant's phase in
  "Bisherige Phasen" names its plants.
- *Making and changing a link*: the share sheet opened from Verlauf names the window on screen, holds the link to it
  when it stands still, and offers the place first; rooms are not offered for a link
  (`screens/me/sharing/NewLinkSheet.tsx`). A link's card is titled by what of its subject opens - "Blütezelt · Ort",
  "Amnesia · Tagebuch", "Tagebuch und Kurven" (`titleOf`, `ShareLinks.tsx`) -, says how long it lasts once, by its end,
  and says nothing of camera pictures where no camera could take any (`picturesPossible`, `links.ts`). What shared views
  leave out of a harvest and of the plant counts is the account's one setting, so it is one sentence under the list with
  the way to it.
- *"Ändern"* has one form for both places (`LinkEditor.tsx`): the days, the pictures and the end; a public page has
  none. A day left as it was keeps the link's own hour, or saving the pictures alone would widen a window made in
  Verlauf to whole days, and only what was changed is sent - the window as one part, so its two ends go together. A date
  typed by half reads as an empty field to the page, and empty means open: the field is marked, and nothing can be saved
  until it is whole or really empty (`validity.badInput`).
- *"Zurückziehen" asks first*, with the one danger yes: nothing starts a link again (Chris, 2026-11-14). The links that
  open stand before those that stopped; with none active the page says "Gerade ist keiner aktiv", not that none was ever
  handed out.

## Privacy and signing up
- No location, no comments, no feed, no directory (Chris, 2026-09-16). Harvest weights and plant counts can be logged
  and are hidden from shared views by a setting (`hideWeights`, `hideCounts`), which is on by default for a new account
  (Chris, 2026-10-08: privacy is the default; `server/src/database/schemas/v1/users.schema.ts`). An account the
  migration carries over starts with both off, and with a private profile (`server/src/migrations/steps/002-users.ts`).
- The handle is the only name others see; no real name is stored (`shared-types/src/v1/accounts.ts`). It is changed
  under Ich › Konto (`PATCH /me`); the old `/@handle` is not sent on to the new one, and the form warns that links to it
  end instead - only while the profile is public and the typed name differs, because a private profile has no address
  anybody could have kept (Chris, 2026-12-01; the grows' public pages are `/g/<slug>` and do not move).
- A share link and a public page name a line's plants (`plants`, `PlantLabel`) whatever the counts switch says: it hides
  how many, not which (Chris, 2026-11-13); `plantCount` stays hidden.
- Following a public grow puts it on one's own Start; Follow is offered on the grow's public page and its author's
  profile to an account of its own, never to the demo nor through a share link, which is a window, not a subscription
  (`screens/public/FollowButton.tsx`).
- A sign-up links the privacy statement as information, with no box (the install's `PRIVACY_URL`, else the app's own
  `/privacy`). Where the install has terms of use (`TERMS_URL`) one required box confirms being 18 or older and accepts
  them, and the server records it; an account the terms are new to sees a door-styled gate before the shell until it
  accepts them (`screens/TermsGate.tsx`, [server-access.md](server-access.md#sessions-and-accounts)).
- An address that has an account already is refused in its own words with the way to sign in, a username taken in its
  own; the generic conflict told the person to reload the page. A code typed into "Passwort vergessen" is asked of the
  server before a new password is chosen (`GET /password-resets/{token}`), and a link from the mail as it opens.
- An invitation names the cameras only where one hangs in the place (`InvitePreview.hasCamera`). The shared place page
  dates a tile that is no longer live ("letzter Wert 14:29"), and a link onto an ended grow says "Du liest den ganzen
  Grow".
- A link in a mail does nothing by being opened: the activation page activates on a tap, because mail programs open
  links to preview them (`screens/Activate.tsx`).
