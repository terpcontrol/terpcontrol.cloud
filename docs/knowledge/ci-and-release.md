---
summary: Why CI, the image builds, the deploy pipeline and firmware releases work as they do, the GitHub settings behind them and their traps - read before changing .github/, a Dockerfile, up.sh or build-fw.sh, and before deploying by hand
updated: 2026-12-26
source: the failed checkouts of #352 and #353 on the self-hosted runner (2026-12-26); the measurements behind #351, what a pull request waited for (2026-12-26); the 502 of #301's staging-firmware job (2026-12-23); Chris on the self-hosted runner and its setup (2026-12-18); the master deploy of #281 whose staging-firmware job hung on a dropped SSH connection (2026-12-13); the mongoose 9 upgrade for the MongoDB driver advisories (2026-12-09); Chris on firmware and Garmin jobs never being cancelled (2026-12-04); what a build's name and version hold, read from the stored builds when the firmware screen was mapped onto the old fleet page (2026-12-01); Chris (2026-09-23, 2026-09-30, 2026-10-01, 2026-10-04); PRs #21, #34, #61, #63, #64, #71, #73, #80, #89, #95, #104, #105, #121, #126, #142; sessions 2026-08..10; codebase cleanup (2026-10-08); GitHub repository settings read 2026-10-08
paths:
  - .github/**
  - docker-compose.yaml
  - up.sh
  - migrate-check.sh
  - build-fw.sh
  - build-garmin.sh
  - scripts/compose.sh
  - scripts/load-env.sh
  - scripts/quietly.sh
  - scripts/wait-for-healthy.sh
  - server/Dockerfile
  - webapp/Dockerfile
  - fw-buildcontainer/**
  - garmin-buildcontainer/**
  - firmware/dev-build.sh
---
# CI and release

The workflows explain themselves step by step: [`build.yml`](../../.github/workflows/build.yml) checks every pull
request into `master`; [`deploy.yml`](../../.github/workflows/deploy.yml) runs on every push to `master` and calls
[`deploy-cloud.yml`](../../.github/workflows/deploy-cloud.yml), [`deploy-firmware.yml`](../../.github/workflows/deploy-firmware.yml)
and the [`sync-to-host`](../../.github/actions/sync-to-host/action.yml) action. `up.sh`, `scripts/compose.sh`,
`scripts/load-env.sh`, `build-fw.sh`, `firmware/dev-build.sh` and the Dockerfiles carry their reasons too. This
document holds what those comments cannot: the rules behind them, the settings that live on GitHub, and the traps.

## Rules

- **One deployment per environment at a time** (Chris, 2026-09-30): no job that touches a host runs beside another of
  its environment, and none cancels a running one. Cloud deploys use the concurrency group `deploy-<environment>`;
  firmware and Garmin jobs queue with `wait-for-turn` (next rule). Environments still run in parallel, each in a
  checkout directory of its own.
- **Firmware and Garmin jobs are never cancelled or skipped** (Chris, 2026-12-04): a release that was due has to
  finish uploading its firmware. Cloud jobs (`staging-cloud`, `production-cloud`) may be cancelled or skipped - every
  deploy ships the whole tree of its commit. So these jobs use no concurrency group (GitHub keeps only the newest job
  waiting in one and cancels the rest): the first step after the checkout,
  [`wait-for-turn`](../../.github/actions/wait-for-turn/action.yml), polls the Actions API until the same job of
  every earlier Deploy run has finished or been skipped - one at a time, in run order. A waiting job keeps a runner
  busy, and GitHub ends a job after 6 hours, waiting included. `staging-firmware` and `production-firmware` carry
  `always()` conditions so a cancelled cloud job does not skip them; `production-firmware` still needs
  `staging-firmware` to have succeeded.
- **No new manual approvals** (Chris, 2026-09-30). `production-cloud` keeps the one it has; everything else ships
  unattended.
- **Firmware only from `master`** (Chris, 2026-09-23): the firmware in the field is built from `master`, and a build
  from an older branch would downgrade every device. A hotfix on an older base is cloud-only - no firmware, no
  Garmin app.
- **No hotfix track in the workflows** (Chris, 2026-09-23): a redesign of the release process was discussed and
  dropped. A hotfix on an older base is deployed by hand, once - see [Deploying by hand](#deploying-by-hand).
- **Node 24 everywhere** (Chris, 2026-10-04): every `setup-node`, the images (`node:24-alpine` in the compose
  defaults and in CI's build-args), `engines` `>=24.15` in `server/`, `webapp/` and `shared-types/`, `@types/node`
  24. The webapp job once failed for two weeks on Node 20, which no machine here ran. `@types/node` 24 no longer
  declares crypto's `Cipher`/`Decipher`; use `Cipheriv`/`Decipheriv`.
- **Quiet CI logs** (Chris, 2026-10-04): remove a warning at its source and print verbose output only when a step
  fails - every line costs whoever reads the log, agents included. See [Quiet logs](#quiet-logs).
- **Default an image to the latest compatible version, not the latest one** (Chris, 2026-10-01, when `mongo` moved to
  9.0 under the stack and refused its data). See [Images](#images).

## Pull request checks

- `detect` decides which jobs run (comment there). Editing `build.yml` runs all of them, the firmware and Garmin
  builds included.
- **Required for merging** (branch protection on `master`): `server`, `docker-server`, `docker-webapp`, `webapp`,
  `firmware`, `docs`, `audit`, `garmin`, `shared-types` and `changelog` (since 2026-12-17), and one approving review.
  A branch from before `changelog` existed waits for that check until it merges `master` in. A job that `detect` skipped counts as passed; a new job is required only once
  it is added to the branch protection.
- **`server` only gathers** `server-unit` and `server-integration`, which run beside each other where two runners are
  free (#351); lint and types are with the integration suite, the shorter of the two. `server` is the one the branch
  protection names, and it runs `always()`: a job behind a failed `needs` is skipped, which would count as passed.
- **A push cancels the run of the push before it** (#351). It held the runners the new run waited for: on 2026-12-24
  runs of one branch overlapped for hours. This is for pull requests only; what a deploy may cancel is under
  [Rules](#rules).
- **The webapp is type-checked and bundled once**, by `docker-webapp` (its build runs `npm run build`, tests
  included in the type check); the `webapp` job lints and tests.
- **Generated contract.** `shared-types` regenerates and fails on any diff, so a commit that runs `npm run generate`
  carries everything it writes, including drift from earlier edits to doc comments in `src/`. A merge conflict in
  `v1.d.ts`, `openapi-schemas.json` or `v1-schemas/` is resolved by regenerating, never by hand. The generator
  compiles with `--newLine lf`, so its output is the same on every platform.
- **`file:`-linked `shared-types`.** Node resolves a linked package's imports from the package's own directory, so
  its dependencies (zod) must be installed wherever it is read - the images, CI's jobs and a fresh checkout
  (`npm --prefix shared-types ci --omit=dev`) - or the contract silently becomes `any`.
  `server/test/unit/contract-is-typed.spec.ts` turns that into a compile error.
- **Declare every package the code imports.** `docker-server` resolves every `require` of the compiled server inside
  the built image, because `p-limit`, reachable only through a dev dependency, passed every test and would have
  stopped the runtime image; to ask it before CI, build `server/Dockerfile` and run that step's script in the image.
  The same holds for `webapp/` (the workbox modules `sw.ts` imports are declared) and for test code (`server/`
  declares the jest packages its specs import, and specs take the driver as `mongo` from `mongoose`, never the
  undeclared `mongodb`), where no job checks it; `npx knip@5` lists unlisted imports.
- **`firmware`** compiles every variant without a server (`FW_NO_UPLOAD=1`, `FW_VERSION_ID=ci-test`) and builds the
  build container from scratch on every run ([Known gaps](#known-gaps)). A run that dies in that image build while
  PlatformIO downloads (`HTTPClientError` in `pio pkg install`, `pio platform install espressif32` failing), at a
  different layer on a re-run, is the PlatformIO registry, not the branch: check with `git diff --name-only
  origin/master...HEAD -- firmware/ fw-buildcontainer/`, re-run once, do not skip the job.
- **`garmin`** signs with a throwaway key: it proves the app compiles, nothing more. Its settings are repository-level
  because the job has no `environment:`: `GARMIN_USERNAME` and `GARMIN_PASSWORD` are secrets, while
  `GARMIN_SDK_AGREEMENT_ACCEPTED=1` is a **variable** - as a secret, the masked value `1` would blank out every `1`
  in the log. The device definitions sit in an `actions/cache` entry keyed on `garmin/manifest.xml`; only a product
  the cache lacks needs the Garmin login.

### The self-hosted runner

- **Preferred, never relied upon** (Chris, 2026-12-18). One self-hosted runner, labelled `terpcontrol-runner`
  (Linux, ARM64), runs in a single container on Chris's development machine; the script that creates it is kept on
  that machine, not here. `build.yml`'s `runner` job sends every other job of the run there while it is online, and
  to GitHub's hosted runners otherwise - the machine being off must never hold up a pull request. `deploy.yml` stays
  on hosted runners.
- **Only this repository's own branches go there.** A fork's code would run on the development machine, in a
  privileged container (next point). The `runner` job checks `head.repo`, but a fork can edit `build.yml` itself and
  name the label, so the repository's approval rule for fork workflows is what stands between a stranger and the
  runner: it asks for approval for **all outside contributors** (Settings > Actions, set by Chris 2026-12-18) - read
  a fork's workflow changes before approving a run.
- **The runner has its own `dockerd`** (hence privileged): jobs build images and start containers with fixed names
  (`build-fw.sh`'s `fw-temp-container`) without touching the machine's other containers. Its registration, work
  directory and Docker data live in volumes, so re-creating the container keeps the registration, the tool cache and
  the image layers. A hook after every job prunes stopped containers and week-old build cache. There the `firmware`
  and `garmin` jobs skip `setup-buildx-action` and the gha cache: their build containers come from the runner's own
  docker and its layers, so only the first run builds them from scratch ([Known gaps](#known-gaps)). `docker-server`
  and `docker-webapp` do the same, and `setup-node` caches npm on hosted runners alone (#351).
- **Nothing is cached through GitHub from there.** The upload goes over the machine's own line: `docker-server` built
  in 25 seconds and then sent its layers for four minutes, and each npm cache took 40 to 60 seconds more. None of it
  came back, either: a cache belongs to the pull request that wrote it, and 700 entries were pushing each other out of
  the repository's 10 GB (2026-12-26). The runner keeps `~/.npm` and its docker layers itself.
- **4 CPUs and 8 GB, and a disk guard** (2026-12-18). The first full run on the runner, with all 12 CPUs of the
  machine visible, had jest start a worker - each with its own in-memory MongoDB - per CPU; MongoDB timed out and
  workers were killed for memory. The same run filled the disk Docker Desktop shares between every stack of the
  machine. So the container is pinned to 4 CPUs (a cpuset, which is what `availableParallelism()` sees) and 8 GB,
  and a hook before and after every job, and every 10 minutes in between, throws the runner's images and cache away
  when that disk has under 20 GB free. The timer came after the disk ran full under an idle runner holding 18 GB
  (2026-12-23): the other stacks fill it too, and every job of the next run then failed before its first step with
  `No space left on device`. Since then there are three such containers, each on four CPUs of its own with 5 GB
  (seen 2026-12-26), so three jobs of a run go side by side.
  Together they may take the whole VM, so memory is what limits a job there: eslint's `--concurrency` saves 5 to 7
  seconds and costs 0.8 to 0.9 GB more, and stays off for that (2026-12-26).
- **`File was unable to be removed ... EACCES` in `actions/checkout`** means root-owned files in the runner's work
  directory, not a fault of the pull request. On 2026-12-26 they lay in `.garmin-cache/Devices` and failed seven jobs
  of #353 and one of #352 before their first own step. The Garmin build container runs as root and gives its files to
  the runner's user only as it exits (`cleanup` in `garmin-buildcontainer/build-app.sh`). The likely source is a
  `garmin` job of #351 that was cancelled in the middle of its build that day, so the hand-over never ran; nobody has
  looked at the runner itself yet. Re-running does not help while the files are there, and a job on another of the
  three containers can still pass. Delete `.garmin-cache` in the work directory as root, then re-run the failed jobs:
  it holds only device definitions, which come back from `actions/cache` or from Garmin. Until the job cleans up
  after a cancelled build, it can happen again.
- **ARM64, where hosted runners are x86.** Every job builds there: `build-fw.sh` built all variants in the runner
  (17 minutes with an empty cache, PlatformIO's downloads most of it) and the Garmin build container builds on ARM64
  (2026-12-18). A failure that only the self-hosted runner shows may be the architecture.
- **`RUNNER_STATUS_TOKEN`** (repository secret) is a fine-grained token with read-only *Administration* on this
  repository: only the runners API tells whether the runner is online, and `GITHUB_TOKEN` cannot read it. Missing,
  expired or refused, the run goes to hosted runners and the `runner` job prints a warning saying so. The job never
  fails: a required check behind a failed `needs` counts as skipped, and skipped counts as passed.
- **One runner, one job at a time** (Chris, 2026-12-18, also after seeing the cost). A run that `detect` sends
  everything to takes longer there than on hosted runners in parallel: 38 minutes with an empty cache against 11
  1/2 hosted. Several runners in the one container were offered and declined. The pick is made once per run: a runner that goes offline afterwards leaves the run's jobs
  queued until it is back - cancel and re-run, and the new run goes hosted.
- **Re-creating it**: the script stops the container (SIGTERM ends the runner's session with GitHub) before removing
  it. Killed instead, the new container's session is refused with `Conflict` for two to three minutes, then connects
  by itself. GitHub drops a runner that was offline for 14 days; the script then registers it again with the
  machine's `gh` login.

### Quiet logs

The means are commented where they are: `scripts/quietly.sh` and `fw-buildcontainer/quietly` print a step's output
only when it fails, `firmware/dev-build.sh` a green build's warnings and one line per image. npm's footers are
switched off by flags (`--no-audit --no-fund`), not by `npm_config_*` in `env:`, which GitHub prints in every step's
header. A full green run went from 53,301 log lines to about 5,100; most of the rest is `setup-buildx-action` and
`build-push-action` in the docker jobs, which only calling buildx directly, cache wired by hand, would silence.

## Images

- **Base images are compose's choice.** `server/Dockerfile` and `webapp/Dockerfile` take them as build arguments
  without defaults. CI's docker jobs call `build-push-action` directly and pass the same values as `build-args`: keep
  them in step with the compose defaults (`DOCKER_NODE_SERVER_IMAGE`; `DOCKER_NODE_BUILD_IMAGE`, which compose hands
  to the webapp as `DOCKER_NODE_WEBAPP_IMAGE`; `DOCKER_NGINX_IMAGE`). A missing one fails with `base name should not
  be blank`.
- **The server image ships only what runs**: production dependencies and `dist/`, so `npm audit --omit=dev` checks
  exactly what ships and nothing is compiled when a container starts (details in the Dockerfile).
- **A finding in a transitive dependency** is fixed with `npm update <package> --package-lock-only` in the project
  it is in, which moves only that package within the range its parent allows. `--before=<date>` takes the newest
  release of that day, so that one published a few days ago stays out. `npm audit fix` rewrites much of the
  lockfile on top: it drops dev packages and bumps unrelated ones. The job fails from `high` on, so lower findings wait
  unseen until somebody runs `npm audit --omit=dev` (two did, 2026-12-22).
- **A finding the parent pins can only be fixed by moving the parent.** In December 2026 `audit` failed on master and
  every PR on two MongoDB driver advisories (GHSA-qmhq-mh7j-xr7c, GHSA-77w5-j825-v4qm): `mongoose` 8 pinned
  `mongodb ~6.20.0`, so `npm update mongodb` could not move it, and only `mongoose` 9 (`mongodb` 7) fixed it. A red
  `audit` on a PR that touches no dependency is such a finding on master - fix it in a PR of its own.
- **Install scripts** are decided in `allowScripts` (`server/package.json`, written with `npm install-scripts`): the
  npm of Node 24 (11.19) warns about every install script the field does not cover, and npm 12 runs none of them.
  Allowed: `bcrypt` (finds its prebuilt binary), `mongodb-memory-server` (fetches the integration suite's `mongod`;
  the image turns it off with `MONGOMS_DISABLE_POSTINSTALL`). Denied: `@scarf/scarf` (swagger-ui-dist's install
  analytics), `nodemon` (asks for donations), `fsevents` in `server/` and `webapp/` (macOS only, nothing to run).
  Approvals are pinned to the version reviewed, so an update asks again; denials are not pinned.
- **Tags.** MongoDB is pinned to a release (`mongo:9.0`; the comment in `docker-compose.yaml` and [data](data.md)
  say how to raise it). Still on moving tags: `influxdb` and `mongo-express` (untagged, so `latest`) and
  `rabbitmq:management`; `node:24-alpine` and `nginx:1-alpine` move within their major only. `node:24-alpine` has
  no 32-bit ARM build ([RASPBERRY-PI.md](../../RASPBERRY-PI.md)).

## The deploy pipeline

- **Merging is releasing.** Every push to `master` - a docs-only one included - syncs staging and recreates every
  container there (`./up.sh` forces it), and does the same on production once a reviewer approves. Keep a pull
  request a draft until `master` may ship it. Staging (the dev stack) is deployed from `master`, so a fix shows there
  only after its merge.
- **Tracks** (header of `deploy.yml`): cloud `staging-cloud` -> `production-cloud`, firmware `staging-firmware` ->
  `production-firmware`, and `garmin`. Only `production-cloud` waits for a reviewer. While it waits it holds its
  environment's lock: later `production-cloud` deploys queue behind it, GitHub keeps only the newest waiting one, and
  it gives up on an unapproved deployment after 30 days. Firmware and Garmin jobs queue in run order instead and are
  never replaced ([Rules](#rules)).
- **Where the settings live.** Each environment sets `DEPLOY_PATH` (a directory of its own) and
  `TERPCONTROL_ENV_FILE` - the staging environments share one env file, the production ones and `garmin` another, so
  a firmware release builds against and uploads to the API of its own track's stack. `DEPLOY_HOST`, `DEPLOY_USER`
  (variables) and `SSH_PRIVATE_KEY` (secret) come from the environment, or from the repository where the environment
  defines none: an environment value shadows the repository one. `COMPOSE_OPTIONS` is optional and set nowhere; the
  compose project comes from `DOCKER_COMPOSE_NAME` in the env file, else from the directory's name
  (`scripts/compose.sh`).
- **Never define `DEPLOY_PATH`, `TERPCONTROL_ENV_FILE` or `COMPOSE_OPTIONS` at repository level.** They select which
  checkout and which stack a job acts on; an environment that lacks one would inherit it and act on another track's
  stack. `COMPOSE_OPTIONS` goes before the subcommand, so it can hold `-f`, `-p` or `--profile`, never
  a flag of `up` such as `--scale`.
- **Start Deploy by hand only on `master`.** A manual run ships the commit it is started on, like a push: staging
  gets that branch, and its firmware - every variant unless `hardwares` names fewer - goes onto staging's alpha
  channel and up to production ([Rules](#rules): firmware only from `master`).
- **The sync deletes.** `sync-to-host` runs `rsync --delete`; besides build output (`node_modules/`, `.pio/`,
  `dist/`, `build/`) it spares only `.env` and `.env.*`. Anything else in `DEPLOY_PATH` that is not in the repository
  is gone after the next deploy: a `./backup.sh` dump (written to the current directory), the MQTTS CA key
  (`./mqtts-ca.key` by default), `garmin/bin/`. Keep env files, backups and keys outside the deploy path, as the
  environments' env files are ([backups](../runbooks/backup-and-restore.md#on-a-deploy-host),
  [CA key](../runbooks/mqtts-certificates.md#on-a-deploy-host)). The sync changes nothing that runs: after a deploy
  that failed past it, the deploy path holds the new commit while the old containers keep running, and `./up.sh`
  there brings up the new commit.
- **SSH keepalives.** Every remote step runs over one `ssh` from the runner, and a step can print nothing for
  minutes (`build-fw.sh` rebuilds its container quietly). The runner's network drops idle connections after a few
  minutes; the host then ends the session, killing the remote build. Without keepalives the runner never learned of
  it: on 2026-12-13 a `staging-firmware` job kept running for over half an hour after its build had been killed on
  the host, and would have run until GitHub's six-hour limit. `sync-to-host` therefore writes `ServerAliveInterval`
  into the job's `~/.ssh/config`, and the firmware build step has `timeout-minutes`. To get a hung run going again:
  `gh run cancel <run>` - a runner that no longer answers ignores it, then `gh api -X POST
  repos/{owner}/{repo}/actions/runs/<run>/force-cancel` - and `gh run rerun <run> --failed` (a cancelled job counts as failed and its dependants
  follow). A rerun uses the workflow files of the run's commit, not today's. A killed release leaves a firmware
  record with no binaries under the release's version (`create-fw` runs first). It sits on no channel, so it reaches
  no device.
- **`Failed to upload firmware.bin: ... 502 Bad Gateway`** in `staging-firmware`: another push to `master` deployed
  while the firmware was being built. Cloud and firmware jobs of two runs overlap ([Rules](#rules)), so the next
  run's `staging-cloud` recreates the server under the upload, and an upload is not retried (2026-12-23, #301 and
  #335 merged two minutes apart). The device types uploaded before it are on alpha, the rest are not. The next run
  repeats all of them, because `detect` counts from the last run whose production firmware went through; with no
  newer run, `gh run rerun <run> --failed`. To avoid it, merge the next pull request once `staging-firmware` is done.
- **The deploy path has no `.git/`**, so `up.sh` there cannot read the commit the web app names on its About page.
  `deploy-cloud.yml` hands it over as `APP_COMMIT='${GITHUB_SHA}' ./up.sh`; without it the app is built and runs
  as before, just without a commit on that page ([webapp](webapp.md)).
- **A cloud deploy** is `./up.sh` and then `scripts/wait-for-healthy.sh server 1800` (both commented in
  `deploy-cloud.yml`). `up.sh` stops before recreating anything when the MongoDB data does not fit the image; then
  `./upgrade-mongodb.sh` has to run on that host first ([runbook](../runbooks/mongodb-upgrade.md)). A boot
  migration the server refuses shows as a deploy that waited and failed; `./migrate-check.sh` asks the same question
  beforehand, without writing.
- **The Garmin app** is built once per run on the `garmin` environment's host, for the developer key in its env file
  (comment in `deploy.yml`); the `.iq` stays on the run for 90 days for the store upload by hand ([garmin](garmin.md)).

## Firmware releases

- **Version.** `deploy.yml` names a build `<short sha>-<slug of the commit subject>` (or `<sha>-<description>` from a
  manual run), at most 63 characters of `[A-Za-z0-9._-]`. `fgcli.py create-fw` registers the build under that
  version, and the id the server gives it is compiled in (`FW_VERSION_ID`, `firmware/pioenv.py`). Devices report
  that id - in `hardware-info` and in the fetch message on connect - so the version string only names the record.
  One release is one build per class, all under the same version; the build's `name` is only the class type
  (`fridge`). So the version is what a person calls the build: `/admin/firmware` shows, sorts and renames it, and a
  rename takes every build of that version along unless its box is cleared - a plain `./build-fw.sh` registers them all
  as `0.0.0`.
- **What `build-fw.sh` does with a build** (`firmware/dev-build.sh`):

  | Set | Result |
  | --- | --- |
  | `FW_NO_UPLOAD=1 FW_VERSION_ID=<any>` | compiles only, no server needed (CI, `AGENTS.md`) |
  | `FW_UPLOAD_VERSION` | registers and uploads; no channel moves (`production-firmware`) |
  | `FW_UPLOAD_VERSION` and `FW_SET_ALPHA=1` | ... and puts it on the alpha channel of its class (`staging-firmware`) |
  | neither | registers version `0.0.0`, uploads and puts it on **stable and beta** (`rollout-id`) |

  The last row is the self-hoster's `./build-fw.sh` from the README. To do from a developer machine what staging
  does, set both: `FW_UPLOAD_VERSION=<name> FW_SET_ALPHA=1 ./build-fw.sh fridge`; `FW_SET_ALPHA` alone puts the build
  on alpha, beta and stable. `FW_SERIAL_CONSOLE=1` adds the development serial console to any row
  ([testing-real-devices-and-data.md](testing-real-devices-and-data.md#screen-and-knob-over-usb)); no workflow sets
  it, so no release carries it.
- **Change notes** ride along: `detect` collects them per device type for the release's commit range, both firmware
  jobs get them as `notes`, and `dev-build.sh` attaches them with `fgcli.py set-notes` after the upload, before
  any channel moves ([ADR 0009](../adr/0009-change-notes-and-whats-new.md)). A manual run of master collects them too,
  from the last push release; one of another branch attaches none. A production server older than change notes
  drops them with a warning, and the next release counts from that one: approve the production cloud deploy that
  brings change notes before the next firmware change merges. A server that keeps notes but not their device types
  (`devices`) drops those with a warning; the next server image gives them back from its own notes at boot. The server image bundles the app's notes at build time, so a note that does not parse
  fails the `docker-server` job.
- **Which variants** a push builds is decided in `detect` (changes since the last push run whose production firmware
  release went through). A manual run takes `hardwares` (`none` skips firmware), `description`, `skip_deploy` and
  `build_garmin`.
- **The build scripts are release paths.** `build-fw.sh` and `fw-buildcontainer/` count as shared firmware paths and
  `build-garmin.sh` as a Garmin path: touching one, even with identical output, releases every firmware variant (or
  builds a new Garmin app) on merge, so change them only in a firmware or Garmin pull request. The helpers they source
  (`scripts/load-env.sh`, `scripts/quietly.sh`) run the pull request's `firmware` and `garmin` jobs and release
  nothing.
- **`production-firmware` uploads to the production server as it stands**, which can be older than the commit being
  released (production moves only when `production-cloud` is approved). So `fw-buildcontainer/cli.py` has to speak
  the API of the server before it as well; its fallback to the pre-`/v1` routes goes once no deployed server is
  older than `/v1`. The build container is rebuilt on every release, so a change to it ships with the next one.
- **Upload size.** Each image goes up as base64 inside one JSON body (a full 2 MiB OTA slot is about 2.7 MiB).
  `PUT /v1/admin/firmwares/{id}/binaries/{name}` accepts up to 16 MiB, every other route 1 MiB; a reverse proxy in
  front of the API has to let that through ([Reverse proxy](#reverse-proxy-in-front-of-the-api)). The web app's admin
  upload uses the same route, and `server/test/specs/http-contract.spec.ts` holds both limits.
- **The build container** is `debian:11.7-slim` on archive.debian.org since bullseye's end of life
  (`fw-buildcontainer/Dockerfile` says why). Moving it to a supported Debian changes the compiler and Python under
  ESP-IDF 4.4, so it waits for a change of its own. Such an upstream break shows up without any change here: in CI
  only on a pull request that touches the firmware paths, otherwise at the next firmware release.
- **The PlatformIO platform is pinned** to `espressif32@7.1.3` in `fw-buildcontainer/Dockerfile` (2026-11-14), the
  Arduino core 2.0.17 every device runs. 8.0.0 (2026-10-19) brings Arduino core 3.3 on ESP-IDF 5, which the firmware
  does not compile against (`'WiFi' was not declared` in the fridge dashboard first); the unpinned install picked it
  up in the first image built after it and broke the firmware job of an unrelated pull request. Moving to core 3 is a
  firmware change of its own, verified with `/firmware-check`.
- **On real hardware** a firmware change is verified before its merge with the `/firmware-check` skill
  ([testing with real devices](testing-real-devices-and-data.md#firmware-on-the-development-devices)). How channels
  and rollouts carry a build to the devices: [firmware](firmware.md#ota-and-update-channels).

## Deploying by hand

Only for a hotfix on an older base (see [Rules](#rules)); everything else goes through `deploy.yml`. The procedure -
patch branch, Chris's approval of the exact commands, read-only inspection, a deploy that mirrors the production
commit's own workflow, the checks afterwards - and the traps of a compose command run by hand (a guessed project name
starts a second stack, dependencies are recreated along) are the runbook
[A hotfix for production on an older base](../runbooks/production-hotfix.md).

## Reverse proxy in front of the API

Not part of this repository; `.env.sample` names both needs (at `AUTOMATION_TOKEN` and `TERPCAM_RELAY_URL`).

- **Firmware uploads**: `client_max_body_size 16m` in nginx, to match the server. nginx refuses more than 1 MB by
  default with a 413 of its own, before the server sees the request.
- **The Terp Cam relay** on `/terpcam/relay` is an HTTP upgrade, which nginx does not pass on by itself:
  `proxy_http_version 1.1`, `proxy_set_header Upgrade $http_upgrade`, `Connection` from a `map` of `$http_upgrade`
  (default `upgrade`, empty `close`), and `proxy_buffering off` for that location - with the path prefix, if the API
  sits under one. The default timeouts suffice: the device hangs up after 30 s without traffic and ends a relay after
  two minutes. HTTP/2 on the same listener does not interfere, the device speaks HTTP/1.1. A CDN that cuts requests
  shorter than two minutes cuts relays.

## Known gaps

- **The build containers never hit the GitHub Actions cache.** `build-fw.sh` and `build-garmin.sh` run `docker
  buildx build --cache-from/--cache-to type=gha` from a plain `run:` step, which does not see
  `ACTIONS_RUNTIME_TOKEN` and `ACTIONS_RESULTS_URL`, so buildx silently drops the cache and both images are built
  from scratch on every run. A `crazy-max/ghaction-github-runtime` step would expose them, but one layer of the
  firmware image is about 4 GB against the repository's 10 GB cache quota, so `mode=max` may evict the other caches.
  On the self-hosted runner this does not apply: the runner's docker keeps the layers.
  Pinning and caching the PlatformIO packages inside the image would also end the dependence on a live registry.
- Images on moving tags ([Images](#images)); the end-of-life Debian under the firmware build container (above).
