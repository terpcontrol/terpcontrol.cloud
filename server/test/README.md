# Tests

`npm test` (from `server/`) runs both suites: the unit specs in `unit/` first, then the integration specs in
`specs/`. Everything either needs is started for it; there is nothing to set up beyond `npm install`. Each has its
own jest config (`jest.unit.config.js`, `jest.integration.config.js`) and can be run on its own with `npm run
test:unit` / `npm run test:integration`. Neither checks types: `npm run typecheck` does, for all of `src/` and `test/`.

A green run prints the totals and nothing else. A failing spec file prints as jest always does, and each failing test
in it also prints what the server logged while it ran (`server-log-environment.mjs`), so a red run in CI explains
itself. A passing spec file that writes to the console prints too, with what it wrote: that is a complaint to fix,
not to filter. `--reporters=default` brings back the line per spec file.

## Integration suite

The suite drives the API the way a client does — over HTTP, against a server process started for the run. It never
imports application code, so it describes the API rather than mirroring the implementation: it is what carried the
server from Express to NestJS a route at a time, with both held to the same specs.

`HARNESS_BUILT=1 npm test` runs the same specs against `dist/` (build it first) instead of the sources, which is what
the container ships — the swc build has its own decorator and path handling, and a suite that only ever ran through
ts-node would not notice it breaking. `HARNESS_VERBOSE=1` adds the server's own log output. Neither reaches the unit
specs, which load the sources either way.

### What runs during a test

| Dependency | Stand-in |
| --- | --- |
| MongoDB | `mongodb-memory-server`, with authentication on, like production |
| MQTT broker | `aedes`, in-process — specs publish as a device and watch what the server publishes back |
| InfluxDB | a fake that speaks the v2 write and query API and answers Flux queries from what it stored |
| SMTP | `smtp-server`, capturing mail instead of sending it |

Both fakes live in the jest main process, so the specs reach them through an HTTP control plane
(`support/control.ts`): seed measurements, read captured mail, reset between tests.

`ffmpeg` must be on PATH — the camera pipeline shells out to it, exactly as the container does. The app under test finds a shim first (`support/infra/fake-bin/ffmpeg`): it records the arguments of every run
and hands the run to the real ffmpeg, so stills still come from actual streams. A stream on another machine - the
10.0.0.x a spec gives a camera on somebody's home network - is answered as unreachable at once instead: handed on, it
would wait out the network's connect timeout, and the cameras the poller goes on reading would fill the ffmpeg runs the
server allows itself. What the server runs ffmpeg with, and what it does with a run that failed - or with one that
never answers - is not visible in an HTTP answer otherwise; `support/ffmpeg.ts` is how a spec reads those runs and,
where it needs a particular camera, answers one of them itself.

### Writing a spec

- `support/api.ts` creates sessions (`createAccount`, `loginAsAdmin`, `demoSession`). Each client sends its own
  `X-Forwarded-For`, because the API rate-limits per address and specs would otherwise exhaust each other's budget.
- `support/device.ts` registers and claims devices, and `startSimulator` stands in for firmware on the MQTT bus.
- Every spec makes its own users and devices with unique names: it shares a database and an app process with the other
  specs of its lane. A lane is one jest worker's stack (`global-setup.ts`); which specs meet in it changes from run to
  run, and inside it they run one after another. `-w 1` runs them all in one.
- The cameras a spec adds are taken down when it ends (`support/spec-setup.ts`). The poller would go on reading them
  for the rest of the run, and a later spec's own camera would wait its turn behind them.

### When a test disagrees with the code

The specs describe what the server does today, including where that looks wrong — those cases are commented as such at
the assertion. Change the behaviour and the comment together, or the next reader cannot tell a decision from a
regression.

## Unit suite

`unit/`, for behaviour the integration suite cannot reach: the daily cleanup sweep has no route of its own, and the
Terp Cam's P2P client needs a camera at the far end of the device's relay, which the harness has nothing to answer
with. A spec here constructs the service itself and passes it what it needs.

It is a separate jest project because it has to run as ESM. NestJS 12 ships ESM only, so importing any service into
jest's CommonJS runtime dies on the `import` in `@nestjs/common`; this project treats `.ts` as ESM and needs
`--experimental-vm-modules` on the node running jest, which `npm run test:unit` passes. Two things follow from that:

- `jest` is not a global. Import it: `import { jest } from '@jest/globals'`.
- `jest.mock` does not work. A module is linked before the file importing it runs, so a replacement has to be
  registered ahead of that - `jest.unstable_mockModule`, from `unit/setup.ts` or before a dynamic `import()`.
  `unit/setup.ts` already replaces the logger, which every service pulls in.

`tsconfig.unit.json` compiles with `emitDecoratorMetadata` off. Nothing here asks Nest to inject anything, so the
parameter types the decorators would record are never read - and emitting them turns every type-only import into a
runtime one, which ESM then has to find as a named export. Mongoose's `Connection` is not one; the package leaves it
out of its ESM surface deliberately.

`unit/support/v1-database.ts` starts a real MongoDB with the `/v1` collections for the specs whose behaviour is in
their queries. A stubbed model would only ever confirm that the spec and the service agree on what to stub. It is what
the access matrix is asked against: `access()` is a handful of lookups and a `$in` over the spaces a membership
covers, and those are the decision.

A spec declares `const db = useV1TestDatabase()` where it needs the database and builds on the rest of
`unit/support/`: `callers.ts` makes the `AccessContext` of whoever asks, `services.ts` wires `AccessService`,
`DevicesService`, `SpacesService` and `GrowsService` over that database, `device-stack.ts` holds the recording broker
and the device configuration and ingest services, and `fake-data.ts` the pieces of a fake `DataService`.

A spec that starts a mongod of its own stops it with `stopMongod` from `unit/support/mongod.ts` rather than
`server.stop()`. A clean shutdown syncs every table to disk first, and with a dozen spec files stopping theirs at once
that can outlast what mongodb-memory-server waits for and fail the spec file even though every test in it passed.
