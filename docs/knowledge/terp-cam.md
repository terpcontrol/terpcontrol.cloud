---
summary: Cameras in this software - Terp Cam pairing on a device, a Terp Cam read off its own RTSP stream, the cloud's P2P client behind the device relay, RTSP cameras, polling, stills, deleting stills, timelapses, camera records, limits, failure modes and env variables; read before changing camera code
updated: 2026-12-25
source: Chris on a film of every phase, kept up to date (2026-12-25); the films of the weeks a grow began, ended or moved in (Chris, 2026-12-24); a fridge resetting when the setup AP goes away, read in the hosted data, the grower's screens, the code and the framework (2026-12-23); the camera's spoken announcements muted at pairing, without an option in the app (Chris, 2026-12-17); the compressor rest and the reported loads after pairing, from the PR #281 review (2026-12-13); modules restarting at pairing and with every still, read in the hosted data and the code (2026-12-12), the fix's pairing tried over the knob on the development fridge (2026-12-13); false "camera not found" lines, read in the code and the development fridge's diary and the hosted data (2026-12-10); the quality of new and repacked films, measured with VMAF against a real grow day's stills (Chris, 2026-12-09, #259); films that did not play on Windows, and a start that must not read every film from the store (Chris, 2026-12-08/09, #259); a Wi-Fi that keeps devices apart, given as a possible cause only where the camera is not found (Chris, 2026-12-07); films that did not play on Apple devices (bug report, 2026-12-07; the cause read with AVFoundation on a real film); the date a camera first delivered (Chris, 2026-12-01); a stream read through a device over a relay instead of the MQTT tunnel (Chris, 2026-12-01); the picture of a place now is its newest, lamp on or off (Chris, 2026-11-30); deleting stills - Chris's decisions, the concept and the page agreed with him (2026-11-27); camera orientation and the display stamp (Chris, 2026-09-29, PR #132); the OSD switch and orientation tried on the development fridge's Terp Cam, the caption without a second time and the portrait card (Chris, 2026-11-26); the OSD switch on the setup AP confirmed on that camera (2026-11-27); a film's day from the grow's origin (the redesign session's fix round of 2026-11-16); a Terp Cam judged from its controller's return, after the seventh whole-app walk (the redesign session's fix round of 2026-11-15); one picture time for a silent place (the redesign session's fix round of 2026-11-15); a film's caption by the nearest line and measured widths, a film of too few pictures refused at the request, the rest of today filmed from the camera page, a public card drawn over its newest picture (the fourth whole-app walk's fix round, 2026-11-14); a stream test's details, the film's caption, curve and type by the frame, the dark film's refusal worded (the third whole-app walk's fix round, 2026-11-14); a claimed controller's Terp Cam made at the claim, a film of the dark refused at the request, a late device said once on the camera page, the overlay's curve under its readings (the redesign session's fix round of 2026-11-14); a stream's address tested by a route that makes no camera (Chris, 2026-11-14); a paired camera called Terp Cam (Chris, 2026-11-13); a stream address checked before anything is added, a test that adds nothing, a guest without a place of his own (the redesign session of 2026-11-13, after the whole-app walk's third report); the test button on a device that is not live (the redesign session of 2026-11-13); the camera page's reads (the redesign session of 2026-11-12); its day in the address, the film asked for and the settings' one Save, after that session's critic's walk (2026-11-12); Chris (decisions, PR reviews 2026-08..10; the reset on a camera report 2026-11-25); PRs #10-#140 and their sessions; commits since 2026-01; codebase cleanup (2026-10-08); checked against the code 2026-10-08; an HTTP snapshot read with the server image's ffmpeg (2026-10-08); the stream path measured on a development camera on the LAN and through the tunnel (2026-11-25)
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
  ([app-ux.md §2](app-ux.md#2-navigation-and-the-place-page), "The camera page").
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

## Stills (`media`, kind `still`; storage in [data.md](data.md))
- `lit`: the controller's light output at capture time, else `false` for a picture too dark to show anything (mean
  luma under 24), else null, which counts as lit. Pictures meant to show plants (the diary's days and grow cards)
  query `lit != false`; a day takes the lit still nearest midday (`diary/diary-pictures.ts`). The picture that shows
  a place now - Start, the place cards (`home.latestStill`) and the camera page - is the newest still, lamp on or
  off (Chris, 2026-11-30): standing in the newest lit one left a fridge drying, its lamp off for weeks, on a picture
  from before it, which read as a camera that had stopped. The answers still carry the lit one - the overview's
  `litStill`, and `lightOff` on `home.latestStill` for the newest - which no screen uses yet; they stay for a planned
  use (Chris, 2026-11-30). A place that is silent shows the last picture there is,
  dated by its capture as Steuerung dates it, so one picture carries one time (`Picture`, `screens/start/Picture.tsx`).
- `monochrome` (since 2026-10-08, server-side only): whether the still came out grey - the camera's night (IR) mode,
  or a black tent - measured once when stored (`monochromeOf`, `still-light.ts`: channels under 4 of 255 apart on a
  192-pixel copy; night stills measure 0, day stills 20-53 on the development cameras); null for an unreadable
  picture, absent on older stills, both unknown, never backfilled. A smart plug without a schedule takes its VPD's
  day and night from it: the newest measured still of any camera in its space speaks for its camera for ten
  intervals plus the gap thinning has left by its age (`StillDaylightService`; Chris, 2026-10-08,
  [ADR 0006](../adr/0006-day-and-night-by-the-device-clock.md)).
- Orientation (`cameras.orientation`: mirrored left-right and/or top-bottom first, then 0/90/180/270 deg clockwise)
  is applied as ffmpeg filters while the still is encoded - the RTSP grab and the keyframe decode alike - so a turned
  picture costs no second JPEG generation (`orientation.ts`). Each still stores the orientation it was taken with in
  `media.orientation`; null (rows from before) means as delivered.
- The app stamps the capture instant on the camera page and on Start's picture (`StillStamp`), in the account's
  zone. A camera paired before PR #132 still burns in its own local time, which may disagree with it: the account's
  zone (Me > Appearance) is the one to trust. The stamp is the picture's time there: the caption beside it says only
  what makes the picture not the newest ("letztes Bild von …"), never a plain "Bild von
  18:17" or "Canopy cam · 18:17" a second time (Chris, 2026-11-26). It keeps to the picture's own corner where the
  picture is fitted whole between bands (`useStillRatio`, the frame a size container), and wraps the time under the
  date on a picture too narrow for one line. Start's card shows a portrait picture whole between bands rather than
  cut to its middle (Chris, 2026-11-26).
- Thinning, once a day after the films: older than 1 day one per minute, 7 days one per 5 min, 30 days one per 15 min,
  90 days one per hour (`THINNING_TIERS`, `still-thinning.ts`). Stills the previous release still holds rows for are
  left alone until the release that drops `legacy_*`. Stills go after 3 years; cameras without Premium only earlier
  where the install switches that on.
- **A still a diary holds on to outlives all of that**: thinning and both sweeps spare every still a diary line
  names in `mediaIds` (the grow page makes a line of a day's picture) and every grow's `coverMediaId`
  (`MediaService.heldByDiaries`, read once per pass and only when a sweep has something to remove). A day's own
  picture needs no sparing from thinning - an hour's spacing always leaves a lit still near midday - but the sweeps
  take it with the rest, so a day older than a camera's retention has no picture.

## Timelapses (`timelapse.service.ts`)
- The builder runs 60 s after start, then an hour after its previous pass ends: queued renders first (also woken
  2 s after a request), then each live camera's rolling day, week and month, cut on the owner's calendar
  (`film-periods.ts`). It walks back from the open period and stops at the first period without stills or with an
  up-to-date film, so a gap is a wall later passes never cross. A one-shot 30-day backfill after a start (Chris,
  2026-09-23) exists only on the hotfix branch `patch-2026-09-23`, not in this builder.
- **A week a grow stood in a place for only a part of has a second film, of that part** (Chris, 2026-12-24: first the
  week a grow began in, then also the one it ended in and one it moved in; whoever reads a grow from outside is played
  only films that lie wholly inside one of its stays, and had none of those days). `partsOfWeeks` cuts the parts from
  the stays, a moved week in one per place; the last stay of an ended grow ends with the grow (`livedStays`). The film is
  a `week` one whose `spanEndsAt` says where its part ends, and `partOfWeek` in the API; the week's own has neither, and
  both may begin at the same instant, so **no reader may take any week film for the week's**: the weekly recap, a
  request for that week and the camera page's "Week" ask for the one without. That it stands beside the week's own
  (`filmPartsOfWeeks`) and never in its place is the session's decision: a film cut in two was tried first, and deleted
  good films wherever a part could not be made as well as before - stills thinned to one an hour or swept, an encode
  that failed, films from before the app rewrite, whose weeks ran from Thursday to Thursday. Chris was told so before he
  asked for the last and the moved week in the same way.
- **Every phase of a grow has a film of its own, made and kept up to date by the builder** (Chris, 2026-12-25, on a
  public grow whose five days of veg played a week film of days 4 to 11: no week begins or ends where a phase does).
  `filmPhases` cuts one per phase, place and camera from the grows themselves (`phaseStaysOf`, the same stretches the
  chapters are told by), a split's phase too; grows side by side that share a phase share its film. It is a `phase` film
  with `spanEndsAt` set (`isKeptOfAPhase`, `keptOfPhase` in the API; the end of time while the phase goes on), which one
  somebody asked for has not, so neither takes the other's place, and the camera page offers no rest of it: asked for, the
  rest would replace the film somebody had put together. How it is made is the session's choice: at most a minute long, the open one
  made again after a sixtieth of the phase, between 1 h and 12 h; frames taken in the dark left out by the still's own
  `lit`, or the light output where it says none, unless less than a quarter was lit, as while drying. That is the default of the
  camera's `phaseFilmNights`, which shows the nights (Chris, 2026-12-25); the film keeps in `withNights` which it was made
  under, so a change has it made again at once - as far as retention lets it. `framesFrom` says when its first picture was
  taken: a camera hung up later has a film that begins with the phase all the same, and the diary goes by what is shown. A first phase corrected
  to before the grow's place (`placements`) begins has a film from there on only, and moving the grow's start moves both; carrying the
  place along in `correctPhase` was tried and taken out: undone, it left a share link days from before the grow. A phase moved,
  ended or deleted gives up its old film once the new one is there. A phase that began before what retention keeps is not made
  again, so with short retention an open phase's film stops there and the weeks tell the rest; so they do for a guest
  whose access ended within a phase. A pass begins films of phases that are over for 15 minutes only, since an install
  new to them has years of those and the next day's film waits for the pass to end. A film whose camera was moved while it
  was made is not stored (`stoodSo`, the rolling films too): it would show the new place to those who may see the old.
- **The whole grow has a kept film as well** (`growStaysOf`, `isKeptOfAGrow`, `keptOfGrow`; Chris, 2026-12-25: the film of
  the whole grow was wrong). Until then its card played the films of the phases one after another, each cut to a minute of
  its own, so two weeks of drying ran longer than two months of flowering. The form is the session's choice:
  - One per place, all at one pace (`filmedFor`, the time any camera filmed the grow). The film of a place it has left is
    made again as the grow gets a quarter longer and once it is over (`outOfPace`), or a veg tent would run ever more
    slowly than the tent after it - but never one retention took pictures of, which is also the film of its phase or
    stay once that ends elsewhere, unless the pictures left show more (`keepWhatIsGone`). Of a grow that is over only a longer interval counts: what was
    filmed gets shorter day by day while retention takes its first place's pictures, and the later films would be made
    again each time. What retention took is asked of a film's first picture, not of where its span begins
    (`losePicturesBefore`): a camera hung up late has lost nothing from before.
  - Dark frames are chosen phase by phase, so the drying is in it, by every other frame, as a day of it would else run
    twice as long.
  - Only for a camera with Premium, as the film of a whole grow somebody asks for is; none where the grow is one phase in
    one place, whose film shows the same.
  - A split does not end it where plants remained: stays that follow on one another in a place count as one (`spellsOf`),
    for what a stranger may watch too.
  - `GrowChaptersService.filmsOfWhole` tells it (`films` beside the chapters) while it leaves out next to nothing the
    chapters show; else the phases' films are played, as without Premium. Of two grows in one tent each has its film, told
    apart only by when they begin and end: it has to lie in a stay of this grow (`liesInAStay`). One that begins with a stay and runs past its end is
    told only where no other begins there: after an end put back it is this grow's until it is made again, but beside a
    film of this grow it is that of one that came at the same instant and stayed on (`keptWithin`).
  - The camera page picks from the camera's own films, so it leaves out a kept film that begins before the grow came to the
    place (`cameAt`, `film-spans.ts`): it is of a grow that stood there already.
  - Where Premium ends during a grow, the kept film stays and is filmed on no more: the diary goes back to the phases'
    films once it falls behind, the camera page goes on playing it (left so by the session; not put to Chris as a question).
- **A chapter plays the kept film**, one for a stretch, and the week films only for a day or more no phase film shows. One
  somebody asked for is played instead while it leaves out less than a day of it (`filmsToldOf`), on the camera page too (`filmOf`).
- Every pass looks at every stay of the camera's places, so grows from before have the parts made too, also from thinned
  stills; one whose start or end was corrected gets a new one and the old one stays. A part is only made where the week's
  own runs across one of its ends. A day and a month have none, which no diary plays. A stay cut because its owner lost
  the access to the place (`seenUntil`) has none either: that is worked out per read and may end again. The grow's own
  diary and report tell such a week by the parts for its owner as well, unless the films of the grow alone, of any
  camera, leave out a day the week's own shows of it, or most of it and tell nothing else of that week; and they leave out the part of another
  grow that stood beside it (`watchableOf`). The measure is the time a film shows of the grow, never its length: the
  whole week of a tent the grow left on its first morning is longer than the part of the tent it moved to.
- The open period is rebuilt only after 1 h (day), 4 h (week) or 12 h (month) of new stills past the film's end, a
  closed one once - it counts as unfinished only while a still lies a whole frame interval past its film's end, since
  that end is the last frame and stills come closer together than frames do. Frames at least 2, 14 or 60 min apart, 25 fps; fewer than 13 frames make no film. ffmpeg
  `-threads 1`, libx264; SD bounds the longer edge at 1280 (a portrait camera's film is 720x1280, not upscaled), HD as
  captured; cameras without Premium get SD and a mark.
- **Encoded and packed for every browser** (`film-container.ts`, `PLAYABLE_EVERYWHERE`): `libx264 -crf 23 -pix_fmt
  yuv420p -tag:v avc1 -movflags +faststart`. Films were H.265 (libx265 `-crf 30`) until 2026-12-08, and played in
  no browser on Windows: Windows decodes H.265 only with a graphics chip that can and, in Edge and Firefox, the paid
  HEVC extension from the Microsoft Store - the film loaded and stayed black. Before that (2026-12-07) no film played
  on an iPhone, iPad or Mac either: ffmpeg names an H.265 track `hev1`, which Safari refuses (`hvc1` plays), and a
  4:4:4/4:2:2 JPEG makes the encoder write a profile no browser decodes, hence `yuv420p`. (What still played there
  was Verlauf's scrubbing through stills, no video.)
- **CRF 23, for a new film and a repacked one alike** (Chris, 2026-12-09: the films must not lose that much quality).
  The first H.264 films took CRF 31, which matched the H.265 films at 30 - and both smear the edges of leaves
  visibly. Against the stills of a real grow day (300 frames at 1920x1080): VMAF 76 for H.265 at 30, 75 for H.264 at
  31, 88 at 26, 95 at 23, 98 at 20; `-preset slow` gains nothing measurable. At 23 that day (758 stills) is 41 MB
  instead of 14 MB, at 20 a film is about as large as its stills. The H.265 film of that day encoded again: at 31 it
  falls to VMAF 67 and shrinks by a third, at 23 it keeps 74 (93 against the H.265 film itself) and about doubles,
  at 20 it keeps 75 and nearly triples.
  Films stored before are encoded again in place under their own id, at the end of the builder's first pass after a
  start (`repackOldFilms`), after the rolling films, thinning and sweeps, which should not wait for it (four real
  H.265 day and week films at 1080p took 14 s together on a local stack at CRF 31; at 23 a film about doubles in size). Which films
  are left is read off the rows, never off the films: `media.filmFormat` is `FILM_FORMAT` on every film written or
  repacked since, null on one from before, `FILM_UNREADABLE` (0) on one ffprobe or ffmpeg could not read, which is
  left as it is. A start then costs one query on a partial index and fetches nothing from GridFS or S3 once every
  film is done - Chris, 2026-12-09: a start must not load every film from the store (the first version read each
  film's first 4 KB on every start). A later change of format takes the next number and is picked up the same way.
  H.264 in 4:2:0 (the old app's) is only copied with the index moved first, everything else is encoded again. A
  film is missing for the moment its new bytes upload (GridFS keeps one file per id); a failure of the store or the
  disk, or a start that stopped midway, is picked up on the next start.
- Rebuilding loses frames once thinning has run (a day older than 7 days: ~288 frames instead of ~720), so deleting
  films to regenerate them is not free.
- ffmpeg stretches every frame of a film to the size of its first. A rolling film copies stills as stored, so when its
  frames differ in size (a camera turned, a resolution change) each is fitted - letterboxed - into the newest frame's
  size instead (PR #132). A composed film is drawn at the size it was asked for and needs no fit (PR #91).
- **A camera taken off the account can still be filmed**: a film is made from stored pictures and asks the camera for
  nothing, so whoever unpairs after the harvest makes the
  grow's film then, and the builder still makes the films of its phases and of the parts of weeks. Only the rolling films stop.
- The composer (`POST /v1/cameras/{id}/timelapses`) queues a render and answers 202 (200 when that film exists);
  overlays and the mark are SVG composited with sharp, because ffmpeg's text filter needs fonts and freetype. A film
  of a span still running ends at its last frame, so the hourly pass carries it on and a later tap films the rest:
  where the film of today, of the phase or of the grow stops more than 10 minutes short of the newest still in its
  span (the server's own `STILL_FRESH_FILM_MS`), the camera page offers "Rest ab 08:55 filmen" under its buttons
  (`filmReachesTo`), which asks for the same span up to now, put together as the film there is (`restOf`).
- **What a film is a film of** (`filmsOfSpan`): a day, week, month, phase or grow is known by where it begins, a
  `custom` range by both ends, kept in `media.spanEndsAt` because `endsAt` moves to the last frame. Asked for again
  while no newer still lies in its span, it is answered as it is. Otherwise a new version is queued beside it and
  names it in `media.replaces`: a phase's, a grow's and a chosen range's film plays until the new one is made
  (`takePlace`), and stays where that fails. Where a grow still names the old one after the new one is made - the new
  one did not become that grow's film - the grow keeps it and both stand; the page plays the one made last. The bytes
  and `ready` are one write, and a film that was made but had not taken its place when the server stopped takes it at
  the next start (`filmsWithoutTheirPlace`). A rolling film goes at once, since the builder, the diary and the weekly
  mail read one per period.
- **A film whose pictures retention has deleted is never made again** (decided while building, 2026-12-22: filming
  the rest must not replace a film by one that lost its beginning, whatever the retention switch says). `sweep`
  writes, once and before the first still goes, `media.picturesGone` on the films of a phase, a grow or a chosen range that begin before what it deletes, also
  those that show the camera as their second, so it holds once the switch is off again. Asked for as it is, such a
  film is the answer; put together differently it is refused (422 `pictures_gone`); a version already waiting fails
  rather than replace it. The page offers no rest; it says that pictures may be missing and names the way that is
  left, a range of one's own ("Eigener"), which is another film. Films from before were marked by migration 043 where
  the camera has no still left from before the end of the film's first day but those a diary holds; a camera that was
  off on the first day it ever had is marked wrongly, hence the "may". The builder's open month is not held back: it is made of what is left.
- **A render cut off by a stop** is queued again by the first drain after the start (`requeueRendering`), before this
  process renders anything itself, and drops what bytes the first try left under its id. **After three starts it is
  given up** (decided while building, 2026-12-22; `media.renderStarts`, `gaveUp`), since the render itself may be what
  ends the process: it is failed, the builder leaves it alone, and only a tap tries it again - the button of its span, or
  "Noch einmal versuchen" on its row under "Alle Filme". **A film that failed** is
  never the answer to a request: the next tap makes it. The builder makes a failed rolling film again too, at most
  once a day and after every start, so one that always fails does not cost an encode an hour.
- **A film of a whole grow becomes the film of the grow that begins where it does** (`attachGrowFilm`), not of the
  youngest one in the space; one no grow begins with belongs to none. The climate drawn in is the camera's own
  device's where that stood in the filmed place too, else that of the device that steered the place (`steeringOf`,
  as the place's curves), read only while that device stood there. A frame is left out as dark only where a light value lies near it - within two steps of the
  series, at least an hour (`lightReachMs`) - so a controller moved out at night does not darken every picture after.
- **A reader with a time window sees a film only if all of it lies inside**, so a phase filmed on past the end of
  a guest's stay or a link's window is no longer shown to them, where the shorter film was.
- The climate overlay draws its curves and cursor below its row of readings (`timelapse-overlays.ts`), so a spike
  does not run through a figure. Type, plates and margins are sized by the frame's short side, so a portrait
  (9:16) film reads as a landscape one does; a frame's caption is the diary line nearest it within half an hour
  (`captionAt`; the first in that hour hid a line written ten minutes after another), and over the climate box it
  widens past the box as far as its words need, up to the frame's margins, and is cut only there. Its width is
  reckoned from Inter's own advance widths (`ADVANCES`, read from the face's `hmtx`; an unmeasured character
  counts as a wide letter, a CJK one as a whole size): guessed at 0.55 of the size a letter, the "…" came a fifth
  before the bar's end. A film's day badge counts the grow's day as every screen and the share card do - from its
  origin, the earliest of its start and its phases (`growOriginOf`), on the owner's calendar (`growDayAt` in the
  owner's zone) - and draws none before it (the eleventh whole-app walk found a film reading "Tag 1" where the screens
  said 31). The curve runs by time from the first reading
  to the last, so it fills its box, and breaks where readings stop for longer than two windows or `VALUE_AGE`'s
  stale limit, as Verlauf breaks at a gap (`curveStrokes`; the third whole-app walk found a 9:16 caption cut at
  62 % of the frame, a 16:9 curve in the middle of its box and a 7-hour gap bridged by a line).
- **A film whose every frame in the span was taken in the dark is refused at the request** (the redesign session
  of 2026-11-14): 422 `all_dark`, decided by the render's own frame choice (`framesFor`, `whyNoFilm`), so nothing
  is queued that would fail later; asked with the lights-off frames it is made. **A span with fewer than 13
  frames is refused the same way** (422 `too_few_pictures`, lights-off frames or not): a day film asked for early
  was said to be on its way and failed 8 ms later. The camera page says either reason where the film was asked for, in
  the warning's colour and in the app's own words, naming what films them - a
  timelapse of one's own with "Bilder aus der Dunkelphase" - in words that hold on the page and in the composer. The
  button is still offered: no route says beforehand whether a span is dark. While a film plays on a desktop it is as wide as the still beside
  it.
- A good pass logs nothing; check `media` rows of kind `timelapse` per `window` instead.

## A camera that moves (`common/v1/camera-placements.ts`)

- **A picture belongs to the place the camera stood in when it was taken, and to that place's people** (Chris,
  2026-12-22). Until then every picture went by where the camera stands now, so a camera carried to another tent
  took its pictures along: the new tent's guests saw them, and the old one's no longer did.
- `cameras.placements` keeps the stays, written by everything that moves a camera (`placeCameras`): its settings, the
  device it hangs off, a claim, a pairing that brings it back, an account deletion. It follows the devices' rules: a move
  taken back within five minutes never happened, the first stay reaches back. Time in no place is a stay with a null
  place, and what is taken then is the owner's alone. A move noticed later cannot be corrected backwards.
- A film names the places it shows in `media.filmedIn` and is for those who may see every one of them; one without the
  field is its owner's. A rolling film is cut where the camera moved, one a place. Asked for, a day, week or month
  is filmed in the place of the instant asked for, else the last of the period, a phase or a grow in the places the
  grow stood in too, a chosen range in all the asker may see. A stay nothing was taken in is no place of a film: a
  device given up and claimed again into the same tent stood nowhere in between, which kept the tent's people from
  every film across that gap. Where a film of that span shows a place the asker does not see, it is refused (403
  `film_of_other_places`): made anew it would take that film's place.
- The camera itself - its page, settings, list of films - opens for the people of the place it stands in now, and
  shows them its pictures from there. Those of the old place find theirs in Verlauf and in the diary, where a picture
  leads to its camera only if that is among the reader's own (`useCamerasToOpen`).
- `lastStillAt` is null for anybody but the owner until the camera has delivered where it now stands, and in a place's
  own answers for the owner too. The screens then say that no picture has come from **here** yet, not that none ever did.
- Migration `044-camera-placements` could read past moves only off the device a camera hangs off. A stream camera moved
  by hand, a camera whose device was changed or given up, and a move from before devices kept their placements are
  taken as never moved: all their pictures so far are those of the place they stood in on the day of the migration.
  A stay without a still is none of a film's places only where it began within the install's shortest still retention
  (three years, or `PREMIUM_FREE_STILL_DAYS` where free cameras are swept); an older one keeps its place, because which
  stills are left cannot tell: retention spares those a diary holds. A stay under an hour, older than 90 days, may have
  lost its few to thinning and is then taken for one without pictures.

## Deleting stills (`still-deletion.service.ts`, `screens/camera/pictures/`)
Somebody may have been pictured who should not be, so a grower deletes single stills or a span of them, and they go
out of the films too. Chris's decisions (2026-11-27):
- **Immediately and for good**: no trash, no undo (the toast has no "Widerrufen").
- **Only camera stills (`kind: still`) of the one camera chosen.** A still a diary line names (`mediaIds`) or a
  grow's `coverMediaId` is not deleted ("ohne Tagebuch", read so and confirmed by Chris with the page below); it
  stays in the films too, and goes by taking it out of the diary first.
- **Single stills are picked from a strip of thumbnails**, no gallery of their own.
- **Films are not deleted directly** - no route or button of the camera page offers it.

How it works:
- `POST /v1/cameras/{id}/still-deletions` deletes, `.../preview` answers the same `StillDeletionImpact` deleting
  nothing; both need `manage` on the camera, so never a share-link guest or the demo. A selection is `ids` (at most
  `MAX_PICKED_STILLS`) or `startsAt`/`endsAt`, both inclusive, with `except`; anything else is 400
  `selection_unclear`. The answer counts what goes, lists what a diary keeps (`kept`), the selection hour by hour in
  the owner's zone (`hours`, which the page lays its strip out from) and the films. `DELETE /v1/media/{id}` of a
  camera's still goes through the same service and answers 409 `held_by_diary` for a still a diary keeps.
- Every film whose span holds a deleted still - its own camera's, or another camera's split film showing this one
  (`render.secondCameraId`) - is deleted at once and queued anew as it was made (`TimelapseService.remake`): a
  builder-made rolling film (`render: null`) as the plain film of its whole period with the dark frames kept, so the
  render path frames it (1500 frames, not the builder's spacing) until the builder refreshes an open period. A
  queued film is left alone: it renders from what is left. Fewer than 13 stills left in the span: no new film, and
  a grow whose `filmMediaId` named it loses it, as with every film deleted (`MediaService.deleteMany`).
- The renders are queued by the deletion because the builder's walk stops at the first up-to-date period
  (Timelapses, above) and would never reach an older film.
- Races: `stillsErased` counts a camera's deletions, and a rolling film encoded from frames read before one is not
  stored - the period is encoded again. A render whose row was deleted while it ran keeps nothing: `MediaService.fill`
  drops the bytes when the row is gone, and no grow is told of it.
- Backups, finished exports (gone after 24 hours) and a browser's cache keep what they hold.

The page, as Chris agreed it before it was built: a row "Bilder löschen ›" on the camera page for `manage` only, opening `/cameras/:id/pictures` on the
slider's day (`?date=`, else today). From/to with date and time; the strip newest first, one row per hour that
scrolls sideways and is read once in view (`useStillsOf`, 120 a page); a span longer than a day shows each hour
folded to one tile. Nothing is picked at first, a tap toggles one, "Alle auswählen" takes the span (sent as the span
with `except`); a diary's still is drawn locked. "n Bilder löschen" asks in the danger style, naming the films made
again and the ones left without enough pictures, from a preview of exactly that selection.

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
