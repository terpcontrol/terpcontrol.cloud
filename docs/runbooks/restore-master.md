---
summary: Putting master back after it was reset or force-pushed by accident, such as with GitHub's "Discard commits" button - finding the lost commit, restoring it under its own hash, and what the push sets off
updated: 2026-12-26
source: the accidental reset of master and its repair, 2026-12-26
---
# Restoring master after an accidental reset

This repository is a GitHub fork of `novazer/fg2`, so its page offers **Sync fork > Discard commits**. That button
force-pushes `master` to the state of the discontinued original, for anyone allowed to bypass the branch rules. On
2026-12-26 it took 338 commits off `master` for four minutes. Nothing is deleted: GitHub still serves the old commit
by its hash, so `master` can go back to exactly where it was, with no merge or revert commit.

Pushing `master` needs Chris's word for that one restore ([development workflow](../knowledge/development-workflow.md)).

1. **Find the lost commit in GitHub's log, not in a local clone** - on 2026-12-26 every local copy was one merge behind:
   ```sh
   gh api 'repos/{owner}/{repo}/activity?ref=refs/heads/master&per_page=5' \
     --jq '.[] | [.timestamp, .activity_type, .before, .after] | @tsv'
   ```
   In the `force_push` row, `before` is the commit to restore (`GOOD`) and `after` the one `master` is on (`BAD`).
2. **Fetch and check it:** `git fetch origin "${GOOD}"`, then `git log "${BAD}..${GOOD}"` (what comes back) and
   `git log "${GOOD}..${BAD}"` (what `master` loses). After "Discard commits" the latter is only the original's own
   history, which `novazer/fg2` keeps. Anything else has to be saved on a branch first.
3. **Push it back.** The lease refuses the push if `master` has moved since:
   ```sh
   git push "--force-with-lease=refs/heads/master:${BAD}" origin "${GOOD}:refs/heads/master"
   ```
   - Keep the braces: zsh reads `$GOOD:refs` as a modifier and mangles the refspec.
   - The rules on `master` refuse a force-push; an account on their bypass list gets through, with a warning.
   - The guard before `git push` compares with the reset `master`, so it reports the whole history as new, once.
     That is harmless only because `GOOD` was fetched from this public repository: push that commit and nothing else.
4. **Check:** `git ls-remote origin refs/heads/master` shows `GOOD`, and no pull request was closed by the reset
   (`gh pr list --state closed`).
5. **Deploys:** the push starts a Deploy run, as every push to `master` does: staging again, then production waiting
   for approval. The Garmin app is built too, because the push spans the whole history; it is only attached to the
   run, nothing is published. Firmware goes by the last release and was skipped on 2026-12-26.
   A run from before the reset may be waiting for the same commit; approve one of them. The reset
   itself runs the workflows of the commit it went to; the original's only build.
6. **Other checkouts** that fetched in between need another `git fetch`; nothing may be merged or pushed from the
   reset `master`.

Leaving the fork network (GitHub: Settings > General > Danger Zone) would take the button away for good. It cannot be
undone; proposed to Chris on 2026-12-26, not decided.
