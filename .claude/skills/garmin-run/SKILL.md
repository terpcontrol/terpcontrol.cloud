---
name: garmin-run
description: Starts the Garmin app (garmin/) in the Connect IQ simulator on this Mac, as a Fenix 8 Solar 47 mm, against a local stack, signing in with an API token - from the current checkout, a pull request or a branch. Installs the SDK, the device definition and the simulator on first use. Trigger via `/garmin-run [<pr-number>|<branch>]`.
when_to_use: Someone wants to see or try the Garmin app, check a change to garmin/ or to a /v1 route the app calls, or calls /garmin-run.
---

# Run the Garmin app in the simulator

Goal: the app of the requested source runs in the Connect IQ simulator as a `fenix8solar47mm` against a stack with
an account that has devices, signed in through the API-token sign-in or with a token, and the person is told what
they are looking at.

## 1. What to run

`$ARGUMENTS` decides:

- empty: the working tree of this checkout, uncommitted changes included;
- a number (`123` or `#123`): the head of that pull request;
- anything else: that branch as origin has it, else the local branch.

The script exports `garmin/` of that commit into a temporary folder; it never checks anything out, so the working
tree stays as it is. It runs the PR's head as it is, not merged with master.

## 2. A stack to talk to

The app talks to `API_URL_EXTERNAL` of this checkout's `.env` (`--api` overrides it) and signs in as on a watch, with
an API token ([ADR 0008](../../../docs/adr/0008-api-tokens-and-the-sign-in-flow.md)): it starts signed out, and
*Start to sign in* opens the server's consent page in the simulator. That needs a server with the sign-in flow and
`APP_URL_EXTERNAL` set: `GET <api>/oauth/authorize?response_type=code&client_id=garmin&redirect_uri=connectiq://oauth&state=abcdefgh12345678`
answers 302. If nothing answers there, bring up a local stack with demo data as `CLAUDE.md` and your local
instructions say, so the app has devices to show; in a worktree without a `.env`, pass the stack's API with `--api`.
A 503 saying *This install has no APP_URL_EXTERNAL* means that the stack's `.env` lacks that line, as one copied from
a checkout that never set it does (2026-12-23): add `APP_URL_EXTERNAL=<the stack's webapp URL>` and recreate the
server. The script warns of it.

To skip the sign-in - when the change is about the pages, not about signing in - `--make-token` makes an API token
named *Garmin simulator* for `AGENT_TESTING_USERNAME` / `AGENT_TESTING_PASSWORD` (or `--user` / `--password`) and
compiles it into the app's settings; `--token <tc_...>` takes one made in the web app. A token so made stays on the
account's API tokens page until it is revoked there.

The app calls the server of the source it was built from, so for a PR that also changes a `/v1` route the app
uses, the stack has to run that PR's server too.

The URL must be HTTPS: like a watch, the simulator refuses plain HTTP and the app shows
`Failed authentication (-1001)`. If only an HTTP stack is at hand, switch off *Settings > Use Device HTTPS
Requirements* in the simulator, and say that this hides what a real watch would refuse.

## 3. Start it

```sh
.claude/skills/garmin-run/scripts/garmin-run.sh [<pr-number>|<branch>] [--api <url>] [--token <tc_...>|--make-token]
```

Run it in the background: it ends in the simulator's console (the app's `System.println` output) and keeps
following it. Read its output until `Running on fenix8solar47mm`; a build error ends it before that. `-d <device>`
runs another product of `garmin/manifest.xml`, when someone asks for a different watch. `--test` runs the unit tests of
`garmin/test/` in the simulator instead of the app; stop an earlier run first, since the simulator serves one at a time.

Leave it running for as long as the app is looked at: the simulator drops the app when the script's `monkeydo` ends,
which it has done by itself. **If the watch shows the Connect IQ triangle instead of the app, run the script again.**
What is known of the cause, and how to start the app again without losing a sign-in, is in
[garmin.md](../../../docs/knowledge/garmin.md#trying-it-in-the-simulator).

The first run on a Mac takes a few minutes and needs Docker and `GARMIN_USERNAME`, `GARMIN_PASSWORD` and
`GARMIN_SDK_AGREEMENT_ACCEPTED=1` - from this checkout's `.env`, or the main checkout's in a worktree. It compiles the
SDK manager CLI the build container uses for macOS, installs the SDK release `garmin-buildcontainer/Dockerfile` pins
and the device definition with its fonts into `~/.Garmin/ConnectIQ`, and links
`~/Library/Application Support/Garmin/ConnectIQ` there, where monkeyc and the simulator look. Later runs only compile
(seconds). A Garmin login with two-factor authentication fails here; then install SDK and device once with Garmin's
SDK Manager app instead, which the script then uses.

## 4. Operating the watch

The simulator starts the app as a watch does, in the glance loop. The app's glance is not selected at first: Down
selects it, then the start key opens the app. A person uses the keyboard or clicks the buttons on the watch picture:

| Watch | Key | In the app |
| --- | --- | --- |
| Down / Up | Down / Up arrow | next / previous page; in a menu, the next / previous entry |
| Start (upper right) | Return | values: reload; chart: highlight the next series, after the last none, or reload after an error; webcam: reload the picture; maintenance: open the durations; menu: choose |
| Back (lower right) | Escape | close a menu; leave the app |
| Menu (long Up) | M | the device menu: the account's devices and *Reload devices* |

The pages run in a circle: values, the charts for 10 mins, 30 mins, 1 hour, 12 hours, 1 day, 1 week and 1 month,
webcam, maintenance, back to values. Each device keeps the page it was last on; the script starts every run on the
values page of the first device.

## 5. Checking it as an agent

When the skill is run to test a requirement or a change rather than for a person to try by hand, walk the screens
yourself. "The widget" in a request is the glance, not the app's pages
([garmin.md](../../../docs/knowledge/garmin.md#trying-it-in-the-simulator)).

1. **Press keys with the helper**, not with computer use:
   `.claude/skills/garmin-run/scripts/garmin-key.sh down start` holds each key 0.3 s in the simulator's process
   (`down`, `up`, `start`, `back`, `menu`), activating the simulator for the presses. It needs the Accessibility
   right for `garmin-key` once per Mac - the app is signed with its own certificate, so rebuilds keep it: if
   `garmin-key.sh --check` exits 3, ask the person to allow *garmin-key* in System Settings > Privacy & Security >
   Accessibility (add `~/.Garmin/ConnectIQ/garmin-key.app` with + if it is not listed; if it is listed and on but
   `--check` still says *not granted*, the entry belongs to an earlier signature: run `tccutil reset Accessibility cloud.terpcontrol.garmin-key`,
   then `--check` again, and ask the person to switch the new entry on) - never change that setting
   yourself. Look with the background `app_screenshot` and `app_zoom`; they take nothing from the person's screen.
   Without the right, full-screen control is the fallback: take no background screenshot of the simulator first (it
   holds the window, and full-screen keys are swallowed until `app_release`), locate the window from a fresh
   full-screen screenshot before each click, and send keys with `hold_key` of 0.3 s; Return did not always arrive as
   Start there (2026-12-17).
   The glance is not selected at first: press Down, then Start opens the app - or set *Settings > Glance Launch
   Mode > Launch in Normal Mode* (with `app_menu`, then `app_release`) and run the script again: the app then starts
   on its first page.
   To walk the sign-in, press Start on *Start to sign in*: the watch says *Continue on your phone*, the server logs
   `GET /oauth/authorize`, and the simulator opens an *OAuth Window* with the web app's login (`app_list_windows`).
   Computer use cannot type into its password field (macOS secure input): fill the e-mail, ask the person to type
   the password and sign in, then allow the widget on the consent screen. The server then logs `POST /oauth/token`
   and the watch shows the first device's values.
2. **Look with a zoom on the simulator window** after each key, and wait for loads: a page shows `Loading...` until
   the API answered, a few seconds on a local stack. Take a screenshot of each state you report on.
3. **Walk what the change touches**, and for a whole check every page:
   - glance: the readings of the device last chosen in the app, and the lights and VPD below them;
   - values: every sensor and output of that device. To check a figure, set it with
     `./simulate-device.sh -d <id> send --set temperature=31.5` and reload with Return;
   - charts: each period shows its label and avg/last/min/max; Return walks the highlighted series;
   - maintenance: Return opens *End now* and 5 to 120 minutes. Choosing one sends a real command, so only to a
     simulated device; the page then counts down, and `./simulate-device.sh -d <id> info` shows the window on the
     server. End it again with *End now*;
   - device menu (M): every device of the account; choosing one shows that device; Escape closes the menu;
   - error states: stop the device's `run` and wait ten minutes for offline, or revoke the app's token on the
     account's API tokens page, which sends it back to *Start to sign in*, and look at what the app says.
4. **The webcam page cannot show a picture against a local stack.** The watch has pictures fetched through
   Garmin's servers, and the simulator asks for the person's Garmin Connect account the first time. Never enter
   it: press *Cancel*, after which the page shows `Failed to load webcam image (401)`. Signed in, it shows `(404)`:
   Garmin's servers do not fetch from a development setup's port or certificate. Both are how the test setup
   behaves, not bugs - the picture works in production, and its URL is not to be changed for the simulator's sake.
   What is checkable here: the page finds the device's camera (`GET /v1/cameras/{id}/frames` in the server's log)
   and a device without one says so.

## 6. Report

Tell the person which source runs (the script prints it), against which account and stack, what each page you
walked showed - with the screenshots - and what you did not check. Leave the simulator and a stack you started
running for them to try; give the stack's URL as the local instructions say.
