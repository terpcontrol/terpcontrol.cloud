---
summary: Places in the web app - adding a device and the first start, where a device hangs, rooms, Ort bearbeiten with its members and links, Ort entfernen, what is said when a bar item appears; read before changing the claim, screens/place or screens/space
updated: 2026-12-30
source: Chris (the diary offered from the first day, where a device hangs and the pages of a place, 2026-11-11; empty places stay, 2026-10-08; rooms gather places, 2026-10-12; removing a place, 2026-10-13; kinds of a place, 2026-11-13/14); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/claim/**
  - webapp/src/screens/place/**
  - webapp/src/screens/space/**
  - webapp/src/app/shell/layout-news.ts
---
# Places: setting up, editing, removing

Part of [app-ux.md](app-ux.md). What a place's page shows is in [app-ux-start.md](app-ux-start.md); how the server
stores places, rooms and stays in [ADR 0001](../adr/0001-app-rewrite-data-model.md).

## The first start, and layers that appear
- **The diary is offered from the first day, and the device-only Start stays lean** (Chris, 2026-11-11; it replaces the
  rule of 2026-10-01 to design every screen first for one device, no grow and no diary). Setting a device up ends by
  asking "Was wächst hier?" (`screens/claim/GrowStep.tsx`): an answer starts the grow, so Grow and Eintrag are in the
  bar at once. An account that keeps a diary is asked that alone, with no "Was macht es gerade?" before it, since the
  answer sets the phase and its climate (Chris, 2026-11-13; `planOf`, `screens/claim/steps.ts`); an account that said no
  to the diary is still asked what the device is doing.
  - *Skipped* ("Jetzt nicht", or the cross on the last step), the question is put off for a day in this browser
    (`putGrowOff`, `screens/start/loaded.ts`) and then stands as a card on Start (`screens/start/Offers.tsx`): "Grow
    starten", "Grow hierher" where a grow could move in, and "Nein danke". "Nein danke" is kept with the account while
    it keeps no diary at all (`preferences.diary`, also under Ich › Grow-Tagebuch: Automatisch / An / Aus), and with the
    one place (`presetPrompt: never`) for somebody who keeps a diary elsewhere; its toast says where it is changed.
  - Until an answer the Start of a device is its readings, what happened last, the targets and maintenance, and nothing
    of the diary. An account nothing is known about yet is drawn as one device without a diary (`app/shell/shape.ts`).
    Several places are a layer that appears with the second one.
  - *When a layer arrives the shell says once per account what moved* (`app/shell/layout-news.ts`, `LayoutNotice.tsx`),
    naming the items of the reader's own bar (`usePlaceItems`) - never a silent flip. An account from before this layout
    that already owns a device is told once where everything is; a new account and a guest are told nothing.
  - *What setup switches on is not announced*: a grow started as the claim's last step brings the diary into the bar on
    a page that said so (`expectLayout`, `api/layers.ts`). The layout is recorded as seen only on a page that draws the
    notice (`useLayoutNews(drawn)`), so nothing is recorded on the claim's pages.
  - The step waits for its own form: the grow it makes is read by the claim too, and must not take the question away
    under a form still sending.

## Adding a device
- **A device that measures by itself asks once where it hangs** (Chris, 2026-11-11; `screens/claim/AirStep.tsx`). Adding
  a controller, a fridge module, an AIR fan, a Plantalytix Socket or a LIGHT makes a place for it, and where the account
  owns another place the next page asks "Wo hängt …?": in the air of a place that exists ("ein Klima, eine Kamera, eine
  Wartung" with what stands there) or at a new place. A fan, a socket and a lamp are offered the existing place first, a
  second controller or fridge module the new one, because that is a second climate. The first device of an account is
  asked nothing; a flow opened from a place ("Gerät hierher holen") claims into that place; what hangs on a controller's
  smart socket is never claimed and never asked.
  - *The claim leaves no stray place, and is one write*: the claim itself names the place a fan, a socket or a lamp
    joins (`joinSpaceId`, by `joinOrder`, `screens/claim/steps.ts`), and the server makes a place only for a device with
    a climate of its own or in an account without a place (ADR 0001). The earlier three writes - claim, move, end the
    place the claim made - failed half-way and left "Zelt 2". The question then shows the answer that holds and changes
    it; a new place whose move is refused is taken away again (`hang`, `Claim.tsx`). A flow left at the question leaves
    the device somewhere sensible. The app sends its words for a tent and a fridge along (`spaceNames`), the server
    picks by the type and numbers.
  - *A device that joins a climate is done there*: a fan, a socket or a lamp beside a controller or fridge module is
    asked nothing more; the flow ends on that place's Start with "Zelt: Lüfter hängt jetzt hier". The climate step is
    asked only of a controller or fridge module that is its place's first, and only of an account without a diary; the
    camera step only of a device that can carry one; how alarms reach somebody only while nothing reaches the account.
  - *A place the app names itself* is "Zelt", then "Zelt 2" - "Kühlschrank" for a fridge module - by the rule the server
    numbers by (`numbered`). Name and kind are not asked in the flow. No sentence glues a preposition to a place's name
    ([app-wording.md](app-wording.md#voice)).
  - *Only places the account owns are offered*, and the server refuses a device in a place of another account (ADR
    0001).
  - *Adding a device leaves the bar* (`handle: BARE`, `app/shell/AppShell.tsx`, as editing and ending a place do): a
    cross and "Lüfter hinzufügen · Schritt 3 von 5" over a progress bar, the `h1` of every page of the flow
    (`FlowHead.tsx`). **The count is said once it is fixed**: not before the code is taken and not on "Wo hängt …?",
    whose answer decides what is asked; it is kept in the address (`?device=&ask=&at=&made=`). A step that is not asked
    is neither counted nor drawn nor ticked.
  - *Each step after the code is a history entry*: Back goes one step back, never to the spent code. Every leave steps
    back over the flow's own entries (`steps` in the router state) onto the one the code was read on, so Back after a
    finished claim finds the page the flow was opened from. The cross after the code says where the device hangs.
  - One verb per kind, in the question, the settled step and the toast ("Wo steckt der Plantalytix Socket?" - "Wo er
    steckt"). What explains a step is behind its help button.
  - The claim says a camera as "Terp Cam gekoppelt" or "keine Kamera", never by a fragment of its id, and offers "Terp
    Cam koppeln" only while none is coupled (`camCoupled`, `cameraSaid`). Its steps go on with "Weiter · <noun>".

## Places and rooms
- **A place left empty is never removed by itself** (Chris, 2026-10-08): one with no device, camera or grow says so to
  its owner on its Start, with the way to "Ort entfernen" (`screens/space/EmptyPlace.tsx`): an empty tent between two
  grows is a place somebody still means to use. The one exception is the place a claim made and the device leaves on the
  next page: it holds no history.
- **A place shares devices, a room only gathers places** (Chris, 2026-10-12, after a grower merged a tent controller and
  a fridge module into one place and found the camera under the wrong device and maintenance pausing both). Two devices
  in one place belong together: the camera, maintenance and the alarms are the place's. Devices that merely stand in the
  same room are two places in one room, drawn under its name on Start (`screens/start/rooms.ts`); a device's "Umbenennen
  oder umziehen" sheet can make a new place for it in the room it leaves.
- **"Ort bearbeiten" is the one page of what is done to a place** (Chris, 2026-11-11; `screens/place/EditPlace.tsx` at
  `/spaces/:id/edit`). The ⋯ beside a place's name on Start leads straight to it for a guest who manages the place; for
  the owner it is a list of two rows, "Ort bearbeiten" and "Gerät hinzufügen", so adding a fan to one tent is three
  taps. In this order: the name, the kind - one of six, Zelt, Kühlschrank, Balkon, Trockenbox, Gewächshaus, Sonstiges
  (Chris, 2026-11-13/14; `PLACE_KINDS`, `ui/naming.ts`) - and the room with the page's one button "Speichern" in its
  head; "Geräte hier"; "Wer … sieht"; "… entfernen …".
  - *Name, kind and room are one save*, answered by a toast that names each change and takes all of it back. Renaming or
    regrouping writes nothing into a grow. Without a connection the save fails at once: every write is sent whatever the
    browser believes about the connection (`WRITES`, `api/query-client.ts`), because one held back until the browser
    said "online" left "Speichert …" standing.
  - *A name is unique among one's places*: said under the field while it is typed, and refused by the server alike
    (`name_taken`). Upper and lower case and blanks make no second name (`nameKey`, shared with the server).
  - *A room is a field, and says whom it lets in*: one of the owner's rooms, "Neuer Raum …", or "Kein Raum", asked from
    the second place on and of the owner only. An option carries its people ("Keller · 1 Person sieht mit"), and the
    toast names who sees the place now and who no longer does. **A room exists only while a place stands in it**: taking
    the last place out of a room that has members asks first, naming them, and has no undo. A room is renamed from the
    same field, by a write of its own.
  - *"Geräte hier"* lists the devices and cameras standing there and, for the owner, "+ Gerät hierher holen": a device
    standing elsewhere moves by the device's own sheet, a new one by its code. A device stands only in a place of its
    owner (ADR 0001), so a member who manages the place is offered neither, and for anybody but the owner the device's
    sheet reads "Umbenennen".
  - *A device or a Terp Cam nobody named is called by its kind* and carries the last four characters of its id only
    where two of a kind without a name stand in that one list ("Lüfter · FAN1") - `deviceTitle(device, t, among)` with
    `among` the list the row stands in, `camerasCalled` (`ui/camera-name.ts`) for cameras, the tag cut by `camTag`. A
    device's own page, its card and its sheets name it among the devices of its place (`standingWith`, `ui/naming.ts`).
    A camera that carries its device's name or type has no name of its own (`cameraTitle`).
  - *"Wer … sieht" is one list of everybody who sees the place* (`screens/space/members/Members.tsx`): the owner, the
    place's own guests, and the members of its room tagged "über Keller", each with what they may do and the way out; a
    write goes to the row it is about, the room's included. The links that are out stand under the list; "+ Jemanden
    einladen" opens the ways in, and "Einladung gilt für" changes only what the next invitation is for - this place or
    its room. A role has a toast with undo; a removal names the link it stopped, which of the person's grows stays here
    and who runs it on (`RemoveSheet.tsx`); so does leaving.
  - *Taking an invitation link back cannot be undone* - the server keeps a revoked code revoked -, so "Zurückziehen"
    asks first (`InviteBlock.tsx`). Somebody is added by name only where the reader grows with them already; a name it
    does not know is answered "Mit @mara growst du noch nicht – lade über einen Link ein" (`handle_not_found`). What a
    guest needs and sees is behind the (i) of the invitation sheet (`help.invite`); a link breaks only after a slash,
    never inside its code (`InviteAddress`).
  - A member who may not manage the place is shown the same list at `/spaces/:id/members`; whoever manages it is sent
    from there to the edit page. What needs the owner - the room, the people, the end - is drawn for the owner only; a
    member who may manage edits the name and the kind.
  - **A guest who leaves lands on Start** with a toast that names what was left; Back does not find the page that was
    left, and an old entry of the history leads to Start (`hasLeft`, `app/places.ts`). **A guest whose access ends while
    the app is open is told once** ("Du siehst … nicht mehr"), and every read is taken again; Start then reads "Du
    siehst gerade keinen Ort" until a place is seen again or the app is opened anew (`useLostSight`, `app/places.ts`).

## Removing a place
- **"Ort entfernen" gives everything standing there its own destination** (Chris, 2026-10-13: "irgendwie muss es möglich
  sein, einen Raum, den ich nicht mehr haben will, zu löschen"; 2026-11-11; `screens/place/RemovePlace.tsx` with
  `remove-plan.ts`, at `/spaces/:id/remove`): a select per device, per camera and per running grow.
  - *A tent is kept together.* The place's lead (`leadOf`) goes to another place of the account that fits - one of its
    kind without a climate of its own, else a new place in the same room. Every other device and every camera defaults
    to "bleibt bei <the leading device>" and goes wherever that one goes; giving the lead up hands the lead to the next.
    One new place at most unless the grower asks for more. An existing place is named by its name, "neuer Ort" is said
    only of a new one.
  - **Where the plants stand is never guessed**: a grow has no default ("Wo stehen die Pflanzen jetzt?" - at the new
    place of a device, in another place, in no fixed place, "Grow beenden"), the button waits until every grow is
    answered, and asks again when the device a grow was to go with is sent elsewhere.
  - *It asks once, with everything it will do*: which device moves where, which is given up, which grow ends, under "Das
    lässt sich nicht zurücknehmen."; only that sheet's button writes. **It names everybody who loses sight**: the
    place's guests and, where the room ends with this place, the room with its members. Guests do not block a removal:
    the question is the confirmation, and the server ends their access with the place. The place's own reminders end
    with it and are counted (`fatesOf`, `remove-plan.ts`).
  - *Nothing is left half-made.* The writes are made one after another, and a new place is made only with the move of
    its device into it. A refusal half-way says that the place is not removed yet, what is done and what is still open,
    by name; every answer is kept, and "Noch einmal versuchen" goes on with what is left. Changing an answer asks again.
    After a refusal the page reads everything again (`useEndPlace`), and what an attempt was about stays the page's
    business until it is done or the account no longer holds it (`kept`, `remove-plan.ts`) - a camera follows its device
    out of the list while its own answer ("entkoppeln") is still owed, and was once dropped by the re-read. Each settled
    thing is kept with the place it now stands in (`EndNote.at`), so nothing "stays with" a device that has left.
  - *The toast names where things went*, without undo. The line the move writes into the grow's diary names both places
    by the names the server wrote into it (`values.from`, `values.to`, `movePlants`), because the place left is in no
    list a moment later; a reader from outside is told neither.
  - With a grow the page says that curves and pictures up to today stay with it; without one, that the place's curves
    stay readable wherever they are linked.
  - Only the owner ends a place, and never the last one - that one is Start: its `/remove` says so in a sentence.
