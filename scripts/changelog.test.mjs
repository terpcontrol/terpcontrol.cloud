// The note rules the required check, the firmware release and the server image rely on, tried on a repository of
// their own: `node --test scripts/changelog.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'changelog.mjs');

const repository = () => {
  const root = mkdtempSync(join(tmpdir(), 'changelog-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'changelog'));
  copyFileSync(SCRIPT, join(root, 'scripts', 'changelog.mjs'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'master');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const run = (...args) => spawnSync('node', ['scripts/changelog.mjs', ...args], { cwd: root, encoding: 'utf8' });
  write('README.md', 'x');
  commit('start');
  return { root, git, write, commit, run, done: () => rmSync(root, { recursive: true, force: true }) };
};

const note = (front, text = 'Something a grower notices.') => `---\n${front}\n---\n${text}\n`;

test('a branch that changes the firmware or the app needs a note; tests and docs do not', () => {
  const repo = repository();
  try {
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('docs/x.md', 'docs');
    assert.equal(repo.run('require', '--base', 'master').status, 0);
    repo.write('firmware/src/main.cpp', 'code');
    assert.equal(repo.run('require', '--base', 'master').status, 1);
    repo.write('changelog/main.md', note('area: firmware\ndevices: all\ntype: fixed'));
    assert.equal(repo.run('require', '--base', 'master').status, 0);
  } finally {
    repo.done();
  }
});

test('a dated firmware note keeps its words once dated, and may be given a missing device type', () => {
  const repo = repository();
  try {
    const dated = 'area: firmware\ndevices: fridge\ntype: fixed\ndate: 2026-12-10T12:00:00+01:00\ncommit: abcdef1';
    repo.write('changelog/dated.md', note(dated));
    repo.commit('dated');
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('changelog/dated.md', note(dated.replace('devices: fridge', 'devices: fridge, plug')));
    assert.equal(repo.run('require', '--base', 'master').status, 0);
    repo.write('changelog/dated.md', note(dated, 'Other words.'));
    assert.equal(repo.run('require', '--base', 'master').status, 1);
    repo.write('changelog/dated.md', note('area: firmware\ndevices: fridge\ntype: fixed', 'Other words.'));
    assert.equal(repo.run('require', '--base', 'master').status, 0);
  } finally {
    repo.done();
  }
});

test('a release collects the notes added or edited in its range per device type - a renamed one as new - and no dated or internal ones', () => {
  const repo = repository();
  try {
    repo.write('changelog/old.md', note('area: firmware\ndevices: all\ntype: fixed'));
    const from = repo.commit('old');
    repo.write('changelog/new.md', note('area: firmware\ndevices: plug\ntype: new'));
    repo.write('changelog/quiet.md', note('area: firmware\ndevices: all\ntype: internal'));
    repo.write('changelog/dated.md', note('area: firmware\ndevices: all\ntype: fixed\ndate: 2026-12-10T12:00:00+01:00\ncommit: abcdef1'));
    repo.write('changelog/app.md', note('area: app\ntype: new'));
    renameSync(join(repo.root, 'changelog/old.md'), join(repo.root, 'changelog/renamed.md'));
    const to = repo.commit('range');
    const byDevice = JSON.parse(repo.run('firmware', '--from', from, '--to', to).stdout);
    assert.deepEqual(byDevice.plug.map((one) => one.id).sort(), ['new', 'renamed']);
    assert.deepEqual(byDevice.fridge.map((one) => one.id), ['renamed']);
  } finally {
    repo.done();
  }
});

test('the server image bundles every note: dated firmware notes with their commits, internal ones to take back', () => {
  const repo = repository();
  try {
    repo.write('changelog/app.md', note('area: app\ntype: new'));
    repo.write('changelog/fw.md', note('area: firmware\ndevices: all\ntype: fixed'));
    repo.write('changelog/dated.md', note('area: firmware\ndevices: fridge\ntype: fixed\ndate: 2026-12-10T12:00:00+01:00\ncommit: abcdef1, 1234567'));
    repo.write('changelog/quiet.md', note('area: app\ntype: internal'));
    const bundled = JSON.parse(repo.run('bundle').stdout);
    // Undated firmware notes too: they give builds their device types.
    assert.deepEqual(bundled.map((one) => one.id).sort(), ['app', 'dated', 'fw', 'quiet']);
    assert.equal(bundled.find((one) => one.id === 'quiet').type, 'internal');
    assert.deepEqual(bundled.find((one) => one.id === 'dated').commits, ['abcdef1', '1234567']);
  } finally {
    repo.done();
  }
});

test('smart sockets are not the Plantalytix Socket, which only a note for it alone names', () => {
  const repo = repository();
  try {
    repo.write('changelog/socket.md', note('area: firmware\ndevices: fridge, plug\ntype: fixed', 'A smart socket that does not answer is said once.'));
    assert.match(repo.run('check').stderr, /smart sockets are the Tasmota plugs/);
    repo.write('changelog/socket.md', note('area: firmware\ndevices: plug\ntype: changed', 'The "Exhaust" socket follows the\ndehumidifier.'));
    assert.match(repo.run('check').stderr, /smart sockets are the Tasmota plugs/);
    repo.write('changelog/socket.md', note('area: firmware\ndevices: fridge, controller\ntype: fixed', 'A smart socket that does not answer is said once.'));
    assert.equal(repo.run('check').status, 0);
    repo.write('changelog/old.md', note('area: firmware\ndevices: all\ntype: fixed', 'The Plantalytix Socket and every other device restart less.'));
    assert.match(repo.run('check').stderr, /only a note for the Plantalytix Socket alone/);
    repo.write('changelog/old.md', note('area: firmware\ndevices: plug\ntype: fixed', 'The Plantalytix Socket keeps its schedule.'));
    assert.equal(repo.run('check').status, 0);
  } finally {
    repo.done();
  }
});

test('a note dated ahead does not parse', () => {
  const repo = repository();
  try {
    repo.write('changelog/ahead.md', note('area: app\ntype: new\ndate: 2099-01-01T00:00:00+01:00'));
    assert.equal(repo.run('check').status, 1);
  } finally {
    repo.done();
  }
});
