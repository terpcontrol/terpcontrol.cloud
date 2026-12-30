---
summary: Cameras in this software - Terp Cam pairing on a device, a Terp Cam read off its own RTSP stream, the cloud's P2P client behind the device relay, RTSP cameras, polling, camera records, health and diary lines, limits, failure modes and env variables; read before changing camera code; stills and timelapses are in camera-pictures.md
updated: 2026-12-30
source: a fridge resetting when the setup AP goes away, read in the hosted data, the grower's screens, the code and the framework (2026-12-23); the camera's spoken announcements muted at pairing, without an option in the app (Chris, 2026-12-17); the compressor rest and the reported loads after pairing, from the PR #281 review (2026-12-13); modules restarting at pairing and with every still, read in the hosted data and the code (2026-12-12), the fix's pairing tried over the knob on the development fridge (2026-12-13); false "camera not found" lines, read in the code and the development fridge's diary and the hosted data (2026-12-10); a Wi-Fi that keeps devices apart, given as a possible cause only where the camera is not found (Chris, 2026-12-07); the date a camera first delivered (Chris, 2026-12-01); a stream read through a device over a relay instead of the MQTT tunnel (Chris, 2026-12-01); camera orientation and the display stamp (Chris, 2026-09-29, PR #132); the OSD switch and orientation tried on the development fridge's Terp Cam, the caption without a second time and the portrait card (Chris, 2026-11-26); the OSD switch on the setup AP confirmed on that camera (2026-11-27); a Terp Cam judged from its controller's return, after the seventh whole-app walk (the redesign session's fix round of 2026-11-15); one picture time for a silent place (the redesign session's fix round of 2026-11-15); a film's caption by the nearest line and measured widths, a film of too few pictures refused at the request, the rest of today filmed from the camera page, a public card drawn over its newest picture (the fourth whole-app walk's fix round, 2026-11-14); a stream test's details, the film's caption, curve and type by the frame, the dark film's refusal worded (the third whole-app walk's fix round, 2026-11-14); a claimed controller's Terp Cam made at the claim, a film of the dark refused at the request, a late device said once on the camera page, the overlay's curve under its readings (the redesign session's fix round of 2026-11-14); a stream's address tested by a route that makes no camera (Chris, 2026-11-14); a paired camera called Terp Cam (Chris, 2026-11-13); a stream address checked before anything is added, a test that adds nothing, a guest without a place of his own (the redesign session of 2026-11-13, after the whole-app walk's third report); the test button on a device that is not live (the redesign session of 2026-11-13); the camera page's reads (the redesign session of 2026-11-12); its day in the address, the film asked for and the settings' one Save, after that session's critic's walk (2026-11-12); Chris (decisions, PR reviews 2026-08..10; the reset on a camera report 2026-11-25); PRs #10-#140 and their sessions; commits since 2026-01; codebase cleanup (2026-10-08); checked against the code 2026-10-08 and 2026-12-30; an HTTP snapshot read with the server image's ffmpeg (2026-10-08); the stream path measured on a development camera on the LAN and through the tunnel (2026-11-25)
paths:
  - firmware/src/terpcam.*
  - server/src/modules/v1/camera/**
  - server/src/modules/device-protocol/hardware-report.service.ts
  - server/src/modules/tunnel/**
  - shared-types/src/v1/capture.ts
  - webapp/src/screens/camera/**
  - webapp/src/api/cameras.ts
---
# Terp Cam and other cameras

The wire contract is in [device-protocol.md](../device-protocol.md): the `webcam_*` keys and the camera row made
from them ([6.2](../device-protocol.md#62-hardware-info)), `cam_relay` ([8.5](../device-protocol.md#85-cam_relay)),
the poller, the capture budget, the relay's steps, framing, cipher and timers, and the tunnel
([9](../device-protocol.md#9-the-still-cycle), [9.1](../device-protocol.md#91-the-relay),
[9.2](../device-protocol.md#92-the-tunnel), [11](../device-protocol.md#11-timing-and-limits)); the `cameras` and
`media` records are in [ADR 0001](../adr/0001-app-rewrite-data-model.md). This document holds why it is built that
way and what the code has to respect. Internal notes on the camera exist.

## Rules (Chris)
- No traffic between camera and server on a LAN: the camera sits behind the grower's router, the server on the
  internet, and only a Terp Control device shares the camera's network (2026-09-08).
- No server of the camera's manufacturer is contacted: per still was never acceptable (2026-09-08), and the lookup
  path went entirely with the relay (2026-09-29, PR #114); no third-party server address is compiled in (PR #84).
- Full resolution (2304x1296) or no still - a poll without a picture beats a downgraded one in the timelapse; the
  640x360 path was removed (2026-09-30, PR #120).
- A relay change is tested locally with a real device (fridge module): more than 90% of polls deliver a still
  (2026-09-30). Baseline: 63 of 65 through nginx at a 30 s poll (PR #124); first attempts take 1.8-2.4 s (PR #129).
- Every timeout allows for MQTT latency and a slow, choppy uplink; argue a timer change against lwIP's
  retransmission (~3 s, then 6 s more), the device's loop and MQTT delivery (2026-10-02).
- One pipeline: Terp Cam and RTSP stills share poller, backoff, pauses, test button, storage, timelapses and
  thinning (2026-08-19); the test button waits exactly as long as a regular capture (2026-10-03).
- Device RAM is scarce, so firmware camera code must not leak: it allocates only while it runs and frees on every
  exit (2026-08-19). Code says the product name, `terpcam*`, not the manufacturer's (2026-09-08).
- A stored still carries no overlay: the time it was taken is drawn by the app on display only, and the camera is told
  to stop stamping its own clock when it is paired - cameras paired before are not migrated (2026-09-29, PR #132).
- A camera's rotation and mirroring are applied to the stored picture, and every still keeps the orientation it was
  stored with, so a wrong setting can be taken back off the pictures later (2026-09-29, PR #132).

## Kinds of camera (`cameras.kind`)
- `terpcam_controller`: a Terp Cam paired in the menu of a fridge module, controller, AIR (fan), lamp module
  (light) or Smart Socket (plug) - every type with a display (fan and plug PR #128, light issue #190). One per
  device; the server treats every type alike.
- `rtsp`: an `rtsp://` or `rtsps://` address with a host - anything else is refused on create and on a changed
  address, 422 `not_a_stream_address` (`isStreamAddress`, `stream-url.ts`; the redesign session of 2026-11-13,
  after "quatsch" made a camera that could never show a picture), and the web app checks the field the same way
  before anything is sent (`isStreamAddress`, `webapp/src/screens/camera/stream.ts`) - pulled directly or, with `tunnel: true`, through the
  MQTT tunnel of any Terp Control device in the place - the tunnel is in the firmware all types share. Through the
  device is the default (Chris, 2026-10-08): the app's switch starts on, and a create that names a device and leaves
  `tunnel` out gets it (not over UDP); a direct pull is for a camera the cloud can reach on the internet. "Through
  the device" is a stream relay where the device reports `stream_relay=on`, else the MQTT tunnel (below).
- `terpcam_standalone`: in the model only; the app does not offer it (Chris, 2026-10-08) and `POST /v1/cameras`
  refuses it: without a device nothing opens a relay, and the cloud cannot reach a camera behind the grower's router
  on its own.

## Pairing on the device (`firmware/src/wifi.cpp`, `firmware/src/terpcam.cpp`)
- "connect cam" needs the device's WiFi set up and refuses a second camera. It joins the camera's open setup access
  point `@IPC-<n>`, reads `get_status.cgi` over HTTP there - `realdeviceid` becomes `webcam_did`, `deviceid` without
  dashes the P2P id `webcam_uid` - and moves the camera onto the device's own WiFi with `set_wifi.cgi` (the access
  point drops before it answers, so the timeout is the success).
- Securing (`terpCamSecure`) runs after the camera has joined, over P2P - on its setup AP the camera silently ignores
  a password change. A random 12-character password is set with `set_users.cgi?pwd_change_realtime=1` and confirmed
  by using it (`get_status.cgi` until the reply carries `deviceid`), not by parsing the reply: shapes differ and the
  change can drop the session. Kept in NVS, reported as `webcam_pwd`; a camera that refuses keeps the default and
  pairs anyway, and is secured later from the idle loop (`terpCamNeedsSecuring`, one attempt even on a zero budget).
- The same session then switches the camera's on-picture clock (OSD) off, fire and forget, twice on request index 3
  (PR #132); a camera that misses it keeps its stamp. A streaming camera never gets there: it pairs with
  `webcam_rtsp=on`, `terpCamSecure` is skipped, and on the home WiFi it takes no CGI at all. Tried on hardware
  2026-11-26: the development fridge's H.265 Terp Cam, paired again with the PR's firmware, keeps its burned-in clock
  on every still (and that clock runs on UTC, an hour off the app's stamp in winter). So `provisionTerpCam` now also
  sends `camera_control.cgi?param=10&value=0` on the setup AP, after the stream is switched on and with the login
  the rest of the pairing uses, for every camera (Chris wanted the camera's own clock gone, 2026-11-26). Confirmed on
  hardware 2026-11-27: the same camera, reset and paired again with that firmware, streams stills without the clock.
- The camera announces itself out loud ("connecting to wireless", "WiFi connected") after every power cut and
  Wi-Fi drop. `provisionTerpCam` mutes it on the setup AP, beside the OSD and in the same fire-and-forget way, for
  every camera: both the speaker's output volume and the separate cue-tone volume some camera firmwares have, since
  which of the two carries the announcements differs between firmwares (Chris, 2026-12-17). There is no option in
  the app (Chris): a streaming camera takes no command once on the home Wi-Fi, so a setting changed in the app
  would only reach it at the next pairing, after a press of its reset button. Cameras paired before keep talking
  until they are paired again. Not yet confirmed on hardware.
- "disconnect cam" asks, ends a running relay and sends `restore_factory.cgi` over a checked session for 4 s (the
  camera reboots before it answers), which puts it back on its setup AP and default login for the next pairing.
  Where that finds nothing - always for a streaming camera - the reset goes over the camera's setup AP instead
  (below). Best
  effort: `forgetTerpCam` erases every camera key (Chris, 2026-09-30) and reports the `webcam_*` keys as `none` either
  way - also with no `webcam_did` stored, since keys left by an interrupted pairing crashed the next one (PR #123).

## A Terp Cam read off its own stream (`webcam_rtsp=on`)
- The current cameras speak no P2P a device or the cloud can use on their own, but serve their main stream (H.265,
  2304x1296) over RTSP on the LAN once it is switched on. That switch is a CGI the camera takes only on its setup
  AP, so pairing sends it there, before `set_wifi.cgi`; once on the home Wi-Fi the camera serves the stream and
  nothing else - no CGI, no snapshot. Which camera is which is decided by behaviour, not by its id: the stream
  answering an RTSP `OPTIONS` on the setup AP within 5 s is what makes it a streaming camera; anything else pairs the
  P2P way, so the older cameras are untouched. Wire details: [device-protocol 9.3](../device-protocol.md#93-the-cameras-own-stream).
- One password for both: the generated one becomes the stream's (`ExPwd`) and the admin login's, is stored as
  `webcam_pwd` and is what the server logs in with. `terpCamNeedsSecuring` is then false and the P2P securing never runs.
- Because the stream says nothing about whose camera it is, the device tells its camera by MAC: read off its ARP
  table on the setup AP at pairing (`webcam_mac` in NVS) and compared on every address it finds later. On the
  development camera the setup AP's MAC and the home-Wi-Fi MAC were the same. Without a stored MAC a sweep adopts a
  stream only when it is the only one on the network.
- The device keeps the address current (`terpCamTickStream`: a check every 5 min, and where that fails a sweep of its
  /24 at three addresses per idle pass); the server only reads `webcam_ip`. A camera the device has not found yet
  fails its reads with "the device has not yet found its camera on its network".
- **A guest Wi-Fi or client isolation** (Chris, 2026-12-07, after reports of modules restarting while pairing a Terp
  Cam - maintenance mode was on each time, which the code does not tie to pairing - and of a camera added that never
  delivered): there the device reaches the router and nothing else, so it never finds the camera. How the device
  tells: every probe of its sweep for the camera's stream makes lwIP ask for the host's MAC, and a host that answered
  ARP - neither the router nor one the router answers for by proxy ARP - is another device. Where a whole /24 had
  none and the camera is not found, the grower is given it **as a possible cause, never as the fact** (Chris): a
  device alone on its Wi-Fi with its camera unplugged looks the same. **Where the camera is reached, nothing is said**
  (Chris): the display's last pairing screen says "Cam nicht gefunden / mögliche Ursache: Gast-WLAN/Client-Isolation"
  instead of "Cam bereit" only for a camera not found; the device reports `lan_isolated`
  ([device-protocol 9.3](../device-protocol.md#93-the-cameras-own-stream)), its diary says
  `message-terp-cam-not-found:isolated`, and a read of a camera not found yet fails as `wifiIsolated` instead of
  `notFoundYet` - the camera page's "Letzter Versuch fehlgeschlagen", which a delivered still clears. The pairing
  guide's second step says guest Wi-Fis usually do not work. The P2P cameras are not swept, so they are not judged.
- It is read like any stream camera behind its device - over the stream relay, or the tunnel on firmware without
  it; the keyframe is the first thing ffmpeg keeps (`-skip_frame nokey`), and the P-frames before it are dropped
  unread by the decoder, but they still cross the link.
- Disconnecting resets the camera over its setup AP, because on the home Wi-Fi it takes no command. A power cycle
  does not get it there: a camera paired this way rejoined the home Wi-Fi after one (development fridge and camera,
  2026-11-25). Its reset button does. The device does not ask for it and wait: asking whether the button was pressed
  and then looking for the AP for minutes made no sense to the user (Chris, 2026-11-27). When one scan does not find
  the AP, the display says the reset failed and to press the camera's reset button, and OK closes it.

## Finding the camera on the LAN
- `realdeviceid` (`webcam_did`) is the identity; `webcam_uid` and `webcam_ip` are hints. Discovery asks the cached
  address first (800 ms, the only round that works where the access point isolates clients), then broadcasts for 4 s.
- A session counts only after `get_status.cgi` names the paired camera: `realdeviceid="<id>"` when the password was
  accepted, `vuid=<id>` with `result=-1` when refused (`checkReply` in firmware, `checkStatusReply` on the server).
  Keys are matched whole (`support_vuid=1` was once read as the id `1`). Before PR #113 any answer counted, and a
  second camera on the LAN (a replaced one, a neighbour's) was adopted for good. A foreign camera is closed (`f0`),
  skipped and its cached uid or address erased; securing and reset run only on a checked session.
- `openSession` filters by the stored uid and, when that finds nothing, makes a second pass that accepts any camera
  and lets the check pick ours and re-learn the uid (PR #140: a uid left by a previous camera wedged discovery). The
  relay's own discovery accepts only the stored uid; ten sessions that find nothing trigger a 12 s search from the
  idle loop, which drops a uid nothing answers to (`message-terp-cam-not-found`), so the next relay relearns it.

## The still path: device relay, cloud P2P client
- The cloud runs the whole P2P client (`terpcam-direct.service.ts`); the device only bridges datagrams. Why: the
  cloud cannot reach the camera from outside its LAN; the ESP32 cannot take a full-resolution keyframe itself (an
  unpaced burst of ~30-50 fragments overruns lwIP's few-deep datagram mailbox, keyframes of 27-67 KB against a
  largest free heap block of ~73-94 KB); the MQTT tunnel loses the burst (QoS 0, base64 in JSON, blocking TLS
  publishes that starve the loop).
- The relay is an HTTP upgrade on the API (Chris, 2026-09-30, PR #124), so it goes wherever the API's requests go,
  reverse proxy included, with no port of its own; the server matches the path suffix `/terpcam/relay`. The
  single-use token, not the source address, matches a dial-in to its capture, so devices behind one NAT share it.
  AES-128-CTR because every CGI carries the camera password under nothing but the camera's fixed table cipher; with
  it the relay is as private as the MQTT link the key came over, so the device need not verify TLS.
- Device side (`terpCamStartRelay`): its own FreeRTOS task, all memory freed on exit (a fridge kept 60 KB free heap
  during a TLS relay), so the control loop never waits; the task never logs, the log queue is the loop's. WiFi
  power-save is off while it runs (it drops inbound UDP) and datagrams are drained hard. Only the camera with the
  known P2P id is relayed to, so a neighbour's camera never sees the cloud's login.
- Server side: one capture per device; attempts and timers as in device-protocol 9.1, each reasoned in its comment in
  `terpcam-direct.service.ts` (the 60 s transfer covers waiting for the GOP's next keyframe, longer in night mode).
- The server never closes first: a reverse proxy ends both sides as soon as one closes, while the device is still
  freeing the camera, and the device refuses a new relay until the old one has ended - closing first made every
  retry behind a proxy fail (PR #124).

## What the camera's P2P protocol demands (each fails silently)
- A fresh session per still: the keyframe is then the stream's first frame. A re-requested stream on a held session
  is ignored, so holding returned the previous keyframe (and kept the device's WiFi awake between stills).
- About four concurrent sessions per camera, and no video on a fifth: a session left open makes the next capture log
  in and receive nothing - hence the close (`f1 f0`) from both sides, one reader per camera, and a slot freed on
  every refusal. A second device claiming the same camera, or a diagnostic probe, takes slots too.
- Channel-0 request indices advance by exactly one (login uses 0); a skipped index makes the camera stop answering.
- Ack every video fragment as it arrives, naming each index (one DrwAck per burst, at most 128). The camera resends
  the oldest unacknowledged fragment every ~40 ms; acking only the newest contiguous one left fragment 0 unacked and
  the stream-start keyframe unrepairable (PR #129). `FragmentAssembly` takes resends from before the first fragment.
- Give a gap up after 3 s of data arriving without it closing (`GAP_ABANDON_MS`), not 3 s of wall time, so a link
  that stalls and recovers still gets its repair; then take the next keyframe. Check every frame for SPS + IDR.
- A camera that refuses is left alone for 30 min because each try takes one of its slots, maybe a neighbour's.
- Camera and password come from the device's own record on every capture, never from a caller: a camera keyed by a
  user-editable setting once let any user read another account's camera (PR #84). No password means the default.

## RTSP capture (`capture.service.ts`, `stream-url.ts`)
- ffmpeg grabs the next keyframe without stream analysis (`-fflags nobuffer -flags low_delay -probesize 32
  -analyzeduration 0 -skip_frame nokey`, `stillArgs`), at most 90 s a run; on "Could not find codec parameters" one
  retry with a full probe (PR #88). A Terp Cam's keyframe is not read this way; it is decoded from a pipe.
- An HTTP(S) address is read without `-fflags nobuffer`, which drops what ffmpeg reads while it probes the input: a
  snapshot URL's one JPEG, so ffmpeg 8 (the server image's 8.1.2) encodes nothing ("Output file is empty"), with
  either probe. A live stream only loses its first packets. CI's Ubuntu ffmpeg is older and returns the picture
  either way, so only the unit test pinning both command lines (`capture-budget.spec.ts`) catches it (2026-10-08).
- A connection dropped mid-frame (common through a tunnel) makes ffmpeg write a smeared frame and exit 0; stderr at
  `-loglevel warning` matching `FFMPEG_CORRUPT_FRAME_PATTERN` discards it as `CorruptFrameError`, which does not grow
  the backoff - the camera answered. Error text is stripped of URL credentials before logs, diary or `lastError`.
- `getaddrinfo(): Name does not resolve` in ffmpeg's output is noise, never why a still failed: the RTSP demuxer
  parses the addresses in a camera's answers (`destination=`, `source=`, the SDP's `c=`), cheap cameras leave them
  empty, and ffmpeg carries on (2026-08-28).
- **Through a device: the stream relay, not the MQTT tunnel** (Chris, 2026-12-01). ffmpeg has to pull the whole
  stream until a keyframe comes, P-frames included, and the tunnel carries 127 bytes a message, a few messages per
  loop pass, nothing while somebody is at the display, as QoS-0 publishes where one lost message stalls the
  connection until it times out: stills arrived only now and then. Baseline through the tunnel (development
  controller, a 2304x1296 H.264 test stream at 2 Mbit/s, 8 test presses 30 s apart, 2026-12-01): 7 of 8, each taking
  28-85 s. The same stream over the stream relay, on the controller and the fridge with this firmware: 8 of 8 on
  each, 2-6 s each. The stream relay (`stream-relay.service.ts`, device-protocol 9.4) is the
  Terp Cam relay's connection carrying TCP: a local proxy for ffmpeg, one relay per connection, one per device at a
  time; a failure to open it is what the read reports, not the connection ffmpeg saw drop. Devices on firmware
  without `stream_relay=on`, and a server without a relay URL, keep the tunnel.
- `Failed reading RTSP data: End of file` through a device is a camera the device cannot reach (switched off, or
  gone from its address), not the link failing: after exactly 30 s over the tunnel, whose connection idles out;
  after about 3 s over the stream relay, whose device gives up connecting and hangs up. The development fridge's
  Terp Cam read 0 of 8 that way on 2026-12-01 while it answered nothing on the LAN.
- The login lives inside `url` (what ffmpeg opens) and is never served, not even to the owner. It can be sent apart
  (`username`, `password`) and is written into the URL by the server (an `@` survives); a URL sent without a login
  keeps the stored one. Transport is ffmpeg's (`tcp`, `udp`, `http`, `https`); UDP is refused through a device, whose
  relay and tunnel carry TCP and one connection per device at a time ([9.2](../device-protocol.md#92-the-tunnel),
  [9.4](../device-protocol.md#94-the-stream-relay)), so cameras read through one device queue.

## Polling (`camera-poller.service.ts`)
- `stillIntervalSeconds` (default 30 s) counts from the end of the previous read; a settings change resets the
  backoff and reads at once. `POST` and `PATCH` hold it to 30 s to an hour (`STILL_INTERVAL_SECONDS`,
  `shared-types/src/v1/capture.ts`; 422 `still_interval_too_short`, `still_interval_too_long`): beyond an hour a day
  makes no film, and a silent camera is noticed the next day. A camera stored with another keeps it until its interval
  is written, and everything else about it can still be changed. The pauses are in
  [device-protocol 9](../device-protocol.md#9-the-still-cycle); only cameras read through a device are skipped while
  it is offline (Chris, 2026-10-02). Which those are is `readsThroughDevice` (`shared-types/src/v1/capture.ts`),
  which the camera page reads too: change it there, not on one side.
- The test button joins a read in flight (a Terp Cam read is the device's camera whatever the settings; an RTSP test
  with other settings reads on its own), and the poller leaves the button's read alone: a device bridges one relay
  at a time. Tests run asynchronously (202, polled every 2 s for 210 s), so no proxy needs a long timeout. The
  camera page holds the button while the device it is read through is not live - offline or late with its
  reports, not only offline - and drops a press the device fell silent under rather than waiting it out (the
  redesign session of 2026-11-13; a press on a silent device said "Bild wird aufgenommen …" for over 45 s). A
  late device is said once, by the page's pill, which the held button points at; no sentence about the relay
  ([app-ux.md §2](app-ux-camera.md), "The camera page").
- ffmpeg lanes (`ffmpeg.ts`, beside `runFfmpeg`, which every still, decode and film runs through): one shared pool let
  Terp Cam decodes queue behind hanging streams past the test button's wait. Hanging RTSP cameras can still delay
  other RTSP reads (90 s each), inside the reader's budget. `p-limit` stays at ^3.1.0 (4+ is ESM-only).
- A missed dial-in is an ordinary failed attempt (Chris, 2026-09-30, PR #119): the former 15-min hold made a slow
  link, a busy device or a server restart look like firmware without the relay.
- A newly paired camera is read on its interval from the moment its device reports it (Chris, 2026-11-25): every
  `webcam_*` report the protocol lists ([device-protocol 6.2](../device-protocol.md#62-hardware-info)) resets the
  backoff of that device's Terp Cam - only that camera, not streams tunnelled through the device (Chris). Before,
  a streaming Terp Cam got its row on `webcam_did` but its `webcam_ip` only once the device had swept its LAN; every
  read in between failed and doubled the backoff towards 120 min, and the address arriving reset nothing, so a
  freshly paired camera stayed without stills for up to two hours. Re-pairing the same camera revives its row id,
  and with it the poller's old failure count - the reset covers that too.
- A device that reports a different `stream_relay` starts every camera read through it over
  (`CameraReportsService.streamRelayChanged`; the same value again after a reboot does not). Before, a firmware update
  that brought the stream relay left the camera on the two-hour backoff its tunnel failures had grown: a production
  fridge updated on 2026-12-04 kept its RTSP camera waiting two hours for the read that would show the fix.
- "Not found yet" (`CameraNotFoundYetError`) never grows the backoff and writes no diary entry; a read that was in
  flight when a report reset the camera does not grow it either (`round` in the poller's state).

## Camera records (`cameras.schema.ts`, `hardware-report.service.ts`)
- A camera a device pairs from 2026-11-13 on is named "Terp Cam" by the server (`PAIRED_CAMERA_NAME`; Chris), so
  an unnamed one never reads by a fragment of its id; a row that comes back keeps its name, and nothing already
  named was renamed.
- A device nobody owns gets no camera row, and it says its camera once per boot. So the claim makes the row of a
  camera the device reported while it was nobody's (`cameraOf`, `devices.service.ts`), in the place the claim put
  the device, and the app reads its cameras again once the claim has answered: the Terp Cam is on Start and Steuerung
  at once, not after the device's next restart.
- The device is the source of truth for a Terp Cam, and a report reaches only rows of the reporting device's owner:
  the row live on this device, or one this owner buried for this `did`. Rows are never taken across accounts, so
  after an owner change the new owner gets a fresh row (own twelve months) and the old one keeps its stills.
- `secret` (`select: false`, never served) is the camera password. The device record keeps the last reported one too
  (`cameraSecret`): pairing reports it before the id that creates the row, and the dropped password once meant the
  default login and a 30-min hold. Unpairing resets it.
- Giving a device up (`releaseClaim`) tombstones its cameras and clears `deviceId`, `uid`, `ip` and `secret` but
  keeps `did`, so the same person pairing again gets the row and its entitlement back.
- `did`, `uid`, `ip`, `url` and `state.lastError` are served to owner and admins only; members, links and the demo
  get them redacted. A removed camera stays as a tombstone so its pictures keep their link, and nothing reads from
  it: the poller passes it by, and a test capture is 404 `camera_not_found` (`withSecret` finds live rows only).
- When a camera began to deliver is kept for good (Chris, 2026-12-01): `state.firstStillAt` is set by the first stored
  still (`CamerasService.noteCapture`, only where it is still null) and never moved - not by a later still, not by a
  failed try. Like the entitlement it belongs to the row, so to the owner: a new owner's fresh row dates its own.
  Migration `037-first-still` dated the rows from before it by their oldest stored still, else - stills thinned or
  swept away - by the row's `createdAt` where `lastStillAt` says it delivered, else null. The settings sheet says both
  dates: "Gekoppelt am" (a Terp Cam) or "Hinzugefügt am" with `createdAt`, then "erstes Bild am" or "noch kein Bild".
- The old app stored a paired Terp Cam as `terpcam://<did>` (earlier `okam://<did>`) in its RTSP field; only
  migration `008-cameras` reads that (`TERPCAM_STREAM_PREFIXES` in `server/src/migrations/legacy.ts`), and it dates
  `state.lastStillAt` by the newest legacy still.

## Stills, films, moves and deleting

What happens to a picture once it is stored is in [camera-pictures.md](camera-pictures.md):

- [Stills](camera-pictures.md#stills-media-kind-still-storage-in-datamd): lit and grey pictures, orientation, the
  time stamp, thinning and retention.
- [A camera that moves](camera-pictures.md#a-camera-that-moves-commonv1camera-placementsts): a picture belongs to the
  place it was taken in.
- [Deleting stills](camera-pictures.md#deleting-stills-still-deletionservicets-screenscamerapictures).

## Timelapses (`timelapse.service.ts`)

[camera-pictures.md](camera-pictures.md#timelapses-timelapseservicets).

## Health, diary, app
- A camera is aged by the stills it has missed, not by `VALUE_AGE`: live up to 2, stale up to 10, then stopped
  (`CAMERA_STILLS`, `shared-types/src/v1/value-age.ts`). The camera rows, the admin health card and `camera_stale`
  all count by it; only the alarm adds a floor of 600 s.
- `camera_stale` (`alarm-health.service.ts`): one warning when a camera is quiet for max(interval x 10, 600 s); not
  judged without a first still, with `staleWarning` off (opt-out), `nightOff`, in maintenance with `maintenanceOff`,
  or while the device is offline; not raised under `workmode: off`. A Terp Cam is asked through its controller, so
  after an outage its silence counts from the controller's return - when its offline alert ended
  (`AlertService.backOnlineAt`) - not from the last still before the outage: the first pass after every reconnect
  had raised "Terp Cam ohne Bild" before a picture could arrive. The alert's value is the quiet span in seconds.
- A failed scheduled read writes `message-rtsp-stream-error` to the diary only with `logErrors` on (default off).
  Firmware older than the relay logs `message-cam-capture:*` and `message-aux-command-failed:cam_capture`: the
  ingest drops `...:ok` always and the failures unless `logErrors` is on (`device-ingest.service.ts`).
- The orientation row of the settings sheet (`Orientation.tsx`, `turning.ts`) previews the newest still turned by
  the difference between the draft and the still's own `orientation`, not by the whole setting, so it stays right
  between a save and the next still. lucide's `FlipHorizontal2` is the icon with a horizontal centre line, which
  reads as a top-bottom mirror: the editor uses the explicit `TrianglesCenterlineDashed*` names.
- The app names a stored error with the contract's `captureFailureOf`, as the server names a failed test; the raw text
  is owner-only, it can name the tunnel's address. A failed film stores one of the `RENDER_FAILURE_TEXT` sentences
  (`capture.ts`) and the app names it by the whole sentence (`renderFailureOf`): reworded, films that failed before
  show `unknown`. The camera page reads no day of stills: its days come from the grow's diary
  (`GET /v1/grows/{id}/diary`, the lit still nearest midday per day), today's picture from the place's overview,
  else the camera's newest still (`webapp/src/screens/camera/days.ts`, `webapp/src/api/cameras.ts`). A public
  grow's card (a profile, the diaries somebody follows) without a cover of its own is drawn over the newest still
  taken in the light by a camera where the grow stands, since it came there (`growsMoved`, `coveredBy` in
  `grow-moved.ts`): the card said "Bild vor 3 Std" beside a leaf.
- The camera page's day and the diary it leads to share `?day=`, the grow's day number, not a date
  (`dayNamed`, `webapp/src/screens/grow/diary/read-back.ts`).
- A film asked for is read by `GET /v1/media/{id}` while it renders (`useMedia`); the page needs no second read
  of the film list to follow it.
- Tunnel, carrier and transport are written by the settings sheet's Save in one `PATCH /v1/cameras/{id}`, with
  whatever else was changed. UDP does not pass through a tunnel, so turning the tunnel on for a stream read over
  UDP sends `transport: null` (`webapp/src/screens/camera/CameraSettings.tsx`).
- Adding a stream camera (`webapp/src/screens/camera/add/RtspCamera.tsx`; the redesign session of 2026-11-13):
  "Test" never adds. It asks `POST /v1/cameras/test-captures` (Chris, 2026-11-14: a route of its own that makes no
  camera; before, the form made a silent camera for the test and removed it, a tombstone row per press), which
  drafts the camera as a create would store it (`CamerasService.draft`) and reads it as a camera's test does
  (`CameraPollerService.readUnstored`: offline device refused at once, the same budget), stores nothing and hands
  the picture back in the answer, at most 720 pixels wide (`TestCapturesService.startStream`). Only the account that
  started a test asks after it; a press with the same stream while one runs joins it; ten starts a minute per
  client. A failed test's details - and a capture's last error, and its diary line - name the address the person
  typed, its login as `<credentials>`, never the tunnel's own local port, and carry no ffmpeg memory addresses
  (`saidOfStream`, `modules/v1/camera/stream-url.ts`; the third whole-app walk found `rtsp://127.0.0.1:32967/…`
  under an address typed with `:8554`). The name field's placeholder is an example that trails off ("Zeltkamera,
  Seitenkamera …"), never a word that reads as a value. "Kamera hinzufügen" adds the camera as the form stands, after a test or without one, and opens its page. An account that manages no place but sees others' is told it needs a place of its own first,
  with the form for one, instead of the pairing guide (`AddCamera.tsx`); pairing is offered only at devices in
  places the reader manages.

## Configuration
- `TERPCAM_RELAY_URL`: `docker-compose.yaml` defaults it to `${API_URL_EXTERNAL}/terpcam/relay` - defaults belong
  there, not in server code (Chris, 2026-09-29); an empty value turns the relay off and with it every Terp Cam still.
- A reverse proxy passes the upgrade on `/terpcam/relay` as it would a WebSocket's:
  [ci-and-release.md](ci-and-release.md#reverse-proxy-in-front-of-the-api). nginx's `map $http_upgrade` sits in the
  `http` context (a conf.d file already is) and exists once per `http` block, so reuse a WebSocket map.
- `PREMIUM_*` (see `.env.sample`, `entitlement.service.ts`): unset gates nothing; set, they decide the served still
  width, HD and the mark on films, and an optional earlier retention for cameras whose twelve months have run out.
- Gone: the rendezvous and UDP-port variables (PR #114), relay host and port (PR #124), `IMAGE_LOAD_*` (rewrite).

## Limits and failure modes
- A stream camera behind a device that delivers only now and then, failing with "timed out after 90 s without a
  picture": look at the device's `state.hardware.stream_relay` first. Without `on` it still runs firmware from
  before PR #230 and is read over the MQTT tunnel; the server log then says "Tunnel proxy server listening ...
  proxying to <camera>" for each read. A production firmware release moves no channel ([ci-and-release.md](ci-and-release.md#firmware-releases)),
  so a device on `stable` gets the stream relay only once the build is put there or the device is moved to its
  channel (2026-12-04).
- Firmware older than PR #124 ignores the relay `url` and gets no stills; the cloud no longer sends `cam_capture`.
  Refusal holds, test captures, tests of an address and reads in flight live in server memory; a restart clears them.
- The relay supports cameras that answer the LAN search and send H.264 on the main stream; the H.265 cameras with
  another P2P scheme are read off their own stream instead (above). A camera of that kind paired before the stream
  path existed still reports `webcam_rtsp=off` and has to be paired again.
- "capture attempt N failed (camera did not accept the session ...); retrying on a fresh session" is mostly noise
  (about one capture in nine on dev; the retry worked, no still was lost).
- "the controller did not open the relay in time" can mean the device is online but cannot find its camera
  (`message-terp-cam-not-found` in its log); every attempt of the budget then waits in vain.
- **A pair of `message-terp-cam-not-found` and `-found` minutes apart is most likely a false alarm of firmware up to
  #257** (found 2026-12-10; growers reported the pairs, hourly to every three hours). `terpCamTickStream` probed the
  known address once (500 ms), then swept the /24 once at 150 ms a host: lwIP sends a lost SYN again only after 3 s,
  so a lost packet in each of the two was enough, the miss was told at once and the next check, 5 min later, told
  "found". On the development fridge all four pairs within seven hours had a still stored between the failed check and
  "found", and in the hosted data 84 of 84 on the device with the most pairs. Firmware after that probes three times, takes a relayed stream as proof, tells the loss only after
  three checks in a row (measured on the development fridge with its camera off the network, 2026-12-10: 11 min after
  boot, against 75 s on a build from before), and names isolation only where the camera was never reached on that network: a camera that
  was reached there all but rules it out. A "not found" that never gets a "found" is another matter: a P2P camera
  that was never reached repeats it at every search.
- **Modules that restart at pairing or with every still are most likely a supply dip under Wi-Fi load, not a
  firmware crash** (production data read 2026-12-12, after reports of modules restarting while a Terp Cam was paired,
  less often with the mode set to "Aus"; not yet reproduced on hardware). One fridge reset with `POWERON` within
  seconds of 45 of 53 stream relays (the server log's "Stream relay proxy listening ... at device <id>"), a boot loop
  every ~3.5 min, day and night, from 47 min after its camera was paired - over 800 resets in three days, almost none
  before. Mostly the compressor (`out_dehumidifier`) was running. Other stream devices relay over 1000 times a day
  without a reset, so it is the module's supply, not the relay code: software cannot cause `POWERON`. A relay turns the
  modem's power save off and carries the stream at full rate in both directions; pairing scans, joins the setup AP and
  sweeps the /24. "Aus" switches compressor, heater, fans and light off, which leaves the supply room. Another fridge
  reset with `WDT` twice seconds into pairing (maintenance mode on, 2026-12-05) and paired at once after a power cycle.
  What the firmware does about it since (Chris chose these, 2026-12-12; a lower TX power, power save in the relay and
  a 60 s floor on the still interval were offered and not chosen):
  - **Loads off for pairing and for resetting a camera:** `showTerpCamUi` calls the controller's `switchLoadsOff()`
    (`AutomationController`, only the fridge implements it) before the scan, and the socket pairing before it joins
    the socket's AP. It switches heater, compressor, CO2 and light off; the fans stay as they were - they draw little,
    the internal one cools a hot heater, and the sensor failsafe never drives them again - except the back wall's,
    which takes its mode's speed for a resting compressor in `full`, `small` and `dry`, as the next pass would. The next control pass
    switches back on what the regulation wants; the compressor's minimum off time holds from that stop, across
    00:00 UTC, and after a reset the full rest runs from the boot
    ([firmware-regulation.md](firmware-regulation.md#dehumidifier-and-cooling)). Test mode and MQTT direct control
    pulse the heater again on their next pass; compressor, CO2 and light, set by command there, stay off until the
    next command or the end of direct control, and the status reports compressor and light as off.
  - **Relays pause after resets during them:** NVS `rly_run` is set by the first relay after a boot and erased once
    ten relays have ended, `rly_rst` counts boots that find `rly_run` set after an unasked reset (`POWERON`,
    `BROWNOUT`, the watchdogs, `PANIC`). From the third in a row relays are refused for 15 min, doubling to 6 h, and
    `message-terp-cam-relay-paused:<min>` tells the diary once per pause. Ten relays that end clear the count. The
    two keys are written once per boot, not per relay, because a relay can come every 30 s; so a power cut within
    the first ten relays after a boot counts too, whatever caused it.
  - Check such changes on a module powered as in a grower's fridge, not on the development fridge
    ([testing-real-devices-and-data.md](testing-real-devices-and-data.md#the-real-terp-cam)). The pause has not
    fired on hardware yet (2026-12-13): the builds of the first firmware check read the two keys with a `has()` that
    then never found a u8 ([firmware.md](firmware.md)), so the guard could not fire; the fixed build passed the check,
    but nothing there cut the power during a relay. Trying it takes three power cuts while relays run.
  - Tried over the knob on the development fridge with that build (2026-12-13): "disconnect cam" could not reset its
    streaming camera (no setup AP on the home Wi-Fi, see "Pairing on the device"); holding the camera's button 5-10 s
    did. "connect cam" then took 63 s - setup AP joined in 3 s, home Wi-Fi back 12 s later, the stream found after
    another 44 s - without a restart, and the first still came 50 s after. That proves the flow with the loads off,
    not that the dips are gone: that fridge's power is not a grower's.
  - **A reset when the setup AP goes away** (hosted data and the grower's screens, 2026-12-23): one fridge reset
    with `POWERON` on every "connect cam", 11 times within 100 min, on stable and alpha, also with every output at 0
    and the camera on a supply of its own. It got through scan, join, reading the id, the stream switch and the
    camera's Wi-Fi scan, and reset at "Cam ins WLAN..." (`JOIN_HOME_WIFI`) or "verbinde WLAN..." (`RECONNECT_WIFI`):
    when its station loses the camera's AP and rejoins home. In exactly those seconds arduino-esp32 2.x, with
    auto-reconnect on, answers every `BEACON_TIMEOUT` and `NO_AP_FOUND` with `disconnect()` and `begin()` from its
    event task (`_isReconnectableReason`, `WiFiGeneric.cpp`), so the station scanned every channel back to back,
    beside the pairing's own `begin()` for home. The earlier steps leave a network with `disconnect()`
    (`ASSOC_LEAVE`), which is not retried. Auto-reconnect now goes off before the request that takes the AP away
    (`set_wifi.cgi`, a socket's `Ap 2`, the camera's `restore_factory.cgi` over its AP), the station leaves the AP
    on purpose after it (`beforeSetupApVanishes` / `afterSetupApVanished` in `wifi.cpp`), and `connectToWifi`
    switches auto-reconnect on again for home. Not confirmed on that module: on the classic ESP32 `POWERON` is a
    power loss or EN pulled low, which software cannot produce - only the radio load it drives.
  - Such resets in the hosted data: each is a 25-30 s gap in the 5 s samples ending in
    `message-device-booted:POWERON`; a pairing blocks the loop, so no sample shows it. Ask which screen it resets
    on. The light flashing bright is what every unexpected reboot looks like (Chris), not a cause.
- **A pairing whose join of the setup AP failed left the device on the camera's AP** (code reading, 2026-12-12): the
  menu callback returned "connection failed" without rejoining the home Wi-Fi, and `wifiTick`'s `WiFi.reconnect()`
  joins the last SSID given to `WiFi.begin()` - the camera's open AP. The device then showed as offline until it was
  power-cycled. Now the failed join of a camera's or a socket's AP rejoins the home Wi-Fi, and `wifiTick` takes a
  station configured for another SSID than the home one back home: every join of a foreign AP runs inside a menu
  action, while `wifiTick` cannot run. It reads the station's own configuration (`esp_wifi_get_config`), not
  `WiFi.SSID()`: that is the access point's record, empty when it cannot be read, and would have sent a device on
  a hidden network home every 30 s (review of #281).
- The whole pairing runs inside the menu callback, so the control loop stands still for all of it - up to
  2 min for finding a streaming camera alone (`terpCamFindStream`, 120 s). The outputs are switched off for it
  (above); before 2026-12-12 they were held as they were.
- A camera reset by hand refuses the stored password ("camera rejected the password", 30-min hold) until it is paired
  again. `cameras.state.firmwareVersion` is never written.
- Without hardware, `./simulate-device.sh run --camera` (CLAUDE.md) relays to an emulated camera: it exercises relay
  and P2P client, not the camera's quirks ([device-protocol 13](../device-protocol.md#13-where-the-witnesses-disagree)).
