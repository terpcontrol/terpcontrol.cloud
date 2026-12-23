---
summary: The Garmin Connect IQ widget in garmin/ - trying it in the simulator, which API routes it calls, the watch platform's limits, releasing it, build pitfalls beyond AGENTS.md and the README, and what is still open
updated: 2026-12-23
source: API tokens and the sign-in flow (Chris, 2026-12-16); Chris (2026-09-17, the widget moves with the API, publishing is his; 2026-12-17, /garmin-run on a Fenix 8 Solar 47 mm, the webcam picture works in production and its 404 in a test setup is expected; 2026-12-23, "the widget" is the glance, its last line was cut off and "(OFF)" said nothing); a /garmin-run of 2026-12-23; agents' PRs #59, #61, #71, #81, #104 and sessions 2026-08..10; CI logs of 2026-08-24 and 2026-10-04; checked against the code 2026-10-08
paths:
  - garmin/**
  - garmin-buildcontainer/**
  - build-garmin.sh
---
# Garmin widget

`garmin/` is a Connect IQ app for Garmin watches and Edge computers (manifest type `widget`): a glance with the latest
values, and, once opened, screens for one device of the account at a time: a page of latest values, charts from 10
minutes to a month, the newest still of the device's camera, and its maintenance window, which it can start or end.
The manifest lists 71 products, which monkeyc builds as 92 device targets.

Building it, the `GARMIN_*` variables and the signing key are covered by `AGENTS.md` and `README.md` (both under
"Garmin viewer app") and `.env.sample`; how CI and the deploy build it, by [ci-and-release.md](ci-and-release.md)
and the comments in the workflows, `build-garmin.sh` and `garmin-buildcontainer/`. Not repeated here.

## Trying it in the simulator

`/garmin-run [<pr-number>|<branch>]` builds the app for a Fenix 8 Solar 47 mm (Chris's choice, 2026-12-17) and
starts it in the Connect IQ simulator on a Mac against a local stack; its script installs SDK and simulator on first
use. The app starts signed out and signs in through the server's sign-in flow, as on a watch; `--make-token` or
`--token` compiles an API token into its settings instead. The widget's old login settings (`username_prop`,
`password_prop`) need no support any more (Chris, 2026-12-17). What it works around:

- The SDK manager CLI keeps SDKs and device definitions in `~/.Garmin/ConnectIQ`, but monkeyc and the simulator on
  macOS look in `~/Library/Application Support/Garmin/ConnectIQ`; without a link between the two, monkeyc answers
  `Invalid device id specified`.
- The simulator holds the app to a watch's HTTPS rule: an `http://` API ends in `Failed authentication (-1001)`
  unless *Settings > Use Device HTTPS Requirements* is off.
- The simulator keeps an app's settings (`APPS/SETTINGS/<PRG>.SET` under `$TMPDIR/com.garmin.connectiq/GARMIN`) and
  its storage between runs, and kept settings win over the defaults compiled from `properties.xml`, so a changed
  account or URL does not arrive until they are deleted.
- Keys reach the simulator's watch only as real key events of the frontmost window, held for about 0.3 s: a plain
  key press from computer use is dropped, and so is everything sent in the background. M is the menu key; a long Up
  is not.
- The app's glance is not selected when the simulator starts the glance loop: Down first, then Start opens the app.
  *Settings > Glance Launch Mode > Launch in Normal Mode* starts the app itself instead; the simulator keeps that
  setting, and a launch after it opens the app's first page (2026-12-17).
- **When Chris says "the widget" he means the glance** (`TerpControlGlanceView`), not the app's pages (Chris,
  2026-12-23). A check of "the widget" starts with *Settings > Glance Launch Mode > Launch in Glance Mode*.
- The simulator keeps the app loaded only while `monkeydo`, the last step of `garmin-run.sh`, runs; when it ends, the
  watch shows the Connect IQ triangle. Twice on 2026-12-23 it ended by itself, one to three minutes after the start,
  while the app sat untouched on *Start to sign in*; with stdin held open (`tail -f /dev/null | garmin-run.sh`) it
  ended too, so a closed stdin is not the cause. The cause is unknown; a run that was in use stayed loaded.
- **Starting the app again without losing a sign-in**, for instance after switching *Glance Launch Mode*: not with
  `garmin-run.sh`, which deletes the app's settings and storage. While it still runs, copy the `.prg` out of its
  temporary folder under the same name, `terp-control.prg`, which is what the storage is keyed by; stop its
  `monkeydo`; then run `<sdk>/bin/monkeydo <copy> fenix8solar47mm`.
- Computer use (2026-12-17): a background `app_screenshot` of the simulator holds its window, and every full-screen
  key and click is swallowed until `app_release`; take only full-screen screenshots while driving it. Down as a held
  arrow key arrived; Return held for 0.3 s did not act as Start, nor did a 0.3 s mouse press on the Start button of
  the watch picture, while Chris's own presses worked. The window also moves between runs, so locate it from a fresh
  screenshot before every click.
- So keys go through a helper app instead (Chris, 2026-12-17): `.claude/skills/garmin-run/scripts/garmin-key.sh`
  builds `garmin-key.app` into `~/.Garmin/ConnectIQ` and posts held keys straight to the simulator's process
  (`CGEvent.postToPid`), with no focus and no full-screen control. Posting events needs the Accessibility right, and
  macOS charges it to the app that starts a process: a plain command from an agent's shell would need it for the
  whole Claude app, the helper started with `open` needs it for itself alone. The simulator reads keys only while it is the
  active app: posted to it in the background they are dropped. macOS ignores an activation asked for by a
  background app, so `garmin-key.sh` activates the simulator with `open -a` and gives the app that was in front
  (`lsappinfo front`) the focus back afterwards (2026-12-17).
- The sign-in opens an *OAuth Window* of the simulator with the web app's login. Computer use fills the e-mail
  field there but types nothing into the password field (macOS secure input), so the person types the password, or
  the run skips the sign-in with `--make-token`. An ad-hoc signature makes macOS know it by
  the exact build, so every rebuild lost the grant - which Chris ruled out (2026-12-17: being asked for the right on
  every rebuild is unacceptable). So `garmin-key.sh` signs it with a self-signed
  certificate made for it alone, in a keychain of its own beside the app (`garmin-key.keychain-db`, its password in
  a file next to it, no secret); the designated requirement is the bundle identifier plus that certificate, and the
  grant survives rebuilds (Chris agreed, 2026-12-17). Deleting the keychain makes a new certificate, which needs the
  grant once more. An entry granted to an earlier signature stays listed and switched on in System Settings
  but no longer matches, and `--check` keeps saying *not granted* (seen 2026-12-17 after the switch from the ad-hoc
  signature; removing and adding it in System Settings did not help). `tccutil reset Accessibility
  cloud.terpcontrol.garmin-key` drops the helper's entries alone, and the next `--check` asks macOS for a fresh one
  to switch on.
- The webcam page makes the simulator ask for a Garmin Connect login, because the watch has pictures fetched through
  Garmin's servers. Cancelled, the page shows `Failed to load webcam image (401)`; signed in, it shows `(404)`
  against a local stack (see Platform limits).
- `garmin-run.sh --test` builds the app from `garmin/test.jungle`, which adds the unit tests of `garmin/test/`, and
  runs them in the simulator. CI builds from `monkey.jungle` and runs none. The simulator serves one `monkeydo` at a
  time: while an earlier run still follows its console, or one was killed and left its `shell` process behind, the
  next one waits without a word (2026-12-22). Runs hung the same way while the simulator sat in the background, and no
  longer once it was started with `-NSAppSleepDisabled YES`, as the script does now; one started by hand sleeps.
- A static function that reads a private field of an object crashes monkeyc 9.2.0 with nothing but "A critical error
  has occurred"; `--debug-log-level 3 --debug-log-output <zip>` names the symbol.

## Old values and failures

- **A reading is shown by the state the server gives it**, as in the app ([app-ux.md](app-ux.md), "Every value carries
  an age"): the live read answers readings of up to 30 days ago. From stale on a value is grey. An offline device's
  values page is headed "Offline for 3 d", the glance says it in place of its last line, and both leave the outputs
  out, which nobody reports then. A sensor that went silent while the device still reports carries its age on the
  values page ("Temperature: 24°C, 3 h") and is "n/a" on the glance, which has no room for it. The camera picture says
  how old it is.
- **A device is offline when the newest of all metrics and outputs of the live read is**, those the widget does not
  show included: a light whose sensor failed, or a fan without a reading, goes on sending its outputs and is online.
  `TerpControlReading.mc` holds this rule and the one above. The page does not age a value while it stays open: Start reads it anew.
- **No reading is `null`, never a figure.** The server drops the devices' "no sensor" figures (`sentinels.ts`), so a
  missing sensor is missing in the answer. Neither that nor an offline reading turns the glance red.
- **A failure belongs to the page that asked.** `onError` takes the view a request was started for and drops the
  failure when another page has taken its place - except a 401, which concerns them all. Start on a chart that shows
  an error loads it again; otherwise it moves the highlight.
- **"No camera" is said only after the list was read for it.** The cached device list keeps no `camera` key when the
  camera list could not be read, and the webcam page reads the list again before it says that there is none, which
  also finds a camera paired since.
- **The glance has three lines and about 200 pixels** (198 on the Fenix 8 of 47 mm, 217 on the 51 mm one), and cuts
  off what is longer: "Lights 100% | VPD 0.91kPa" leaves a few pixels there, with colons it did not fit. A watch where
  it still does not fit drops the unit (`lightsAndVpd`). The dehumidifier's state stood behind the title as a bare
  "(OFF)" that nobody could read (Chris, 2026-12-23); in words it has no room, so only the values page says it.

## Releasing

- Publishing to the Connect IQ store is manual and Chris's; an agent never uploads. He takes the `.iq` the deploy
  run attaches, which is signed with the key the app was first published with.
- **Publish the widget before the server it calls changes.** Watches run the store version, and the server keeps
  no route for an older one: ADR 0001 moved the widget to `/v1` together with the API and dropped the old routes
  (decided 2026-09-17). A widget built before the app rewrite (#104) cannot talk to a server that runs it.
- The other way round for an addition: the widget that signs in with an API token
  ([ADR 0008](../adr/0008-api-tokens-and-the-sign-in-flow.md)) needs a server with `/oauth` and `APP_URL_EXTERNAL`
  set, so it is published after that server is deployed. `POST /v1/sessions` stays, so the widget before it keeps
  working meanwhile.

## What it calls

Everything goes to the watch setting `api_base_url_prop` plus `/v1` (`apiUrl()` in `TerpControlApi.mc`); the
device-protocol routes are never used.

| Call | For |
| --- | --- |
| `GET /oauth/authorize` (opened on the phone), `POST /oauth/token` (form-encoded) | the API token, by the sign-in flow below |
| `GET /v1/devices`, `GET /v1/cameras` | the device list and which camera hangs where; cached in `Storage` |
| `GET /v1/devices/{id}/live` | the values page and the glance, each value with its `state` and `measuredAt` |
| `GET /v1/devices/{id}/series` | charts, one series per request and at most 25 points; the outputs' latest state |
| `GET /v1/cameras/{id}/frames?limit=1`, then `GET /v1/media/{id}/content?token=<API token>&width=&height=` | the webcam page; the frame's `capturedAt` is the age on the picture |
| `POST /v1/devices/{id}/commands` with `{"kind": "maintenance", "forSeconds": n}` | start a maintenance window, or end it with 0 |

Check the status code each route answers, not only 200: the commands route answers 202. The widget took 200 and 201
for success there, so starting or ending maintenance showed "202" as an error on the watch although the server had
sent the command (reported by Chris 2026-10-28).

A server change to any of these routes or shapes changes the widget in the same pull request (ADR 0001, "Clients in
this repository that move with the API").

Every call carries the API token as `Authorization: Bearer`. A 401 means it was revoked: a token the widget stored
is dropped and it goes back to signing in, and a token from the settings is kept and reported as invalid.

## Signing in

[ADR 0008](../adr/0008-api-tokens-and-the-sign-in-flow.md) has the why; this is how the widget does it
(`TerpControlSignIn.mc`).

- Which token is used: `api_token_prop` (pasted into the widget's settings in the Connect IQ app) wins over the one
  stored by the flow (`apiToken` in `Storage`). With neither, the widget shows its sign-in page and the glance says
  "Open to sign in".
- Start calls `Authentication.makeOAuthRequest(<base>/oauth/authorize, {response_type, client_id: garmin,
  redirect_uri, state}, "connectiq://oauth", OAUTH_RESULT_TYPE_URL, {code, state, error})`. The phone opens the
  app's consent screen. `connectiq://oauth` is both the redirect and the result URL: it is the one address the
  Connect IQ app catches for this API. The older `Communications.makeOAuthRequest` used `http://localhost`.
- The answer comes through `Authentication.registerForOAuthMessages`, which the widget calls at every start: an
  answer that arrives while the widget is closed is held until the next registration. `message.responseCode` is not
  reliable, so only `message.data` is read.
- The code is traded at `POST <base>/oauth/token`. The server does not compare its `redirect_uri` for this client,
  because Connect IQ has been seen rewriting it to `gcm://oauth` in the request after an OAuth request.
- The device list in `Storage` is keyed by the token it was read with (`devicesToken`), so another account's token
  never shows the old list.

## Platform limits

- The watch does not fetch pictures itself: it hands the URL to the paired phone, which fetches and transcodes the
  image. An image request carries no headers of ours, so the token travels in the query.
- **The webcam picture works in production; leave its URL and token as they are** (Chris, 2026-12-17, after a long
  fight to get it working there). Garmin's servers fetch the picture only from an address they accept: a
  development setup's port or certificate is not, so there the page shows `Failed to load webcam image (404)` and no
  request for the picture reaches the server. That 404 is how a test setup behaves, not a bug. (A 404 on a real watch
  in 2026-08 was first blamed on the URL's length; a short HMAC URL, PR #59, was closed without merging.)
  The URL's query carries the API token now, where it carried a media token of its own before; the picture
  route reads both alike (`?token=`), and a real watch with the API token is still to be tried.
- The Connect IQ JSON parser cannot represent a millisecond epoch exactly. Hand the watch ISO 8601 instants, which
  it parses with `TerpControlUtils.parseISODate()`, or seconds: it counts the maintenance window down from
  `state.maintenanceUntil`.
- The maintenance menu offers *End now* and 5 to 120 minutes in nine graduated steps, because a list of
  five-minute steps does not scroll on a watch.

## The Garmin login

The per-device compiler definitions come only to a logged-in developer account, and CI caches them
([ci-and-release.md](ci-and-release.md)). Besides a new product, a cache GitHub dropped after seven days unused
makes CI log in again with the `GARMIN_USERNAME`/`GARMIN_PASSWORD` secrets; that worked from a cold cache on
2026-08-24. If it ever fails with `could not login: unknown reason for login failure`, the account most likely has
two-factor authentication or Garmin challenged the datacenter address - connect-iq-sdk-manager-cli v0.8.4 has no
MFA handling. Then fetch the definitions once on a machine that can complete the login (the CLI's browser login
handles MFA) and seed the cache from there.

## Open

- The token sign-in (2026-12-16) has not run on a real watch or in the simulator: this machine had no Connect IQ
  SDK, so CI's build is its first compile. Try the flow on a phone and a watch before publishing.
- Chris asked on 2026-10-04 to remove the warnings from the CI logs; the Garmin ones were only deduplicated. 81
  distinct ones remain: 42 untyped `Dictionary`/`Array` accesses, most in `TerpControlApi.mc` (type them, e.g.
  `as Dictionary<String, Object?>`), 3 unreachable statements, 15 launcher-icon scalings, the glance entry point
  (annotate `TerpControlApp` with `(:glance)`), and 20 about glances being unsupported on two products.
