---
summary: The camera page in the web app - picture, day slider and its address, films, settings, an uncoupled camera, which picture stands for a place; read before changing screens/camera
updated: 2026-12-30
source: Chris (the picture opens large and the picture of a place now is its newest, 2026-11-30; no plain caption, 2026-11-26); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/camera/**
  - webapp/src/ui/StillStamp.tsx
---
# The camera page

Part of [app-ux.md](app-ux.md). How stills and films are made and deleted: [camera-pictures.md](camera-pictures.md); the
device side and a camera's health: [terp-cam.md](terp-cam.md#health-diary-app).
- **The camera page** (`/cameras/:cameraId`, `screens/camera/CameraPage.tsx`): the picture with the grow's name, its day
  and the picture's moment on it; under it one picture per day of the grow running there, as the diary heads that day
  (`screens/camera/days.ts`) - the slider rests only on days this camera pictured and is not drawn where there is no
  second one; the films as four chips and one button that plays the newest of that kind - of a phase or a grow the film
  that begins with it - or, for whoever may manage, makes it (`Films.tsx`, `film-spans.ts`), with "Jetzt ein Bild"
  beside it; then rows to the curves of the day shown, the diary, a film of one's own, all films, the camera's settings
  and "Bilder löschen" (for `manage`), each only where its target exists. Two columns from 1280 px. A day's stills are
  not scrubbed here: the day's film and Verlauf's cursor show them.
  - *The picture opens large* (Chris, 2026-11-30: there was no way to see a still bigger than the frame): the whole
    frame is a button with a mark in its bottom-left corner, and it opens the shared `PictureViewer` on the picture
    shown - today's or the slider's day - at full resolution, named by its grow, day and moment.
  - *The day the slider stands on is part of the address* (`?day=`, the grow's day number): a reload, a link and the way
    back find it. It is written onto the entry the page stands on, not by a navigation - a navigation, also a replacing
    one, renews the entry's key, by which `ui/kept.ts` and `ui/sheet-back.ts` find what belongs to it - at most every
    150 ms, and again when Back out of a sheet lands on the page's first entry. A day the grow has not reached is today,
    and is taken out of the address.
  - *"Im Tagebuch zeigen" opens the grow's diary on that day* (`/grows/:id?day=`): its week stands open, the weeks
    before are read until they hold it (`useReadBackTo`, `screens/grow/diary/read-back.ts`), and its card is brought
    into view once per history entry.
  - *A film asked for is followed by its own row* while it renders; once it plays it is the film of its kind, and the
    button plays it. Until then the film it replaces plays, and the rest is not offered a second time. Where retention
    has deleted pictures of the film, no rest is offered; a line says that it is kept and where newer pictures are
    filmed. A failed film's row under "Alle Filme" offers "Noch einmal versuchen" where another try can help. One the
    server refuses - a span whose every picture was taken in the dark - is said under the buttons
    ([camera-pictures.md](camera-pictures.md)), or in the sheet it was asked for in - the composer, the list of films -
    until the next change there, and not again on the page once that is closed (`FilmRefused.tsx`).
  - *The settings are one sheet with one Save* (`CameraSettings.tsx`). Fields, switches and the stream's Erweitert are a
    draft, a value put back leaves it, and closing with something unsaved asks first. What changing a stream's address
    keeps - the login left empty, the pictures, the films, Premium - and that its password is never sent back stand
    behind the help beside "Adresse ändern" (`streamChange`). Taking the camera off the account is asked there.
  - *Every write of the page is answered by a toast*; "Jetzt ein Bild" says "Bild wird aufgenommen …" and then of when
    the picture is, and one that could not be taken is said under its button. The button is held (`aria-disabled`) while
    the device the camera is read through is not live. **A device that is late is said once, in the pill**: "wartet auf
    <Gerät>", and the held button points at the pill (`aria-describedby`); an offline device keeps its offline box.
  - The picture's time is the stamp in its corner (`StillStamp`); its caption says only what makes it not the newest
    ("letztes Bild von …") and no plain "Bild von 18:17" (Chris, 2026-11-26). While a film plays its button is a quiet
    "Film schließen", not the primary.
  - *A figure out of its range is said under its field* ("Bild alle" 30 to 3600 s) once the field is left, and
    "Speichern" waits for it; the range is the server's (`STILL_INTERVAL_SECONDS`).
  - *A camera taken off the account keeps its page* for its pictures, films, curves and diary. The pill says "entkoppelt
    seit <Zeit>" in the offline grey, and nothing that asks something of the camera is offered - a picture now, the
    settings, the weekly mail -, nor is it said to wait for its device. Films it still makes
    ([camera-pictures.md](camera-pictures.md#timelapses-timelapseservicets)).
  - *Adding one from a place carries the place along* (`?space=`), and the answer of the stream test is brought into
    view: it stands under the form, below a phone's screen.
- **A picture meant to show the plants is a lit still**, picked by the server: for a day of the diary the one nearest
  midday, for a grow's card its cover first. **The picture of a place now is its newest**, lamp on or off - Start, the
  place cards and the camera page (Chris, 2026-11-30): a fridge drying keeps its lamp off for weeks, and the newest lit
  one standing in ("Licht aus · Bild von …") read as a camera that had stopped.
