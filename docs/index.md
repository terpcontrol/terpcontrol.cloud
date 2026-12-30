# Knowledge base

What people and agents know about the Terp Control software that the code does not say. `CLAUDE.md` loads this file
into every session; read a document when its line says you need it. How the knowledge base works - and why company
matters are not kept here - is [ADR 0003](adr/0003-knowledge-base.md).

## Decisions (`adr/`)
- [0001 Data model and API](adr/0001-app-rewrite-data-model.md) - before changing a collection, a /v1 route, the access rule or a migration step
- [0002 Web app libraries and look](adr/0002-app-rewrite-frontend-stack.md) - before adding a webapp dependency or changing the build, the service worker or the brand look
- [0003 Knowledge base](adr/0003-knowledge-base.md) - how `docs/` works, what belongs here and what in the private repository, the hooks and skills
- [0004 Server on NestJS and Fastify](adr/0004-server-on-nestjs-and-fastify.md) - before touching the server's wiring, configuration or HTTP layer
- [0005 Device times on the wall clock](adr/0005-device-times-on-the-wall-clock.md) - before touching a time of day in a device document or the summer-time shift
- [0006 Day and night by the device clock](adr/0006-day-and-night-by-the-device-clock.md) - before deciding day/night anywhere outside the firmware, a plug's and a fan's VPD included
- [0007 Germination in the dark](adr/0007-germination-in-the-dark.md) - before touching germination, `breed`, the humidifier rules or what a lamp does in the dark
- [0008 API tokens and the sign-in flow](adr/0008-api-tokens-and-the-sign-in-flow.md) - before touching API tokens, `/oauth`, the guards' token handling or the Garmin widget's login
- [0009 Change notes and What's new](adr/0009-change-notes-and-whats-new.md) - before touching `changelog/`, `scripts/changelog.mjs`, the notes in the deploy, `/news` or the firmware on entries
- [0010 AI assistants over MCP](adr/0010-ai-assistants-over-mcp.md) - before touching `/mcp`, its tools or what an assistant is told, client registration, `/.well-known`, or how a device regulates (the guide says it too)

## Contracts
- [Device protocol](device-protocol.md) - before changing anything a device and the cloud say to each other; what is frozen and how to extend it

## Knowledge (`knowledge/`)
### Devices
- [Firmware](knowledge/firmware.md) - building, flash size, flashing, OTA and update channels, security hardening (RED), memory and NVS limits, the network task beside the loop task, reconnecting after a connection loss, which settings copy wins after an offline change, safety stops
- [Firmware display](knowledge/firmware-display.md) - before changing a screen, text or menu of the firmware: the knob and calls that block the loop, drawing and text limits, languages, the device menu redesign, grow cards
- [Firmware regulation](knowledge/firmware-regulation.md) - how a fridge or tent controller regulates: work modes, ramps, CO2, lamp dimming, dehumidifier, cooling
- [Smart sockets](knowledge/smart-sockets.md) - pairing, driving and reporting Tasmota sockets, and the Plantalytix Socket (`plug`)
- [Terp Cam and other cameras](knowledge/terp-cam.md) - camera pairing, the device relay, RTSP capture, polling, camera records, limits and failure modes
- [Stills and films](knowledge/camera-pictures.md) - what becomes of a camera's pictures: stills, thinning, timelapses, a camera that moves, deleting stills

### Server and data
- [Server](knowledge/server.md) - process and boot, configuration, the /v1 contract, media, broker, security decisions
- [Server access](knowledge/server-access.md) - sessions, tokens and rate limits, API tokens and MCP, passwords and usernames, account deletion, the demo account, share links and public pages
- [Server engines](knowledge/server-engines.md) - device settings and plans: work modes, class rules, climate presets, plan steps, tasks, commands
- [Alarms and notifications](knowledge/alarms-and-notifications.md) - how alarms are judged, silences, maintenance, offline devices, a place's bands, and who is told by which channel
- [Read models](knowledge/read-models.md) - the answers screens judge by: Timeline, curves and silences, verdicts, a grow's diary, day and pictures, what outsiders see
- [Data](knowledge/data.md) - MongoDB pitfalls, GridFS pictures, InfluxDB, retention and cleanup, exports
- [Data operations](knowledge/data-operations.md) - MongoDB upgrades, migration runs, legacy shapes in real databases, backups, getting disk space back

### Web app
- [Web app](knowledge/webapp.md) - layout and routes, build and dev server, shared contract, API client and session, charts, media URLs, lint and tests
- [How the screens are built](knowledge/webapp-screens.md) - modules per screen and "What exists once"; before writing a helper, hook or component
- [Around the web app](knowledge/webapp-platform.md) - usage statistics, feedback widget, service worker, release takeover, install and push
- [Time and language in the web app](knowledge/webapp-time-and-language.md) - server clock, zones, date and figure formats, i18next mechanics
- [How the app behaves and looks](knowledge/app-ux.md) - before changing a screen: the principles for every screen; then the file of the area
  - [Navigation](knowledge/app-ux-navigation.md) - bar and rail, choice of place, Back, sheets, dead addresses
  - [Start](knowledge/app-ux-start.md) - a place's tiles and picture, status sentence, lead device, cards of several places, Heute
  - [Places](knowledge/app-ux-places.md) - first start, adding a device, rooms, Ort bearbeiten, members, Ort entfernen
  - [Steuerung](knowledge/app-ux-control.md) - targets, light, presets, work modes, lamps and holds, grow plans, alarm rules
  - [Devices](knowledge/app-ux-devices.md) - device page, offline devices, maintenance, firmware card, old settings left out
  - [Camera page](knowledge/app-ux-camera.md) - picture, day slider, films, settings
  - [Grows](knowledge/app-ux-grow.md) - grow page, starting a grow, phases and climate, harvest, two grows in one place
  - [Diary and entry sheet](knowledge/app-ux-diary.md) - lines of a day, silences, folding, Eintrag, corrections
  - [Verlauf](knowledge/app-ux-timeline.md) - ranges, cursor, points, output strips, Anpassen, share links
  - [Account and sharing](knowledge/app-ux-account.md) - Ich, Meldungen, tasks, Verwaltung, public pages, privacy, sign-up
  - [States and controls](knowledge/app-ux-states-and-controls.md) - failed reads, ages, refusals, toasts, asking, target sizes, screen readers
  - [Look in detail](knowledge/app-ux-look.md) - shadows, pills, digits, colours by meaning, paper
- [How the app speaks](knowledge/app-wording.md) - before writing a catalogue string: du-form, one word per thing, numbers, dates and units

### Garmin, CI, testing and workflow
- [Garmin widget](knowledge/garmin.md) - the Connect IQ widget, trying it in the simulator (`/garmin-run`), the routes it calls, its build and release
- [CI and release](knowledge/ci-and-release.md) - CI jobs, images, deploys and firmware releases; when a job or a deploy fails
- [Testing](knowledge/testing.md) - the suites and their pitfalls, the simulator beyond `CLAUDE.md`, test stacks, browser checks
- [Testing with real devices and data](knowledge/testing-real-devices-and-data.md) - /firmware-check, connection-loss tests, the development devices, a device's screen and knob over USB, copies of production data
- [Development workflow](knowledge/development-workflow.md) - branches, pushing, review comments, rounds, commit and PR texts, what needs Chris's word, /pr-merge
- [The app rewrite and the navigation redesign](app-rewrite-handover.md) - why the redesign was made, what stays built apart on purpose, Chris's answers and the questions still open for him (numbered), what no walk saw, what is left open

## Runbooks (`runbooks/`)
- [Backup and restore](runbooks/backup-and-restore.md) - a backup or restore beyond the README's commands
- [Test against a production backup](runbooks/test-against-a-production-backup.md) - verifying a migration or the app on real data without reaching real people
- [Upgrade a pre-rewrite install](runbooks/upgrade-a-pre-rewrite-install.md) - a self-hosted install from before October 2026 takes its first update
- [MongoDB upgrade](runbooks/mongodb-upgrade.md) - `./up.sh` stops on the MongoDB data, or the supported MongoDB release is raised
- [MQTTS certificates](runbooks/mqtts-certificates.md) - a certificate nears its end, MQTTS is switched, or the CA key is at stake
- [Production hotfix](runbooks/production-hotfix.md) - production needs a fix but cannot take master yet
- [Restore device settings](runbooks/restore-device-config.md) - a device's settings were changed by accident
- [Connect a device](runbooks/connect-a-device.md) - a device is set up, moved to another server, claimed, or refuses to register
- [Move a device's history](runbooks/move-a-device-history.md) - a device comes back from another install (staging, a test stack) and its readings, pictures and diary have to follow it; never hand it the other install's firmware
