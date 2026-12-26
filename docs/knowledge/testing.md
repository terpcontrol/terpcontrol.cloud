---
summary: How the software is tested day to day and what bites - the server and webapp suites, checks that lie, flakes and their causes, clock-dependent tests, the simulator beyond CLAUDE.md, own test stacks, Docker trouble, browser checks, testing on an older base
updated: 2026-12-26
source: lanes for the integration suite, types checked apart from the tests and a film test that turned on the hour (#351, 2026-12-26); two integration runs in one worktree (the MCP session, 2026-12-24); the server job killed for memory in CI (2026-12-24); a test stack's mail caught by mailpit (the audit session, 2026-12-22); integration specs run beside each other with -w, and a sheet's page inert a moment longer (2026-12-22, #298); timelapse-playable.spec.ts needs ffmpeg (#259, 2026-12-09); the integration suite timing out under MongoDB driver 7 (the mongoose 9 upgrade, 2026-12-09); a cursor card that names yesterday before 10:30 UTC (#238, 2026-12-02); the warm-up flake's real cause, a cold module load in a test's budget (#235, 2026-12-02); a flaky test you did not cause gets an issue (Chris, 2026-12-01); the S3 store's spec against SeaweedFS (2026-11-27); an empty live region found before its refusal (the redesign session, 2026-11-26); a day's film refused just after the UTC midnight (CI, 2026-11-26); control.test.tsx broken by a dev server's .env.local too (the redesign session, 2026-11-26); a comparison stack that took the main stack's project name (the redesign session, 2026-11-25); a camera read by the poller in a check for no ffmpeg call (CI, 2026-11-25); a toast drawn outside act tabbed too early (the redesign session's CI fix of 2026-11-16); a window laid from today's noon (the redesign session's fix round of 2026-11-16); the unstable server unit suite found and made stable, a Verlauf test that read the hour (the redesign session's fix round after the tenth whole-app walk, 2026-11-15); a claimed controller's Terp Cam that only the built server never made (the redesign session, 2026-11-14); printing, readings rewritten in flight and the warm-up flake (the redesign session's final fix round, 2026-11-13); Chris (instructions 2026-09-16..2026-10-05, dated inline); agents' findings in sessions and PRs 2026-06..2026-10 (#48-#144); the rewrite handover's rules (2026-09); codebase cleanup (2026-10-08); checked against the code 2026-10-08; a worktree compose run that hit the main stack (2026-10-23); a Docker engine found stopped (2026-11-12); two zod releases under one type check (2026-11-12)
paths:
  - server/test/**
  - server/jest.*.config.js
  - webapp/test/**
  - webapp/vitest*.config.ts
  - simulate-device.sh
  - scripts/simulate-device.mjs
---
# Testing

First-time set-up and the simulator's commands are in [CLAUDE.md](../../CLAUDE.md#launching-the-stack-locally);
rollouts and the checks before a commit in [AGENTS.md](../../AGENTS.md); the server's suites in
[server/test/README.md](../../server/test/README.md) and the legacy fixture in
[its README](../../server/test/fixtures/README.md); what CI runs in [ci-and-release.md](ci-and-release.md). Firmware on
hardware, the development devices and copies of production data are in
[testing-real-devices-and-data.md](testing-real-devices-and-data.md). This document holds what those do not say.

## Rules
- **A green run is silent.** A passing test that - or whose code or a library - writes to the console is hiding a
  fault: fix the complaint, never filter it. Both suites print such output on purpose.
- **A regression test counts once it has failed with the fix reverted.** The first test for a pagination leak used
  an owner as caller and passed without the fix: only a member's visibility filter has the `$or` that got clobbered.
- **An access test asserts absence too**: what a member, a share-link holder or the public must not reach is checked,
  not only what they must ([server](server.md#share-links-and-public-pages)).
- **A zero needs a positive control.** "No diary lines since the fix" means something only once the pipeline has
  shown it delivers - reboot a smart plug and its `message-device-booted` line arrives within about 5 s.
- **Each check is its own command**, read before the next ([AGENTS.md](../../AGENTS.md#before-committing)).
  `npm run lint && npm run test:unit` stops at the first prettier error and hides the tests from every agent working
  in parallel; fix lint debt at once, in its own commit. CI fails a job when `npm run lint:fix` changes a file.
- **A flaky test you did not cause gets an issue.** When a test also fails on an unchanged `master` (check out the
  touched files from `origin/master`, or stash, and re-run it a few times), look for an open issue
  (`gh issue list --search`) and open one if there is none, with the test, the failure, how often and on which
  commit; then name it in your PR. Never only mention it in passing (Chris, 2026-12-01).
- **Fixtures are valid and fixed.** Image fixtures are well-formed files (sharp 0.35 refuses a damaged PNG that 0.34
  read: `422 not_a_picture`). A tamper test makes sure its replacement differs from the original (a Telegram link
  "forged" by setting its last character to `x` was the real one about one minute in 64). Times are pinned
  ([Clocks](#clocks)).
- **Probes go through the API.** A row written past the schema makes states the migration never does (a device
  without its `firmware` object made `GET /v1/devices` answer 500).

## Server suites
- `npm test` in `server/` runs the unit suite, then the integration suite, with everything they need started for
  them; CI runs the integration suite against `dist/` (`HARNESS_BUILT=1 npm run test:integration` after
  `npm run build`).
- **The tests do not check types; `npm run typecheck` does** (#351). ts-jest used to, and built the whole program
  again in every worker - most of the unit suite's time - and still saw only the files a spec imports. Both suites'
  tsconfigs set `isolatedModules`, and the script checks all of `src/` and `test/` once, in about ten seconds.
- **The integration suite runs in lanes** (#351): each jest worker has a server, a mongod, a broker and the fakes to
  itself, started by `global-setup.ts` and kept under `test/.tmp/lane-<n>`, and runs its specs one after another. Most
  of a spec is waiting, so lanes cost memory rather than CPU. `-w <n>` sets their number, `-w 1` is one server for all.
  A spec may still count on nothing another one left behind: which lane it lands in changes from run to run.
- **The integration suite wants the machine to itself.** A run beside five agents driving browsers
  and compose stacks failed 19 tests that passed on three quiet re-runs. Re-run on a quiet machine before diagnosing.
  Several worktrees may still run `npm test` at once: the harness takes free ports and keeps its state in the
  worktree's own `test/.tmp`.
  Two runs in one worktree do not get along, `--shard` runs and a reviewing agent's single spec included: the later
  one overwrites the lanes' `context.json`, and the other fails with 503 and `ECONNREFUSED` on a port that is gone.
- **`A jest worker process was terminated by another process: signal=SIGKILL`** in the server's unit suite is memory:
  each worker keeps what it loaded, and three reached 5.1 GB, the whole of a self-hosted runner (2026-12-24, on every
  branch, other files each time). `workerIdleMemoryLimit` in `jest.unit.config.js` replaces a worker that has grown;
  the peak is 3.1 GB with it, at the same run time. If it comes back, measure the peak before blaming the spec named.
  Where the runner's cgroup counts `oom_kill` but `oom 0` in `memory.events`, and `memory.peak` is under its limit,
  not the runner but the Docker VM was full: every runner and every stack of the machine share it, and the web app's
  tests time out in the same run (2026-12-24). No test is wrong then: stop the stacks and suites of your own session
  before the job is run again.
  What fills the VM need not be a container: Docker Desktop's own `lifecycle-server` had grown to 4.7 GB of the 15.6 GB
  after 13 days, `docker stats` does not show it, and only a restart of Docker Desktop gives it back (2026-12-26).
  `docker run --rm --privileged --pid=host alpine` sees every process of the VM and, with `dmesg`, what was killed.
- It is black-box and has no path aliases: relative imports, no application module (the migration step list pulls in
  the whole app, so `migrations.spec.ts` counts the files in `src/migrations/steps/`).
- **A spec that reaches MongoDB itself takes `databaseClient()`** (`test/support/database-client.ts`), never a bare
  `new mongo.MongoClient`. Driver 7 loads `os` for its handshake with a dynamic `import()`, which jest's CommonJS
  sandbox refuses; the server then turns the handshake away ("Missing required sub-document 'driver'") and every
  `seedRow` waits out server selection - after the mongoose 9 upgrade all 40 suites timed out that way (2026-12-09).
- A new controller tag needs its description in `TAGS` (`server/src/openapi.ts`), or `openapi.spec.ts` lists every
  new operation as ungrouped.
- `tsconfig.json` type-checks `src/` only. For the unit specs and fixtures:
  `./node_modules/.bin/tsc --noEmit -p tsconfig.unit.json --skipLibCheck --pretty false` (without `--skipLibCheck`
  mongodb-memory-server's own declarations report a missing `semver` type).
- `capture-budget.spec.ts` and `timelapse-turned.spec.ts` run the real `ffmpeg` and `ffprobe`; CI installs them, a
  machine without them fails those (and `timelapse-playable.spec.ts`) only (`apt-get install -y ffmpeg` in a sandbox).
  libx265 crashes on frames only a few dozen pixels wide, so film specs use realistic sizes (320x180).
- `image-store.spec.ts` runs the S3 store against an in-memory stand-in for the six commands it sends; with
  `TEST_S3_ENDPOINT` (and `TEST_S3_ACCESS_KEY_ID`/`_SECRET_ACCESS_KEY`) against a real service. The MinIO images are
  gone from Docker Hub and quay.io (2026-11-27); `docker run -d -p 127.0.0.1:<port>:8333 chrislusf/seaweedfs server
  -s3 -dir=/data -volume.max=100 -master.volumeSizeLimitMB=64` serves S3 without credentials checks and passed the
  spec. Without the two volume flags it has room for one bucket only: every PutObject to a second fails with an S3
  `InternalError` ("We encountered an internal error"), its log saying "No writable volumes and no free volumes
  left". The SDK's paginators refuse a client that
  is not an `S3Client`, which is why `S3Objects.list` pages by hand.
- The integration suite fakes InfluxDB and SMTP, so a live probe against a stack still finds what it cannot
  ([rebuild its server first](#own-test-stacks)).

## Webapp suites
- `npm test` (vitest, jsdom) needs only the checkout. `npm run test:live` runs `test/live/` against a running stack;
  CI does not run it.
- **`webapp/.env.local` breaks `test/me.test.tsx` and `test/feedback-context.test.ts`**, which expect the fallback API
  `http://localhost:5081` (the second since #195, seen 2026-11-27), and twelve clock tests of `test/control.test.tsx` ("40 min" read as "0 s"; the redesign session, 2026-11-26): vitest
  reads the file, and `npm start` writes it from `API_URL_EXTERNAL`. Run `VITE_API_URL=http://localhost:5081 npm test`
  (the environment wins over the file) or delete it. A hand-written `.env.local` survives `npm start` since #133.
- `shared-types/` needs its own `node_modules` (`npm --prefix shared-types ci --omit=dev`), or the contract's values
  type as `any` and `tsc` reports spurious errors in `test/schemes.test.ts`.
- Thousands of React `act()` warnings mean a file's own `afterEach` ran before Testing Library's cleanup; the config
  runs hooks in registration order (`sequence.hooks: 'list'` in `webapp/vitest.config.ts`) for that.

## Checks that lie
- **A fresh worktree has no `node_modules`**, and `npx tsc ... | grep -c "error TS"` prints 0 there: npx fetches the
  unrelated `tsc` package, which only says "This is not the tsc command you are looking for". `npm ci` in
  `shared-types/`, `server/` and `webapp/` first, or call `./node_modules/.bin/tsc`, which fails when it is missing.
- **A type check that looks inexplicably wrong**: look at `server/node_modules/@fg2/shared-types` and its webapp twin,
  both links to `../../../shared-types`. An agent's scratch copy once repointed one mid-run;
  `ln -sfn ../../../shared-types shared-types` inside `node_modules/@fg2/` puts it back.
- **The server's `tsc` runs out of memory** (12 GB and counting) when `server/node_modules/zod` and
  `shared-types/node_modules/zod` are different releases: the contract's declarations name zod's types, and two
  copies are compared structurally without end. `npm ci` in both puts them in step; an old worktree whose
  `node_modules` predate a zod bump has exactly this after `npm ci` in `shared-types/` alone (2026-11-12). The
  check itself needs more than the default heap: `NODE_OPTIONS=--max-old-space-size=8000 ./node_modules/.bin/tsc
  --noEmit -p tsconfig.json --pretty false`.
- **"Cannot use import statement outside a module" in a file that compiles** means the two server suites share a jest
  cache again. Each config has its own `cacheDirectory`; keep it so.
- **A server spec that passes from the sources can fail on the image.** swc writes a union type's
  `design:paramtypes` as `Object`, so `@Optional() private readonly x: Service | null` is the service under ts-node,
  which the suite runs by default, and nothing in `dist/`: the claim never made the Terp Cam its controller had
  paired, and the activation code was never sent again on a sign-in, while every spec passed (2026-11-14). An
  `@Optional()` parameter names its token (`@Inject(Service)`, `@InjectModel(...)`), `npm run lint` refuses one
  that does not (`server/eslint.config.mjs`), and `HARNESS_BUILT=1 npm test` after `npm run build` runs a spec as
  the image would.

## Flakes we have had
- *`terpcam-offline.spec.ts` "is read as soon as the controller reports" waits in vain, `logging.spec.ts` for a diary
  line, others for a broker that refuses connections - always beside other specs, never alone:* the runs had `-w 2` to
  `-w 4` while all specs still shared one server, one database and one broker: a spec that ends takes down every camera (`takeDownCameras`), so the poller had none left to read, and
  `mqtt-resilience.spec.ts` restarts the broker. No longer wait helps. Since #351 every worker has a stack of its own;
  the limit of four is for the unit suite (2026-12-22).
- *`terpcam-keyframe.spec.ts` "nothing back in 11s" for 10:* the message says how long it really took. A test of a limit
  matches the words, not the figure, and gives its upper bound room up to the next limit it must not reach (CI,
  2026-12-22).
- *`sockets.test.tsx` finds no "Pair a socket" though the sheet is gone (CI, 2026-12-17 and 2026-12-22):*
  `useModalFocus` (`ui/modal-focus.ts`) gave the page behind a sheet back - took its `inert` and `aria-hidden` off - in a
  passive effect. A sheet closed by a promise, the server's answer, closes outside `act`, and that effect then ran only
  after `waitFor` had seen the dialog leave. It now runs in a layout effect, in the commit that removes the dialog
  (#298), and `focus.test.tsx` closes a sheet from a promise to keep it so. Whatever a dialog does to the page behind it
  is undone in a layout effect, never a passive one.
- *`claim.test.tsx` "names the build rather than printing the uuid" finds the facts without the firmware (CI,
  2026-12-11):* the build is read only once the device is, so the line stands there before it names one. What a second
  read adds to a line is waited for (`waitFor(() => expect(…).toHaveTextContent(…))`).
- *`sign-up.test.tsx` finds the alert empty:* the sign-up form's alert is a live region that stands there empty until
  a refusal arrives, so `findByRole('alert')` answers at once and the text check can run before the refusal; a loaded
  run showed it (the redesign session, 2026-11-26). Wait for such a region by its words
  (`waitFor(() => expect(getByRole('alert')).toHaveTextContent(…))`).
- *`v1-composer.spec.ts` refuses today's film with "too_few_pictures" just after midnight:* without an owner's zone
  "today" is the UTC day, and a day's film keeps one picture every 57.6 s; at 00:18 UTC the day held too few
  (CI, 2026-11-26). A test of an open day gives the owner a fixed-offset zone whose clock stands at noon.
- *`cameras.spec.ts` finds an ffmpeg call where a refused address should have made none:* the poller reads the
  cameras earlier tests added whenever it likes - since a camera report starts it over (#182) more often - so a call
  for another camera can land between `resetFfmpeg()` and the check. Assert that no call names the address under test
  (`ffmpegCalls().some(args => args.join(' ').includes(…))`), never that the log is empty (CI, 2026-11-25).
- *A whole server unit spec file fails at once, every test with "Instance failed to start within 10000ms" or 'Port
  "…" already in use':* each jest worker starts a spec file at the same moment, and each starts its own mongod. On a
  busy machine one took longer than mongodb-memory-server's ten seconds to listen, or lost its port to another
  process, and the file's `beforeAll` failed every test - all 53 of `v1-account.spec.ts` once in four runs
  (2026-11-15). Start a spec's mongod with `startMongod` (`server/test/unit/support/mongod.ts`: a minute to come up,
  another port when one is taken) in a `beforeAll` given `MONGOD_HOOK_MS`; `useV1TestDatabase` also waits there for
  its collections and indexes (`model.init()`) - built beside the first test, on a busy drive they ran it past 30 s
  and its writes broke the next with E11000.
- *`terpcam-keyframe.spec.ts` "repairs a keyframe whose first fragment was lost" over its bound:* the bound is the
  gap's abandonment (3 s, `GAP_ABANDON_MS`), not a speed - 0.35 s quiet, 2.3 s on a loaded machine.
- *A spec file fails with "didn't exit with signal SIGINT within 10 seconds" while every test passed:* mongod's clean
  shutdown syncs every table, on macOS each sync is a full drive flush, and a dozen mongods stopping together outlast
  mongodb-memory-server's 10 s. Stop spec mongods with `stopMongod` (`server/test/unit/support/mongod.ts`).
- *Camera specs time out after other specs added cameras:* unreachable test cameras held the server's ffmpeg slots
  (a Mac's ffmpeg waits 75 s per connect, and jest runs a previously failed spec first). The ffmpeg shim answers a
  stream on another machine as unreachable at once, and each spec's cameras are removed when it ends.
- *`test/warm-up.test.ts` counts four requests where it expects two, or times out (2026-11-13, 2026-12-01):* the
  first import of `@/app/warm-up` after `vi.resetModules()` loads the whole route tree, and it ran inside the first
  test's 5 s. On a cold cache that failed even alone (5 of 6 runs), and the timed-out test's late requests landed
  in the next test's `fetch` stub. Import fresh modules in a `beforeEach` with its own budget, never in the timed
  test body: a slow load then fails the hook, the test body never runs and sends nothing.
- *`toasts.test.tsx` "hands the focus back to a control its undo holds disabled" finds the focus on the switch, not on
  "Undo" (CI, 2026-11-16):* its toast comes from a write's promise, outside `act`, so the button can be in the DOM
  before the effect that puts it into the keyboard's order has run, and a Tab sent right after `findByRole` changes
  nothing. A test that tabs to something a promise drew retries the Tab inside `waitFor` until it lands.
- *`write ECONNRESET` in a body-limit test:* Fastify refuses on `Content-Length` and closes while the client still
  writes. Announce the length, write a few bytes, read the 413 (`answerToABodyOf` in `http-contract.spec.ts`).
- *A film test in `timelapse-films.spec.ts` ran into its 30 seconds on a hosted runner with nothing else on it:* it asked
  for the day counter, which draws a text into each of 240 pictures, only to have a film that is not the builder's own.
  Another `framesPerSecond` makes it one as well; leave the drawing to the tests that are about it (2026-12-26).

## Clocks
- A span that ends at "now" and is counted in days rounds up in the second half of the UTC day: "retention took
  pictures of" in `timelapse-films.spec.ts` read 38 days for 37 on every run after 12:30 UTC (2026-12-26, #351). Lay
  such a span from midnight to midnight.
- A test whose subject meets a day boundary, an age, a "since" or day and night pins the clock:
  `vi.useFakeTimers({ toFake: ['Date'] })` plus `vi.setSystemTime(<midday Europe/Berlin>)`, real timers restored
  afterwards; a fixture's live answer says `transition: null` unless the test is about one. Server code takes `now`
  as an argument (`v1-home.spec` was red 22:00-23:00 UTC because `HomeService.read` passed none to `readingsOf`).
- An assertion that words an instant counted back from now meets the same boundary: "came here on …" for an
  arrival 20 hours ago is "came here at 01:25" late in the day, when that is still today (`timeline.test.tsx`, red
  after 20:00 UTC until 2026-11-15) - match both forms, or pin the clock. A window days back laid from now names an
  instant in it with or without its weekday by the hour the suite runs: lay it from today's noon (`NOON`,
  `timeline.test.tsx`; two cases were red between 00:00 and 06:00 UTC until 2026-11-16). The cursor card names a day
  not today too ("1 Dec 22:33"), so a cursor or a window's end some hours back reads that way before that hour of the
  day: lay such a window before today, or match the day as optional (three `timeline.test.tsx` cases, red before
  06:00, 08:00 and 10:30 UTC until 2026-12-02, #238).
- Such tests were red between 00:00 and 02:20 in Berlin, for good once a fixed fixture date had aged past a limit, in
  early January, and in the quarter hour before a fixture fridge's 18:00 UTC light-off. To hunt them, run the whole
  suite with the process clock moved to every quarter hour of a day in Europe/Berlin, to weeks and months ahead and to
  New Year's night, and the touched files under `TZ=UTC`, `TZ=America/Los_Angeles` and `TZ=Asia/Tokyo`. Move it and
  leave it running - for the webapp a local `Date` subclass with an offset at the end of `test/setup.ts`; a `Date`
  frozen by `useFakeTimers` fails `add-camera` and `navigation` at every hour.

## The simulator, beyond CLAUDE.md
- It runs from a bare checkout on Node 24 - built-ins plus schema-free `shared-types/v1-schemas/` modules that import
  nothing but each other (`day-night.js` reads `configuration-fields.js`) - because a dev tool that needs an install
  first is one nobody runs (#78). Keep it that way.
- It follows the firmware: day and night from the shared day-night module on the UTC clock, each type's work modes
  and ramps, the AIR's speed in percent, the humidifier's hysteresis; only fridge and controller drive smart sockets.
  Noise is seeded by the device id, so charts compare between runs. Restart running `run`s after pulling simulator
  changes; history an older simulator wrote stays as it was.
- The emulated camera sends every fragment at once and ignores acks, so fragment loss on a slow uplink needs the real
  camera. Only the device that is in `run` answers a relay.
- `-t <type>` goes on every command for anything but a controller. `run --fault ext-sensor-fail` or
  `ext-sensor-deviate=<s>` needs `-t fridge`; the fault is reported at most every 15 minutes, as the firmware does,
  from times in process memory (the simulated reboot keeps them, restarting the script clears them).
- `setup` claims into the `AGENT_TESTING_*` account and makes a space named after the last six characters of the id,
  where the app's claim flow names it ("Kühlschrank 1"). `setup --no-claim` leaves the device to a claim in the app;
  `-d <id> claim` claims into the env file's account.
- More accounts: the wrapper builds `SIM_USER` from `AGENT_TESTING_USERNAME` and ignores one in the environment. Give
  each account a copy of the env file with its own `AGENT_TESTING_*` and pass it as `TERPCONTROL_ENV_FILE`.
- `demo-seed` makes two tents (one with a camera) and a fridge with 21 days at 30-minute steps, settings and alarm
  rules, the grows "Spring run" and "Balcony tomatoes" (in a balcony without a device) with a backdated diary, and a
  second account when run as admin. It does not share the tent with that account yet. Its device ids
  (`demo-tent-blue-dream`, ...) are the same in every worktree, so `pkill -f` on one also kills other sessions'
  simulators: stop yours by PID (`lsof -a -p <pid> -d cwd` shows whose it is).
- Alarms on a seeded stack: the first tent's seeded maintenance line holds its alarms for 20 minutes plus
  `MAINTENANCE_SETTLE_SECONDS` (10); a rule trips only after its `forSeconds` out of band (demo-seed: 900), so pin the
  value with `run --set` rather than one `send --set`; once fired it is quiet for its `cooldownSeconds` (1800).
- Stop `run` for the other states: stale after 2 minutes (amber, values dimmed), offline after 10 (`VALUE_AGE`).
- Vertical "combs" in a chart are two backfills on different grids in one window (demo-seed's plus a `history`), not
  the app. Delete the device's points (`influx delete --predicate '_measurement="status" AND device_id="<id>"'` with
  the stack's token, org, bucket and a time range) and seed one history.
- After a stack's database was emptied, the broker refuses the simulated devices registered before: they no longer
  exist. Register new ones.

## Own test stacks
- Work that needs a running server gets a stack of its own on other ports, driven with simulated devices (Chris,
  2026-09-16): its own `.env` with its own `DOCKER_COMPOSE_NAME` (plain `docker compose` reads `COMPOSE_PROJECT_NAME`
  instead) and every `*_PORT_EXTERNAL` moved. When the work is done - for one left up for review, after the merge -
  remove it with `./down.sh --volumes` from its own directory: the scripts act on the project their `.env` names.
- **A stack started under a project name its `.env` does not carry** (a worktree's `.env` copied from the main
  checkout still says the main stack's `COMPOSE_PROJECT_NAME`) is reached with `docker compose -p <project> ...`, the
  project being the `com.docker.compose.project` label on its containers. A plain `docker compose up --build -d
  webapp` there rebuilds the main stack's image and replaces its container: on 2026-10-23 the replacement could not
  bind its port and the main stack's webapp stayed down until it was rebuilt from the main checkout.
- **A `.env` copied from the main checkout names both projects**: set `COMPOSE_PROJECT_NAME` to the stack's own name
  together with `DOCKER_COMPOSE_NAME`, before anything is started. On 2026-11-25 a stack for comparing master,
  started from a scratch worktree with such a copy, was built, moved to new ports and seeded with demo data as the
  main stack itself; the main stack had to be rebuilt from the main checkout, and the demo places stayed in its
  database.
- **A `.env` copied from the main checkout sends real mail**: its `SMTP_*` are a real account, so sign-ups, resets and
  alarms of made-up test accounts go out and bounce. Before agents walk a stack, catch the mail: run
  `axllent/mailpit` on the stack's network (`<project>_main`) with `--network-alias mailpit`, set `SMTP_SERVER=mailpit`,
  `SMTP_PORT=1025`, `SMTP_SECURE=false` and empty `SMTP_USER` and `SMTP_PASSWORD` in the stack's own `.env`, and
  recreate the server (`docker compose -p <project> up -d --no-build --no-deps server`). Its port 8025, published on the
  loopback address, serves the mails as a page and under `/api/v1/messages`, so mail texts can be checked too. Compose
  does not know the container: remove it by hand with the stack, or the network stays.
- **After a server or contract change, rebuild the stack's server** (`docker compose up --build -d server`, about a
  minute) before a live probe, a screenshot or an agent drives the app. The image bakes the source in: a container
  from before the change answers 404 on every new route, and screens read fields it has never heard of.
  A server that restarts with exit code 1 and no log at all could not read its files: a checkout made under a
  strict umask (`0077`) generates `shared-types/v1-schemas/` readable to its owner alone, the image's user cannot
  load it, and `main.js` dies on the import before it logs anything (issue #208). `chmod -R a+rX` the sources and
  rebuild; git keeps no directory modes, so nothing of it reaches a commit.
- `AGENT_TESTING_*` is the admin and sees every device, camera and account by design. Ownership and access tests need
  ordinary accounts made through the API (`POST /v1/users`; no activation with `REQUIRE_ACTIVATION=false`); deleting
  them afterwards (`DELETE /v1/admin/users/{id}`) exercises the deletion cascade too.
- Rate limits count per client address and route, per minute, in server memory: sign-in 10, sign-up 5, automation 20.
  All agents on a machine share them, and one that spends a budget locks the others out for up to a minute. A user
  token lives 5 minutes: a helper signs in once and renews in time (the rewrite's kept its token 240 s); a monitor
  reads MongoDB or the device's serial log rather than signing in per poll.
- The app's first sign-in adopts the browser's time zone (`ZoneAdoption`) unless the account has chosen one: set zone
  and language through the API before a walk, or the walk's browser decides them.
- Agents littering a shared stack (one round left 39 spaces, 47 devices and 9 grows): brief them to use
  `setup --no-claim`, to name what they make after their task and to report every id. Clean up with
  `./down.sh --volumes`, re-seed and re-run the scenario, not piecemeal.

## When Docker misbehaves
- **Disk:** builds fill the Docker VM's disk, not the Mac's. MongoDB then crash-loops (WiredTiger "No space left on
  device"; it will not start below 500 MB free). `docker builder prune -af` freed ~55 GB once; `docker image prune -a`
  would also delete other projects' images.
- **Memory:** one VM of about 8 GB serves every stack. A restore's index build got mongod killed twice beside four
  stacks and orphaned Playwright browsers (~700 MB each). Before a restore or migration, stop the other stacks and
  close leftover browsers by their own PID - a broad `pkill` kills other agents' browsers. Close browsers in `finally`.
- **Every `docker` command hangs without an error**, `docker ps` included, when Docker Desktop's engine has stopped
  while its app keeps running: `docker desktop status` says `stopped`, and `docker desktop start` answers that it
  is already running. `docker desktop restart` brings the engine back, and with it the containers of every stack
  (found 2026-11-12). A stack script started meanwhile waits on its first `docker` call for good: stop it and run it
  again.
- **Pulls hang** when `docker-credential-desktop` waits on a keychain prompt; `DOCKER_CONFIG` pointing at a directory
  with a credential-free `config.json` gets builds going.
- **Docker Hub answers 429** to anonymous pulls from a shared sandbox address: pull the same image from Google's
  mirror and tag it, e.g. `docker pull mirror.gcr.io/library/mongo:9.0 && docker tag mirror.gcr.io/library/mongo:9.0
  mongo:9.0` (likewise `node:24-alpine`, `influxdb`, `rabbitmq:management`, `debian:11.7-slim`, `debian`).
- **`build-fw.sh` in a sandbox** fails in the build container's `pip install platformio` on the egress proxy's TLS.
  Shadow its base with a local `debian:11.7-slim` that copies the proxy CA bundle in and points `SSL_CERT_FILE`,
  `REQUESTS_CA_BUNDLE`, `PIP_CERT`, `GIT_SSL_CAINFO` and `CURL_CA_BUNDLE` at it; then
  `FW_NO_UPLOAD=1 FW_VERSION_ID=<tag> ./build-fw.sh controller` compile-checks without touching a device.
- **RabbitMQ crash-loops with `failed_to_parse_configuration_file`:** its entrypoint edits the config inside the
  container (with MQTTS it appends the TLS block on every start), so a restart keeps whatever the file has become.
  Recreate it (`./up.sh rabbitmq`). `docker compose restart rabbitmq` restarts the broker alone since the server's
  `links:` went (#95) - the way to watch the server reconnect.

## In the browser
- Playwright with the installed Chromium ([CLAUDE.md](../../CLAUDE.md#in-a-sandboxed-agent-session)). Its bundled
  Chromium plays no MP4, neither the H.264 the timelapses are encoded in nor H.265: test playback logic with a VP9
  stand-in. `npm run start:public` serves the dev server to other machines - a phone, given an API address it reaches.
- Print with `page.pdf()` after `page.emulateMedia({ media: null })`: an emulated media is kept for the PDF, and a
  page printed under emulated `screen` shows the screen's colours, not the paper's.
- A figure's look with values of one's choosing - ones, long numbers - needs no device: rewrite the read answers in
  flight (`page.route` with `route.fetch()` and `route.fulfill({ response, body })`) and refuse every write.
- A UI change is checked on the real stack in every state it has - live, stale, offline, device only, diary only,
  several places - light and dark, phone first (390x844, also 360 and 320 px), then desktop (1440 px).
- Not defects: the service worker never registers in the Claude desktop app's built-in browser pane ("unknown error
  when fetching the script", on master too) - check it in another browser; `GET /v1/devices/{id}/plan` answers 404 for
  every device without a plan ([webapp](webapp.md#api-client-and-reads)).
- The rewrite was walked with persona accounts made the way a grower makes them (sign-up through `POST /v1/users`,
  zone and language before the claim, the place renamed as the claim flow does, grows through the app's routes): one
  fridge without camera or diary (the main persona), a tent with leaf temperature and lux, a fridge with a Terp Cam,
  a tent set up today, an offline fridge, two places, a diary with grow and tasks, a diary without device, an RTSP
  camera alone, running and finished grows, two walk accounts agents may change (restored afterwards), and the admin.
  Agents who built nothing walk them; their credentials go into a file outside the repository.
- Change the browser, not the server: `page.clock.install()` skews the browser clock (ages come from the server's);
  `timezoneId` far from the account's zone (Asia/Tokyo, Pacific/Auckland - a +2 h zone flips a date only for instants
  between 22:00 and 24:00 UTC); `context.route('**/v1/**', ...)` aborts, holds or answers 500 for failure and loading
  states; a GET answer rewritten on its way in reaches an access branch (`youMay: "log"`). A check that must write
  nothing aborts every non-GET except `POST /v1/sessions` and `/v1/sessions/refresh`.
- Full-page shots that resize the viewport to the page height leave fixed sheets floating: shoot an open sheet at the
  phone viewport. Guard clicks on controls that may be disabled with `isEnabled()`, or `click` waits out its timeout.
- The pre-rewrite Angular app (before #104) signs in through `ion-input` and `ion-button`: fill the inputs inside the
  `ion-input` elements and click the first `.login-actions ion-button`; Enter does nothing.

## On an older base
For a hotfix on a branch from before the NestJS move (#87, 2026-09-10; the procedure is the
[hotfix runbook](../runbooks/production-hotfix.md)): its config loads `.env.${NODE_ENV}.local`, and without one
`LOG_DIR` is undefined and every suite importing `src/app.ts` dies in the logger. Create a gitignored
`server/.env.test.local` (`NODE_ENV=test`, `PORT`, `LOG_DIR`, `LOG_FORMAT`, `SECRET_KEY`, `ORIGIN`, `CREDENTIALS`,
`DB_HOST`, `DB_PORT`, `DB_DATABASE`, local dummy values) and run with `NODE_ENV=test` and MongoDB up
(`docker compose up -d mongodb`). CI there only built: `users.test.ts` and `auth.test.ts` do not compile and
`index.test.ts` expects 200 on `/`, whatever the change. Before #78 there is no simulator, and the camera is the RTSP
puller: give a local device `cloudSettings.rtspStream` on a synthetic RTSP source, seed backdated stills into the
database (inline `data` and GridFS) and wait for the compression pass 60 s after the server starts. A database the
current server has migrated cannot serve that one ([why](testing-real-devices-and-data.md#copies-of-production-data)).
