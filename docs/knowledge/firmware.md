---
summary: Working on the device firmware or on what the server does with it - build, flash size, serial log, OTA and update channels, memory, NVS and RTC limits, the network task, reconnecting and the daily recovery reboot, which settings copy wins after an offline change, safety stops, known gaps; the display and the knob are in firmware-display.md
updated: 2026-12-30
source: the SCD4x warmed by the device, told by the water vapour (hosted data, 2026-12-24); the builds the channels point at beside the list (2026-12-24); the reconnect storm after a setup AP drops (code and framework, 2026-12-23); the SCD4x reading hot after a power-on reset (hosted data, 2026-12-23); the later of two settings copies wins after an offline change (Chris, 2026-12-17, after a knob change on the development fridge was taken back); a missing sensor zeroing the CO2 target in the settings (the audit session, 2026-12-22); the network task (Chris asked for it, 2026-12-17, after the knob work showed what blocks the loop task); a channel change refused as a pin (#306, 2026-12-18); flash is scarce (Chris, 2026-12-12); POWERON loops under Wi-Fi load and the button ISR (code and hosted data, 2026-12-12); the Wi-Fi scan that never ended (reports of modules restarting while pairing a Terp Cam, 2026-12-07); no register form on /admin/firmware (Chris, 2026-12-01); the build container's rebuild failing on GitHub submodules (stream relay session, 2026-12-01); a staging build installed by production, 2026-12-01; Chris (decisions 2026-07..11); agent sessions and PR descriptions 2026-05..10, #145; commit history; codebase cleanup (2026-10-08); checked against the code on 2026-10-08 and 2026-12-30; connection-loss tests on the development devices (2026-10-12); `manual` in the app and checking the firmware card on a stack without firmware (the redesign session of 2026-11-12)
paths:
  - firmware/**
  - fw-buildcontainer/**
  - build-fw.sh
  - provision-fw.sh
  - log-device.sh
  - server/src/modules/v1/fleet/**
---
# Firmware

What the code does not say about the ESP32 firmware in `firmware/`. Not repeated here: the wire - topics, payloads,
the OTA path, timing and limits - in [device-protocol.md](../device-protocol.md); rollout commands and the online
check in [AGENTS.md](../../AGENTS.md) (Firmware); the device simulator in [CLAUDE.md](../../CLAUDE.md); MQTTS setup
and certificate rotation in [README.md](../../README.md) (MQTT transport); the release workflows in
[ci-and-release.md](ci-and-release.md); how fridge and controller regulate in
[firmware-regulation.md](firmware-regulation.md); the camera in [terp-cam.md](terp-cam.md); smart sockets in
[smart-sockets.md](smart-sockets.md).

## Layout and hardware types

- `src/` is shared by every type: `main.cpp` (loop, watchdogs), `fridgecloud.cpp` (MQTT and HTTP client), `wifi.cpp`
  (WiFi, portal, smart sockets, camera pairing), `terpcam.cpp` (camera relay), `settings.cpp` (NVS),
  `rebootwatchdog.cpp`. `src_hwtype/<type>/` holds a type's regulation, menu and settings.
- `lib/EspMQTTClient` is vendored with local fixes - `subscribe()` with a topic callback finds its slot by topic
  instead of overwriting the last one, which after a reconnect sent messages to the wrong handler; TLS; connection
  attempts in a task of their own with backoff, and `resetReconnectBackoff()` for a new Wi-Fi link
  ([Connection and recovery](#connection-and-recovery)). The publish hook the display keeper used is gone again: no
  publish runs on the loop task since the network task. So is
  `lib/PubSubClient`, whose wait for CONNACK sleeps between polls instead of spinning. Keep them.
- Released types: `controller`, `fridge`, `plug`, `fan` (AIR), `light`. `light` and `fan` stay in every build and
  release, because devices in the field keep getting updates (Chris, 2026-08-23). `cam` (board `esp32cam`) and `dummy`
  are built only when named; the `<type>-test` environments (`src_hwtype/<type>_test`) are manufacturing test firmwares.
- The dryer type is gone (Chris, 2026-10-02): sources, build environment and class. Migration `020-retired-dryers`
  deletes the dryers a database still holds; a dryer that registers is refused.
- Every released type runs on `heltec_wifi_lora_32_V2`: a plain ESP32 without PSRAM, 8 MB flash, laid out by
  `fg_partitions.csv` - `nvs` 16 KB at 0x9000, `factory`, `ota_0`, `ota_1` 2 MB each, `nvs_ro` (the provisioned
  identity) at 0x610000.
- A `headless` type (QT Py ESP32-S3, set up through the portal) exists only on the open PR #89, branch
  `headless-hwtype`; its ESP32-S3 pitfalls are listed there.

## Building

- `build-fw.sh` copies `firmware/` into the Docker volume `fg2_firmware` and replaces the placeholder
  `#API_URL_EXTERNAL#` (`DEFAULT_API_URL` in `wifi.cpp`, what the change-server menu offers) only in that copy. Then
  `firmware/dev-build.sh` runs `pio` and fails when `firmware.bin` exceeds the 2 MiB OTA slot or lacks the firmware id.
- `build-fw.sh` rebuilds `plantalytix-buildcontainer` on every run. With Docker's layer cache gone, that clones
  ESP-IDF with its submodules from GitHub, and on 2026-12-01 every submodule clone failed (`could not read Username
  for 'https://github.com'`). The image already there still builds: a copy of `build-fw.sh` without its image-build
  block compiles and uploads as usual.
- **A build belongs to the install it was built for:** the server address is compiled into it, so installing it
  moves a device to that install. Never copy a build between installs or point a device's `firmware.targetId` at
  another install's build - production did that on 2026-12-01 with a staging build and the fridge went straight back to
  staging ([move a device's history](../runbooks/move-a-device-history.md)).
- Compile on the container's own filesystem: on a case-insensitive macOS volume `#include <WiFi.h>` resolves to
  `src/wifi.h` and nothing that uses WiFi compiles. Building any other way also needs `src/mqtt_ca.gen.h` (written by
  `dev-build.sh`, gitignored) and must never commit `wifi.cpp` with the URL filled in.
- What `FW_NO_UPLOAD`, `FW_VERSION_ID`, `FW_UPLOAD_VERSION` and `FW_SET_ALPHA` do with a build is tabled in
  [ci-and-release.md](ci-and-release.md#firmware-releases). Mind two rows: a plain `./build-fw.sh` puts the build on
  the **stable and beta** channels of its class, and a compile check stays off the server only with `FW_VERSION_ID`
  set - without it `fgcli.py create-fw` registers a build even when nothing is uploaded.
- A firmware change is tried on the development devices before its merge with `/firmware-check`
  ([testing-real-devices-and-data.md](testing-real-devices-and-data.md#firmware-on-the-development-devices)): two
  OTA cycles prove that the build boots and still accepts the next update.
- With `MQTTS_CA_PEM_B64` in `.env` the build bakes the CA in and points devices at `MQTTS_PORT_EXTERNAL`; provisioned
  NVS values (`mqtt_tls`, `mqtt_ca_cert`) win, so devices move to MQTTS with their next OTA. Devices trust the CA,
  never the broker's certificate: the first design baked in the server certificate, and rotating it took the test
  fleet offline (`unknown_ca`) with no remote fix, since updates travel over MQTT. A new CA needs a rollout first.
- `platformio.ini` uses `build_src_filter` (`src_filter` is deprecated). `-fno-rtti` stays out of `build_flags`: the
  framework passes it to every C++ file, and `build_flags` also reach the C compiler, which warned once per file.
- Flash headroom, November 2026 (with the root-CA bundle and the German display texts): `fridge` ~1.48 MB, 70 % of
  the OTA slot; `controller` and `plug` 70 %, `fan` and `light` 68 %. The second language cost 7-8 KB per type, Spanish 5 KB
  (December 2026; every firmware links the whole text catalog). Compare sizes only between builds made back to back with the same toolchain
  install.
- **Flash is scarce** (Chris, 2026-12-12): keep every firmware change's flash cost as small as it can be and say what
  it costs (bytes per type against master, measured as above) in its PR. Diagnostic-only code - timing
  instrumentation, the serial console - stays out of the release image: a measurement build carries it and is
  thrown away, or it sits behind a development-build switch (`FW_SERIAL_CONSOLE=1`, [testing-real-devices-and-data.md](testing-real-devices-and-data.md)). `DEVELOPMENT_BUILD` is no such
  switch: `dev-build.sh` sets it for every build, releases included.
- The device's web page (AP portal and phone server form) is `html/index.html`; after editing it run
  `python3 firmware/scripts/html-compress.py` and commit the regenerated `src/html_compressed/index.html.h`.

## Flashing and serial access

- `./provision-fw.sh <type>` flashes factory-fresh hardware over USB with the class's **stable** build, downloaded
  from the server, plus an NVS image with the identity `POST /v1/admin/devices/provisioned` creates (the broker
  password comes back in plaintext this once; the server keeps the hash). It prints the serial number and writes the
  label; it compiles nothing.
- USB passthrough for `provision-fw.sh` and `log-device.sh`: `DOCKER_USB_MOUNTS` (`.env.sample`) or a gitignored
  `init-usb.local.sh`.
- `./log-device.sh` streams the serial log at 115200 baud (`pio device monitor` defaults to 9600 and garbles it);
  while `device-console.sh start` holds the port it follows that log instead of opening the port a second time. It
  does not decode backtraces: that takes `pio device monitor -f esp32_exception_decoder` in `firmware/` with the ELF
  of the very build the device runs.
- A development build with `FW_SERIAL_CONSOLE=1` also takes commands on the serial port: `./device-console.sh` reads
  the display and turns the knob over it (`src/serialconsole.h`, procedure in
  [testing-real-devices-and-data.md](testing-real-devices-and-data.md#screen-and-knob-over-usb)). Releases leave it
  out and restart on any `r` byte, as before.
- The boot log prints the device's MQTT username (not the password, since 2026-11-27); joining a
  Wi-Fi at the display prints neither its name nor its password (since 2026-12-30). An NVS dump (`esptool.py
  read_flash 0x9000 0x4000`) holds the WiFi password and other secrets: keep both out of issues, pull requests and the
  repository.
- A crash without a serial line: every boot writes `message-device-booted:<reason>` to the diary. `TASK_WDT` -
  something blocked for 60 s; `PANIC` - a real crash, get a backtrace; `BROWNOUT` - the supply sags, which fits a
  fault on one module only; `REMOTE` - the cloud asked ([device-protocol.md 8.1](../device-protocol.md#81-reboot)).
- `POWERON` minutes apart, many in a row, is not somebody pulling the plug but the supply dipping - software cannot
  cause it ([terp-cam.md](terp-cam.md#limits-and-failure-modes), a fridge under relay load, 2026-12-12).
- Freeze or crash, from the hosted data: readings come every 5-10 s with the device's own timestamps. A gap that ends
  in a `message-device-booted` was a reset or a power cycle; a gap that ends in readings without a boot was a loop
  that stood still (a blocking menu action such as pairing). Put both beside the server log's lines for the device.
- The button ISR (`isr2`, `main.cpp`) called `xTimerCreate`, `xTimerStart` and `xTimerDelete`, which are not meant
  for an ISR (no `FromISR` variant, `xTimerCreate` allocates) - on every press, on every type; a suspect for the odd
  `INT_WDT`, never proven (code reading, 2026-12-12). Since then the hold timer is made once in `setup()` and the ISR
  only uses `xTimerResetFromISR`/`xTimerStopFromISR` (before, every hold also leaked its fired one-shot timer).
  Press and hold are decided under one spinlock, so a release just as the hold runs out is one of the two. The
  debounce tests the ticks since the last release unsigned: a signed test against a stored deadline would ignore
  the button for ~24.8 days once it had not been pressed for as long. Keep anything an ISR calls to the `FromISR` API.
- NVS looks a key up by name and type together: on IDF 4.4 a typed getter (`nvs_get_str`, `nvs_get_u8`) reports a
  key stored with another type as missing, and the typed `SettingsManager` getters then give `""` or 0.
  `SettingsManager::has()` therefore walks the namespace (`nvs_entry_find`, `NVS_TYPE_ANY`) and finds a key of any
  type; `nvs_find_key()` would too, but only exists from IDF 5. Until 2026-12 `has()` asked `nvs_get_str` and never
  found a u8 key, so `languageIsSet()` (`ui_lang`) always said no, and a device without WiFi asked for its language on
  every boot, preselecting English even after German had been chosen.
- A relay that the module keeps resetting during pauses itself (NVS `rly_run`/`rly_rst`,
  [terp-cam.md](terp-cam.md#limits-and-failure-modes)).

## Memory

- The binding limit is heap **fragmentation**, not free heap: with ~158 KB free the largest block was ~94 KB, and
  after ~16 h of uptime it sits near 37 KB. Chris (2026-08-20): free heap is about 40 KB after some uptime, and a new
  feature must not take that away.
- So: no heap allocation on per-tick paths (the status document is a `StaticJsonDocument` sized by a
  `JSON_OBJECT_SIZE()` sum - grow it with every field you add); constant data in flash; refuse oversized work rather
  than grow a buffer; a large transient buffer is `malloc`'d per use, freed on every exit path and guarded by a
  largest-free-block check that skips the job with a log line. A 64 KB static buffer did not even link; a 48 KB one
  took most of the spare heap.
- Opening and closing UDP sockets repeatedly fragments the heap for good (largest block 94,196 to 77,812 bytes).
- `setup()` releases the Bluetooth controller's memory (~60 KB). The network task's 6 KB stack comes out of the heap
  (`net_stack_free` in the serial `[health]` line is what it left untouched). `httpGet()` reuses one static
  `HTTPClient` per task that sends requests, without keep-alive (socket commands alternate between hosts) and skips requests below `HTTP_MIN_FREE_HEAP` (`wifi.h`). The
  health check in `main.cpp` counts each minute below that, or with the largest block under 25,000 bytes, and
  reboots after three in a row - the same threshold, so skipped socket commands end in a reboot rather than in
  uncontrolled outputs. LWIP holds closed sockets in TIME_WAIT for ~120 s, out of the firmware's reach.
- Reference: on a fridge the camera relay over TLS leaves ~142 KB free before the handshake, never under 60-72 KB
  (2026-09-30).

## NVS and RTC memory

- `nvs` (namespace `settings`) holds the WiFi credentials, the custom-MQTT login, one key per smart socket (`sk<n>`),
  the camera keys, the reboot-watchdog values, the relay guard (`rly_run`, `rly_rst`), the display language
  (`ui_lang`), the display time zone of a device run without WiFi (`ui_tz`, a u8: quarter hours + 100, 0 = unset;
  `src/devicetime.cpp`) the settings document (`config`) and when it was last changed on the device unheard by the
  cloud (`config_at`, epoch seconds as a string; absent when there is no such change).
- Never fill it. `SettingsManager::setStr()` logs a failed write instead of aborting; the abort was a panic loop that
  ended with `nvs_flash_init()` finding no free page and `SettingsManager` erasing the partition, WiFi credentials and
  sockets included. Code that adds entries checks `fg::settings().freeEntries()` first (a new socket leaves 24 free).
- `RTC_DATA_ATTR` does **not** survive a reboot here: the bootloader reloads it on every reset except a wake from
  deep sleep, and these devices never sleep. State that has to outlive a panic, a watchdog or `ESP.restart()` uses
  `RTC_NOINIT_ATTR` behind a magic word, because that memory is garbage after power-on: `g_remote_reboot` in
  `fridgecloud.cpp` and the sensor-fault stamps in `fridge.cpp`, which also start afresh on power-on and brownout. The framework's `esp_attr.h` says the same: `.rtc.data` keeps its value
  "during a deep sleep / wake cycle", `.rtc_noinit` (a `NOLOAD` section) "after restart" as well.

## Time

- The FreeRTOS tick count wraps after ~49.7 days. Test a deadline only with `fg::tickPassed()` (`automation.h`,
  valid up to ~24 days ahead) or keep start and duration as `isPaused()` does; `now - start` is wrap-safe. A deadline
  compared with `<` once kept a fridge in maintenance for two days and could hold the CO2 valve open.
- Devices run on UTC (`gmtime`); only the app converts time zones. A window across 00:00 UTC is the firmware's to
  handle: the plug timer is on while `t >= ontime || t < end - 24 h`, and its menu allows up to 1080 min.
- The clock comes from SNTP; the fridge, controller, plug and light also have an MCP7940 battery RTC and start
  from it. The fan has none: after a boot without network its clock stands near 1970 until SNTP answers. Code that
  dates something by the wall clock checks it is plausible first (`Fridgecloud::CLOCK_SET`, 2026-01-01; the
  sensor-fault stamps use 1e9). A clock set at the knob keeps its date (`showClockEditor`, every type with a clock in
  its menu): readings from 1970 are never sent.
  Until 2026-12-22 the plug and the light put the date back, and sent nothing until the next time from SNTP.

## Connection and recovery

- Two tasks (since 2026-12-17). The **network task** (`net`, `netTask()` in `main.cpp`) runs `Fridgecloud::netLoop()`
  - the MQTT client, every publish, the tunnels - and every 50 ms the smart-socket sync (`wifiNetTick()`). The **loop
  task** keeps regulation, the UI, the Wi-Fi housekeeping, the camera and socket searches, and runs the handlers for
  what arrived (`Fridgecloud::dispatch()`): configuration, control, commands, the OTA download. Between them:
  - `Fridgecloud`'s queues under its own mutex (`box`) - the inbox, the log queue, the reading buffer, the pending
    configuration and fetch message. Nothing that waits on the network runs under it. The fetch message is built by
    the loop task, because the settings it carries are that task's; one per connection. The inbox can wait minutes
    for the loop task (a menu flow, a download) while the connection stays up, so the latest configuration and
    firmware id are kept in slots of their own and never dropped; commands and control values queue (6 and 8 KB at
    most, the oldest goes - `cam_relay` repeats every 30 s). A remote reboot is taken on arrival, not queued: it is
    what helps when the loop task is stuck.
  - the `busyui` lock for everything else - screens, controller, settings, the socket table. The loop task holds it
    except inside a marked call outside `ui.loop()` and once a pass when the network task waits (`letNetRun()`). The
    network task takes it for a socket pass (`fg::busyui::Hold`) and lets go inside each of its own marked calls; it
    waits at most 200 ms for it, also to get it back after a request, so a menu flow or a download that holds the
    lock for minutes stops the socket sync but not the MQTT client. After a request the sync writes a row only if it
    holds the lock again and `smart_sockets_epoch` has not moved: the loop task bumps it for every change it makes
    to the table (rows added, removed, re-addressed, commanded by hand, overridden), and a running socket test
    makes it drop its result too. From the start of an OTA (`wifiForceAllSmartSocketsOff()`) every socket's target
    is off, timers and overrides included, until the hardware type reports outputs again - otherwise the sync, let
    in by the flush's own requests, switched back on what the flush switched off. A request the sync already had
    out when the flush began may land after the flush's OFF, so the flush waits for it and sends that row OFF again.
    A socket pass that cannot get the lock tries again after a second, not every 50 ms, so that a long hold of the
    loop task does not leave the MQTT client a few passes a second.
  - Radio work (`Fridgecloud::beginRadioWork()`: a pairing flow from `switchLoadsOffForRadioWork()` on, and the
    firmware download) stops new MQTT connection attempts and new tunnels until the loop task's next `dispatch()`:
    a second TLS handshake beside it does not fit the heap. A connection that is up stays up. Leaving the Wi-Fi it
    was on resets the MQTT backoff, so the reconnect at home is not delayed by what failed on a setup network.
  - The `EspMQTTClient` belongs to the network task alone; nothing on the loop task may publish directly.
- Task watchdog 60 s (`main.cpp`), both tasks subscribed: one MQTT publish can block ~10 s in `WiFiClient` retries.
  Feed it between blocking calls.
- Feeding it inside a wait loop is only safe when the loop ends by itself: `scanWifiNetworks` fed it while waiting
  for `n > 0`, so a scan that failed to start (`WIFI_SCAN_FAILED`), found nothing or timed out spun for good - no
  reboot, but a frozen display and no control loop, which a grower power-cycles and reports as "restarts" (found
  2026-12-07 while looking into modules restarting at Terp Cam pairing; the scan opens every pairing). Wait while
  the state says "running", up to a deadline, then go on with what there is.
- Three failed publishes force an MQTT reconnect (`notePublishFailure()`). WiFi is left alone on purpose: dropping
  healthy WiFi to free a wedged MQTT socket only caused churn on every broker hiccup. WiFi reconnects by itself and
  restarts the station after 120 s; `EspMQTTClient`'s own recovery never runs here (it is built without WiFi details).
- arduino-esp32 2.x with auto-reconnect on answers every `BEACON_TIMEOUT` and `NO_AP_FOUND` with `disconnect()` and
  `begin()` from its event task, so a station whose AP disappears scans every channel back to back until another
  `begin()` takes it elsewhere; a `disconnect()` of our own (`ASSOC_LEAVE`) is never retried. Code that makes the AP
  it is on go away (a pairing's last request to a camera or socket) switches auto-reconnect off first and
  disconnects after it (`beforeSetupApVanishes` / `afterSetupApVanished` in `wifi.cpp`; why:
  [terp-cam.md](terp-cam.md), "A reset when the setup AP goes away").
- `connect()` sets the MQTT packet size on every (re)connect; while it set 1024 there, every tunnel message over
  1 KB was dropped without a word.
- A broker connection attempt - DNS, TCP, TLS handshake, CONNECT/CONNACK - runs in a task of its own
  (`mqttconnect`, `EspMQTTClient::startMqttConnectionAttempt()`), never on the loop task; while it runs nothing else
  may touch the socket, and `forceDisconnect()` discards its outcome instead. On the loop task, a broker port that
  accepted connections but never answered held each TLS handshake for the framework's 120 s default, past the 60 s
  task watchdog: every device rebooted with `TASK_WDT` about every 75 s while it lasted, and the loop stood still
  for 60 s each time (reproduced 2026-10-12 by pausing the broker container). Each step is bounded now: DNS 15 s
  (framework), TCP 5 s, handshake 30 s (`MQTT_TLS_HANDSHAKE_TIMEOUT_S`), CONNACK 5 s. The attempt needs about 5 KB
  of its 8 KB stack with TLS. It is not pinned to a core: a task pinned to the loop's core is freed only by that
  core's idle task, which the never-blocking loop task rarely lets run.
- Retries follow 15 s after a loss, doubling with every failed attempt up to 60 s (`MQTT_RECONNECT_MAX_DELAY_MS`),
  each with up to a quarter more at random so a fleet that lost the cloud together does not return in one burst.
  The count resets only once the loop has seen the connection, so a broker that drops every connection right after
  accepting it keeps the backoff growing. Every disconnected state leads to a next attempt: before, a connection gone
  again before the loop saw it left `_nextMqttConnectionAttemptMillis` at 0, the value for "none planned", and the
  device never tried again (code reading).
- `setWriteTimeout()` sets each client by its own type. Through the `Client*` it reached `Stream::setTimeout()`, a
  read timeout in milliseconds, and left the TLS client at 30 s for the TCP connect and for a write that makes no
  progress.
- The reading buffer is drained once the cloud is back, also when it is full. Until 2026-10-12 a full buffer - ten
  minutes offline - returned before the upload, so the device stayed connected but sent no reading again until it
  rebooted, and the cloud showed it offline. The 15-minute reboot after a connection loss hid that.
- Connection-loss reboot: since 2026-10-12 only the daily one (Chris: the 15-minute reboot goes, reconnecting has to
  work without it; the daily one stays as a safety net). Menu `Conn. Loss Reboot` under the WiFi settings of every
  type (`rebootwatchdog.cpp`, NVS keys `rbt_daily_dis`, `rbt_daily_nlt`), kept out of the cloud-synced settings at
  Chris's request (2026-07). Unset, it reboots once per 24 h without the cloud, only while the light is off so a
  photoperiod is never cut (`isLightOn()`: the light output, a plug's relay; never on fan or cam - a 24 h light means
  no daily reboot). Each reboot restarts the 24 h, so a lasting outage never becomes a reboot loop. Not on a device
  without WiFi credentials, where a reboot recovers nothing. The keys `rbt_init_min` and `rbt_init_lt` of the
  removed 15-minute reboot may still be in a device's NVS; nothing reads them.
- The tunnel (RTSP cameras and alarm webhooks on the grower's network) moves data only while the display is idle,
  30 s after the last knob input, and the server closes a connection after 30 s without traffic: using the knob can
  cost an open stream ([device-protocol.md 9.2](../device-protocol.md#92-the-tunnel)).
- The ESP32 resends a lost TCP segment after ~3 s and again ~6 s later: server timeouts on a stream relayed through
  a device must allow stalls that long.
- Heavy I/O runs in a task of its own, never on the loop task: the old camera capture there stalled regulation for
  30 s and more. Inbound UDP, power-save and the relay task: [terp-cam.md](terp-cam.md).
- Not reported to the cloud at all: WiFi signal strength (the device's own dashboard draws it as bars, the WiFi
  menu's `Show Wifi Status` as a figure, the serial `[health]` line logs it) and an "update available" state.
- The override holding the light output is reported since 2026-11 (Chris, 2026-11-13: the firmware reports it, not
  the server remembering the last command): `hardware-info:light_hold` with every socket table, announced as
  `light_hold` in `caps` ([device-protocol.md 6.3](../device-protocol.md#63-the-socket-table-chunked-and-reassembled)).
  Every accepted `socket_override`, of a socket or the light, sends the table on the next pass regardless of the
  30 s spacing (`socket_report_due`): a hold sent again with another length changes nothing the change detection
  sees, because the seconds left are left out of it on purpose.

## Settings documents

- `loadSettings()` is the only way settings enter a type - the NVS restore at boot and every document from MQTT -
  and it starts from the compile-time defaults, so a partial document resets every key it leaves out (work mode, day
  and night, dehumidifier tuning, ramps) and is stored as received: the cloud may only send documents built on the
  device's own ([device-protocol.md 7](../device-protocol.md#7-the-configuration-document)). Being the only way in,
  it is where the controller maps the legacy work mode `full` to `small`.
- Each type's `serializeSettings()` is what a menu change publishes and what every `fetch` carries since #141
  ([device-protocol.md 5.3](../device-protocol.md#53-fetch--what-a-device-asks-for-when-it-connects)).
- **After an offline period the later copy wins** (Chris, 2026-12-17; before, the cloud's always did and a knob
  change made while the broker was away was taken back on reconnect). `Fridgecloud::updateConfig()` - every type's
  menu change goes through it - dates the change in `config_at`, online or not, and any configuration that arrives
  clears it; the next `fetch` sends its age as `configuration_age` and the server keeps whichever document changed
  later. A change the clock cannot date (see Time) is sent without an age, and the cloud's copy wins. Online, a
  change costs two small NVS writes more: the date, and clearing it when the echo arrives.
- **A regulation input that is missing has to be skipped where it is read, not zeroed in the settings.** Tent
  controller builds that zero it (`controller.cpp` writing `co2.target = 0` without a CO2 sensor, which is every
  controller for the moment of its start) store that 0 with a save at the knob before the cloud has answered. Whatever
  lets the device's copy win over the cloud's (settings changed at the knob during an outage) would carry such a 0 into
  the cloud, so it may only trust builds without that write (host run of the control code, 2026-12-22): those that send
  `configuration_age` are.

## Safety stops and failsafe

- Heater: PID by day and by night. The hysteresis rework (#52) was reverted in #57 (2026-08-20) because its settings
  were too complicated and did not work as expected; do not bring it back unasked.
- Fridge and controller force the heater off more than `HEATER_OVERTEMP_MARGIN` (5 °C) above the active target, since
  a heater socket switches fully on for any PID output above zero; the cut beats a manual override on heater sockets
  ([smart-sockets.md](smart-sockets.md)). The fridge ends every heater pulse from an `esp_timer` one-shot, because the
  loop task can block for seconds on a bad uplink (a fridge losing its connection heated to 34 °C).
- Before an OTA download, controller and fridge zero their outputs and push OFF to every socket synchronously.
  `wifiForceAllSmartSocketsOff()` loads the socket table first: an update that arrived before anything had loaded it
  switched nothing off. An OFF that is lost is sent again within the same 20 s, because nothing sends during the
  download. The plug switches its relay off.
- The controller has no actuator but the light: heater, dehumidifier and CO2 are smart sockets since July 2026 (no
  relay pins, fans, test mode, direct control or custom MQTT). Its failsafe zeroes heater, dehumidifier, CO2 and light
  after 10 consecutive sensor failures (a failed read, an SCD tick without data, a failed re-init without a sensor).
- The fridge takes the SCD4x readings once its SHT has failed 10 reads, and while the two are more than 15 °C apart -
  all the time then, not only on the pass with a new SCD4x sample - until the SCD4x goes quiet. Apart, one of the two
  is wrong and the firmware cannot tell which, so each load needs both to ask for it: it heats only with both below
  the target, cools and dries only with both above (`state.warmest`, `coldest`, `dampest`, `driest`), and the lamp's
  heat dimming goes by the warmer one, or it would run undimmed while the compressor is held back. A sensor broken
  high therefore keeps the lamp dark until it is replaced. Display and chart show the SCD4x. It ends below 12 °C, so
  readings at the border do not switch it back and forth. Its failsafe (heater, compressor, CO2, light)
  trips when the SCD4x fails 10 times.
- **An SCD4x that reads far warmer than the SHT is usually the same air, warmed by the device** (hosted data,
  2026-12-24): 16.3 °C / 57 % on the SHT and 30.7 °C / 23 % on the SCD4x hold nearly the same water vapour. In three
  days of hosted readings of fridges that log the deviation, every minute with the two more than 12 °C apart was of
  this kind: the vapour differed by less than 20 %. So `updateSensors()` compares the vapour pressure first (`scd_warmed`,
  `SAME_AIR_TOLERANCE` 30 %) and stays on the SHT, without a diary line; only a real contradiction is a deviation. It
  covers only an SCD4x that is the warmer one.
  In #313 alone (builds from `133f139` on, without this) a fridge stayed on the SCD4x for good, because 14 °C apart
  never gets below 12 °C: it showed 30 °C at 16 °C, rang its alarms, and would have heated too little and dimmed its
  lamp. Such a build should not go to beta or stable. Before #313 only single samples showed the SCD4x.
- After a power-on reset the SCD4x's first samples read 40-43 °C for about 20 s (hosted data, 2026-12-23), which made
  the fridge show them and log `message-ext-sensor-deviate`. Whether the comparison above covers those samples too has
  not been seen on a device.
- An SCD4x that lost its supply for a moment answers on the bus but measures only once it is told to. The fridge used
  to start it at boot only and stayed in the failsafe until a restart. It now starts it again when no sample came for
  10 s, at most every 15 s and only while the CO2 valve is shut, because the start blocks the loop for about 500 ms.
  The controller looks for its sensor anew once its failsafe has tripped.
- The controller regulates from the first reading of its sensor on, after a boot as after a failure. Until the first
  reading after a boot its outputs are off and its sockets are told nothing, so they stay as they were for those
  seconds; the dehumidifier's rest therefore counts from the first reading. Without a sensor the failsafe trips after
  10 passes and reports every socket off.
- The light's overheat protection (`max_temperature`, menu `Overheat Protection`) dims the lamp from full at that
  temperature to dark 1 °C above it, on the light's own SHT. Until the SHT has given a reading since boot, the light
  reports no temperature or humidity and does not dim. Before 2026-10-08 a placeholder of 20 °C and 20 % stood in
  for both, which the cloud stored as readings and the protection acted on - never dimming under the default 25 °C,
  dimming or darkening the lamp under a setting below 20.
- The light's failsafe, like the controller's (Chris, 2026-10-08): after 10 passes in a row without a reading the
  lamp is dark until a read succeeds, and then its schedule, ramps and `limit` take over again, from the level the
  lamp had before. While it holds, the light reports no temperature or humidity rather than the last reading, and
  it writes `message-ext-sensor-fail` (severity 1, the fridge's line for a failed SHT) when it trips, at most once
  per 15 min, so the diary says why the lamp went dark. Fewer failures hold the last good reading, as on every
  type. So a light without a working sensor stays dark, after following its schedule unprotected for the ten
  passes the failsafe takes to trip. Direct control (`mqttcontrol`) overrides it, as on the fridge. Before, a
  sensor that died left the protection dimming by its last reading for good.
- The AIR fan's temperature, humidity and combined modes steer its speed between `min_speed` and the half's
  `max_speed` by its own SHT. Until the SHT has given a reading since boot, the fan reports no temperature or
  humidity and a regulating mode runs at the half's `fixed_speed`, as the fixed mode does (Chris, 2026-10-08); a
  plug's CO2 dosing still slows it. Before that a placeholder of 20 °C and 20 % stood in for both, which the cloud
  stored as readings and the regulation acted on: a fan without a sensor ran as if the air were 20 °C and 20 %,
  at `min_speed` under the default targets. A read that fails later holds the last good reading; the fan counts
  no failures and has no failsafe.
- The Plantalytix Socket (`plug`) has its relay off until it has a reading and once its readings fail, in every
  mode but `timer`, and reports no climate then ([smart-sockets.md](smart-sockets.md#the-plantalytix-socket-plug)).
- A socket keeps the last target reported to it (`wifiReportSmartSocketOutputs()`) and has it re-sent every minute,
  so every branch that zeroes outputs has to report too. The controller's and the fridge's failsafes report every
  target off, `running` included, as the OFF mode does; cloud overrides and the timer roles still apply. Until #145
  they reported nothing, and a heater socket that was on when the sensor failed kept heating.
- **Known gaps (code reading, 2026-10-08):** a fridge reports no socket targets in test mode or under direct MQTT
  control ([smart-sockets.md](smart-sockets.md#open)). A fridge booted with a dead SHT regulates on 0 °C / 0 % for the seconds until the first SCD4x sample. The
  controller's failsafe writes no diary line (`sensor_fail_logged` in `controller.h` is never used) and keeps
  sending its last temperature and humidity; only `sensor_type` 0 tells the cloud.

## Security hardening (RED, EN 18031)

Decisions by Chris, 2026-11-27, for the radio-equipment security requirements:
- **Updates only over the air.** Nothing may need a person at the device to enter a key or similar (a public key
  via the knob is ruled out), and a USB re-flash is no regular path for devices in the field.
- **The update itself is neither signed nor encrypted.** It travels over HTTPS, with the server's certificate
  verified. Signing would also break moving a device to another server: registering ends in an OTA of that
  server's own build ([device-protocol.md 3.1](../device-protocol.md#31-post-deviceregister)).
- **HTTPS against public roots, plain HTTP still allowed.** Every HTTP call of the device (OTA, `register` with its `HEAD`,
  `claimcode`) checks an `https://` server against the public root CAs in `src/ca_bundle.gen.h`, which
  `dev-build.sh` generates from the build container's certifi (Mozilla's list) with ESP-IDF's `gen_crt_bundle.py`.
  So a device can be moved to any server with a publicly trusted certificate; a self-signed one fails. `http://`
  stays for local stacks and self-hosted servers without TLS. The Arduino core's mbedtls is built without
  `MBEDTLS_HAVE_TIME_DATE`: chain and host name are checked, certificate dates are not, so the clock does not matter.
  The handshake is limited to 30 s (`beginHttp`): the framework's 120 s default outlasts the 60 s loop watchdog.
  The Arduino core's bundle check looks only at the issuer of the topmost certificate the server sends: a chain
  that ends in a cross-sign by a root no longer in Mozilla's list fails even when the root below it is in the
  bundle (`www.google.com`, GTS Root R4 cross-signed by GlobalSign Root CA, November 2026). Let's Encrypt chains
  work (checked on the fridge: a valid name answered, a wrong name, a self-signed and an expired certificate were
  refused).
- **The OTA takes only a 200.** Before, any status was written into the update partition.
- **`fwupdate` is gone** from the firmware: it took a download from any URL, and the server never published it.
  The topic stays reserved ([ADR 0001](../adr/0001-app-rewrite-data-model.md)).
- **MQTTS stays as it is:** dev and production builds carry the CA; plaintext MQTT remains for local setups and for
  devices on older firmware.
- **The setup access point stays open** (no passphrase): it opens only after a menu action at the device and is
  rarely used.
- **No secrets in the serial log:** the boot log no longer prints the MQTT password.
- **No flash encryption:** irreversible eFuses and a bootloader the prebuilt Arduino core does not have are too
  much risk, and the device holds no real user data - its credential is per device and revocable on the server.

## OTA and update channels

- The OTA path is [device-protocol.md 10](../device-protocol.md#10-the-ota-path). `message-device-firmware-update` is
  queued only when an attempt returns without rebooting (`Fridgecloud::handle()`), and builds that queued it before the
  download published it only then, too: an "Update asked for" line in the diary is an attempt
  that did not complete, and repeats are the clearest sign an update is not landing. Whether a build took is the
  firmware id the device reports afterwards.
- **A download ends by itself** (`updateFirmwareFromUrl()`, since 2026-12-22): 30 s without a byte, 15 min in all or
  a write the flash refuses give it up, and only a whole body reaches `Update.end()`. Before, `connected()` was the
  only way out of the loop, and it stays true when the peer vanishes without closing: the device sat in it with its
  outputs off and the watchdog fed, until somebody pulled the plug. The loop draws a frame every 100 ms, not at every
  128 bytes: by the I2C clock a frame takes about 26 ms (computed, not measured), so the drawing was most of a
  download's time, and with it of the time the outputs are off. On the development fridge an update fell from up to
  ~7 minutes to about 75 s (2026-12-22); the first one away from an older build stays slow, as the running build does
  the download. It keeps the display lit with `ui.wake()`; a knob step (`ui.next()`) is kept for the next tick and
  reached the screen below. `Update.end(true)` must not be called when nothing was received: it writes the header it
  left out, which is then whatever its buffer held.
- Rollout (`server/src/modules/v1/fleet/firmware-rollout.service.ts`): a sweep every 10 s per class and channel
  (`RELEASE_CHANNELS` in `shared-types/src/v1/firmware-channels.ts`, which the admin screens offer: `stable`, `beta`,
  `alpha`; never `manual`), at most `concurrentUpdates` devices at once, none once `maxFailures` updates have failed,
  an update failing after 10 min (`updateFilters`/`updateDeadline`, by which the fleet's build stats and the admin
  health card count too). `rollout.paused` holds a class; `rollout.percent` stages it by a hash of the device id, so a
  device stays inside or outside the share. A device that owes an update is told 30 s after it is seen, and again with
  the delay doubling up to 24 h.
- Channels (`firmware.channel` of a device): a new device starts on `stable`, pinned to the build it registers with
  (Chris, 2026-10-02); registering again re-pins the class's stable build and keeps the channel; giving the device up
  puts it back on `stable` (Chris, 2026-12-22). A `manual` device
  gets exactly the build it is pinned to: a grower may pick any build that was ever stable, anything newer than the
  newest of those, and the running and targeted builds (`GET /v1/devices/{id}/firmwares`, `PATCH /v1/devices/{id}`;
  Chris, 2026-10-06). The list offers an administrator the same (Chris, 2026-12-18); only `PATCH` lets one put a
  device on any build. Migration `005-devices` mapped the old fields
  (`cloudSettings.firmwareChannel`, else auto-update on to `stable`, else `manual`).
- In the app `manual` is the firmware card's switch "Automatisch aktualisieren" off
  (`webapp/src/screens/devices/Firmware.tsx`; the redesign session of 2026-11-12). The pick and "Installieren …"
  write `PATCH /v1/devices/{id}` with `firmware: { channel: 'manual', targetId }`. Switched off, the pick starts on
  the build the device runs, named even where the list lacks it (Chris, 2026-12-18). "Jetzt aktualisieren" /
  "Update vom …" is that same pin onto the stable channel's current build, offered only to a `manual` device whose
  running build is known to the list and older (`firmware-builds.ts`).
- **Switching the channel sends the channel alone** (`firmware: { channel }`, `targetId` left out keeps the
  server's; #306). A client never echoes the `targetId` it read: the sweep moves a device's target within ~10 s of
  it joining a release channel, the page re-reads devices only every 30 s, and a stale target sent by anybody but
  an administrator reads as pinning another build - refused 403 `firmware_pin_admin_only` ("Das darfst du hier
  nicht."), which is what a grower met who switched updates on and then picked Alpha.
- **What a channel would install is `current`** of `GET /v1/devices/{id}/firmwares`, not a build searched for in
  `items`: the list is paged and leaves out a build that never was stable and is older than the last stable one, and a
  channel left behind on such a build still installs it - a step back the app has to show before the channel is saved.
- **Checking the card on a stack without real firmware** (the redesign session of 2026-11-12): a fresh stack has
  no build, so the card says "Version nicht bekannt" and the pick "Keine Builds für diese Geräteklasse". Register
  a build with `POST /v1/admin/firmwares` (`{ classId, name: <type>, version: <build name> }`, as an admin) or a
  `./build-fw.sh` against the stack - `/admin/firmware` has no form for it -, give it a file there ("Datei hochladen" -
  any file does for a simulated device, which reports the id it is told) and point a channel at it with "Übernehmen". A class is
  all devices of one type on the stack: pointing `stable` at a build tells every device of that type that follows
  `stable`, so use a type whose devices are yours to update. A simulated device reports the new id a few seconds
  after being told; the card shows it at the next read of the device list (the 30 s beat).
- A build is not deleted while a channel of a class points at it (409 `firmware_in_use`).
- The firmware id is a uuid, not an orderable version: gate a new feature on a capability the device announces, never
  on its version ([device-protocol.md 12](../device-protocol.md#12-extending-it-safely)).

## Device UI

The display, the knob and the menus have a document of their own, [firmware-display.md](firmware-display.md). The
headings below stay because the code points at them.

### The knob and the loop task

What blocked the knob, why it is read in an interrupt, `busyui`, and the rules for code that waits on the network:
[firmware-display.md](firmware-display.md#the-knob-and-the-loop-task).

### Device menu: the redesign (December 2026)

Chris's decisions on the menu, its structure, and "Phase 2: the grow cards":
[firmware-display.md](firmware-display.md#device-menu-the-redesign-december-2026).
