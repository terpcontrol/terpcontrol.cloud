---
summary: How the web app has to behave and look - the principles that hold for every screen and Chris's rules behind them, with one line per topic file (app-ux-*.md) for the details; read before changing a screen, then the file of the area
updated: 2026-12-30
source: Chris's UX rules (2026-09-16 to 2026-12-27, dated where they stand); the redesign session of November 2026 and the walks after it; condensed and split by topic on 2026-12-30
---
# How the app behaves and looks

What a screen owes the grower. This file holds the principles; **read it, then the file of the area you change**:

- [app-ux-navigation.md](app-ux-navigation.md) - bar and rail, the choice of place, Back and the head's arrow, sheets,
  addresses that name nothing
- [app-ux-start.md](app-ux-start.md) - Start: a place's tiles and picture, the status sentence, the lead device, cards
  of several places, Heute
- [app-ux-places.md](app-ux-places.md) - the first start, adding a device, rooms, Ort bearbeiten with members, Ort
  entfernen
- [app-ux-control.md](app-ux-control.md) - Steuerung: targets, light, presets, work modes, lamps and holds, grow plans,
  alarm rules
- [app-ux-devices.md](app-ux-devices.md) - a device's page, offline devices, maintenance, firmware and channels, old
  settings left out
- [app-ux-camera.md](app-ux-camera.md) - the camera page, its films and settings
- [app-ux-grow.md](app-ux-grow.md) - the grow page, starting a grow, phases and climate, harvest, two grows in one place
- [app-ux-diary.md](app-ux-diary.md) - the diary's days and lines, silences, the entry sheet
- [app-ux-timeline.md](app-ux-timeline.md) - Verlauf: ranges, cursor, points, output strips, Anpassen, share links
- [app-ux-account.md](app-ux-account.md) - Ich, Meldungen, tasks, Verwaltung, links and public pages, privacy, sign-up
- [app-ux-states-and-controls.md](app-ux-states-and-controls.md) - in detail: reads, ages, refusals, toasts, asking,
  target sizes, screen readers
- [app-ux-look.md](app-ux-look.md) - shadows, pills, digits, colours by meaning, breaking of names

Wording and vocabulary are in [app-wording.md](app-wording.md); the code (routes, client, shared parts, PWA) in
[webapp.md](webapp.md); the server clock and i18n mechanics in
[webapp-time-and-language.md](webapp-time-and-language.md); colours, type and shape in [ADR 0002, "The
look"](../adr/0002-app-rewrite-frontend-stack.md#the-look-marke-fein); the smart-socket screens in
[smart-sockets.md](smart-sockets.md#in-the-app). Paths name where a rule is implemented (without a prefix: under
`webapp/src/`); the doc comment there usually says more.

**Whose word a rule is**: a rule marked "(Chris, date)" is Chris's decision - do not change it without him. Everything
else was decided by the sessions that built the app (the redesign of November 2026, its critics and the walks through
the whole app, and later tickets) and may be changed for a good reason. The numbered sections keep their numbers: other
documents cite them.

## 1. One design, layers that appear when used
- **No persona or mode selection anywhere; one design for all growers** (Chris, 2026-09-16). The old app's
  Einfach/Experte tabs are gone: what few growers need sits under **Erweitert** beside the thing it is about - a page of
  the device, a fold of the camera's settings, the camera form and the alarm rule (one part,
  `ui/advanced/AdvancedFold.tsx`, its summary a finger high) -, drawn only where one of its items applies ([how an item
  is made](webapp.md#styling-erweitert-small-helpers)).
- **A setting is offered only where it can take effect** (Chris, 2026-10-07): "CO₂ auch nachts" needs a CO2 sensor, and
  on a tent controller a socket paired as `co2` too - a fridge has its own valve (`Tuning.advanced.tsx`). Where it is
  on, the CO₂ target stands beside the night as beside the day (`dosesAtNight`). A lone AIR fan's climates leave out
  germination, since a fan cannot make it dark (Chris, 2026-12-22; `choicesFor`, `PresetSheet.tsx`).
- **Grows without devices and devices without grows are both first class** (Chris, 2026-09-16).
- **Every setting has one place** (Chris, 2026-11-11): what a place is held at is Steuerung's - the light, the targets,
  the work mode, the outputs -, what is the hardware's is on the device's own page - firmware, name and place, sockets,
  Erweitert -, and neither offers what the other holds (it replaces the rule of 2026-10-06 that Steuerung and the device
  list draw the same Erweitert). Start's cards "Zielwerte" and "Alarme" lead to Steuerung with "Ändern ›".
- **The diary is offered from the first day, and the device-only Start stays lean** (Chris, 2026-11-11); a layer that
  appears is said once ([app-ux-places.md](app-ux-places.md#the-first-start-and-layers-that-appear)).
- **No old capability disappears silently**: replace it with an equivalent or decide it away with Chris (Chris,
  2026-10-02, first said of the charts). What was decided away: §11.

## 2. Navigation and the place page
- **Start · Grow · Eintrag · Verlauf · Steuerung**, in that order, each there for what the account has and the session
  may do (Chris, 2026-11-11). From the second place on one choice of place holds for Grow, Verlauf and Steuerung, and no
  page has a switcher of its own.
- **A place is one page**, its Start; a room only gathers places (Chris, 2026-10-12) and has no page. A place is one
  climate and takes one controller or fridge module (Chris, 2026-11-11 and 2026-11-14).
- **A device, a camera and a grow have one page each**; what is done to a place is on "Ort bearbeiten"; every setting of
  the account has one page under Ich.
- **Back undoes what was opened**: it closes the sheet or viewer on top, a tab is no step of it, and a tap beside a
  viewer only closes it (Chris, 2026-12-25).
- **A reader from outside gets the grower's own views** without whatever writes (Chris, 2026-12-24).

Details: [navigation](app-ux-navigation.md), [Start](app-ux-start.md), [places](app-ux-places.md),
[Steuerung](app-ux-control.md), [devices](app-ux-devices.md), [camera](app-ux-camera.md), [grows](app-ux-grow.md),
[diary and entry sheet](app-ux-diary.md), [Ich, Meldungen, sharing](app-ux-account.md).

## 3. Honest states
- **A pending or failed read is never drawn as a fact**; the page keeps its title, says which side failed and offers one
  retry, "Noch einmal versuchen".
- **Claim only what happened**: a device acknowledges no setting, so a save says "gespeichert". **An offline device
  locks nothing** (Chris, 2026-11-11): the page says what it has not been handed yet
  ([app-ux-devices.md](app-ux-devices.md#an-offline-device)).
- **Every refused write says why, under the control that asked**, in the catalogue's words. A partial picture is said as
  partial, a gap names its reason, and machine output is never the explanation.
- **A state is said once and nothing contradicts it**: "Alles im Ziel" never stands over a device that dries, is held by
  hand or is silent. A repeat is counted, not stacked, and amber is for what needs a person.

Details: [states and controls](app-ux-states-and-controls.md#waiting-failed-and-stale-reads).

## 4. Every value carries an age
- **Live under 2 min, stale 2-10 min, offline after 10 min; old values are dimmed, never hidden** (Chris, 2026-09-16;
  `VALUE_AGE`, `shared-types/src/v1/value-age.ts`). A screen may age the server's verdict, never freshen it.
- A silence is dated wherever it is a sentence ("Offline seit 10:19"), there is one freshness clock per screen,
  countdowns round up and elapsed ages floor, and a reading is judged as it is written.

Details: [ages and verdicts](app-ux-states-and-controls.md#ages-and-verdicts).

## 5. Controls
- **A control the reader may not use is absent**, not disabled or refused after the tap; the demo is the exception,
  shown every form and saving none (Chris, 2026-11-30). Offer only what the reported hardware can do, and draw no
  control that goes nowhere.
- **Every write is answered** by a toast that names what holds now, with "Widerrufen" where taking it back is real; it
  writes back only what that save moved. **A figure outside its range is refused, never clamped.**
- **What has side effects asks first and says what it does** - except "Wartung · 15 Min", whose tap comes from the hand
  on the zip. Germination and drying start and end only with their climate preset; a phase without its climate writes no
  device.
- **No typed input is lost unasked** (Chris, 2026-12-22), and **no long press, anywhere** (Chris, 2026-10-21/22).
- **What a finger is offered is 44 px high**, 36 px in a dense row. Nothing is explained above a control: the help
  button carries it.

Details: [states and controls](app-ux-states-and-controls.md), [Steuerung](app-ux-control.md),
[maintenance](app-ux-devices.md#maintenance-restart-firmware), [phases](app-ux-grow.md#phases-and-their-climate), [entry
sheet](app-ux-diary.md#the-entry-sheet).

## 6. Help texts
- **The app explains itself: every term (VPD, phase, stage, preset, plan, maintenance, share window, …) and every
  complex control gets a help text, in every language of the app** (Chris, 2026-09-24).

Details: [help instead of sentences](app-ux-states-and-controls.md#help-instead-of-sentences).

## 7. Verlauf, day and night
- Verlauf is the one page of curves (Chris, 2026-11-11), its whole view in the address, and it **keeps every capability
  of the old charts** (Chris, 2026-10-02). A chart is not finished until it states a number; a point is the mean of its
  window with its lowest and highest sample; every dot is a point of the answer.
- **Not every mode has a day and a night** (Chris, 2026-10-03): drying, germination and 24 or 0 h of light are one band
  without night shading. Screens follow the server's held/settling answer instead of assuming day and night.

Details: [app-ux-timeline.md](app-ux-timeline.md).

## 8. Steuerung and work modes
- Day and night side by side, no switching (Chris, 2026-10-03). A preset is taken in its sheet and names itself until a
  target is changed by hand (Chris, 2026-11-14). Betriebsart is the first card over the climate, off among its modes
  (Chris, 2026-12-16). Keimung is dark, Sämling has light, on every device (Chris, 2026-10-03).
- Every state away from the standard day and night is said where it is seen, with the one way out beside it, and alarms
  must reach the grower.

Details: [app-ux-control.md](app-ux-control.md).

## 9. Look, beyond ADR 0002
- Every colour, size, radius and spacing step is a token; a screen counts as done once it is checked in dark and light,
  at phone (320 px) and desktop width, and in every language.

Details: [app-ux-look.md](app-ux-look.md).

## 10. Privacy in the app
No location, no comments, no feed, no directory (Chris, 2026-09-16). The handle is the only name others see, and what
shared views hide is on by default (Chris, 2026-10-08). Details:
[app-ux-account.md](app-ux-account.md#privacy-and-signing-up).

## 11. Left out on purpose
Testmodus, Beta-Funktionen, the free day length, the global expert switch, the linear day/night transition, "no CO₂ at
sunset", the fridge's dehumidifier tuning, alarm cooldown seconds and the old charts' presets (Chris, 2026-10-02) - ask
Chris before bringing one back. Reasons and what was kept:
[app-ux-devices.md](app-ux-devices.md#settings-of-the-old-app-kept-and-left-out).

## 12. Screen readers
The app has to be usable by somebody who cannot see it, above all the place's current state and Steuerung (Chris,
2026-10-15, asking for a screen-reader check of both). A verdict is in words and never in the colour alone, focus never
falls to the body, live regions stay mounted and carry no ticking age, a sheet makes the page behind it inert. Details:
[screen readers and the keyboard](app-ux-states-and-controls.md#screen-readers-and-the-keyboard).
