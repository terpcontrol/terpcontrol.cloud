---
summary: What runs around the web app - usage statistics through Umami, the BugDrop feedback widget, the service worker and what it hides, how a new release takes over, install and web push; read before changing sw.ts, index.html's scripts, statistics or the feedback report
updated: 2026-12-30
source: usage statistics through the website's Umami (Chris, 2026-12-04); feedback button and its debug context (Chris); a release waits for an open form (Chris, 2026-12-22); the worker hiding the API docs (2026-12-15); split out of webapp.md on 2026-12-30
paths:
  - webapp/src/sw.ts
  - webapp/src/app/update.ts
  - webapp/src/app/analytics.ts
  - webapp/src/app/feedback*.ts
  - webapp/vite.config.ts
  - webapp/public/manifest.webmanifest
---
# Around the web app: statistics, feedback, service worker

Part of [webapp.md](webapp.md).

## Usage statistics (Umami)

- Chris wants to see how the app is used and how many of the website's visitors open the demo (2026-12-04). The website
  already counts with an Umami of its own, so the app counts with the same one as a second website in it:
  `UMAMI_SCRIPT_URL` and `UMAMI_WEBSITE_ID` (build args, `VITE_UMAMI_*`, read in `src/api/config.ts`); without both
  nothing is loaded. `src/app/analytics.ts` adds the tracker in `main.tsx` rather than through `CUSTOM_SCRIPT_TAG`,
  because what it sends has to be rewritten with the app's own routes.
- Umami's tracker follows `pushState` itself; a `beforeSend` (`window.umamiConfig`) writes every address as the route it
  matched before it leaves: recovery, activation, share and invitation tokens and every id are params of the routes, so
  they become `:token`, `:deviceId`; `page` and `tab` keep their value, a fixed word of the app. Of the query only
  `utm_*` stays - that is how the website's demo links say which button was clicked. A referrer from another site is cut
  to its origin, the window title (which carries grow and profile names) to `Terp Control`. A new route with a secret in
  an address needs nothing: it is a param, so it is replaced. A secret in the query would be dropped too.
- The visitor is described with `umami.identify({ visitor })` as `guest`, `demo`, `user` or `admin`, and never by
  account - the session property separates the demo's visitors from real use. `data-do-not-track` is on.
- The two websites are separate in Umami, so a visitor's walk from the website into the app is not one session: the
  website counts the click on a demo link as an event, the app the arrival at `/demo` with its `utm_*`.
- terpcontrol.cloud sets `UMAMI_SCRIPT_URL=/stats/script.js` and its host's reverse proxy passes `/stats/script.js` and
  `/stats/api/send` on to Umami, as the website does (Chris, 2026-12-04): the app asks no other domain, which the
  privacy statement can then say. The tracker takes its collector from the script's own address, so a path is all it
  needs. On another host the collector is cross-origin: its preflight must then allow `Content-Type`,
  `x-umami-website-id`, `x-umami-hostname` and `x-umami-cache`, or the browser sends nothing.
- `.env.sample` describes the variables for any install and recommends nothing that only terpcontrol.cloud's own setup
  does, such as the `/stats/` path behind its proxy (Chris, 2026-12-04); that belongs here.
- The app's own `/privacy` page (shown where an install names no `PRIVACY_URL`) lists the statistics only when both
  variables are set (`keptKinds`, `src/screens/privacy-kept.ts`).

## Feedback widget

- terpcontrol.cloud (dev and prod) shows [BugDrop](https://bugdrop.dev/)'s feedback button through `CUSTOM_SCRIPT_TAG`
  in the host's env file; a self-hosted install without the variable shows nothing. Each report becomes an issue in
  `terpcontrol/terpcontrol.cloud`, created by the BugDrop GitHub App installed on that repository alone.
- The hosted service cannot be told which labels to set: every issue gets `bugdrop` plus `bug`, `enhancement` or
  `question` by the category picked. `bugdrop` is the label that marks user feedback - filter on it. Custom labels
  (`data-category-labels`) only work on a self-hosted BugDrop worker.
- The repository is public, so a report, its screenshot (committed to the `bugdrop-screenshots` branch) and anything the
  screenshot shows are public too. The app holds Contents write on the repository for those screenshots; branch
  protection must leave `bugdrop-screenshots` writable or screenshots are dropped silently.
- The widget's own floating button is off (`data-button='false'` in the tag): by default it sat over the tab bar and the
  sheets' buttons, and Chris found it in the way. He wants it as a small button beside the alerts bell, on every page:
  the top bar on a phone, the rail above Alerts on a wide screen (a row on Me was tried first and was too far out of
  reach). It calls `BugDrop.open()` (`src/app/feedback.ts`) and is drawn only once `window.BugDrop` exists - it may
  arrive after React drew, announced by `bugdrop:ready` on `window` (not `document`: the event does not bubble). So an
  install whose tag loads no BugDrop has no such row; another widget needs its own hook there.
- A report starts with debug context: `data-prefill-provider='terpcontrolFeedback'` in the tag names a global that
  `src/app/feedback-context.ts` defines (registered in `App.tsx` with the router's state). BugDrop calls it when the
  form opens and puts its `descriptionTemplates` into the description - under room for the reporter's words: user id and
  handle, the page with its query, the route's place/grow/plant/device/camera ids (Verlauf and Steuerung carry the place
  as `?space=`), every device of that place from the query cache (id, type, firmware id, channel, last seen), app
  version, commit, build, API host, language and browser zone. Chris asked for this so a ticket needs no question back.
  It sits in the visible text rather than hidden metadata because the hosted BugDrop takes no custom metadata for the
  standard form, and because the issue is public the reporter should see and be able to delete it. Tokens and codes from
  an address are masked. The provider must answer synchronously (BugDrop ignores a promise), so it reads only what is
  cached.
- AI assistants report to the same place without the widget: the server reads `data-repo` and the widget's address from
  the same `CUSTOM_SCRIPT_TAG` and posts to BugDrop's API (`server/src/modules/v1/feedback/`, ADR 0010). BugDrop takes
  calls without an `Origin`, read in its source on 2026-12-24; its limit per address then counts all of them together. A
  tag that names an auth-token provider works in the browser only.
- The tag pins a widget version (`widget.v<x.y.z>.js`); raise it deliberately. The hosted service limits a visitor to 20
  reports per 15 minutes and the repository to 50 per hour.

## PWA, install, push

- Manifest: `public/manifest.webmanifest` (the plugin's own is off). SVG icons first (`assets/icons/icon.svg`,
  `icon-maskable.svg` inside the maskable safe zone), PNGs as fallback; Android caches an installed app's icon, so a new
  icon shows only after a reinstall.
- The service worker is hand-written, `src/sw.ts` (vite-plugin-pwa `injectManifest`), because a generated one has no
  push handler. It precaches the shell (js, css, html, woff2 without the non-latin font subsets) and the three
  catalogues, answers navigations with `index.html` - except `/v1/` and, where `VITE_API_URL` is on the app's own origin
  under a path (`/api` on the hosted cloud), everything below that path (`src/app/api-navigations.ts`) -, caches
  `/assets/` stale-while-revalidate once fetched, shows a push and opens its target
  (`src/screens/notifications/push-route.ts`). A tap leads an open page on by its own router: the worker asks it
  (`handOver`), the page answers and goes there (`src/app/push-taps.ts`), past the open sheet's question
  (`ui/leave-sheet.ts`); only a page that does not answer within 5 s is loaded anew at the address, which is one from
  before this.
- **A page the API serves itself on the app's origin is invisible to a browser that has opened the app** unless the
  worker leaves its path to the network: until December 2026 `/api/api-docs` showed the sign-in screen there, and a
  fresh browser the docs - so check such a page in a browser that has the app installed. After a release changes the
  worker, the first visit to such a page still gets the app (the old worker answers it) and the next the page.
- A precache entry without a revision is never fetched again. vite-plugin-pwa leaves the revision off everything under
  `assets/` by default, assuming Vite hashed it - but `public/assets/` (catalogues, icons, feeding schemes) keeps its
  names. Until October 2026 that froze the catalogues at the first release a browser saw: new code, old words, raw keys
  (`operatingMode.drying`). `dontCacheBustURLsMatching` in `vite.config.ts` now exempts only hashed names; `grep -o
  '{"revision":null[^}]*}' dist/sw.js` after a build must list hashed files only.
- A new release takes over at once. `src/sw.ts` calls `skipWaiting()` and `clients.claim()` itself - the plugin adds
  them only to a generated worker, and `registerType: 'autoUpdate'` does nothing without them: until October 2026 a
  release waited for every window of the app to close, so an installed app or a tab left open kept the old one until
  somebody emptied the browser's cache. `followReleases()` (`src/app/update.ts`, from `main.tsx`) reloads the page once
  when a new worker claims it - not when the very first one does - and asks for an update whenever the app comes back to
  the front, since a page that never navigates never looks - which is when a half-filled form is waiting, so the reload
  waits while one is open (`releaseHeld`, `ui/release-hold.ts`): an open sheet, a field typed into on any page, a line
  still on its way, and a page form answered by taps that says so with `useHoldsRelease`. After ten seconds the page and
  the open sheet say "Neue Version bereit" with a button that reloads at once (`ui/ReleaseWaits.tsx`). An address the
  cached release does not know may be one a newer release brings - `/connect`, where the API page and the Garmin widget
  send people, met "Seite nicht gefunden" on the first visit after a release and worked on a reload (2026-12-16) - so
  `NotFound` first asks the worker for an update (`useLookingForRelease`, same file) and stays empty while a new one
  installs; `followReleases` then reloads onto it. No newer release, a failed one or five seconds, and it says the
  address is nothing. The injected `registerSW.js` only registers the worker. Check it on two builds in a real browser
  (the browser pane refuses service workers): load one, build again with another `VITE_API_URL`, bring the page to the
  front, and it must reload once onto the new bundle.
- The dev server runs no worker (`devOptions.enabled: false`): try push on a build (the image, or `npm run build && npm
  run preview`), in a secure context.
- `catchInstallPrompt()` in `main.tsx` keeps Chromium's `beforeinstallprompt`, which fires once at load, for Me ›
  Appearance to replay. iOS has no prompt and gets the steps; Safari delivers web push only to a web app added to the
  home screen.
