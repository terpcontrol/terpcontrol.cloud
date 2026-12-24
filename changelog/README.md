# Change notes

One file per pull request that changes what a grower meets: the firmware, the app or the server behind it. The
firmware release attaches the notes to every build they came with, the app shows them when a version is chosen,
on the log line of an update and under What's new. A note is rewritten only for what growers notice (One feature,
one note) or taken back by turning it internal, so the note in the pull request is the text growers read.

**Only what is notable is told** (Chris, 2026-12-17). A grower reads a note for a new feature, a fault that could
have hit them, a change in how a device or the app is handled, and anything they have to do. A small fix, a
cosmetic touch, a clearer word, a date format, a fix for a rare case: `type: internal`, which is never shown. When
in doubt, internal - What's new is read when it is short.

**The server and its hosting are internal** (Chris, 2026-12-23): a database migration, a new or changed line in
`.env`, a script, an image, a backup. What's new is read by the people who use the cloud, and none of that concerns
them. What somebody running a server of their own has to know or do goes into the README's upgrade steps or a runbook
under `docs/`. A server change a grower meets - an alarm that no longer waits - is told as what they notice.

`scripts/changelog.mjs` reads them. An agent hook (`.claude/hooks/changelog.mjs`) and CI (`build.yml`) refuse a
branch that touches what a firmware release builds from (`firmware/src/`, `firmware/lib/`, `platformio.ini`, the
build container and the like), `webapp/src/`, `webapp/public/`, `server/src/`, `shared-types/src/`, the webapp's
`index.html`, `nginx.conf` and `vite.config.ts`, either `package.json` or `docker-compose.yaml` without one.

## Format

`changelog/<short-slug>.md`, for example `changelog/drying-fan-after-restart.md`:

```markdown
---
area: firmware
devices: fridge
type: fixed
important: true
---
While drying, humidity could rise well above target after the fridge restarted: the back wall fan kept running
during compressor pauses.

## de
Beim Trocknen konnte die Luftfeuchte nach einem Neustart des Kühlschranks weit über den Zielwert steigen: Der
Rückwandlüfter lief in den Kompressorpausen weiter.

## es
Durante el secado, la humedad podía subir muy por encima del objetivo después de reiniciarse el frigorífico: el
ventilador trasero seguía en marcha en las pausas del compresor.
```

| Field | Values |
| --- | --- |
| `area` | `firmware`, `app`, or both (`firmware, app`) |
| `devices` | firmware only: `all`, or some of `fridge`, `controller`, `plug`, `fan`, `light` (see Devices) |
| `type` | `new`, `changed`, `fixed`, `removed`, `security`, or `internal` - never shown |
| `important` | `true` for a safety-relevant fault, a security fix, anything a grower should update for |
| `action` | what a grower has to do once, e.g. `Unpair your Tasmota sockets once and pair them again.` |
| `action.de`, `action.es` | with `action`: the same in the other languages |
| `date` | only for a note written after its change went live: that moment, as `git log --format=%cI` prints the merge commit |
| `commit` | with `date` on a firmware note: the sha of the merge commit the change went live with, or several |

The text is one or two sentences: in English first, at most 400 characters, then in every other language of the app
under a line `## <language>`, at most 560.

## Languages

A note is written in **every language the app speaks** (Chris, 2026-12-24), today English, German and Spanish, in the
same file and the same pull request. The app shows each reader their own.

- **The languages change together.** Whoever rewrites the English rewrites the translations from it, also while the
  pull request is still open. `changelog.mjs check` refuses a note without one of them, `require` one whose English
  changed while a translation stayed as it was. An `internal` note is never shown and needs none.
- **A translation says what the English says, the way a grower would say it in that language** - never word for word.
  The voice and the word for each thing are the app's: [app-wording.md](../docs/knowledge/app-wording.md), its
  [Spanish](../docs/knowledge/app-wording.md#spanish) included.
- **A label is the one that language's app or display shows**: "Timeline" is „Verlauf“ and «Historial». Look it up in
  `webapp/public/assets/i18n/<language>.json`, a display's in `firmware/lib/fghmi/texts.def`.
- **Correcting only a translation is no news**: the note stays where it is in What's new, and the builds that have it
  take the new words at the server's next start. It does not count as a branch's change note either.
- **A new language of the app** goes into `TRANSLATED` in `scripts/changelog.mjs` and into every note that is shown;
  `check` refuses until both are done.

A note that turns `internal` later is taken back: the next server image removes it from What's new and from every
build that carries it.

## Devices

`devices` says which firmware the change is in, not which device the grower thinks of:

- **Most firmware changes are in every build: `all`.** Menus, pairing, Wi-Fi, the Terp Cam, the knob: every type
  runs the same code. Name types only for a change in their own code, such as the fridge's compressor.
- **`plug` is the Plantalytix Socket**, the old device of its own, no longer sold. A note names it only for a
  change in its firmware alone, and only such a note (`devices: plug`) names it in its text.
- **Smart sockets are not `plug`.** They are Tasmota plugs a fridge or controller switches over Wi-Fi and run no
  firmware of this repository. A change in how a device switches them is in that device's firmware (`fridge`,
  `controller`, or `all`); the text says "smart socket" or the socket's role ("Exhaust").

`changelog.mjs check` refuses a note that mixes the two up.

## One feature, one note

A release collects the notes added **or changed** since the release before, and every place that shows notes
keeps one per file, with its newest text. So the file is the feature:

- **A pull request that continues a feature** - extends it, fixes it, changes how it is handled - **edits that
  feature's note** instead of adding one: `grep -ril <word> changelog/` finds it. Rewrite the text so it says
  what the feature does now, not what the pull request did. Growers who move past both see one line; growers who
  already had the first version see the note again, because it changed for them.
- A note that is changed shows up again as news, so change one for what growers notice, not for a comma.
- A new feature gets a new file, also when it sits next to an older one.

## Writing one

Write it for the person at the tent, the way it would be said in the community channel:

- **What they notice or can now do, and where**: in the device's menu, on its display, in the app. Not what the
  code does. "The display keeps reacting while the device waits for the network", not "knob read by interrupt".
- **The English is English throughout, labels included.** A menu, page, button or setting is named as the English app or the
  device's English menu shows it ("Timeline", "Choose range"), not by its German label. The translations: Languages.
- **A fix is said as its symptom.** "With a poor internet connection the heater could stay on permanently." Add
  since when it was there if that helps somebody judge whether it hit them.
- **Handling counts.** A menu entry moved, a confirmation dropped, the light going off during an update, sockets
  switching off during an update: each is a `changed` note even when nothing new came with it.
- **Say plainly what goes away** (`removed`), and what a grower has to do once (`action`).
- **Mark what matters** with `important: true`: a fault that can harm the plants or the hardware, a security fix.
  Those are said first.
- **Internals get no note of their own.** Several stability fixes are one line ("Fewer restarts on weak Wi-Fi").
  A refactor, a test, a log message only developers read, anything about running a server: `type: internal`.
- **No names** - not of the person who reported it, not of anybody. This repository is public.
- No hype words, no emoji, no "we".

A pull request with two things a grower would tell apart gets two notes.

## Notes written after the fact

A change that went live without a note gets one later with `date` set to when it went live, as `git log
--format=%cI` prints its merge commit. The app's note appears under What's new at that date.

A firmware note also names that merge commit (`commit`), which has to be one that built firmware for the note's
device types. Where that release failed for some types and a later one brought the change to them, `commit` lists
both, comma-separated. No release carries it: the server attaches it to the first build of each of its device types made
from that commit (a build's version starts with its sha), where the version picker and What's new find it like
any other note.

A later pull request that continues such a feature edits the note **and removes `date` and `commit`**, so the
next release carries the new text. `changelog.mjs require` refuses a branch that changes a dated firmware note's
words and keeps `date`; adding a missing `commit` or device type may keep both, and the server attaches the note
where it is missing. A build that holds it wrongly keeps it.
