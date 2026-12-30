---
summary: Navigation of the web app - the bar and rail, the choice of place, what Back and the head's arrow do, sheets and viewers, rows and page heads, addresses that name nothing, reloads; read before changing the shell, a link, a sheet or a page's head
updated: 2026-12-30
source: Chris (bar and choice of place 2026-11-11; every setting one place; a tap beside a viewer only closes it, 2026-12-25; the phone bar's pill, 2026-12-01; an ended place's curves for its owner, 2026-11-13); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/app/**
  - webapp/src/ui/Sheet.tsx
  - webapp/src/ui/BackLink.tsx
  - webapp/src/ui/PageState.tsx
---
# Navigation: bar, choice of place, Back, sheets

Part of [app-ux.md](app-ux.md). Addresses and code are in [webapp.md](webapp.md#routes-and-addresses).

## Bar and rail
- **Start · Grow · Eintrag · Verlauf · Steuerung**, always in that order, each there for what the account has and the
  session may do (Chris, 2026-11-11): Grow with the diary; the green Eintrag button with the diary and the right to
  write a line; Verlauf with a device; Steuerung with a device the session may manage, so a member who may only log has
  none (the demo has both, [app-ux-states-and-controls.md](app-ux-states-and-controls.md#what-a-reader-is-offered)). One
  device without a diary is Start · Verlauf · Steuerung, a diary without hardware Start · Grow · Eintrag, and an account
  with nothing yet has no bar on the phone (`app/shell/tabs.ts`, drawn from `app/shell/shape.ts`).
- Meldungen and Ich are not items: the phone's header carries the bell (a dot while something is open) and the way to
  Ich, the rail both at its foot with the open count.
- An item stays marked on its pages - Start on a place's page, Grow on every grow, Steuerung on a device's pages, the
  claim and adding a camera - and a camera's page, Meldungen, `/tasks` (whose way back leads to Meldungen) and Ich mark
  none. Rail and bar read one function (`useIsOn`, `app/shell/tabs.ts`).
- On the phone the current item's icon stands on a pill (`--selected`, in dark mode with its pale-blue edge) and its
  name is in `--bar-current`; Eintrag's name is as quiet as the others' (Chris, 2026-12-01, issue #231). Colour alone
  did not do it: in dark mode the current blue and the others' grey stood at 1.16:1.
- **Rows that open something are one component** (`ui/Rows.tsx`): the title, a line that says what is behind it, "›"
  only where the row leads somewhere, a finger high; one card for a list, a card of its own for a row alone. A row that
  does what it names has no "›", one that unfolds has a mark that turns, one that waits is drawn unavailable with the
  line saying why. Page heads are `ui/PageHead.tsx`: the arrow, the name - which takes the lines it needs and breaks by
  words - and the pill that dates the page, under the name before the two meet. A device gone quiet is said by one box
  everywhere (`OfflineBox`, `ui/OfflineHelp.tsx`): since when in its title, one sentence on what that means on this
  page, what to try a tap away.

## The chosen place
- **One choice of place holds for Grow, Verlauf and Steuerung** (`app/places.ts`, `app/shell/PlaceChoice.tsx`). From the
  second place on a chip names the chosen place and opens the sheet "Ort": the places under their rooms in Start's
  order, each with its status sentence and what grows there. With one place there is no chip, and no page has a switcher
  of its own. **The chip never names a place the page is not about**:
  - *Where it stands.* On a phone in the header, on every address of the three items; the logo gives way to its mark
    beside it. On a desktop in the rail on every page, as the head of the group Grow · Verlauf · Steuerung framed apart
    from Start - so it does not read as the title of the page beside it.
  - *What sets the choice.* A link that names a place (`?space=`), and opening a page that belongs to one of the
    account's places: its Start, its members, a grow running there and the grow's pages, its camera, one of its devices.
    A finished grow, a grow in no place, all grows, Meldungen, Ich and the fleet screens belong to none and change
    nothing.
  - *What choosing does.* On a page of Grow, Verlauf or Steuerung the item stays and shows the chosen place - a page
    below Steuerung at that page, without what named a rule or a device of the place left (`usePlaceChoice`). The choice
    is kept once that address is on screen. On any other page that belongs to a place it leads to the chosen place's
    Start; on a page that belongs to none it only changes the choice.
  - *The first choice* of a browser that has none (`firstChoice`): in Start's order the first place a grow runs in, else
    the first with a device, else the first - so Grow does not open on an empty balcony while a tent is in flower. It is
    kept at once, so the pages do not move when another place starts asking louder.
  - *A place the account has not got* in `?space=` says so (`NoLongerHere`): the address stays, the chosen place stays
    chosen, and no other place is drawn in its stead - another place without a word read as that one's curves. Support
    reading a customer's place keeps the address and sees no chip.
  - *A place of one's own that has ended* is said to have ended: Verlauf, Steuerung, its Start address and its edit,
    remove and members pages keep the address and draw a heading, one sentence and the way to Start (`PlaceEnded`,
    `PlaceGone`, `screens/place/PlaceTitle.tsx`). Grow takes such an address out silently. **The owner reads an ended
    place's curves** (Chris, 2026-11-13): Verlauf draws them read only - no share, no saved view, no note, no
    correction - under one note that the place has ended (`ended` on `Timeline`); the server answers the owner and
    nobody else.
  - *When a place the open page is about goes out of the reader's sight*, the toast "Du siehst … nicht mehr" is said and
    the page is replaced by `/` (`LostSight`, `app/shell/LostSight.tsx`; `usePagePlace`, `app/places.ts`); a page about
    another place stays.
- **A place is one page**, its Start at `/spaces/:id`: with one place Start is that page, with several one card per
  place, ordered by what needs a person. **A room has no page**: it is a field of the places in it, and its address
  answers "lässt sich nicht öffnen".
- **The order of places exists once** (`startOrder`, `screens/start/rooms.ts`): the place that needs a person first, a
  room standing where its most urgent place does. Start's cards, the header's list and the first choice read it. What is
  due moves a card up by `duePlaces` of `useDue` (`screens/start/due.ts`), which is also what the card counts, so no
  card moves up for a task its own count does not show. The home and a place's overview carry no due tasks (removed from
  the contract, Chris, 2026-11-13): what is due is `GET /tasks`.
- **Grow** (`/grow/:tab?`) is the grow running in the chosen place; where nothing grows there it offers to start one. It
  is a root of the bar: nothing leads back from it, and the pill "Alle Grows" stands beside the grow's name, with "+
  Neuer Grow" right after it for whoever may start one (Chris, 2026-11-26). A grow opened by its id
  (`/grows/:growId/...`) is that grow's page whatever is chosen, with the same head and Grow lit; choosing another place
  there leads to Grow of that place. What stands under a grow - its measurements, a plant - has the head's arrow.
  Support reading a customer's place (`/grow?space=`) is shown the grow standing there.

## Back, the arrow and sheets
- **A tab replaces the history entry**: a page with tabs is one step of Back, whichever tab it was left on. What a page
  keeps for its entry - weeks opened, lines unfolded, the scroll - is found again by whoever comes back to it
  (`ui/kept.ts`); a reload, or opening the page anew, starts fresh and at its top (`PageHead`). A page puts the scroll
  back by calling `useKeptScroll(ready)` once what it draws is there.
- **The arrow in a page's head steps back** (`ui/BackLink.tsx`; a fixed parent had Back leading through every page
  twice). On a page reached inside the app it is the browser's Back and is named "Zurück". On a page opened by its
  address it leads to the page it stands under, named by that page ("Zurück zur Steuerung"), which leads on up in turn.
  The router numbers its entries from the one the document was loaded on (`history.state.idx`), which is how the arrow
  tells the two apart; a memory router has no such number, so in a test every page is one opened by its address
  (`test/back-arrow.test.tsx` uses a browser router). No link hands a way back along, with one exception: a socket's row
  under Ausgänge (`leadingBackTo`, `app/places.ts`) tells the socket's page which address to put in its place once the
  socket is removed.
- **A sheet** (`ui/Sheet.tsx`) covers the bar, and the page behind it neither scrolls nor takes the focus until the last
  sheet is closed (#210). It closes on Escape, its cross, a tap beside it, and on a phone by pulling its handle down;
  the focus goes back to what opened it. When it asks before throwing typed input away:
  [app-ux-states-and-controls.md](app-ux-states-and-controls.md#saving-asking-and-taking-back).
  - *A tap beside a sheet or a viewer only closes it* (Chris, 2026-12-25): it closes on the click, never on the press -
    closed on the press, the click of the same tap landed on the page and played another film.
  - *The second tap of a double tap is dropped* (`ui/second-tap.ts`): on "Speichern" it landed on the page the sheet had
    covered. Only a tap at that very spot within 400 ms is, judged by when the finger came down (`timeStamp`), since a
    slow phone hands the second one on late.
  - *Back closes the sheet or viewer on top and leaves the page* (`ui/sheet-back.ts`): on a phone Back is how anything
    opened is put away, and from Start it took the reader out of the app. An open sheet stands on a history entry of its
    own; closed any other way it leaves that entry spent rather than stepping back itself - a step back races the
    navigation a sheet's own button may have started -, the next sheet takes the spent entry over, and Back (or the
    head's arrow) from one is passed on to the page. A sheet that is an address of its own (`/grows/new`) takes none
    (`noEntry`). A sheet never takes its entry while a step of the history is on its way - `/log` gives its address back
    first.
  - *A sheet that leaves its page for good leaves no page under it* (`leaveUnderSheet`, `app/places.ts`) - a place left
    or removed, a device given up, a socket removed: the sheet's own entry is stepped back from first and the way on
    then replaces the page's entry, since a replacing `navigate` from inside an open sheet replaces the sheet's entry
    and leaves the dead page one Back away.
  - "L" opens the entry sheet on a desktop, with or without Shift, never over a sheet that is already open.

## Addresses that lead nowhere, links and releases
- **An address that names nothing is a page of its own** (`NoLongerHere`, `ui/PageState.tsx`): a heading that names what
  the address was about - Gerät, Kamera, Ort, Grow - and titles the window, the sentence that it "lässt sich nicht
  öffnen", the two causes a 404 can have - nothing is there, or whoever shared it took the reader out, which the server
  answers alike - and the way to Start; no retry. A socket the device does not report is neither of the two, so the
  socket's page says that the device no longer reports it, with a row to the device (`screens/devices/SocketPage.tsx`).
  A place that has ended still answers its overview, so a place's own address asks the account's places first
  (`StartOfPlace`, `screens/start/Start.tsx`); for support, which reads places that are not its own, the overview's 404
  alone decides.
- There is one "not found" page, "Unter dieser Adresse liegt nichts" (`screens/NotFound.tsx`), also for `/devices` and
  `/charts` (`app/routes.tsx`): without a route of its own such an address is read as somebody's handle and drawn
  outside the shell.
- **A link aims at what it names**: a deep link survives the sign-in round trip, and a `/log` link naming a grow or
  place the home does not draw says so (`log.notHere`) instead of quietly choosing another.
- **A release waits for a form**: a new release reloads the page only once no sheet is open and no field holds something
  typed (Chris, 2026-12-22; [webapp-platform.md](webapp-platform.md#pwa-install-push)). Where that takes longer than ten
  seconds it says "Neue Version bereit. Sie lädt nach dem Speichern oder Schließen." with "Ohne Speichern neu laden", so
  a sheet left open on a tablet does not keep the old release without a word.
