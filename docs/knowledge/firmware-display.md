---
summary: The device's display, knob and menus - what blocks the loop task and the rules for code that waits on the network, drawing and text limits, the three languages, the phone form, the menu redesign of December 2026 with Home, the act lines and the grow cards; read before changing a screen, a text or a menu of the firmware
updated: 2026-12-30
source: moved out of firmware.md on 2026-12-30; Spanish on the display (2026-12-24); the device menu redesign (Chris, 2026-12-16), its grow cards (Chris's answers of 2026-12-16) and on every type, the controller regrouped like the fridge (Chris, 2026-12-17), Home's cards and no action on a lone press (Chris, 2026-12-17); the knob that did nothing for seconds, measured on the development fridge (2026-12-12); the network task (Chris asked for it, 2026-12-17, after the knob work showed what blocks the loop task); Chris (decisions 2026-07..11); agent sessions and PR descriptions 2026-05..10, #145; checked against the code on 2026-10-08 and 2026-12-30
paths:
  - firmware/lib/fghmi/**
  - firmware/src/busyui.*
  - firmware/src/cardhome.*
  - firmware/src/devicemenu.*
  - firmware/src/grow.*
  - firmware/src/growui.*
  - firmware/src/language.*
  - firmware/src/ui.*
---
# Firmware display, knob and menus

What the code does not say about the screens of the devices with a display. The rest of the firmware is in
[firmware.md](firmware.md); what the server sends for the grow cards is in
[device-protocol.md 8.7](../device-protocol.md#87-grow).

## The knob and the loop task

- Growers reported the knob doing nothing for 1-8 s, the display frozen, then catching up or the steps lost - less
  often in mode `Aus`. Cause (measured 2026-12-12 on the development fridge with a measurement build that timed each
  part of a loop pass and logged passes over 200 ms): the encoder was **sampled once per pass of `loop()`**, so every
  pass that blocked froze it, the quadrature states it missed were steps lost, and `UserInterface` kept one action per
  100 ms tick, so even a quick turn on a free loop moved one entry per tick.
- What blocked the loop task, measured (before the network task took the MQTT client and the socket HTTP over): a `tunnel_write` to a host that does not answer - `WiFiClient::connect()`
  inside the MQTT callback, 3 s each, every few minutes on the development fridge; smart-socket HTTP, 0.2-0.7 s per
  command to a healthy Tasmota, up to 3 s connect plus 3 s read for one that does not answer, the sockets one after
  another until the 2 s budget is spent; the camera stream check (`terpCamTickStream`), 0.35-1 s per pass for about
  40 s every 5 min, only while the display is dark - so it delayed the turn that wakes it; MQTT publishes, 20-270 ms
  each here and up to ~10 s on a congested uplink (`WiFiClient` write retries). `ui.loop()` itself takes ~26 ms every
  100 ms: the whole frame goes over I2C, dark or not.
- Why `Aus` helps (code reading): its branch zeroes every output and reports constant socket targets (`running`
  false), so the sockets get only the periodic resend - none of the commands a change of heater, dehumidifier, light
  or CO2 target sends at once (CO2 at 1 s spacing), and no socket-table publish on such a change.
- The fix: both encoder pins interrupt on every edge and the decoder runs in the ISR (IRAM, table in DRAM: the GPIO
  ISR service is installed with `ESP_INTR_FLAG_IRAM` and runs while the flash cache is off); `loop()` samples once
  more per pass in case an edge interrupt is missed. `UserInterface` counts steps (`step()`, capped at 20) and applies
  all of them on its tick, then draws, so the screen shows what the knob just did. And `busyui`
  (`src/busyui.h`): while the loop task is inside a call marked `fg::busyui::Blocking` - `httpGet()`,
  `delayWithWatchdog()`, the camera's and the sockets' LAN probes - a task of its own applies the counted steps to the
  screen on top and redraws it, after 100 ms and then every 100 ms. Presses wait for `loop()`: opening or closing a
  screen from another task is not safe. The lock the loop task holds everywhere else keeps the two apart.
- Since the network task (see [Connection and recovery](firmware.md#connection-and-recovery)) the MQTT publishes, the tunnel
  connect and the socket commands of a control pass no longer run on the loop task; what the keeper still covers
  there is the camera stream check, the LAN searches, the Wi-Fi reconnect and the cloud commands that talk to a
  socket or a camera.
- **Rules for code that waits on the network:** mark it with `fg::busyui::Blocking` - on the loop task the keeper
  draws meanwhile, on the network task the lock goes to the loop task. A marked call touches none of the shared
  state and must not push, pop or change screens; code that holds a reference into the shared state across one has
  to expect it changed (the socket sync checks `smart_sockets_epoch`). A call made from a screen's own action, inside
  `ui.loop()`, gives nothing up. `draw()` and the knob's `next()`/`prev()` must stay free of side effects beyond the
  screen's own state - the keeper calls them from its task.
- **The keeper's stack is 6 KB** (`busyui.cpp`), and everything a screen draws runs on it: `draw()`, the row values
  of a `SelectMenu`, the header's status. No `printf("%f")` there - newlib's float formatting alone takes about
  1.5 KB; numbers go through `fg::formatNumber()` (integer arithmetic, decimal comma in German and Spanish). A stack overflow
  was the first suspect when the redesigned fridge crash-looped (2026-12-16); the cause was the copy below, but the
  formatter and the larger stack stayed. A build with `FW_SERIAL_CONSOLE=1` logs `[busyui] stack left` whenever the keeper comes closer to its limit than before; the redesigned fridge used about 1.8 KB of it while
  drawing Home during an OTA download. 4 KB would do today; 6 KB keeps room for screens to come, and the heap has
  plenty (about 140 KB free with TLS up).
- **`UserInterface::push<T>(args...)` copies its arguments.** A screen that needs its controller takes a pointer:
  `push<Dashboard>(*this, ui)` copied the whole `FridgeController`, and the copy's destructor freed the SHT driver the
  real one still used - a boot loop on the development fridge (2026-12-16). `AutomationController` is non-copyable
  since, so the compiler refuses that mistake.
- What is not covered: blocking that is not marked - an I2C sensor read (~20 ms), anything new nobody marked - still
  freezes the display for as long, but loses no step.
- To measure again: time each part of `loop()` with `esp_timer_get_time()` and log the passes over a threshold with
  their parts. That instrumentation costs ~1 KB of flash and is not kept in the firmware; build it into a measurement
  build only.

## Drawing, texts and screens

- OLED 128x64, 6x8 font, 21 columns, text wrap off (an overlong line is cut at the edge, not wrapped over the next
  one). A screen sets its own idle blank-out with `MenuItem::idleTicks()` (default 30 s); screens that send somebody
  off with a phone stay lit for 3 min.
- Every screen of the redesign starts with `fg::drawHeader(title)`: the title, then the status icons from the right
  (WiFi and, while WiFi is up, the cloud - neither on a device without WiFi - and a wrench during maintenance), a rule
  at y = 9. A title gets 16 characters next to all three icons, 21 without any. `SelectMenu` shows five rows of 10 px
  below it, the selected one lit across the width; labels start at x = 11 if any entry has an 8x8 icon (`ICON8_*` in
  `icons.h`), else at x = 1 (the back row's arrow does not count); a row may show its current value at the right edge, for which the label is cut down to
  no fewer than 9 characters, or the value is left out. A scroll bar takes the right 3 px past five rows.
  `SelectInput` lists four options and ticks the one in force (`markCurrent(false)` for a question rather than a
  setting).
- The display speaks English, German or Spanish. Every on-screen text is a row `TEXT(KEY, "english", "deutsch", "español")` in
  `lib/fghmi/texts.def`, shown with `fg::tr(Text::KEY)`; a row needs a column for every `fg::Lang`, so a new language
  makes each row that misses it a compile error. Keys are enum names and break on a macro of the same name - build
  flags such as `MQTT_PORT` and framework macros such as `LIMIT` - so such a key gets a suffix (`MQTT_PORT_LABEL`).
  Serial output, cloud log keys, socket role ids and units stay English. The language is a
  device setting in NVS (`ui_lang`), not part of the cloud settings document. A device asks for it at boot only when
  neither a language nor WiFi is stored, so a device that updates keeps English without being asked; `Settings` -
  `Language` changes it later and rebuilds the main menu, because menus copy their labels when they are built.
- The display runs the GFX font in CP437 mode (`cp437(true)`). German letters are the byte macros `L_ae`, `L_oe`,
  `L_ue`, `L_AE`, `L_OE`, `L_UE` and `L_ss` spliced between literals (`"zur" L_ue "ck"`): a hex escape inside a literal
  would swallow the hex letters after it, and UTF-8 in the source would print as two wrong glyphs. Spanish has its own
  (`L_aa` for á, `L_nn` for ñ and so on, `lang.h`); CP437 lacks Á, Í, Ó and Ú, which are written without their accent.
  Limits for a translated text: 19 characters in a select menu with icons, 21 without, one less each once it scrolls (more than five
  rows); 19 for a `SelectInput` option, 10 for a value in
  size 2, 21 per line elsewhere, at most 4 lines in a `TextDisplay`; format strings keep the English placeholders in
  the same order.
- The phone form behind `change server` - `use mobile phone` is unauthenticated (whoever reaches it can point the
  device at any server, and so any firmware), so it listens only while that screen is up, at most 10 min, and refuses
  the POST otherwise. The new server outlives a reboot without being stored: registering ends in an OTA of that
  server's build ([device-protocol.md 3.1](../device-protocol.md#31-post-deviceregister)).
- Network names are trimmed, passwords never (one may end in a space; the page warns instead). The setup AP is
  `TERP_` and six characters from 0-9 and K-P, not hex (`randomSsid()` adds `'A'` to values over 9), the DHCP
  hostname `terpcontrol`; `custom_mqtt_id` still defaults to `plantalytix`, because a grower's own broker may name it
  in an ACL.

## Device menu: the redesign (December 2026)

- Started 2026-12-16 because the menu looks outdated and is hard to use: one flat list of up to 20 entries on a
  fridge (`initSettingsMenu`, `src_hwtype/fridge/fridge.cpp`), maintenance invisible on the dashboard and ended by
  turning to 0, "(UTC)" in the time labels, the gear icon on five entries, value editors that show no old value and
  cannot be cancelled. Wanted on top: while a grow runs, diary entries and ticking tasks from the display, and
  maintenance on and off as quickly as now or quicker. The fridge is the reference device (screen and knob over USB,
  [testing-real-devices-and-data.md](testing-real-devices-and-data.md)).
- Three directions were drafted: **A** "Karten" (Home is a carousel of cards - Wartung, Klima, Grow, Aufgaben,
  Eintragen, Menü), **B** "Grow-Begleiter" (while a grow runs Home is the grow with one action line), **C**
  "Aufgeräumt" (the list menu kept, five groups, values in the rows, cancellable editors, long press on the dashboard
  for maintenance). Chris, 2026-12-16: he likes **A and C**, not B.
- Decided (Chris, 2026-12-16): C is the base for every device; A's grow cards are a layer that appears on Home
  only when the server has pushed a running grow. Phase 1 is C alone, firmware only, on the fridge first. Without a grow, without the cloud or on an older server,
  Home behaves exactly as C. The reason: many devices never see a grow, and for a device run without the cloud the
  display is its only interface, so C has to be a complete menu on its own (internal notes say how many; they stay
  out of here). Offline devices also need a time zone setting on the device, since only the cloud could tell them
  the owner's offset and drop "(UTC)".
- The grow part extends the protocol additively: the device announces `grow` in `caps`, the server sends the
  `grow` command, the device answers with `act:` lines on the `log` topic
  ([device-protocol.md 8.7 and 6.4](../device-protocol.md#87-grow)).
- **Phase 1 as built** (fridge, December 2026). Gestures everywhere: turn = choose or change, press = do or save,
  **long press = back** (menus and editors cancel; `MenuItem::requestBack()`, popped by `UserInterface::loop()`). Any
  key on a dark display only wakes it, a long press too (it once woke and acted, until Chris's rule below). After 2
  min dark the first screen over Home is closed if it says `collapsible()` (menus, editors, the sheets that only ask)
  and Home, once it is on top again, drops its cards (`backToStart()`); a submenu deeper down stays as it was left
  (Chris, 2026-12-17). Editors show the value in size 2, "bisher …" beneath and their hints; the maintenance sheet
  (`lib/fghmi/maintenancesheet.*`, reusable by the controller) opens with the minutes highlighted black on white -
  those left while a window runs, else 30 - and turning sets them in steps of five from 120 down to "aus"; a press
  starts a window of that length from now (a running one untouched stays as it is, the figure following it and the
  hint saying "Drehen: ändern") or at "aus" ends the running one, logging exactly as before (Chris, 2026-12-17: the
  same from the Wartung card and the menu row). The fridge's Home has the readings large, the targets in force, CO2
  and the light, and a lit "Wartung · n Min" bar (arrows at its ends) while maintenance runs; the menu is Wartung / Klima und Licht /
  Zubehör / System, with the settings the work mode has and their values in the rows. Plug, fan and light keep their
  lists and got the new widgets, icons and back rows; they have no maintenance mode at all.
- **The controller as the fridge** (Chris, 2026-12-17): the controller's regrouping - the C menu, the maintenance
  sheet, Home with cards - is done now, in #302, rather than in a later phase; plug, fan and light, which never had
  a maintenance mode, keep their Home and menu plus the grow cards. What both share lives outside the types: `src/cardhome.*` is Home with its row of cards (each type says what
  its mode regulates and draws the top of Home), `src/devicemenu.*` the light window, the day/night editors and the
  System menu. Germination and drying keep no day (`checkDayCycle` holds them at night), so on both they
  have no Tag/Nacht cards and their menu edits the night's targets as "Temperatur" and, in drying, "Luftfeuchte" -
  the old list, and the fridge's until 2026-12-22, offered a day humidity in drying that nothing read. Home shows a humidity target only where the mode
  dehumidifies (`small`, `dry`), as the fridge's does: in `temp` and `breed` only a humidifier socket holds one, and
  in germination the server writes a night humidity of 0 while the humidifier rests (ADR 0007), so "Ziel 0%" would
  mislead (independent review of #302, 2026-12-17). CO2 appears only with a CO2 sensor, as before.
  The old Home kept a pointer to a local `dummy_co2` for a controller without a CO2 sensor; the new one reads the
  controller itself.
- **Home and its cards** (Chris, 2026-12-17, replacing the quick-access line of 2026-12-16): the fridge's Home - and
  the controller's, the same code - stands
  in the middle of a row of full-screen cards for the everyday jobs. To its left Tag, Nacht, Licht as far as the mode
  has them; to its right Wartung (one turn away, always), then Aufgaben (while any is open), Eintragen and Grow once a
  grow is pushed. Each side ends at its last card, where turning on does nothing, and nothing wraps around - neither a
  ring nor a row that flips between Home and its first card (both confused); the arrows at the bottom edges show only
  where a turn leads. A press opens the card's screen (Wartung: the maintenance sheet, minutes highlighted), which
  closes onto Home rather than the card - else a button that presses itself would repeat the card's action for good
  after one turn; a long press goes home, and the cards go when the menu does, after 2 min dark. On Home a press opens
  the menu and a long press does **nothing**: the device may press its own button by accident, so no press or long
  press alone, however often repeated, may reach an action - every action needs a turn first. Hence the menu opened
  from Home starts on "zurück" (repeated presses go Home - menu - Home), and a dark display takes every key only as a
  wake-up.
  The Licht card and the menu's Licht row read "24 h" for a light that never goes out - the cloud writes both times
  past a day for it (`ALWAYS_LIT_FROM`), which the times would show as "07:00-07:00" - and "0 h" for one that never
  comes on, counted as `daySecondsOf` in `shared-types/src/v1/day-night.ts` does (Chris, 2026-12-17).
  The same rule holds every menu, on every type (Chris, 2026-12-17: "fix the open points too"): a `SelectMenu` with
  a back row stands on "zurück" when it opens and goes back there once a row was used (`SelectMenu::enter`), so a
  press alone only ever goes back and every row - a setting, a pairing, a scan, the setup hotspot, the restart -
  takes a turn of its own; no caller positions a cursor after a rebuild any more. Behind that, a press that changes
  nothing writes nothing: each type's `saveAndUploadSettings` (the fan's `saveAnduploadSettings`) skips a document
  equal to the stored one (`saved_config`, set at boot and on each stored cloud config - so saving the same value
  no longer pushes it to the cloud again either), Sprache, Zeitzone and the daily restart write only a changed
  value, a clock set unchanged keeps its seconds, and a mode picker that cannot show the mode in force (the plug's
  watering, a mode the firmware does not know) ticks none and keeps it on a press without a turn instead of turning
  it into the first one, "aus" (the callback asks the picker's own `MenuItem::changed`, which only a turn that moved
  the value sets; a turn back to "aus" is a deliberate choice and is saved). The fan stores a menu edit in its
  `config` document (merged, so what only the cloud sets stays); the per-key values it wrote before were read by
  nothing (and are erased at boot). Online that never showed: a device is subscribed to its own config topic, so
  the cloud's echo of the upload reached `onConfig` and stored the document - only an edit made while the fan was
  offline was lost on the next boot.
- **Phase 2: the grow cards** (fridge, built 2026-12-17 in the same PR). Chris decided (2026-12-16): showing *and*
  acting in one go, the photo and the other types later; an entry made at the device is **nobody's**, read as "Am
  Gerät" in the diary; with several grows in the place the display shows the one with **the most plants there** and
  quick entries go to the place, as an entry about a room does in the app (with one grow there they are that grow's,
  so they stand in its diary); notes are a **fixed choice** (Alles gut,
  Schädlinge gesehen, Mangel gesehen, Später ergänzen) - 20 characters with the knob are some 300 detents.
  - Once a push arrived (`grow::available()`), Home's title is "Tag 29 · Blüte", the cards right of
    Wartung add Aufgaben (while any is open), Eintragen and Grow, and the menu gets a Grow row on top (Übersicht,
    Aufgaben, Eintragen). Without a push - an older server, no cloud, no place - nothing of it exists, after a reboot too; a
    device taken out of its place or released is told `none` and drops it at once.
  - Aufgaben and Eintragen open on "zurück" and stand there again after a task or an entry, so presses alone never
    log one after another (review of the Home cards, 2026-12-17). The Licht editor writes nothing when both times
    stay as shown: a 24 h light or one out at midnight UTC would otherwise be rewritten wrongly.
  - Aufgaben lists up to five; a watering or a feed asks the amount (the task's, else the last one entered), a chore
    is confirmed; the task leaves the list at once and the server's answer confirms it. Eintragen offers Gegossen,
    Gedüngt (amount in 0.5 L steps), Training and Notiz (four canned words each). A two-second toast says
    "Eingetragen", "Wartet auf Verbindung", "Erst mit Verbindung" (eight wait already) or "Uhrzeit fehlt".
  - `src/grow.*` holds the push and the queue under one spinlock, since screens drawn on the busyui keeper read them
    while the loop task takes a push inside the MQTT client; screens draw a copy (`grow::snapshot()`). `src/growui.*`
    are the screens, shared code so the controller can take them later. A toast closes itself with `requestBack()`,
    never `pop()`, because its `draw()` may run on the keeper.
  - Pitfalls the reviews found (2026-12-17), each now handled in the code:
    - The minute's push pass runs beside the device's own message chain, so it takes the next revision with a
      conditional update before publishing (`claim`, `device-grow-push.service.ts`); otherwise a push read before an
      `act:` line could overwrite the answer to it, and a ticked task came back on the display.
    - Lines queued offline are dropped when they were pressed before the device's open placement or its claim:
      otherwise a moved or resold fridge wrote them into the new place or the next owner's grow.
    - The web app folds a run of identical machine lines into one; a device's water, feed, training and note lines
      are the grower's and must never be folded (`sameMachineLine`), or a second watering hides the first.
    - `grow.cpp` formats an `act:` line outside the spinlock: `taskENTER_CRITICAL` disables interrupts on the core,
      so only the counter and the copy into the ring happen under it.
  - Cost: the fridge build grows by about 10.5 KB over Phase 1.
  - **On every type with a display** (Chris, 2026-12-17: "it should be available to all devices"): the controller,
    the plug, the fan and the light take the push, announce `grow` and send `act:` lines as the fridge does, and
    their menu gets the same Grow row on top. The controller has the fridge's Home with cards. Plug, fan and light
    keep the old Home without cards, so `GrowCards` (`src/growui.*`) puts the grow's cards to its right - Aufgaben,
    Eintragen, Grow, drawn by the same functions as the fridge's - with an arrow at Home's bottom right while there are any;
    the fridge's rules hold (a turn first, a screen closes onto Home, long press home, nothing wraps). Without a push
    turning on Home does nothing, as before. Plug, fan and light report no socket table and so sent no `caps`
    until now: `wifiInitTerpCamCloudReporting` sends `caps=grow` for them, without any socket word, so they are
    still never sent a socket command. Each of the four builds grows by about 10.5 KB, the controller's by 17 KB
    with its new menu and Home (69-72 % of the OTA slot, December 2026).
- **Time zone only without WiFi.** A connected device's light times are kept on the wall clock by the cloud, which
  moves them for summer time (ADR 0005); a fixed offset of the device's own on top would be an hour off half the
  year. So System > Zeitzone appears, and applies, only while no WiFi is configured; stored times stay UTC either way.
- Found while drafting: the webapp's help texts quote device menu paths ("Knopf drücken, dann Smart Sockets",
  `webapp/public/assets/i18n/de.json`), so a regrouping changes them in the same PR; and `TextEntry::next()` can step
  one past the last character and append a NUL (`lib/fghmi/textentry.cpp`) - fixed with Phase 1.
