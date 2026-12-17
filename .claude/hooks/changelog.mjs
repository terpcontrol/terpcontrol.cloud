#!/usr/bin/env node
// Stop hook: a branch that changes what a grower meets ends its turn with a change note in changelog/, because
// that note is what the release hands to the growers (changelog/README.md). scripts/changelog.mjs decides; this
// sends the agent back once with what it said.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
if (input.stop_hook_active) process.exit(0);

const dir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
try {
  execFileSync('git', ['rev-parse', '--verify', '--quiet', 'origin/master'], { cwd: dir, stdio: 'ignore' });
} catch {
  process.exit(0);
}

try {
  execFileSync('node', ['scripts/changelog.mjs', 'require', '--base', 'origin/master'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
} catch (error) {
  const said = String(error.stderr || '').trim();
  if (!said) process.exit(0);
  console.log(JSON.stringify({ decision: 'block', reason: `${said}\nRead changelog/README.md first. This check asks once per turn.` }));
}
