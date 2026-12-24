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

const NOTICED = 'Something a grower notices.';
const note = (front, text = NOTICED, { de = `Deutsch: ${text}`, es = `Español: ${text}` } = {}) =>
  `---\n${front}\n---\n${text}\n${de && `\n## de\n${de}\n`}${es && `\n## es\n${es}\n`}`;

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

test('a note is there in every language, its action too; an internal one needs none', () => {
  const repo = repository();
  try {
    const refused = (text, said) => {
      repo.write('changelog/one.md', text);
      const { status, stderr } = repo.run('check');
      assert.equal(status, 1);
      assert.match(stderr, said);
    };
    const front = 'area: app\ntype: new';
    refused(note(front, NOTICED, { es: '' }), /the text in "es" is missing/);
    refused(note(front, NOTICED, { de: NOTICED }), /under "## de" is the English one/);
    refused(`${note(front)}\n## fr\nBonjour.\n`, /"## fr" is no language of the app/);
    refused(note(`${front}\naction: Restart it.\naction.de: Starte es neu.`), /action\.es is missing/);
    repo.write('changelog/one.md', note(`${front}\naction: Restart it.\naction.de: Starte es neu.\naction.es: Reinícialo.`));
    repo.write('changelog/quiet.md', note('area: app\ntype: internal', NOTICED, { de: '', es: '' }));
    assert.equal(repo.run('check').status, 0);
    const [one, quiet] = JSON.parse(repo.run('bundle').stdout);
    assert.equal(one.text, NOTICED);
    assert.deepEqual(one.translations, {
      de: { text: `Deutsch: ${NOTICED}`, action: 'Starte es neu.' },
      es: { text: `Español: ${NOTICED}`, action: 'Reinícialo.' },
    });
    assert.deepEqual(quiet.translations, {});

    // A language the app learns is asked of the notes.
    for (const language of ['en', 'de', 'es', 'fr']) repo.write(`webapp/public/assets/i18n/${language}.json`, '{}');
    assert.match(repo.run('check').stderr, /the app speaks fr/);
  } finally {
    repo.done();
  }
});

test('English that changes takes its translations along, also when it was reworked on the same branch', () => {
  const repo = repository();
  try {
    const front = 'area: app\ntype: new';
    const requires = () => repo.run('require', '--base', 'master');
    repo.write('changelog/old.md', note(front, 'Said once.', { de: 'Einmal gesagt.', es: 'Dicho una vez.' }));
    repo.commit('old');
    repo.git('checkout', '-q', '-b', 'feature');

    repo.write('changelog/old.md', note(front, 'Said twice.', { de: 'Zweimal gesagt.', es: 'Dicho una vez.' }));
    assert.equal(requires().status, 1);
    assert.match(requires().stderr, /old\.md: es\n/);
    repo.write('changelog/old.md', note(front, 'Said twice.', { de: 'Zweimal gesagt.', es: 'Dicho dos veces.' }));
    assert.equal(requires().status, 0);
    repo.write('changelog/old.md', note(front, 'Said, once!', { de: 'Einmal gesagt.', es: 'Dicho una vez.' }));
    assert.equal(requires().status, 0, 'a comma asks for no translation');

    repo.write('changelog/new.md', note(front, 'First words.', { de: 'Erste Worte.', es: 'Primeras palabras.' }));
    repo.commit('new');
    repo.write('changelog/new.md', note(front, 'Other words.', { de: 'Erste Worte.', es: 'Primeras palabras.' }));
    assert.match(requires().stderr, /new\.md: de, es\n/);
    repo.commit('reworked in English only');
    assert.match(requires().stderr, /new\.md: de, es\n/);
    repo.write('changelog/new.md', note(front, 'First words.', { de: 'Erste Worte.', es: 'Primeras palabras.' }));
    assert.equal(requires().status, 0, 'English taken back finds its translations as they were');
  } finally {
    repo.done();
  }
});

test('a better translation is no change note of a branch, and no news of a build', () => {
  const repo = repository();
  try {
    const front = 'area: firmware\ndevices: all\ntype: fixed';
    // As notes were before they had translations.
    repo.write('changelog/old.md', note(front, NOTICED, { de: '', es: '' }));
    const from = repo.commit('old');
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('changelog/old.md', note(front));
    assert.equal(repo.run('require', '--base', 'master').status, 0);
    repo.write('firmware/src/main.cpp', 'code');
    assert.match(repo.run('require', '--base', 'master').stderr, /adds no change note/);

    repo.write('changelog/new.md', note(front, 'New.'));
    const to = repo.commit('translated');
    const collected = (...args) => JSON.parse(repo.run('firmware', '--from', from, '--to', to, ...args).stdout).fridge;
    assert.deepEqual(collected().map((one) => one.id), ['new']);
    assert.equal(collected()[0].translations.de.text, 'Deutsch: New.');
    assert.equal('translations' in collected('--english')[0], false);
  } finally {
    repo.done();
  }
});

test('a release and the server image take a note whose translation is missing, in English', () => {
  const repo = repository();
  try {
    const from = repo.commit('before');
    repo.write('changelog/half.md', note('area: firmware, app\ndevices: all\ntype: new', NOTICED, { es: '' }));
    const to = repo.commit('half');
    assert.equal(repo.run('check').status, 1);
    assert.deepEqual(Object.keys(JSON.parse(repo.run('bundle').stdout)[0].translations), ['de']);
    assert.deepEqual(Object.keys(JSON.parse(repo.run('firmware', '--from', from, '--to', to).stdout).fan[0].translations), ['de']);
  } finally {
    repo.done();
  }
});
