---
summary: A device in the web app - its page, renaming and moving, giving it up, what an offline device is and is not told, maintenance and restart, the firmware card and update channel, Erweitert and the old settings left out on purpose; read before changing screens/devices
updated: 2026-12-30
source: Chris (every setting one place, 2026-11-11; the update channel as a draft, 2026-12-24; installed versions, 2026-12-26; an offline device locks nothing, 2026-11-11; old settings left out, 2026-10-02 and 2026-10-06); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/screens/devices/**
---
# A device: page, offline, maintenance, firmware

Part of [app-ux.md](app-ux.md). Steuerung and its outputs are in [app-ux-control.md](app-ux-control.md), a smart
socket's page in [smart-sockets.md](smart-sockets.md#in-the-app), the claim in
[app-ux-places.md](app-ux-places.md#adding-a-device).

## The device's page
- **A device has one page** (`/devices/:deviceId`, `screens/devices/DevicePage.tsx`), reached from its card: the pill
  that dates it - how it is heard is said once, there -, under the name where it stands and what its regulation is away
  from, the firmware card, maintenance and restart, then rows - Umbenennen oder umziehen, Steckdose koppeln (with the
  count), Erweitert, Technische Details, Gerät abgeben - each a page under the device's (`/advanced`, `/details`) or a
  sheet.
  - *Regulation is switched back on by one block* (`ControlOff`, `screens/control/ModeCard.tsx`), which a leading
    device's page mounts above its rows while regulation is off; it is switched off on Betriebsart's card. A switch-off
    stored for a device nobody heard is said as Steuerung says it, in amber: "Regelung aus gespeichert um 16:07, noch
    nicht am Gerät" (`offNotTaken`, `notTaken`, `screens/control/rows.ts`).
  - *A build is named by the day it was made*, the one thing about it a grower can compare, and by its hour as well
    where the device's list holds another build of that day (`buildDay`, `screens/devices/firmware-builds.ts`): "vom 12.
    Nov 14:46" beside "vom 12. Nov 13:12". The hour stands where the year stood while the year is this one, since the
    words are a button's too. The card, Steuerung's card, the update either offers and the list a build is picked from
    say it through one function (`madeOn` of `useFirmware`).
  - *"Wartung · 15 Min" and "Neu starten" stand side by side wherever both names fit a line each* (`DeviceActions`, on
    this page and on Steuerung's card).
  - **A device's smart sockets are listed twice and no third time**: as rows under their device on Steuerung and under
    Ausgänge. The device's page counts them and pairs another (`PairSocketRow`, `SocketSheets.tsx`), and
    `/devices/:id/sockets` is no page.
  - **What Steuerung offers, the device's page does not offer again**: only a device that is not the place's climate
    draws its own settings there (`OwnSettings`, `screens/control/OwnSettings.tsx`), and under them rows that open
    Steuerung's pages with it unfolded (`controlPath(spaceId, page, { device })`): Kurven dieses Geräts, Alarme,
    Grow-Plan, Ausgänge, each by the test its page lists a device by (`PageRows`). An AIR fan gets no Ausgänge row - its
    speed is its own control on this page. Maintenance, a restart and an update are the exception, on the card of the
    place's own device and on every device's page alike: they are done to the hardware, and the card is where a hand
    reaches first. A reader who may not manage reads the facts and is offered no row he cannot use.
- **A device is renamed and moved on one sheet with one button** (`DeviceSettingsSheet.tsx`; a critic moved a device by
  brushing a chip). Nothing is written before the button: the field holds the name somebody gave (empty, with the name
  every screen shows as its placeholder, for a device nobody named), a place chip only chooses, and the button reads
  "Speichern" or, once another place is chosen, "Umziehen". Before the move the sheet says what goes with the device -
  the camera it answers for, which the server moves, and its smart sockets: "Zieht mit um: Kamera … · 3 Steckdosen". The
  toast names what changed, with "Widerrufen", which writes back what stood there; a move into a place made in the same
  breath ("+ Neuer Ort") offers no way back, since it would leave the new place behind empty. What a move does to the
  readings is behind the (i) (`help.deviceMove`), what an empty name means behind the other (`help.deviceName`).
- **A device's name is unique in its place**: refused under the field from what the page holds and from the server's
  409.
- **Giving a device up names what goes with it, and only what there is** (`Release.tsx`): its grow plan where one is
  stored, its alarms, and every camera read through it by name, an RTSP camera as much as the Terp Cam, since the server
  lets them all go. "Weiter" waits for that to be read; where it cannot be, the sheet says so with the retry and what
  may go too, and the device can be given up all the same.

## An offline device
- **Claim only what happened.** A device acknowledges no setting, so a save says "gespeichert" and never that the device
  took it or that it was sent. **An offline device locks nothing** (Chris, 2026-11-11): the cloud hands it the stored
  settings when it next connects, and until then the page says what it has not been handed. **This holds for every
  setting of a device, whatever panel sets it** - targets, light, a socket's switching, fan speeds, the work mode,
  Erweitert: one save path answers them all (`useSaved` and `useSettings`, `screens/control/climate/saved.ts`).
  - *A block says it in one amber note* (`PendingNote`, `climate/Pending.tsx`): a single setting as the sentence -
    "Temperatur am Tag: 24,0 °C gespeichert um 14:31. Am Gerät gelten noch 25,0 °C, bis es wieder online ist." -,
    several as their count, which unfolds each with what the device still holds; the values keep their amber mark. A
    setting behind a row stands in that row's line, and what nothing else on Steuerung says as a count on the device's
    card. Control switched off while the device was silent is such a setting: the cards stay until it has taken it.
  - **The place's own page shows what the device holds**: its tiles, Zielwerte, light and mode are read from the
    device's document with `pending` put back (`asHeld`, `screens/start/held.ts`), and what is stored stands under them
    in the same note (`climate/pending-items.ts`, `devices/said-settings.ts`) - a tile naming the stored 25 °C said that
    of a tent still kept at 24.
  - All of it is `pending` of the device's live read ([read-models.md](read-models.md)) and nothing else: where the
    cloud does not know what the device holds, the page says only that it takes it over, and in the first ten minutes of
    silence nothing is said.
  - Only what needs the device listening waits, `aria-disabled` with one sentence: maintenance, a restart, an update - a
    build picked by hand included -, "Finden", pairing, changing and removing a socket; the hold of an output is not
    drawn at all, and one sentence says why (`DeviceActions.tsx`, `Firmware.tsx`, `SocketPage.tsx`, `SocketSheets.tsx`).

## Maintenance, restart, firmware
- **"Wartung · 15 Min" is the one thing with side effects that asks nothing** (decided 2026-11-12): one tap starts a
  quarter of an hour - no sheet and nothing to read first, because the hand that taps it is on the zip. While the window
  stands the same spot says until when and carries "Beenden" and "Verlängern" (another quarter of an hour), and the
  status sentence that says so leads there (`MaintenanceControl`, `Maintenance.tsx`). Under Alarme the same control
  stands while a window runs or settles - never offering a start, naming both ends ("Wartung bis 15:59", "bis 16:09 kein
  Alarm auf diesem Gerät").
  - It is started on Start and with the device and nowhere else (Chris, 2026-11-11): on Start it parks every device of
    the place, since a window on one device would ring as the door opens, and says so where a device was not there to
    hear it; on a device's card and page it parks that device. Neither an alert's card nor the entry sheet starts one.
  - Start, end and another quarter of an hour are each answered by a toast that says until when the window now holds and
    whose "Widerrufen" puts the window back as it stood, one just ended to its minute. A device that was not there to
    hear it gets no toast; the control says so.
- A restart and a build installed by hand are asked first and answered by a toast once the server took them ("Neustart
  angefragt · …"); neither can be taken back. A restart a device was not there to hear keeps its sheet open and says so.
- **The firmware card** (`Firmware.tsx`): one switch says whether the device updates itself, the channel is chosen only
  while it does and a version only while it does not. **The switch off is the old app's channel "Manuell"**: the select
  holds the release channels only, and no second control names `manual`. Switched off, the card offers
  "Firmware-Version" with every build the server offers this reader and "Installieren …"; where the stable channel's
  build is newer than the one the device runs, the card says so with "Jetzt aktualisieren", and Steuerung's card of the
  place's own device with "Update vom …". A device that follows a channel is offered neither: the rollout hands it its
  builds.
  - **A channel is saved, never switched on the tap** (Chris, 2026-12-24): the rollout starts the channel's build on the
    device within seconds, an older one included. The switch and the select are therefore a draft; under them stands
    what saving it changes against the build that runs ("Was du bekommst" / "Was du verlierst" with the notes, or that
    nothing changes), then "Speichern" and "Verwerfen", and leaving the page asks (`LeaveGuard`). Its toast has no
    "Widerrufen", which would install another build unseen. "Firmware-Version" stands in the draft as soon as the switch
    is put off, on the build that runs, and "Speichern" sends switch and version in one (Chris, 2026-12-24, missing it
    there). A channel whose build could not be read is not saved; switching off needs no build and always is.
  - **What was installed stands at the card's foot**, "Installierte Versionen", folded at first (Chris, 2026-12-26;
    `FirmwareInstalls.tsx`): the diary's lines of finished updates, ten at a time, each a version and "Was sich geändert
    hat" against the version before it. Every reader of the card has it, also one who may not change the firmware.

## Settings of the old app: kept and left out
Left out on purpose (Chris, 2026-10-02; still absent on 2026-10-08) - ask Chris before bringing one back:

- Testmodus: switching outputs by hand can damage the compressor (its old address leads to Steuerung).
- Beta-Funktionen and the free ("floating") day length, which never worked; the global expert switch.
- The linear day/night transition, "no CO₂ at sunset" and the fridge's dehumidifier tuning as settings: the server
  writes them for a fridge (`server/src/modules/device-protocol/class-rules.ts`); a tent controller keeps its own.
- Alarm cooldown seconds and the extra log message per alarm; the old charts' presets
  ([app-ux-timeline.md](app-ux-timeline.md#anpassen-table-and-messwerte)).

Everything else the old expert mode offered is kept (Chris, 2026-10-06): under a device's Erweitert (the
`*.advanced.tsx` files) the maintenance light, the Kompressor-Pause (at least 240 s), light ramps and sensor factors; a
fridge's fan levels under Steuerung › Ausgänge; the update channel and a pinned version on the firmware card; the alarm
sheet keeps the webhook templates.
