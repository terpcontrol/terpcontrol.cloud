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

## 4. Check and report

Look at the simulator window ("Connect IQ Device Simulator", computer use, background screenshot). It starts the
app as a watch does, in its glance, which must show the account's first device with values, not an error. A person
opens the app from there with the start key (Enter, or the watch's upper right button) and pages through its
screens - values, charts, webcam, maintenance - with up and down.

Keys and clicks sent in the background do not reach the watch. To see the app's screens yourself, choose *Settings >
Glance Launch Mode > Launch in Normal Mode* in the simulator's menu and run the script again: the app then starts on
its values page. The setting stays until it is switched back. Paging further needs full-screen control; ask for it
only when the change is on another screen, or leave that look to the person.

Tell the person which source runs (the script prints it), against which account and stack, and what the screen
shows. A stack you started stays up for them to try the app; give its URL as the local instructions say.
