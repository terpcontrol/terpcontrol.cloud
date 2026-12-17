---
name: garmin-run
description: Starts the Garmin app (garmin/) in the Connect IQ simulator on this Mac, as a Fenix 8 Solar 47 mm, signed in to a local stack - from the current checkout, a pull request or a branch. Installs the SDK, the device definition and the simulator on first use. Trigger via `/garmin-run [<pr-number>|<branch>]`.
when_to_use: Someone wants to see or try the Garmin app, check a change to garmin/ or to a /v1 route the app calls, or calls /garmin-run.
---

# Run the Garmin app in the simulator

Goal: the app of the requested source runs in the Connect IQ simulator as a `fenix8solar47mm`, signed in to an
account that has devices, and the person is told what they are looking at.

## 1. What to run

`$ARGUMENTS` decides:

- empty: the working tree of this checkout, uncommitted changes included;
- a number (`123` or `#123`): the head of that pull request;
- anything else: that branch as origin has it, else the local branch.

The script exports `garmin/` of that commit into a temporary folder; it never checks anything out, so the working
tree stays as it is. It runs the PR's head as it is, not merged with master.

## 2. A stack to talk to

The app signs in to `API_URL_EXTERNAL` of this checkout's `.env` with `AGENT_TESTING_USERNAME` /
`AGENT_TESTING_PASSWORD`; `--api`, `--user` and `--password` override them. Before starting, check that this API
answers a login (`POST <api>/v1/sessions` with `email`, `password` gives 201). If it does not, bring up a local stack
with demo data as `CLAUDE.md` and your local instructions say, so the app has devices to show.

The app calls the server of the source it was built from, so for a PR that also changes a `/v1` route the app
uses, the stack has to run that PR's server too.

The URL must be HTTPS: like a watch, the simulator refuses plain HTTP and the app shows
`Failed authentication (-1001)`. If only an HTTP stack is at hand, switch off *Settings > Use Device HTTPS
Requirements* in the simulator, and say that this hides what a real watch would refuse.

## 3. Start it

```sh
.claude/skills/garmin-run/scripts/garmin-run.sh [<pr-number>|<branch>] [--api <url>] [--user <email>] [--password <pw>]
```

Run it in the background: it ends in the simulator's console (the app's `System.println` output) and keeps
following it. Read its output until `Running on fenix8solar47mm`; a build error ends it before that. `-d <device>`
runs another product of `garmin/manifest.xml`, when someone asks for a different watch.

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
| Start (upper right) | Return | values: reload; chart: highlight the next series, after the last none; webcam: reload the picture; maintenance: open the durations; menu: choose |
| Back (lower right) | Escape | close a menu; leave the app |
| Menu (long Up) | M | the device menu: the account's devices and *Reload devices* |

The pages run in a circle: values, the charts for 10 mins, 30 mins, 1 hour, 12 hours, 1 day, 1 week and 1 month,
webcam, maintenance, back to values. Each device keeps the page it was last on; the script starts every run on the
values page of the first device.

## 5. Checking it as an agent

When the skill is run to test a requirement or a change rather than for a person to try by hand, walk the screens
yourself:

1. **Input needs full-screen control.** Keys and clicks sent in the background never reach the watch; ask for
   full-screen control once, say it is for the simulator, and release it when done. Click the simulator's title bar
   to give it the keyboard, then send every key with `hold_key` for about 0.3 s - the simulator drops a plain key
   press, which is too short for it. A hold of a second or more is still a short press, so the menu is M, not a
   long Up.
2. **Look with a zoom on the simulator window** after each key, and wait for loads: a page shows `Loading...` until
   the API answered, a few seconds on a local stack. Take a screenshot of each state you report on.
3. **Walk what the change touches**, and for a whole check every page:
   - glance: the first device's name, values and the outputs line;
   - values: every sensor and output of that device. To check a figure, set it with
     `./simulate-device.sh -d <id> send --set temperature=31.5` and reload with Return;
   - charts: each period shows its label and avg/last/min/max; Return walks the highlighted series;
   - maintenance: Return opens *End now* and 5 to 120 minutes. Choosing one sends a real command, so only to a
     simulated device; the page then counts down, and `./simulate-device.sh -d <id> info` shows the window on the
     server. End it again with *End now*;
   - device menu (M): every device of the account; choosing one shows that device; Escape closes the menu;
   - error states: stop the device's `run` and wait ten minutes for offline, or sign in with a wrong password
     (`--password`), and look at what the app says.
4. **The webcam page needs a Garmin Connect login in the simulator.** The watch has pictures fetched through
   Garmin's servers, and the simulator asks for the person's Garmin Connect account the first time. Never enter
   it: press *Cancel* and leave the login to the person if the page matters; cancelled, it shows
   `Failed to load webcam image (401)`. Signed in, it showed `(404)` in December 2026 while no request for the
   picture reached the server - Garmin's servers stopped it, as they do for a real watch
   ([garmin.md](../../../docs/knowledge/garmin.md), Platform limits). A change to the picture URL is checked here:
   the page shows the picture, and the server's log has the `GET /v1/media/...` request.

## 6. Report

Tell the person which source runs (the script prints it), against which account and stack, what each page you
walked showed - with the screenshots - and what you did not check. Leave the simulator and a stack you started
running for them to try; give the stack's URL as the local instructions say.
