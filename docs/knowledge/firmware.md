---
summary: Working on the device firmware or on what the server does with it - build, flash size, serial log, OTA and update channels, memory, NVS and RTC limits, the network task, reconnecting and the daily recovery reboot, which settings copy wins after an offline change, safety stops, known gaps, the knob and calls that block the loop task, the menu redesign
updated: 2026-12-24
source: the SCD4x warmed by the device, told by the water vapour (hosted data, 2026-12-24); the builds the channels point at beside the list (2026-12-24); Spanish on the display (2026-12-24); the reconnect storm after a setup AP drops (code and framework, 2026-12-23); the SCD4x reading hot after a power-on reset (hosted data, 2026-12-23); the later of two settings copies wins after an offline change (Chris, 2026-12-17, after a knob change on the development fridge was taken back); a missing sensor zeroing the CO2 target in the settings (the audit session, 2026-12-22); the network task (Chris asked for it, 2026-12-17, after the knob work showed what blocks the loop task); a channel change refused as a pin (#306, 2026-12-18); the device menu redesign (Chris, 2026-12-16), its grow cards (Chris's answers of 2026-12-16) and on every type, the controller regrouped like the fridge (Chris, 2026-12-17), Home's cards and no action on a lone press (Chris, 2026-12-17); the knob that did nothing for seconds, measured on the development fridge (2026-12-12); flash is scarce (Chris, 2026-12-12); POWERON loops under Wi-Fi load and the button ISR (code and hosted data, 2026-12-12); the Wi-Fi scan that never ended (reports of modules restarting while pairing a Terp Cam, 2026-12-07); no register form on /admin/firmware (Chris, 2026-12-01); the build container's rebuild failing on GitHub submodules (stream relay session, 2026-12-01); a staging build installed by production, 2026-12-01; Chris (decisions 2026-07..11); agent sessions and PR descriptions 2026-05..10, #145; commit history; codebase cleanup (2026-10-08); checked against the code on 2026-10-08; connection-loss tests on the development devices (2026-10-12); `manual` in the app and checking the firmware card on a stack without firmware (the redesign session of 2026-11-12)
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
- The boot log prints the device's MQTT username and password, and an NVS dump (`esptool.py read_flash 0x9000
  0x4000`) holds the WiFi password and other secrets: keep both out of issues, pull requests and the repository.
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
  control. A fridge booted with a dead SHT regulates on 0 °C / 0 % for the seconds until the first SCD4x sample. The
  controller's failsafe writes no diary line (`sensor_fail_logged` in `controller.h` is never used) and keeps
  sending its last temperature and humidity; only `sensor_type` 0 tells the cloud.

## OTA and update channels

- The OTA path is [device-protocol.md 10](../device-protocol.md#10-the-ota-path). `message-device-firmware-update` is
  queued in the `firmware` handler, and the download runs inside that same handler, so (code reading) the line is
  published only when an attempt returns without rebooting: an "Update asked for" line in the diary is an attempt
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

### The knob and the loop task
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
- Since the network task (see [Connection and recovery](#connection-and-recovery)) the MQTT publishes, the tunnel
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

### Device menu: the redesign (December 2026)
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
