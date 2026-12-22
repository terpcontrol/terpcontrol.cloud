---
summary: When a test needs real hardware or real data - /firmware-check beyond its skill and getting builds onto devices, connection-loss tests, taking over and driving the development devices, reading a device's screen and turning its knob over USB, the real Terp Cam, restoring and testing on a copy of production data without anything leaving it, verification passes
updated: 2026-12-22
source: driving the development devices for the audit (2026-12-22); recovering the development fridge from a crash-looping test build over USB (the menu redesign, 2026-12-16); a maintenance ended on the device's menu closing the cloud's window too (2026-12-12); Chris (instructions 2026-08-25..2026-12-12, dated inline); the serial console for screen and knob (2026-12-12), used while a menu action blocks (2026-12-13); agents' findings in sessions and PRs 2026-08..2026-10 (#79-#141); connection-loss tests (2026-10-12); codebase cleanup and its run on the development devices (2026-10-08); checked against the code 2026-10-08
paths:
  - .claude/skills/firmware-check/**
  - build-fw.sh
  - restore.sh
  - backup.sh
  - migrate-check.sh
  - device-console.sh
  - scripts/device-console.py
  - firmware/src/serialconsole.*
---
# Testing with real devices and real data

Everyday testing - suites, simulator, own stacks, browser checks - is in [testing.md](testing.md). Rollouts are in
[AGENTS.md](../../AGENTS.md#firmware), the release switches of `build-fw.sh` in
[ci-and-release.md](ci-and-release.md#firmware-releases), restores and migrations in
[server/src/migrations/README.md](../../server/src/migrations/README.md).

## Firmware on the development devices
- `/firmware-check` ([skill](../../.claude/skills/firmware-check/SKILL.md)) is a firmware PR's hardware test. Beyond it:
  - Chris scopes it in words (2026-08-25): `/firmware-check #75 without controller`, `#77 run only first cycle`. The
    PR comment then names each type left out as not verified on hardware (shared code such as `wifi.cpp` or the
    portal page reaches all five); after one cycle the standard comment is not posted.
  - A PR that touches the server too needs it rebuilt from the merged tree (`docker compose up -d --build server`)
    before the firmware is built: the skill's plain `up -d` does not rebuild an image.
  - `run-cycle.sh` reads `.env` itself, `verify.py` does not: export `API_URL_EXTERNAL` and `AGENT_TESTING_*` or it
    exits 2 at once. It runs up to 15 minutes, past a 10-minute tool timeout: run it in the background and do not
    pipe it into `tail` when its exit status matters. It signs in on every 15 s poll, against the sign-in limit.
  - A timeout on a device that stays online, with no update attempt in its diary, is a device never offered the
    build, not a firmware defect: its `firmware.channel` is `manual`, the class's `rollout` is paused or below 100
    percent, or earlier failures reached the class's `maxFailures` (`firmware-rollout.service.ts`). While it flashes
    and reboots a device is offline for up to about 5 minutes; that is normal.
  - It catches ESP32-only compile errors the desktop build misses (a `const` method calling `WiFiClient::connected()`).
  - It can run from a throwaway worktree instead of switching the main checkout: `git worktree add` the merged state,
    copy the main `.env` (its `COMPOSE_PROJECT_NAME` makes compose act on the main stack) and run it there. Such a
    worktree lacks the git-ignored `docker-compose.override.yaml`, so the server rebuild there recreates the main
    stack's other containers too (volumes kept); rebuild once from the main checkout afterwards to put it back.
  - `verify.py` waits for every device of a type in the test account: one that has been silent for weeks times its
    type out. Leave it out only on Chris's word (2026-11-14: a second fridge silent for two months) and name it in
    the PR comment. The simulated `demo-*` devices a `./simulate-device.sh demo-seed` left in the account count too
    (`firmwareId` `simulated-firmware`, they never update); the same rule holds for them. Chris left both out again
    for #302 (2026-12-17): three `demo-*` devices and that fridge, all silent for weeks. `verify.py` has no switch
    for it, so a copy that skips their ids ran.
  - **One check or firmware build at a time per machine.** `build-fw.sh` copies the tree into the shared Docker
    volume `fg2_firmware` and every build reads it from there, so a second session's build swaps the sources under a
    running cycle; and two rollouts to one class fight over the same devices. Chris had a check running in another
    session and said to wait 30 minutes (2026-11-27). Before starting, check that no `plantalytix-buildcontainer` or
    `fw-temp-container` runs (`docker ps`) and that every device's `state.updateEndedAt` is later than its
    `updateStartedAt` in `GET /v1/devices`. A clash in the middle of a build shows as the archiver missing an object
    file it just compiled (`ar: ... Adafruit_GFX.cpp.o: No such file or directory`); the same build passes on its
    own (2026-12-13). The check before starting does not close the race: two checks once started 4 s apart, and the
    devices then took the other one's builds. `GET /v1/admin/firmwares` names whose cycle is running by the tag
    (`check-pr<N>-...`); wait until that check's devices run its cycle 2 builds and no build container is left.
  - **A PR that conflicts with master** is skipped by the skill. On Chris's word to resolve it (2026-11-27): merge
    `origin/master` into the PR branch in a worktree, compile every type with `FW_NO_UPLOAD=1 ./build-fw.sh` (it
    also uses `fg2_firmware`, see above), commit and push the merge (no force-push). The PR tip is then the
    post-merge state, and the cycles run from that worktree. On the display-language branch (#186) master's new
    display strings had to go into `firmware/lib/fghmi/texts.def`, the PR's text table.
- Compile-only builds are in [AGENTS.md](../../AGENTS.md#firmware). Build every type that compiles a changed shared
  file; one type compiling proves nothing about the others. In a `while read` loop give `build-fw.sh` `</dev/null`:
  its `docker run -i` eats the loop's stdin and silently skips the remaining iterations.
- **A device fetches updates from the API it was built against** (`API_URL_EXTERNAL` at build time, or a server set
  on the device) and dials the MQTT host and port it was built with. A rollout from a stack on other ports never
  lands; OTA from a test stack needs a build against it, or the stack holding the main stack's ports, API included.
  A port forward round it was refused as traffic redirection - do not try.
- **One test build on one device:** as admin, `PATCH /v1/devices/{id}` with `firmware: {channel: "manual", targetId}`
  (rollouts skip `manual`). The server tells the device about 30 s after it next reports; one that has stopped
  reporting status never hears it - a reboot command brings it back.
- **The release path on a local stack:** `fgcli.py` signs in with `AUTOMATION_TOKEN`; run by hand in the build
  container it needs `host.docker.internal`, not `localhost`. Check with `fgcli.py list-fw` and
  `GET /device/firmware/<id>/firmware.bin`; `DELETE /v1/admin/firmwares/{id}` removes a throwaway build.
- Reading a configuration back from the cloud proves nothing about the device: its `onConfig` stores the payload as
  sent. Confirm on the device (display menu, behaviour), and test a capped setting below its cap.
- Heater control on the fridge also needs its duty cycle checked with the broker unreachable (drop its packets): the
  fault #109 fixed shows only while the loop task blocks on a bad uplink. #109-#111 were merged on compile checks only.
- The device's own pages without hardware: serve the real `INDEX_HTML_GZ`
  (`firmware/src/html_compressed/index.html.h`) behind a mock of `/`, `/server`, `/scan` and `/config` and drive it
  in Chromium (SSIDs with `'` or `<script>`, 360 px, light and dark). Gzip is only approximated, so roll it out to a
  device before merging.

## Connection-loss tests
How a device behaves without the cloud, on the stack the development devices talk to (2026-10-12). Every device
on it takes part; ask Chris first, as for taking them over.
- Three outages, each a different failure: `docker pause` on the broker leaves its port open with nobody answering
  (TCP connects, the TLS handshake never ends); `docker stop` on the server keeps the broker up but fails every
  login (CONNACK 4, after ~5 s); `docker stop` on the broker refuses the connection (~80 ms). Run one longer than
  ten minutes: that fills the reading buffer, and what happens after the return is what matters.
- Judge recovery by the readings, not by the broker: a device can be connected and still send nothing
  (`state.lastSeenAt` from `GET /v1/admin/devices`, `firmwareId` beside it). The broker log
  (`docker logs <broker>`) names each attempt by user or client id, so it counts attempts per device without a
  serial line; reboots arrive afterwards as `message-device-booted` system entries.
- The fridge's serial log prints `[mqtt] connecting` / `attempt N failed ... next in` / `connected in ... (stack
  left)` and the `[health]` heap line every minute. Gaps between its once-a-second `[hh:mm:ss] MODE` lines show
  how long the loop stood still.
- **Wi-Fi taken away** is tested with the device's own knob and display, not with a test-only switch added to the
  firmware (Chris, 2026-12-17). The menu's way is System -> WLAN -> "WLAN löschen", and it does more than drop the
  link: it erases the saved network *and every paired smart socket*, then restarts - so the grow queue and push held
  in RAM go too, and the device needs the Wi-Fi password entered at the knob afterwards (by a person, not an agent).
  Ask before running it on a development device with sockets. A run of 2026-12-17 (network taken away ~8 min by a console switch, since removed) showed
  the display and knob responsive, eight entries queued ("8 warten"), the ninth refused, and all eight written for
  their press time after the return.
- Poll with the automation session: signing in as the admin account on every poll soon runs into the sign-in limit
  (429) for a while.

## The development devices
Chris's development devices (one of each type, the fridge with a Terp Cam) talk to whichever local stack holds the
ports their firmware dials. They are there to be tested and broken (Chris, 2026-09-23): a verification may drive the
write paths - targets, presets, plans, alarms, maintenance, output forcing, socket pairing, camera test images,
reboot, firmware update, renaming and moving. The first pass that did found a blocker six read-only passes had missed.
- **Taking them over:** ask Chris first. Stop the stack that holds their ports with `./stop.sh` (not `down`: its volumes
  survive), bring yours up on those MQTT ports with an `API_URL_EXTERNAL` the devices reach (the camera relay address
  derives from it) and wait - they reconnect on their own backoff within minutes. Give them back the same way.
  Your stack only gets through the broker with data that knows the devices; the quickest way is a copy of the stopped
  stack's volumes (same images on both): `docker compose -p <yours> create mongodb influxdb`, then per volume
  `docker run --rm -v <theirs>_mongodata:/from:ro -v <yours>_mongodata:/to mongo:9.0 sh -c 'cp -a /from/. /to/'`
  (and `influxdata`), start `mongodb`, take the webhooks out
  ([runbook](../runbooks/test-against-a-production-backup.md#taking-the-webhooks-out)), then `up --build -d`. The env
  is a copy of theirs with its own `COMPOSE_PROJECT_NAME` and the mail, push and Telegram values emptied; their
  volumes stay untouched, so giving the devices back is `stop` on yours and `start` on theirs.
- **One agent per device:** two agents commanding one device produce nonsense that looks exactly like a defect.
  Parallel across devices, serial within one (its findings verified one at a time); read-only agents are told that
  state will change under them.
- **Snapshot and put back** every device, camera, space and grow; diff field by field afterwards (`lastSeenAt`,
  `lastStillAt` and `lastError` move on their own; so do the device-reported socket `stateChangedAt` and
  `state.socketsReportedAt`, and ending maintenance - from the app or the device's menu - stamps
  `state.maintenanceUntil` with its end, which starts the alarm settle, instead of clearing it - no route sets these
  back). Probe records get a recognisable name and are
  deleted. Only the controller and the fridge act on the maintenance command; a fan or a light shows it in the cloud
  alone. Drive a device as an account (the `ADMINUSER_*` one may manage every device): the automation session reaches
  `/v1/admin/*` only. Firmware update and reboot go to one device, once, with the firmware id noted before and after;
  anything that would need physical re-pairing, such as a factory reset, is described, not done.
- **A climate preset changes more than the settings** (2026-12-22): `POST /v1/spaces/{id}/preset-applications` also adds
  a phase to the grow standing there and moves the bounds and the `presetId` of the device's alarm rules. To put it
  back: delete the phase with `DELETE /v1/grows/{id}/phases/{phaseId}` (deleting its diary entry alone left the phase),
  apply the old phase's preset - the only thing that gives the rules their old `presetId` -, then write the
  configuration and the rules' `watch` from the snapshot.
- **A schedule with 24 hours of light has no night**, so the server leaves the night's figures as they are, also in
  a `PUT` of the whole document (`idle-figures.ts`). To restore them, write the document once with a real night and
  then with the old schedule (2026-12-22, the development fridge runs on such a schedule).
- **Drying started and ended takes a device's stage alarm rules with it** when its climate had no name (`control.preset`
  null, targets set by hand): the end drops the thresholds until a climate is written (`namedAfter` in
  `device-configuration.service.ts`). Before a drying test save the rules as well; to put them back, apply the grow's
  own stage as a preset - a phase the grow already stands in is not added again - and write the old configuration after
  it (2026-12-22, the development fridge).
- **Regulation switched off does not come back with a `PUT` of the settings**: `workmode: off` in the document leaves
  the device regulating. Switch it off with `PATCH /v1/devices/{id}/configuration` and `{"set": {"control": false}}`,
  and read `control.running` afterwards (2026-12-22, the development controller stands on off).
- **`docker pause` on the server does not stall a firmware download on Docker Desktop**: its port forwarding has taken
  the whole image within a second, and the update went from 20 % to the end with the server paused (2026-12-22). To
  stall or cut one, put a small TCP proxy of your own on the API's port that holds the download back.
- The user token is short-lived: a script that runs for minutes signs in again before every write, above all before
  the one that restores the settings (a 401 there left a plug on its test settings, 2026-12-22).
- The development light has no working sensor (`message-ext-sensor-fail` after every boot), so it stays dark whatever
  its schedule says: nothing about its lamp can be tested on it. The controller and the plug have no CO2 sensor
  (2026-12-22).
- **On any deployed environment, check whose device it is first:** a change there (a grow plan started) reaches the
  hardware at once (Chris, 2026-10-05).

## Screen and knob over USB
A device on a USB cable can be read and operated without anybody in front of it: `./device-console.sh` on the machine
it is plugged into (the development fridge's is the one `log-device.sh` runs on) reads the display and turns and
presses the knob through the serial console of `firmware/src/serialconsole.h`, the same path the real knob feeds.
The console is only in development builds: put one on the device with `FW_SERIAL_CONSOLE=1` on `build-fw.sh` (for
example with the one-device pin above). Releases and builds without the switch do not answer, so a `/firmware-check`
or a plain rollout takes the console off the device unless `FW_SERIAL_CONSOLE=1` is exported for it (`run-cycle.sh`
passes it on to `build-fw.sh`). A change to the console is tried with and without the switch: the build without it
must boot and stay silent, the one with it answer.
- Run it non-interactively over SSH, without `-t`: `ssh <host> 'cd <checkout> && ./device-console.sh screen'`. Each
  command takes about two seconds (one build-container run).
- `screen` prints the stack depth (1 = dashboard), whether the display is dark, every run of text with the cursor
  position it starts at (`*` marks dark on light: the selected menu entry) and the picture in half-block characters.
  `screen --png > screen.png` brings the picture home for a look. Icons, bars and lines are only in the picture.
- `key l2 p` turns left twice, presses and prints the screen it leads to; `h` is the long press, `r` turns right,
  `w` wakes a dark display and keeps a lit one lit. A dark display (30 s without a key) takes its first key only to
  wake up - the firmware's own rule - so every key command starts with a `w`, and the keys given are the keys that
  act. A `w` that did nothing on a display about to go dark let the next key be swallowed as the wake-up, which once
  pressed the wrong menu entry: hence it keeps the display lit. Keys go one per UI tick (100 ms); the answer comes
  once the last one is drawn.
- Only one process can read a serial port. `screen` and `key` open it themselves and refuse while anything else holds
  it, `log-device.sh` included. For the log and the knob together, `./device-console.sh start` holds the port, writes
  the log with timestamps to a file and lets `screen` and `key` through; `log -f` follows it, and so does
  `log-device.sh` while `start` runs. `stop` gives the port back. Check `status` first and stop again when done: the next person reaches for `log-device.sh`.
- Several sessions on one device (2026-12-12: a crash repro and a timing measurement on the development fridge): one
  of them holds the port with `start`, the others read its log with `log` and never open the port; whoever puts a
  build on the device tells the others its id, and each `key` is agreed first - see "One agent per device" above.
  A measurement build keeps the console only if it is built on top of it.
- While a menu action blocks the UI loop - pairing a camera or a socket, about a minute - `screen` and `key` get
  no answer and say so; the log goes on. Poll `screen` until the result shows (2026-12-13).
- Opening the port does not reset the device (the DTR and RTS lines are left as the kernel raises them, together).
  Firmware before the console restarted on any `r` byte on the serial port, so nothing the console sends contains
  one; a lone `r` at the start of a line still restarts. Release builds keep the old restart on any `r`.
- **A test build that crash-loops cannot be updated over the air:** the server tells a device about a pinned build
  only after it has reported, and a device that panics seconds after connecting never does (2026-12-16). It has to
  be flashed over USB, and the development fridge's USB adapter does not drive GPIO0, so esptool's auto-reset only
  restarts it ("Wrong boot mode detected"). Someone at the device holds BOOT, taps EN/RST and lets BOOT go; then,
  on the machine with the port, `device-console.sh stop` and esptool from the build container
  (`docker run --rm --privileged -v /dev:/dev -v <bin>:/fw.bin:ro plantalytix-buildcontainer`, the tool under
  `~/.platformio/packages/tool-esptoolpy/`), every step with `--before no_reset` and every step but the last with
  `--after no_reset` - a reset in between leaves download mode: `erase_region 0xd000 0x2000` (otadata, so the
  bootloader starts the factory app) and `write_flash 0x10000 <firmware.bin>` (the factory partition; NVS and its
  identity stay). Fetch the bin with `GET /device/firmware/<id>/firmware.bin`. A wait loop that polls `chip_id`
  every second and flashes as soon as it answers spares agreeing on the moment. The fridge then needed a press of
  EN/RST to start; later OTA updates go to `ota_0`/`ota_1` as usual.
- `device-console.sh start` can stop logging while still holding the port (seen after the device was reset under
  it): `log` shows nothing new and `key` gets no answer though the device reports to the server. `stop` and `start`
  again. It also happens to one left running for days (four days, log silent for one, 2026-12-22): when another
  session started it, ask Chris before stopping it.
- Development only, behind its own switch (Chris, 2026-12-12): the firmware is tight on flash, and a development tool
  must not change the release image. Without `FW_SERIAL_CONSOLE` the image is the size it was before (fridge
  1,486,496 bytes either way); with it about 2.3 KB larger. `DEVELOPMENT_BUILD` could not serve as the switch:
  `dev-build.sh` sets it for every build, releases included.

## The real Terp Cam
- A change to what a camera stores or how the app shows its pictures is checked before and after on the development
  fridge's Terp Cam, not on the simulator alone (Chris, 2026-11-26): the emulated camera sends a 640x360 test
  picture and none of the real camera's own overlays or quirks.
- Its power is not a grower's (Chris, 2026-12-12): the camera has a supply of its own and the fridge's ESP32 runs
  off the development board. Supply dips under load - the `POWERON` resets at pairing and with every still
  ([terp-cam.md](terp-cam.md#limits-and-failure-modes)) - do not show on it; check such a fix with the hosted data
  (boots against the server's relay lines) or on a module powered as in a grower's fridge.
- Leave it exactly as found (Chris, 2026-09-08): read a setting before changing it, restore it and read it back -
  blind probing has cost a camera reboot. Never factory-reset it: that unpairs it and drops it to its setup access
  point. LAN access from the test machine is for diagnostics, never for what ships ([rules](terp-cam.md#rules-chris)).
- Do the cheapest decisive check first: a LAN-direct probe answers a protocol question in minutes, no flashing. The
  probe scripts are not kept in this repository; internal notes on them exist.
- Measuring capture success: no probe sessions of your own meanwhile (they take the camera's ~4 session slots); press
  the real test button (`POST /v1/cameras/{id}/test-captures`) at production spacing, e.g. 20 times 30 s apart,
  signing in per call. After changing the light wait 60-75 s (the IR switch has hysteresis); a lit scene makes the
  larger keyframes and is the real test of fragment loss. The bar for relay changes is in [terp-cam.md](terp-cam.md).

## Copies of production data
Real data has shapes the simulator never makes - most devices never named, cameras behind devices offline for days,
places holding only system lines, years of old diary text - and rounds green on simulated data still had dozens of
defects on it. A shape found this way goes into the legacy fixture, which also carries what simulated devices never
write (grows, plans, alarms).
- **It is real people's data.** Backups live outside every repository (where: the developer's `CLAUDE.local.md`);
  throwaway copies are deleted when done.
- **Use the focused backup** (Chris, 2026-09-24): a trimmed copy of a few accounts in the old shape that restores and
  migrates in about a minute. The full backup takes about half an hour; keep it for what the focused one cannot answer.
  A new one is a restored copy with most of it deleted, saved with `./stop.sh server` and `./backup.sh`
  (`BACKUP_FILENAME` names the `.mongodump`/`.influxdump` pair; `mongo` or `influx` as argument saves one half).
- **Nothing may leave the copy.** Its server acts on real accounts the moment it boots: the first one at once tried
  to mail a plan step to a grower, stopped only by SMTP pointing nowhere. Leave `SMTP_SERVER`, `VAPID_*` and
  `TELEGRAM_BOT_TOKEN` empty in its `.env`; webhooks live in the data and have no switch, so they come out of the
  data before the first boot.
- **A stack of its own** (Chris, 2026-09-19), restored onto empty databases with no server running. The steps - the
  database names the restore needs, compose name and ports, the restore, taking the webhooks out, the migration - are
  the runbook [Testing against a copy of production data](../runbooks/test-against-a-production-backup.md).
- `restore.sh` ends with one line `RESTORE SUCCESSUL: <name>` (sic): `until grep -q 'RESTORE SUCCESSUL' <log>`. A
  waiter expecting two such lines kept a finished restore "running" for hours.
- **The migration is done when the database says so:** every step in `server/src/migrations/steps/` recorded in
  `migrations`, and the invariants the change cares about hold (for the rewrite: no UUID-named spaces, every camera
  dated, no English headings kept, no diary line with credentials). Log waiters matched the previous boot's last
  line, and real devices' MQTT auth traffic pushed the migration lines out of the tail.
- Every boot creates the `ADMINUSER_*` account or resets its password and admin flag; after a restore made while the
  server ran, the testing credentials answer 401 until it restarts.
- The testing account is one account; database totals are install-wide. Brief verifiers with what it owns, or they
  report missing data. What it lacks (plants, share links, Telegram, Premium) rests on the suites.
- **Never a second API on the copy's databases:** it would ingest twice and reach the devices. Check webapp changes
  with a dev server against the running API (`VITE_API_URL=<its API> npm start`), server changes with the suites,
  and rebuild the copy's server only from the merged branch.
- Rehearsing migration steps on a throwaway MongoDB copy: leave out `imagedata.chunks` (the bulk; step 012 reads
  `imagedata.files` only) and the firmware binaries. `--dry-run` writes nothing, so the steps that read what earlier
  steps build find nothing there; run the chain for real on the copy, then delete it.
- A database a newer server migrated cannot serve an older one: every device fails MQTT auth with "device not
  found". Older code gets a backup restored into its own stack.

## Verification passes
How the rewrite was verified (Chris, 2026-09-22): restore, migrate, drive the app as the testing account for bugs,
completeness and consistency, fix what is found in the same pass, and start again from a fresh restore until a pass is
clean. One broad driving agent plus lenses (truth, time, empty states, consistency, access, failure, craft); each
finding goes to an adversarial verifier that refutes what it cannot reproduce, and confirmed ones to fix agents with
disjoint files. Verifiers echo the finding's title (pairing by index once filed every verdict under the wrong
finding), get the account's real inventory, and are told that finding little is expected and inventing is not. No
account-wide actions such as "Sign every other browser out" - one agent pressed it on a copy.
