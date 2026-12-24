---
summary: How agents and people work here - branches and pushing, PR review comments, long runs and rounds, what needs Chris's word, commit and PR texts, worktrees and parallel agents
updated: 2026-12-24
source: PRs only in this organisation's repository (Chris, 2026-12-24); ready for review as the word to merge, for a series (Chris, 2026-12-23); PRs merged together locally first (the audit session, 2026-12-22); the audit's fixes split into about 20 PRs, stacked where needed, security fixes among them in neutral words (Chris, 2026-12-22); an agent's command that printed the session's environment and a security check stopped by the model's safeguards (the audit session, 2026-12-22); merge order and mergeable PRs (Chris, 2026-12-22, relayed by the app audit session); review rounds and a hardware walk for a firmware change (Chris, 2026-12-17); hardware experiments kept out of this repository (Chris, 2026-12-17, closing #89); no stacked PRs (Chris, 2026-11-27); graphical work on Fable (Chris, 2026-11-26); master merged beside an agent at work, in a worktree of its own (the redesign session, 2026-11-26); a lockfile conflict resolved by regenerating it (the redesign session's merge of master, 2026-11-25); the run's bar - no major in any part (Chris, 2026-11-15); Chris's instructions in sessions and PR reviews 2025-10..2026-11 (dated inline); root causes agents found in those sessions; the commit and PR history (trailers read from master 2026-10-08); codebase cleanup (2026-10-08); what knip, the key script and the class script must know: the redesign session's clearing-up round of 2026-11-13
paths:
  - .claude/**
  - .worktreeinclude
  - AGENTS.md
  - CLAUDE.md
---
# Development workflow

Chris's standing instructions for working in this repository, and what sessions learnt the hard way. Code style,
configuration, checks and the stack are in [AGENTS.md](../../AGENTS.md) and [CLAUDE.md](../../CLAUDE.md); how
knowledge is recorded, and what never goes into this public repository, is [ADR 0003](../adr/0003-knowledge-base.md).
Checks and test stacks in detail: [testing](testing.md); releases and deploys: [CI and release](ci-and-release.md).

## Branches and pushing
- **Pull requests go to `terpcontrol/terpcontrol.cloud`** (Chris, 2026-12-24). The repository the project lived in
  before it moved into this organisation is outdated: nothing is pushed there and no PR is opened there.
- **Cut a new branch from a freshly fetched `origin/master`.** Chris squash-merges PRs, so a branch cut from an
  older, already merged branch carries its commits again (a one-function change once showed 16 commits). It happened
  because `git checkout master` failed on a dirty tree with its stderr silenced: never silence the errors of a git
  command that changes state, and check with a ref (`git log --oneline origin/master..HEAD`), not a bare `git log`.
- **Work on the PR's own branch the whole time** (Chris, 2026-10-03), not on a side branch pushed into it. To switch:
  check that the PR branch on origin equals your state, check it out, delete the side branch.
- **A problem Chris finds while testing an open PR is fixed on that PR's branch** (Chris, 2026-08-25), not in a new
  branch or PR. After the merge, a follow-up is a new PR from master (see [Review comments](#review-comments)).
- **PRs are not stacked unless Chris asks for it** (Chris, 2026-11-27, on #188). A follow-up to an open PR - a fix a
  review found, say - is either pushed to that PR's branch or opened from `origin/master` after it merged, never with
  the open PR's branch as its base. A stacked PR cannot be retargeted to `master` while its base is open, and both
  then have to be rebased before they can merge.
  For the fixes of the audit of 2026-12-22 Chris did ask: independent PRs where possible, else stacked ones, each
  with a code and functional review by an independent agent, repeated until only trifles are found. He approved the
  split into about 20 PRs the same day. All of them are finished before he starts reviewing, and they are handed over
  with an overview of the order to merge them in.
- **CI runs only for a PR whose base is `master`** (`build.yml`), so a stacked one has none until its base is merged:
  run its whole suites locally. With many agents building at once, leave the whole suites of the others to CI and run
  only lint, types and the affected specs here: ten agents taking turns at one machine waited over half an hour each
  (the audit's fixes, 2026-12-22).
- **Hardware experiments do not come here as PRs** (Chris, 2026-12-17, closing #89). Trying out a new board or
  learning to drive new hardware is proof-of-concept work: it lives on a branch outside this repository, never
  meant to be merged, and its findings go to Chris, who implements the feature here in a PR of its own. An agent
  asked to turn such an experiment into a PR here asks Chris first.
- **Push after every round or finished step**, once the checks are green and read in their own command (Chris,
  2026-09-24; [AGENTS.md](../../AGENTS.md), Before committing): fetch first, push a fast-forward. Pushing the session's
  own branches is standing authorisation; never push master or anybody else's branch, and leave Chris's own checkouts
  alone - they hold his untracked files.
- **Pushed history is not rewritten** - no rebase, squash or force-push - unless Chris allows it for the case. For
  bringing master into a long-running branch he left the method open; a merge of master needs no force-push.
- **Agents never merge a PR** - unless Chris calls `/pr-merge` on it ([skill](../../.claude/skills/pr-merge/SKILL.md)),
  which is his word for that one merge. Otherwise Chris merges; before he does, present the finished state: what was
  built and checked, what was left out and why.
- **For a series, Chris can give that word once, for all its PRs** (Chris, 2026-12-23, the audit's PRs): marking a
  draft ready for review is then his approval, and the agent watching the series runs `/pr-merge` on it, its comments
  addressed first, until every PR is merged or closed. The planned order stands: a PR approved early waits for the
  ones before it. Without that word a ready PR is not an approval, and it does not cover a PR outside the series.
- **PRs that touch the same code merge in the order Chris names, and he only reviews and merges** (Chris,
  2026-12-22, for the network task #296, the app audit's fixes and the newer-settings PR #301: #296 first, #301
  last). The agent of each PR keeps it mergeable meanwhile: master comes in as a merge commit (no rebase, no
  force-push), every firmware type is compiled with `FW_NO_UPLOAD=1`, and the result is pushed - before he is asked.
- **`/pr-merge` stands in for GitHub's auto-merge** (Chris, 2026-10-13). He is the only developer; `master` asks for
  one approving review so that nobody else can merge, which also removes the auto-merge button. The skill addresses
  the review comments, merges master in, watches CI and fixes it, and squash-merges with `--admin` - the bypass is
  for the review rule only, never for a check that is not green.
- **A long-running PR gets a final integration round** before it is handed over (Chris, 2026-10-03): everything master
  gained meanwhile comes in. Plan where each master commit lands, resolve conflicts commit by commit (a change to code
  the branch replaced is ported into its replacement), build and test on a stack, then let a fresh agent check commit
  by commit that every master change is really in.
- **A conflict in a `package-lock.json` is not resolved by hand**: take master's lockfile (`git checkout --theirs`),
  run `npm install --package-lock-only` against the merged `package.json`, then `npm audit --omit=dev
  --audit-level=high` as CI's audit job does, and `npm ci` before the checks. Both sides' dependency changes then stand
  in one tree that npm resolved (a merge of master into the redesign branch, 2026-11-25).
- **Master comes in while an agent is editing the checkout**: merge in a temporary detached worktree made from `HEAD`
  (link the checkout's `node_modules` in for the checks), push the merge to the branch from there, and bring it into
  the checkout once the agent's work is committed (`git pull --no-rebase`). A merge in the checkout itself stops on
  every file the agent has open, or mixes its half-done edits into the merge (the redesign branch, 2026-11-26).
- **Replacing a whole file** (a `package.json`, a config): diff old against new for developer-facing scripts and
  settings. The rewrite dropped `start:public` from `webapp/package.json` that way, and no merge of master could bring
  it back, because the commit that added it predates the branch point.

## Review comments
- **Chris files requests as GitHub review comments, and they are not delivered to a session.** At the end of every
  round, before reporting that everything is done and before a merge, read all three for every PR the session
  touches, and treat each comment as a requirement (on #104 one sat unread while "all done" was reported):
  ```sh
  gh api --paginate 'repos/{owner}/{repo}/pulls/<N>/comments'    # inline review comments
  gh api --paginate 'repos/{owner}/{repo}/issues/<N>/comments'   # the conversation
  gh api --paginate 'repos/{owner}/{repo}/pulls/<N>/reviews'     # review bodies
  ```
  A PR merely attached to a session delivers none of its comments. Offer to switch comment delivery on; do it only
  on his yes.
- **Merged with a comment still open** (#124 -> #125, #129 -> #130): answer in that thread and bring the change as a
  follow-up PR from master. His comments can sit in a review he has not submitted yet; a reply from the same GitHub
  account joins that pending review and stays invisible until he submits or discards it.
- **A finding that has come up before is persisted, not only fixed** (Chris, 2026-09-30): write the rule behind it
  where agents read it - `AGENTS.md` for a code convention (its Configuration section came about that way, #125),
  `docs/` for the rest.
- Files attached to issues of a private repository cannot be downloaded with an API token (GitHub serves them to a
  browser session only). Ask for the file to be committed or handed over another way.

## Long runs and rounds
A round is one pass of building or fixing with its checks, ending in a short report and a push.
- **Carry on from round to round without waiting** (Chris, 2026-09-18 and 2026-09-22). A status report is not a
  stopping point. When he pauses the run, the round in progress is finished first (2026-09-19).
- **Stop only for a question that decides what gets built**, and ask it with a recommendation, not a menu. Do the
  work rather than handing Chris a list of what could be done.
- **No task chips (`spawn_task`) during a run of rounds** (Chris, 2026-09-24, said twice): give side work - a flaky
  test, a stale doc - to a sub-agent in the current round and name it in the round's report.
- **Converge, do not expand** (Chris, 2026-09-24, after one pass had used 132 agents): small rounds with a few fix
  agents and a light check; the fixer verifies its own fix on screen; a separate refuter only for a claim genuinely in
  doubt; a stated finish line. The goal is a consistent, bug-free, nicely designed and self-explanatory app.
- **Few sub-agents, few variants** (Chris, 2026-11-11): sub-agents are fine, but the app is not that big, and too many
  of them produce clutter. He puts the weight the rewrite left behind down to heavy orchestration and many design
  rounds with many variants; the audit of that day found it as one idea built in three to nine places, not as dead
  code ([the navigation redesign](../app-rewrite-handover.md#the-navigation-redesign)). One read-only fan-out to understand a
  question is enough; designing, deciding and writing stay with the session.
- **A redesign is built in rounds, each judged by a harsh critic** (Chris, 2026-11-12, for the navigation redesign):
  after every round a critic who built nothing walks the running app and says whether it works without faults and
  does what it should, and how design, styling and UX hold up. The run is over when a walk finds no major in any
  part; the minors left then go to Chris's list and the pull request (Chris, 2026-11-15 - it had been "only
  trifles").
  The code ends lean - nothing built twice, one concern per module - with the tests changed along with it. Any
  number of sub-agents is allowed for this, kept in proportion to the size of the app so that they do not cost more
  than they help.
- **A firmware change is reviewed in rounds, then tried on the hardware** (Chris, 2026-12-17, on the network task):
  squash the branch to one commit, rebase it on `origin/master` and push; a fresh sub-agent then reviews the code
  critically, without the session's own conclusions; every finding is fixed, and another review round follows unless
  the last one found only minors. Then `/firmware-check`, and then the device itself is driven through its display
  and knob ([testing-real-devices-and-data.md](testing-real-devices-and-data.md#screen-and-knob-over-usb)), error
  conditions included (broker away, a socket that does not answer), to find what the review could not.
- **One writer per checkout, the critic beside the next round** (how the navigation redesign ran, 2026-11-12): a
  round that is committed is built into the stack's image, and the critic walks that image while the next round is
  built in the working tree - so a critic never judges an app that moves under it. The session decides each
  finding and writes the decisions down; the round's own builder, resumed so that it keeps what it knows, fixes
  them once the next round has landed and before the one after it starts. No two agents edit the checkout at the
  same time, and each critic is told which findings are already known and being fixed.
- **The rounds stay one after another** (Chris, 2026-11-12: he asked for the rounds to run in parallel where
  possible, and withdrew it within the hour - proceed as before). Building rounds side by side in worktrees and
  stacks of their own was set up and taken down again unused; do not start it without his asking again.
- **A simple task may go to a smaller model** (Chris, 2026-11-12: "feel free to choose Opus for simple tasks").
  A sub-agent whose task is mechanical - restoring test data, a lookup, saving notes, a check that only runs
  commands - can be started on Opus; a round's builder and its critic stay on the session's model.
- **Graphical work goes to a designer sub-agent on Fable** (Chris, 2026-11-26: "Nutze für die grafischen Arbeiten
  einen Fable Subagent"; the look's redraft the day before ran the same way): mock-ups, design drafts and the
  screenshots a proposal is shown with are made by an agent started with `model: "fable"`, not by the session, and
  shown to Chris before anything is built. Who builds what he picks he says each time (the look: Opus agents).
- **A rule is sourced to the person who said it, and to nobody else** (2026-11-12: a builder wrote the session's
  own decisions on a critic's findings into `docs/` as "Chris, 2026-11-12", because its brief said they had been
  told to him). What a session decides for itself is sourced as that session and marked as waiting for Chris's
  confirmation where it changes an ADR or takes a capability away; a brief to a sub-agent says which of its points
  are Chris's own words. What needs his word is collected in the handover while the run lasts, not only told in
  the conversation.
- **Loops of critic agents are for the app's screens**, judged from the running app and its screenshots, not code.
  A backend or data-model design is written up directly, and a step that looks like paperwork is done directly
  rather than orchestrated (Chris, 2026-09-17/18).
- **Measure, do not believe** (Chris, 2026-08-28): a design that rests on a performance claim ("costs practically
  nothing") waits for a measurement on the real system - several runs, medians. In #88 the measurement overturned the
  claim and changed the design.
- **Nothing lives only in the session** (Chris, 2026-09-22). Commit work as it lands; a scratchpad can be cleared (two
  rounds of screenshots were lost that way). When a session has to hand over - an account switch, a full context -
  commit and push everything, record the state and the way of working in `docs/` (company matters in the private
  repository), and give Chris one paste-able prompt naming the worktree, the branch and what to read in which order.
- **After the desktop app restarts a session, check the checked-out branch**: it can reset the session's worktree to
  the branch the session started on (a test stack once came up with the pre-rewrite app).

## Showing work to Chris
- **Screenshots:** show the occasional interesting one taken anyway while verifying - two or three per round: a new
  screen, a state that is hard to picture (offline, an error), a result that differs from what was decided. Never take
  one just to show him (Chris, 2026-09-18). Screenshots kept as a record of design work go to the private repository
  as each round lands, never into this one.
- **Visual options and comparisons as a Claude artifact**, with the pictures attached as files: Chris cannot open
  local HTML files (Chris, 2026-09-30). An artifact is private until it is shared.
- **Improvement proposals as real prototypes** (Chris, 2026-09-30): several concepts, each a running prototype in its
  own worktree, shot with real data on desktop and phone and set side by side on one comparison page. Only the concept
  he picks is then carried through the app. A panel of judge agents is no proxy for his taste: show him screenshots
  early and let him choose (Chris, 2026-09-24).
- **A design that needs his sign-off** comes with an executive summary that lists only what he has to approve, check
  or answer; each open question names the assumption that stands until he answers (Chris, 2026-09-17). Leave the list
  as a Claude artifact he can read, edit inline and comment on from any device; he answered the rewrite's backend
  sign-off there (2026-09-19).
- **Say what is not done** (Chris, 2026-09-22): a failing test is shown with its output, a skipped step is named - in
  a round's report as in a PR's `Checked`.

## What needs Chris's word
- Merging a PR (`/pr-merge` is that word for one PR); rewriting pushed history.
- A change to a recorded decision (an ADR), to the data model or to the agreed scope: agreed with him before it is
  built, and his answers go into the ADR (Chris, 2026-09-16).
- **Production.** Releases reach it through the `Deploy` workflow; a hotfix by hand is the exception
  ([CI and release](ci-and-release.md#deploying-by-hand)). No command runs against the production host, read-only
  inspection included, before Chris has approved the exact command list: every step verbatim (backup, an `rsync` dry
  run listing what `--delete` removes, deploy, log watch) with its consequences, such as a rollback that only goes one
  way. In auto mode the permission classifier refused `rsync` and `ssh` to that host (2026-09-23); hand him the
  approved commands for his own terminal.
- **Devices and cameras are debugged off production** (Chris, 2026-09-24): test hardware is connected to staging or a
  local stack.
- Taking over Chris's own local stack (stopping it so the physical development devices connect to yours), writing to
  a database that holds real data, changing a real account's settings. What a test creates on real data - a share
  link, an alarm rule - is removed again afterwards.
- Switching on comment delivery for a PR; a hook that blocks legitimate work (see below).

## Commits and PR texts
- In English. **Subject:** short and imperative, with the area in front where one fits (`Terp Cam: heal a stale
  paired-camera P2P id instead of blocking`). **Body:** prose saying why - the problem, its cause, what changes - not
  bullet lists of the obvious.
- Chris squash-merges: master's commit is built from the branch's commit messages (and the PR title, when there are
  several), so write each commit for master's history. Issue and PR numbers go into commit messages, never into code
  comments ([AGENTS.md](../../AGENTS.md), Code style).
- **PR description:** what and why first, then sections such as `## Why`, `## What changes`, `## Checked`. `Checked`
  names what was run and seen, and also what was not ("not yet checked in a running stack").
- **Attribution, as master's history shows it:** a commit keeps the trailer the harness adds
  (`Co-Authored-By: Claude ... <noreply@anthropic.com>`; from a web session also a `Claude-Session:` link), a PR
  description its "Generated with Claude Code" line. The squash merge folds the co-authors into one `Co-authored-by:`
  line at the end of master's commit, as on most commits since the rewrite (#134, #136, #137, #140-#143). The ban on
  model names and `Co-Authored-By` lines was the rewrite branch's own rule (#104 carries none) and ended with it.
- **Everything here is public**: code, comments, commit messages and PR texts
  ([ADR 0003](../adr/0003-knowledge-base.md); `.claude/hooks/guard.mjs` checks at the end of every turn and before
  `git push` and `gh pr`). A secret that reached an unpushed commit: rewrite those commits before the first push,
  then read the whole PR diff for collateral edits (a filter over every `.md` once also rewrote an unrelated skill
  file). Keep such values in a git-ignored local file. A secret that was pushed is public: tell Chris.

## Code and documentation
- **No foreign URLs or IPs in the code** (Chris, 2026-09-08): one that is unavoidable comes from an environment
  variable, defaulted in `docker-compose.yaml` ([AGENTS.md](../../AGENTS.md), Configuration). It was said about
  third-party servers; the public endpoints of the notification integrations (Telegram, ntfy) are in the code today.
- **Remove what is obsolete completely**: a field goes from the code, the contract in `shared-types/` and what is
  generated from it, instead of staying as deprecated ("Just remove it", Chris, 2026-07-09). Data still in the
  database is a migration's business; see "keep only what helps" in [ADR 0003](../adr/0003-knowledge-base.md).
- **A configuration sample says what a component has to do, not how one product is configured**: Chris had the nginx
  examples taken out of `.env.sample`, which says what a reverse proxy must pass on (2026-09-30, #124). The nginx
  specifics live in [CI and release](ci-and-release.md#reverse-proxy-in-front-of-the-api).
- **A measurement that contradicts an earlier conclusion** marks that conclusion as retracted, with the evidence,
  instead of deleting it silently (Chris, 2026-09-08).
- **Comments are prose in complete sentences** that say why ([AGENTS.md](../../AGENTS.md), Code style): read the file
  you are editing and match how it comments.
- What goes into `README.md` and what into comments: [CLAUDE.md](../../CLAUDE.md), Documentation.
- **Dead code:** `npx knip@5` in `server/`, `webapp/` and `shared-types/` lists leads, each checked by grep before it
  goes. In use although it reports them:
  - webapp: `*.advanced.tsx` (found by `import.meta.glob`) and what only they import (`ChoiceSheet`, `SheetValues`);
    `src/sw.ts` with the `workbox-*` packages (built by vite-plugin-pwa); `scripts/derive-logo.mjs` and
    `scripts/tabular-digits.py` (run by hand);
  - server: `src/migrations/cli.ts` (run from `package.json`) and what only it imports (`registerV1Models`,
    `documentsCopied`, `migrationFailureText`, `MigrationRunReport`); NestJS providers; `scripts/install-fonts.mjs`
    and `@fontsource/inter` (the server image unpacks the face for the film overlays); `ts-node` and
    `tsconfig-paths` (`nodemon.json` and the integration harness);
  - `@fg2/shared-types` everywhere (imported by subpath). knip cannot read `shared-types/` at all: an export there
    is dead when no file of `server/`, `webapp/` or the package itself names it, which a script over the three
    answers. A shape whose route was never built (`AdminLogPage`) is the contract's to keep until Chris says.
- **Unused catalogue keys and dead CSS classes are found by script, not by a test**: `python3 scripts/unused.py`
  in `webapp/` (`webapp/test/i18n.test.ts` checks date formats only). It also lists a class the source names and
  no module defines, which renders as "undefined". A key counts as used when its full name stands in the source, and also when the
  source builds it: from a prefix (`` t(`home.metric.${metric}`) ``), with a suffix (`` `${side}Often` ``, `…Was`,
  `…Note`, `…Keeps`), as a plural (`_one`, `_other`) or through an i18next context (`_you`); every `message-*`
  key is the firmware's and is looked up by the key a device sends. A class of a CSS module counts as used when
  the binding the module is imported under names it, or indexes by an expression; a class inside `:global(...)`
  belongs to no module.

## Worktrees and parallel agents
- **Agent worktrees are created in the repository of the launching session's working directory.** Launch cloud work
  from the cloud checkout. A workflow once launched from the private checkout put cloud code into the private
  repository's object store; if that happens, check that no commit is shared with the private history, bring the
  commits across, and remove the stray worktrees and branches.
- **A worktree agent can start on a stale commit** (the main checkout's HEAD) rather than the branch tip, and git
  refuses to check out a branch another worktree holds. Brief every worktree agent to `git reset --hard <branch tip>`
  before any work and to commit on its own worktree branch; the lead cherry-picks or fast-forwards.
- **A fresh worktree has no `node_modules`**: `npm ci` in `shared-types/`, `server/` and `webapp/` before any check is
  believed - without it `npx tsc` can report 0 errors for a project it never compiled ([testing](testing.md)). On
  macOS, `cp -cR <checkout>/<pkg>/node_modules <pkg>/node_modules` clones a checkout's in seconds (APFS), valid while
  both `package-lock.json` are the same; the `@fg2/shared-types` link is relative, so it points at the worktree's own
  `shared-types/`.
  `.worktreeinclude` names the git-ignored local files that are copied into a new worktree.
- **Several agents in one worktree**: a red check may be somebody else's half-finished edit. Measure your change on a
  throwaway tree (`git archive HEAD` plus only your files) - never `git stash`, whose stack all worktrees and sessions
  share. Stage and commit by explicit path (a staged `git rm` once landed in another agent's commit), give scratch
  directories unique names (shared ones killed each other's Jest runs), and re-run all checks once the others landed.
- **Parallel slices**: land a scaffold commit first (contract additions, routes, stubs, shared modules) so slices never
  meet in the same files, and give each agent a disjoint file list with a do-not-touch list. A defect that cuts across
  survives in the files an agent may not touch, so each agent reports what it could not fix and the next round routes
  it - or a guarding test pins the known offenders in a list that must keep failing (`NOT_YET` in
  `webapp/test/zone.test.ts`), and whoever fixes one has to delete its line.
- **Merging their work**: seams appear where two agents extended the same import line, shape or test fake; resolve
  them keeping both sides, in a commit naming the seam. Conflicts in the generated contract are regenerated, never
  merged by hand ([CI and release](ci-and-release.md#pull-request-checks)). In the i18n catalogues
  (`webapp/public/assets/i18n/*.json`) each agent edits its own namespace and writes the file by script in its format
  (`json.dumps(d, indent=2, ensure_ascii=False) + "\n"`); conflicts get a three-way JSON merge.
- **After merging, build cold**: `npm ci` and every check before pushing. Each agent's build was green in its own
  worktree while the merged branch failed on two new `@fontsource` packages its `node_modules` predated. A dev server
  that keeps running needs the reinstall too, or it serves fallback fonts.
- **Never get round a hook or guard**, e.g. by writing through the shell what Edit was refused. A session hook refuses
  Edit/Write into another session's worktree: launch the agent with its working directory inside its own worktree. If
  a hook blocks legitimate work, tell Chris.
- **Brief agents never to print an environment**: no bare `env`, `set` or `export`, no `docker inspect` of a
  container's variables, no `cat .env`. The session's shell carries tokens and `.env` real credentials, and whatever a
  command prints stays in the agent's transcript; an auditor's test command printed the whole environment that way
  (2026-12-22). Name the variables wanted instead (`grep -oE '^[A-Z_]+' .env` lists names without values).
- **The fix of a security hole is an ordinary PR with neutral wording** (Chris, 2026-12-22; he deploys soon after
  merging): commit, PR and `docs/` say what is checked now, not how the hole could be used. One that has no fix yet is
  reported to Chris directly and not described here.
- **An agent that checks security findings can be stopped by the model's safeguards** (a `[cyber]` API error, the
  agent's work lost; 2026-12-22). Give findings about security an agent of their own, apart from ordinary data and
  regulation findings, so that a stop costs only those. Do not reword the task to get past it: report the findings as
  not independently checked and let Chris decide who checks them.
- **Sub-agents inherit the session's model**: launch them without a model override, at a reasoning effort that fits
  the task (Chris, 2026-09-17 and 2026-09-24). `model: "opus"` resolves to whatever the account maps that alias to -
  on 2026-09-24 an older model, whose weekly limit stopped six fix agents mid-work; those that had committed each
  finding as they went could be finished from their worktrees.
- **Cleaning up**: worktrees pile up under `.claude/worktrees/` (git-ignored; tens of GB after a day of rounds). Remove
  one only when each of its commits is on the target branch (same patch-id and subject), its untracked files match the
  main checkout's, and its simulators and dev servers are stopped by PID; keep one whose commits match nothing until
  someone confirms. `.claude/skills/`, `.claude/hooks/`, `.claude/rules/` and `.claude/settings.json` are tracked and
  must survive a cleanup; `.claude/launch.json` describes one machine's preview server and is never committed.
- **A throwaway merge teaches git its resolutions.** `rerere` is on in the main checkout's config and its memory
  (`rr-cache` in the shared `.git`) belongs to all worktrees, so a quick "ours" in a trial merge is applied again,
  silently, when the same conflict comes up in the real one. Do trial merges with
  `git -c rerere.enabled=false merge ...` and the same switch on the commit that ends them.
- **Many PRs that touch each other are first merged together locally** (the audit session, 2026-12-22), on a branch that
  is never pushed, one merge commit per PR in the planned order, with the whole suites on the result. That finds the
  faults that exist only in the sum - git merges them without a conflict - and resolves every conflict once. When a
  PR's turn comes and `git diff origin/master <local commit of the step before>` is empty, its resolved tree can be
  taken over: on the PR's branch `git merge --no-commit --no-ff origin/master`, then
  `git read-tree -u --reset <local commit of its step>`, commit, push. If the diff is not empty, something else landed
  on `master`: merge that into the local branch first, or the PR would silently take it out again.
- **Squash merges make a stacked PR conflict more**: git no longer knows that its base is in, so the base's files
  conflict as well. The takeover above avoids resolving them.

## Background
- The history starts on 2025-10-28 with the original developer's public release of the Plantalytix stack; Chris
  maintains it since. Names such as `fg2`, `fg_*` and `plantalytix` were inherited, not designed here
  ([NOTICE](../../NOTICE)).
- The license is Apache-2.0, and contributions come under it without a separate agreement
  ([README](../../README.md#license)).
