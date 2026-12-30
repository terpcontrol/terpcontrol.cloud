---
summary: How the controller and the fridge pair, identify, drive and report their Tasmota smart sockets, what the cloud and the app do with them, and the stand-alone Plantalytix Socket (plug) - read before changing any of it
updated: 2026-12-30
source: the network task and a hardware walk of it (2026-12-17); socket pairing with the loads off and back home after a failed join (2026-12-13); the failed-command lines (2026-12-10); Chris (light set-up rule, 2026-09-19; the name Plantalytix Socket, 2026-10-12); agents' PRs #23, #77, #82, #103, #104, #136 (reverted by #154, owner 2026-10-09), #145 and sessions 2026-05..10; checked against the code 2026-10-08 and 2026-12-30; a socket's own page (the redesign session of 2026-11-12); the one control for a hold, and where sockets are listed, after that session's critic's walk (2026-11-12); the CO2 fan window traced in the hosted data and on a development fan (2026-10-09, PR #156) and checked in the hosted data again 2026-11-27
paths:
  - firmware/src/wifi.*
  - firmware/src/lanscan.*
  - firmware/src_hwtype/plug/**
  - shared-types/src/v1/socket-report.ts
  - server/src/modules/device-protocol/sockets.ts
  - server/src/modules/device-protocol/device-publisher.service.ts
  - webapp/src/screens/devices/**
---
# Smart sockets

Three things are called a smart socket here:

- **A paired socket** - a Tasmota plug that a controller or a fridge switches over HTTP on the home network. The
  controller has no switched output of its own besides its PWM light, so its heater, dehumidifier, CO2 valve and
  the rest are all sockets; a fridge drives its own outputs and its sockets follow them.
- The app calls a plug paired on the module itself (button, then Smart Sockets) a **Terp Control socket**; any
  other Tasmota plug (NOUS, Athom, a flashed Shelly) is added by its address from the app.
- **The Plantalytix Socket** - hardware type `plug`, a device of its own with a relay, a sensor and modes
  ([last section](#the-plantalytix-socket-plug)). The app never calls it a smart socket or a Steckdose; those words
  are the Tasmota plugs' alone ([app-wording.md](app-wording.md)).

The wire format - the `hardware-info:` socket report, the `socket_*` commands, every role and its control law,
the `PulseTime` per role and the timing constants - is in [device-protocol.md](../device-protocol.md) §6.3, §8.4,
§11.2 and §12. It is not repeated here.

## Where the code is

| What | Where |
| --- | --- |
| Table, pairing, control passes, commands, report | `firmware/src/wifi.cpp`, `wifi.h` |
| Finding a socket that moved | `firmware/src/lanscan.{h,cpp}` |
| What each output asks of its sockets, OTA flush, heater cut | `SmartSocketOutputStates` in `controller.cpp`, `fridge.cpp` |
| Limits shared by firmware, server and simulator | `shared-types/src/v1/socket-report.ts` |
| Decoding the report and capabilities; checks before publishing | `server/src/modules/device-protocol/sockets.ts`, `device-publisher.service.ts` |
| Routes | `server/src/modules/v1/device/devices.controller.ts` |
| App | `webapp/src/screens/devices/` (`SocketPage.tsx`, `SocketSheets.tsx`, `socket-words.ts`, `LightOutputRow.tsx`, `sockets.ts`, `socket-form.ts`, `lights.ts`) |

## Pairing on the module

- Menu Smart Sockets: test socket, connect socket, find sockets, disconnect. *connect socket* lists open access
  points named `tasmota-<6 hex>-<4 hex>` or `cozylife-<6 hex>-<4 hex>`, joins the chosen one and asks for a role.
- The rest is Tasmota's HTTP command API (`/cm?cmnd=`) at the plug's own access-point address
  (`SMART_SOCKET_AP_IP`), in `provisionSmartSocket()`:
  1. one `Backlog`: `DeviceName` and `Hostname` `socket_<role>`, `PowerOnState 0`, the role's `PulseTime`,
     `WiFiTest2 <ssid>+<password>` (the module's own Wi-Fi), `WebPassword` set to a per-device web password the
     module keeps;
  2. `IPAddress1` - the plug's new address. An answer of the access point's own address means the plug has not
     joined yet, and the pairing fails (`ip lookup fail`) rather than store it;
  3. `Status 5` - the MAC, kept as the socket's hardware id;
  4. `Ap 2` - closes the plug's access point; the module rejoins its Wi-Fi and from then on logs in to the plug
     as `admin` with that password (`defaultSocketAuthQuery()`).
- From the role on, the loop stands still: the fridge switches heater, compressor, CO2 and light off first, as for a
  camera, and a failed join of the plug's access point takes the module back to its home Wi-Fi
  ([terp-cam.md](terp-cam.md#limits-and-failure-modes), 2026-12-13).
- Pairing a plug the table already knows (same hardware id, or same address on a row without one) updates that row
  and clears credentials entered by hand, because the pairing has just set the plug's web password.
- *disconnect* and `socket_remove` send `Reset 1` best effort - to a plug added by address too - so it reopens its
  pairing access point. *clear saved wifi* erases the whole table (asking first): the plugs joined the old network.
- **A socket added by address from the app gets no failsafe.** The module only stores the row; nothing configures
  the plug, so it has no `PulseTime` and keeps its own web password. Wrong credentials get 401, which looks exactly
  like a socket gone missing; a `socket_set` without `password` keeps the stored ones (device-protocol §8.4).
- Only Tasmota's API is supported. Stock Tuya/SmartLife firmware has no local counterpart to any step above (its
  pairing needs a token from Tuya's cloud, local control a per-device key issued there), and OpenBeken's Tasmota
  emulation has no `PulseTime`, `WiFiTest2`, `PowerOnState` or `DeviceName` (2026-09-15). Another plug firmware
  needs a pairing flow of its own and a rebuilt, re-validated failsafe before it may drive a heater. The Terp Cam
  pairing is modelled on this flow ([terp-cam.md](terp-cam.md)).

## The table

- Up to `MAX_SMART_SOCKETS = 32` rows, any number per role; every socket of a role gets the same target (two
  heaters, two lamps). The on-device menu lists rows as `3 heat 34CD` (position, role, tail of the hardware id).
- NVS: one key per row, `sk0` ... `sk31`, holding `{r: role, i: hardware id, a: address, u/p: own credentials,
  t/e: timer on/every seconds}`. Overrides are never stored.
- Rollback: the first socket of each of the five deployed roles (`dehumidifier`, `heater`, `light`,
  `secondary_light`, `co2`) is still mirrored into the pre-table keys (`sock_dehum`, `su_dehum`, `sp_dehum`, ...).
  Newer roles are not: they would share one fallback key, and a rollback would read one socket's address as another
  role's. A build that does not know a role drops its rows when it loads the table.
- Migration: the first boot of a table build adopts the per-role keys (`migrateLegacySmartSockets()`), skipping
  `(role, address)` pairs already in the table, so it is a no-op afterwards.
- **One row per physical socket** (since 2026-09-16): a hardware id and an address each belong to one row. A
  reachable socket is asked for its id every 10 minutes; a row whose address answers as another socket drops the
  address (`message-smart-socket-address-lost`) and is searched for by id; when a socket is found at an address,
  every other row holding that address gives it up. Before, re-pairing appended a duplicate row, and a row whose
  address had passed to another plug silently took over its identity and kept switching it.
- A row without an address survives a reboot when it knows its id; one with neither is dropped. A row an older
  build stored with an address over `SOCKET_ADDRESS_MAX_LEN = 40` characters works but reports an empty address.
- Known limitation: a row migrated from the per-role keys has no id until its first successful command and is
  invisible to the search until then; if its address changes first, it has to be entered again in the app. Letting
  the search adopt a host by its stored address was left out on purpose - it widens what the search trusts.

## Finding a socket that moved

After `SMART_SOCKET_FAILURES_BEFORE_SEARCH = 10` failed commands since it last answered, a socket with a known id
is searched for: `LanScan` walks the module's own /24 three hosts per tick, asks every host that accepts port 80
for `Status 5` with up to four credential sets, and moves the row to the address its id answers on
(`message-smart-socket-readdressed`). The sweep starts only while the display is idle, the setup portal is closed
and free heap is above `HTTP_MIN_FREE_HEAP`, and stops when the display wakes, the Wi-Fi drops or heap runs short; a
finished sweep is followed by 900 s of rest. *find sockets* runs it at once, blocking, and shows how many it found.
A socket outside the module's /24 is never found. Each host gets a 200 ms connect: on a weak link (RSSI around
-77 dBm on the development fridge, 2026-12-17) one of three *find sockets* runs missed a socket that answered
from the network at the same time, so a single "0 of 1 found" does not prove the socket gone - run it again.

## Driving them

- The hardware type hands `wifiReportSmartSocketOutputs()` its states every control pass; `wifiNetTick()` turns them
  into commands on the network task, every 50 ms ([firmware.md](firmware.md#connection-and-recovery)). One pass spends
  at most 2 s on sockets: changed targets first, so the CO2 valve's pulse is not stretched, then the resends
  round-robin, so unreachable sockets cannot hold up the cloud connection for long. A menu flow that holds the lock
  (pairing) stops the commands while it runs.
- What a socket is told, first match wins (`socketTarget()`): a heater socket is off while the air is more than
  5 °C above its target (`HEATER_OVERTEMP_MARGIN`); else a cloud override; else the row's timer (`pump`,
  `custom_timer`); else its role's target. A socket with no role and no override is not commanded at all, so its
  own `PulseTime`, if it has one, switches it off.
- **The heater cut beats an override**, which can hold a socket for up to a day; the override is kept and followed
  again once the air has cooled. Decided while merging master into the app rewrite (#104, 2026-10-03); Chris was
  asked to confirm it and has not yet.
- **CO2 on a controller**: the valve is a socket, and sub-second pulses do not survive HTTP, so it gets a fixed
  2 s pulse per 120 s window, timed in the 1 s control loop. The socket follows `co2_valve_open`, not
  `state.out_co2`: that is a runtime accumulator cleared only when a sample is buffered, and following it kept the
  socket on long after the pulse. **On a fridge** a `co2` socket runs beside the built-in valve, on for the valve's
  pulse rounded up to the next 5 s (5, 10 or 15 s), on a time of its own (`co2_socket_close`), and off at once when
  the valve is shut for a reason. Until 2026-12-22 it followed the fridge's accumulator, which gave the same 5 s steps
  while samples were buffered but left the socket on for good once the sample buffer was full, about ten minutes after
  the connection was lost. `co2`, `pump` and `custom_timer` skip the 30 s send floor for the same reason.
- **Firmware update**: before the download every socket is told OFF at once, overrides dropped, bounded at 20 s
  ([device-protocol.md 10](../device-protocol.md#10-the-ota-path), step 5), a lost OFF sent up to twice more within
  them; a socket not reached switches itself off by `PulseTime`, one added by address does not.
- **An OFF counts only once the socket took it** (`off_confirmed`, since 2026-12-22). Until then it is sent again at
  the role's send interval, 1 s for `co2`, with pauses of 10 s doubling to 300 s after every three tries - also when
  the answer to the ON before it was dropped because the table changed meanwhile. Before, a lost OFF waited for the
  60 s resend, and three of them for the 300 s backoff, so one lost packet left a CO2 valve open for a minute and
  three for seven, with no `PulseTime` to end it on a socket added by address. A failed ON keeps the 300 s, which do
  not hold up the OFF that follows.
- **Another role or address ends a hold** (`assignSocket()`; [device-protocol.md 8.4](../device-protocol.md#84-the-socket-commands)): the
  hold used to stay with the row, so a humidifier held on became a CO2 valve held open. A socket that is given up
  with it - a `socket_set` with another address, or with no role - is sent one OFF where it was, unless it took one
  already: nothing commands it from then on. If that one is lost, only its `PulseTime` ends it.
- **`PulseTime` is written only at pairing.** A socket given another role later keeps the failsafe of the role it
  was paired with; pair it again to change it. `socket_pulse` (`pulseSeconds` in the API) is that failsafe, not a
  minimum on-time, and must never narrow the hold durations the app offers - a screen once read 1800 s as a lamp's
  minimum on-time.
- **`message-smart-socket-cmd-failed` is told when three commands in a row failed, and once until one gets through**
  (since 2026-12-10); while an OFF is missed, which is repeated faster, after nine since it last answered, about a
  minute. Before, `syncSmartSocket()` logged every failed command, so single lost packets worried growers and one
  unreachable socket wrote thousands of lines. The state in the socket report turns unknown with the first
  failure all the same. A socket that answers again at its address is not told.
- **Open: `-address-lost` with `-readdressed` 8-9 s later** (hosted data, 2026-12-10: one controller, two sockets, four
  times in a week). That is about how long the sweep takes to reach those sockets' low addresses, so the socket was
  probably at its address all along and `verifySocketIdentity()` read a wrong id. Not traced: the id has to parse as
  a whole MAC, so a cut-off answer does not explain it.

## Cloud and API

- Routes under `/v1/devices/{id}/sockets`: `GET` (the table and the capabilities), `PUT {slot}` or `PUT new`
  (`socket_set`; `new` adds a socket to the role), `DELETE {slot}`, `PUT`/`DELETE {slot}/override`,
  `POST {slot}/tests`. The pre-rewrite `POST /device/auxcommand` is gone.
- `socket_set` and overrides go only to `SOCKET_HOST_TYPES` (controller, fridge); any other type gets 409
  `not_for_this_device`. Removing and testing need a row the device reported.
- A socket is a view of `devices.state.hardware` and never stored twice.
- **An address is a host name or a whole IPv4 address**, with a port where the socket needs one, and nothing else
  (`socketAddressOf`, `shared-types/src/v1/socket-report.ts`, which the app and the route both ask). The firmware
  checks length and spaces alone and answers no refusal, so `http://192.168.1.57/` or `999.1.1.1` was stored and
  every command to it failed. The app takes the scheme, the slash and a name's closing dot off; the API refuses them.
- Capabilities (`decodeCapabilities()`): the roles are `''` plus what the build announced, or the five deployed
  roles for a build that announces nothing. `''` (unassigned) has to stay in that list - no build can announce it
  in a comma-separated list, and without it a socket could be given a role but never handed back (a 409 until
  2026-09-19).
- Overrides and timers go only to a build that announced `socket_override` / `socket_timer`; anything else is 409
  `capability_not_announced`. No build from before the socket firmware announces them: on the restored production
  account (2026-09-23) the socket test was the only socket command any device took.
- An override's countdown is read against `devices.state.socketsReportedAt`, when the table arrived, because the
  row carries the seconds left rather than a deadline. The hold on the module's own light output is the same, against
  `devices.state.lightHoldReportedAt`, and is served as the page's `lightHold` only for a build that announces
  `light_hold` (`decodeLightHold()`). `devices.state.socketStateChangedAt.<slot>` is forgotten
  when the slot's hardware id changes or the slot goes - a slot outlives the plug in it.
- Demo viewers get sockets without address and hardware id (`demoSockets()`).

## In the app

- **Lights** (Chris, 2026-09-19): a lamp on the controller's own PWM output and light sockets switched
  independently must both be possible and obvious. Steuerung › Ausgänge shows the device's own output first (what
  it runs at and its hold; its limit is set on Steuerung's light card), then every socket as a row, a
  `light`/`secondary_light` socket numbered within its role ("Light 1", "Light 2").
- **A socket has a page** (`/devices/:id/sockets/:socket`, `SocketPage.tsx`; the redesign session of 2026-11-12),
  reached from its row under Steuerung and under Ausgänge - the only two lists of a device's sockets - and found
  by its slot when its role changes: its state in the device's words, the hold, its facts, and the rows Finden,
  changing it (for a pump or a timer of one's own "Zeitschaltung, Adresse, Rolle", amber while no cycle is set)
  and removing it. A device's own page counts its sockets and pairs another by address (`PairSocketRow`,
  `SocketSheets.tsx`); `/devices/:id/sockets` is no page. A socket's line reads "an · Auto" or "an gehalten ·
  42 Min" (`socket-words.ts`), with "Stand hh:mm" in front once the device is offline.
- **A hold has one control** (`HandHold.tsx`; the redesign session of 2026-11-12, after its critic's walk), on a
  socket's page and on the light output's row under Ausgänge: Auto · An · Aus, and under An or Aus the lengths of
  a hold, each chosen - no tap holds for a default hour. What the control owes the grower is in
  [app-ux.md §5](app-ux-control.md). The firmware sends its table at once after `socket_set` and
  `socket_remove` and, since `light_hold`, after every override it took (`socket_report_due`, `firmware/src/wifi.cpp`);
  older builds told an override within 30 s and never told one sent again the same way with another length. The app
  reads the table again at 2 to 40 s (`answerSoon`, `sockets.ts`), takes a removed socket off the screen at once
  (`forgetRow`), and offers no other length for a hold that is running.
- **The light output's hold** is read in one place, `useLightHold` (`lights.ts`): what the device reports where its
  build announces `light_hold`, the same in every browser. Older builds report none; for them the browser that sent
  the hold remembers it (`rememberLightHold`, `terp.lightHold.<device>`, `{ state, until }`), and another browser
  knows nothing of it.
- **Pairing, changing and removing are commands**: each closes its sheet with a toast when the device was
  listening and keeps it open, saying that nothing changed, when it was not. "Finden" is the firmware's own pulse,
  two seconds on and then off.
- Roles offered for pairing and editing (`OFFERED_ROLES` in `socket-form.ts`): heater, dehumidifier, humidifier,
  exhaust, co2, light, secondary_light, pump, custom_timer - each only where the build announced it.
  `circulation`, `fan` and `manual` are in the firmware and the contract but not offered until they have been
  tried in a real tent. A socket being edited keeps its own role on offer.
- Holds: 15 min, 1 h, 4 h, 8 h, 24 h (`HOLD_SECONDS`). Why no hold can be asked for is said once on the page,
  offline first, then that the build takes no override.
- A timed socket's state column cannot show short pulses: the table is re-reported at most every 30 s, so a 30 s
  on-pulse may never be seen as on. The timer column says what it repeats.

## Before new roles or socket firmware go out

- Run one tent with a real socket per new role for a day or two and watch it. A wrong rule on a real tent is worse
  than no role: a humidifier that never stops soaks a room, a pump that misreads its timer waters every six
  minutes. `/firmware-check` only proves that a build boots and takes updates.
- Not proven on hardware when the new roles landed (2026-09-19, builds and simulator only): a plug taking an
  override promptly, `PulseTime` of the seven new roles, the grown report fitting the 384-byte log buffer, the timer
  across the tick wrap, humidifier and exhaust against real sensors, old builds in the field staying untouched.

## Open

Found reading the code on 2026-10-08, not seen on a device:

- A fridge reports no socket targets in test mode or under direct MQTT control, so every socket keeps its last
  state and is re-sent ([firmware.md](firmware.md#safety-stops-and-failsafe); the failsafe reports them off since
  #145). Only a `co2` socket is told off on entry, since 2026-12-22.

## The Plantalytix Socket (`plug`)

- A device of its own (`firmware/src_hwtype/plug/`): a relay, a climate sensor, and the modes `off`, `heater`,
  `cooler`, `humidify`, `dehumidify`, `co2` (`const`, or `periodic` windows) and `timer`, with switch points by day
  and optionally by night; its document keys are in [device-protocol.md](../device-protocol.md) §7.1. It has no
  socket table and takes no `socket_*` command; it can pair a Terp Cam.
- Protections - off above or below a temperature with a hysteresis, least on and off times in seconds - sit between
  every regulating mode and the relay (`checkLimits()`). Outside its temperatures the relay is off at once,
  whatever a least time says; least times only hold back a switch the mode asks for; all start disabled; the
  `timer` mode is not held to them. They count from when the relay really changed, whatever changed it - a lost
  sensor, mode `off`, the timer, direct control, a firmware download (`switchRelay()`, the one place that sets the
  relay). Switching off for them never waits; the relay then rests its least off time before the mode has it back.
  Until 2026-12-22 only the regulating modes' own switches counted, so a compressor was on again seconds after a
  lost sensor came back. Until 2026-10-04 the firmware read the limits and never applied them. A build that keeps
  them reports `hardware-info:protections=on`, and the app greys them out for any other.
- **Without a reading the relay is off** in every mode but `timer`: from boot until the first reading, after ten
  failed reads in a row, and once an SCD4x has given no sample for 20 s. A sensor that is found again counts only
  with its next reading. Before 2026-12-22 a sensor merely missing at boot was no failure: the socket regulated on
  the 0 °C and 0 % its state starts with, so a heater or a humidifier was on until a sensor was plugged in, and for
  the first five seconds of every start with an SCD4x. An SCD4x that lost its supply for a moment answers without
  measuring, which no read reports as an error; the socket went on with its last sample until it was restarted.
  Firmware from before still does both. Direct control (`mqttcontrol`) overrides it, as on the fridge.
- **Without a reading it reports none**, only `sensor_type` and its relay. Firmware from before 2026-12-22 sends 0 °C
  and 0 % until its first reading, and its last values with `sensor_type` 0 once the sensor failed - all day long
  for a socket used only as a timer, which needs no sensor. The server takes both out at ingest (`socketSensors`),
  before the store and the alarms: they made a place's card show 0 °C and raised its climate alarms. For the plug
  alone: a controller repeats its last values too, and without them its alarms would fall silent with its sensor
  ([firmware.md](firmware.md#safety-stops-and-failsafe)). Zeros stored before then stay in old curves.
- **Two sockets wired together** (daisy chain): a socket without a sensor of its own takes temperature, humidity
  and CO2 from the one it is plugged into, over I2C (`daisychain.cpp`), and reports `sensor_type` 3. The feature
  stays exactly as it is, on the wire and in what it regulates (Chris, 2026-12-22) - so neither its payload nor its
  check byte is tidied up. A reading from the chain counts like one of a sensor. The feeding socket sends its state
  whether it has a reading or not: one that started without a sensor passes on 0 °C and 0 %, which the next one
  takes for air.
- Without day and night the socket regulates by its `day` points. Its own menu wrote the `night` points instead
  until 2026-12-22, so a point set there changed nothing; what older firmware wrote stays in `night`, unused until
  day and night are switched on.
- The menu adds up to eight timer windows, as many as the app and the server take (`MOST_TIMER_WINDOWS`). More from
  older firmware go on running; from 20 on a document no longer fits the 2048 bytes it is read into, and the socket
  starts with its factory settings.
- The app sets it by named settings: `PATCH /v1/devices/{id}/configuration` with `set`; the names and ranges are
  `PLUG` in `shared-types/src/v1/configuration-fields.ts`.
- **Two pairs of figures are refused together although each fits its range** (`settingConflict`, the same file; 422,
  and said under the figure in the app): a CO2 window as long as its period, which doses without a pause
  (`co2_never_pauses`), and an "off above" and "off below" no further apart than the smaller of their two
  hystereses, after which a socket once off stays off for good (`protections_never_release`). Overlapping
  hystereses alone do not: the firmware latches each limit for itself, and one that lets go before the other sets is
  enough (26/2 with 23/1 works, 26/2 with 24/2 does not; the spec walks both against a model of the latches). Only a
  change to one of those figures or switches is asked, so a plug that already holds such a pair can still be set
  otherwise. A write of the whole document and the plug's own menu are not asked. The app shows a protection's
  figures while its switch is off too, muted, since switching it on can be refused for them, and says why right
  under that switch.
- **CO2 and an AIR fan**: `PUT /v1/devices/{id}/co2-fan` (`manage` on both devices) names the fan a socket slows
  while it doses CO2, and the speed it slows to (`co2inject.speed`, set by the owner, not a fixed figure); only
  `periodic` dosing slows one. Neither firmware knows the other: the server writes the fan's `co2inject` section
  from the socket's document whenever the server writes the socket ([device-protocol.md](../device-protocol.md) §7,
  §7.1; `followCo2Fan()`). Uploads from either device's own menu are not passed on: PR #136 did that and was
  reverted by #154 (owner's decision, 2026-10-09) because the fan's control had worked before it. A fan that is gone
  does not fail the socket's write. A change on the fan's own menu ends the slowing until the socket is saved again
  in the app (the device loads its own upload back, [device-protocol.md](../device-protocol.md) §7).
  Both firmwares divide by the CO2 period: a 0, which the socket's menu offered until 2026-12-22, restarted the
  socket on every boot, before any message could reach it, and the fan the same once it was handed on. The menu
  starts at 1, both read a 0 as a period left out (60 minutes), and the server neither keeps nor sends one, whoever
  wrote it (`divides` in `document-figures.ts`), because firmware from before is still about.
  The pre-rewrite app (before #104) named these "Automatische Lüfter Dimmung" (the fan),
  "Lüftergeschwindigkeit während der Begasung" (`co2inject.speed`) and "Tag/Nacht Zyklus → Nur tagsüber aktivieren"
  (`usedaynight`, today "Nur tagsüber dosieren"); growers still use those words. With `usedaynight` the fan is
  slowed only inside the socket's day window, in the dosing slices of each period, never at night.
- **Fans coupled in the pre-rewrite app are slowed on the wrong window.** That app wrote the fan's `co2inject`
  itself (`updateFanSettings`) with `day: settings.daynight?.day` / `night: ...`, but its `settings.daynight` held
  only `floating`, `float_start`, `day_duration` and `light_duration`: `day` and `night` were always undefined and
  left out. The fan then takes its compile-time 06:00-22:00 UTC (`fan.h`) whatever the socket's window, so with
  `usedaynight` it is slowed from 08:00 to midnight in German summer time - through the socket's night - and not in
  the socket's early-morning hours. A change of the fan's own speed then seems ignored: inside a slice the coupling
  caps it. Found 2026-10-09 from a grower's report and the hosted readings (`out_fan` of the fan against
  `out_relais` of the socket, dosing 18:00-06:00 UTC); a development fan follows the window the moment `day` and
  `night` are in the section. The same app also cleared the fan's section before writing it without waiting for the
  one write to land before the other, so the clear could land last and leave the fan uncoupled while the socket
  still named it (seen in the hosted device log). Migration `036-co2-fan-windows` writes every coupled fan's
  section from its socket's document, as a save of the socket in the new app does (`followCo2Fan`), on the
  socket's schedule clock; a fan naming a socket that no longer names it is told it is slowed for nothing. On
  2026-11-27 the hosted, not yet migrated database still held one such fan.
