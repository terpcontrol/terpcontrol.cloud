// What the shell scripts make of an env file, when they stop because a database was set up with an earlier reading of it,
// what restore.sh asks of the databases, and the MongoDB health check on an image with the old shell - with stand-ins for
// docker and mongo: `node --test scripts/env-and-restore.test.mjs`.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'scripts-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const ENV_FILE = join(dir, 'env');
const PATH = `${dir}:/usr/bin:/bin`;
const executable = (name, body) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

/** The variable `name` as a script sees it after loading an env file with this text. */
const load = (shell, text, name = 'VALUE') => {
  writeFileSync(ENV_FILE, text);
  const script = `set -eu; . "${ROOT}/scripts/load-env.sh"; terpcontrol_load_env; printf '%s' "\${${name}-unset}"`;
  return spawnSync(shell, ['-c', script], { env: { PATH, TERPCONTROL_ENV_FILE: ENV_FILE }, encoding: 'utf8' });
};

// sh is dash on Linux and bash 3.2 on macOS.
for (const shell of ['sh', 'bash']) {
  const readings = [
    ['VALUE=plain', 'plain'],
    ['VALUE=', ''],
    ['VALUE=""', ''],
    ['VALUE="Terp Control <noreply@example.test>"', 'Terp Control <noreply@example.test>'],
    ['VALUE=Terp Control', 'Terp Control'],
    [`VALUE=don't`, `don't`],
    [`VALUE="don't"`, `don't`],
    [`VALUE='say "hi" $HOME'`, 'say "hi" $HOME'],
    ['VALUE=pa@ss/w:o%rd$1`*', 'pa@ss/w:o%rd$1`*'],
    ['VALUE=YWJj==', 'YWJj=='],
    ['VALUE=a#b # a comment', 'a#b'],
    ['VALUE="a # b" # a "comment"', 'a # b'],
    ['VALUE="a"#c', 'a'],
    ['VALUE="a" b', 'a'],
    [String.raw`VALUE="my\"secret"`, 'my"secret'],
    [String.raw`VALUE='my\'secret'`, "my'secret"],
    [String.raw`VALUE="a\\" # c`, String.raw`a\\`],
    [String.raw`VALUE=a\b`, String.raw`a\b`],
    ['VALUE =plain', 'plain'],
    ['  export VALUE=plain  \r', 'plain'],
    ['export   VALUE=plain', 'plain'],
    ['export\tVALUE=plain', 'plain'],
    ['# VALUE=no', 'unset'],
    ['VALUE', 'unset'],
    ['VALUE \t', 'unset'],
    [`CUSTOM_SCRIPT_TAG="<script src='x'></script>"\nVALUE=after`, 'after'],
  ];
  for (const [line, expected] of readings) {
    test(`${shell} reads ${JSON.stringify(line)}`, () => {
      for (const text of [line, `${line}\nOTHER=1\n`]) {
        const { status, stdout, stderr } = load(shell, text);
        assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: expected, stderr: '' });
      }
    });
  }

  for (const line of ['VALUE="secret', String.raw`VALUE="secret\"`, 'VALUE="secret"b"', 'not a variable=secret', 'secret text']) {
    test(`${shell} stops at ${JSON.stringify(line)} and names the line, not its text`, () => {
      const { status, stdout, stderr } = load(shell, `A=1\n${line}\n`);
      assert.notEqual(status, 0);
      assert.equal(stdout, '');
      assert.match(stderr, /line 2 of/);
      assert.match(stderr, /has to be on one line/);
      assert.doesNotMatch(stderr, /secret/);
    });
  }
}

/**
 * Runs up.sh with an env file holding `line`, on a host where the containers hold `container` (a value per variable of
 * the container, or none), the volumes exist or not, and compose itself reads `compose` out of the line.
 */
const update = (line, { container = {}, volume = true, compose = '', env = {} } = {}) => {
  const calls = join(dir, 'calls');
  rmSync(calls, { force: true });
  writeFileSync(join(dir, 'container'), Object.entries(container).map(([name, value]) => `${name}=${value}\n`).join(''));
  writeFileSync(join(dir, 'compose'), `${line.split('=')[0]}=${compose}\n`);
  executable(
    'docker',
    `echo "$*" >> '${calls}'
case "$*" in
  *'ps -aq'*) [ ! -s '${dir}/container' ] || echo id ;;
  inspect*) cat '${dir}/container' ;;
  *'config --environment') cat '${dir}/compose' ;;
  *config) printf 'networks:\\n  mongodata:\\n    name: no\\nvolumes:\\n  influxdata:\\n    name: p_influx\\n  mongodata:\\n    name: p_mongo\\n' ;;
  'volume inspect p_mongo' | 'volume inspect p_influx') exit ${volume ? 0 : 1} ;;
  *' pull server') ;;
  compose*) ;;
  *) exit 1 ;;
esac`,
  );
  writeFileSync(ENV_FILE, `${line}\n`);
  const { status, stderr } = spawnSync('/bin/bash', [join(ROOT, 'up.sh'), 'server'], {
    env: { PATH, TERPCONTROL_ENV_FILE: ENV_FILE, ...env },
    encoding: 'utf8',
  });
  const updated = readFileSync(calls, 'utf8').includes(' pull ');
  assert.equal(status === 0, updated, stderr);
  return { updated, stderr };
};

const PASSWORD = 'MONGO_INITDB_ROOT_PASSWORD';
const earlier = [
  // The line, what the earlier scripts made of it, how to keep that, and the line written so.
  ['MONGODB_ADMINPASSWORD="my secret"', 'my', /without the quotes around the value, only up to its first blank\./, 'my'],
  ['MONGODB_ADMINPASSWORD=my secret', 'my', /only up to its first blank\./, 'my'],
  [String.raw`MONGODB_ADMINPASSWORD=my\secret`, 'mysecret', /without its backslashes\./, 'mysecret'],
  ['MONGODB_ADMINPASSWORD=my"sec"ret', 'mysecret', /without the quotes inside it\./, 'mysecret'],
  [String.raw`MONGODB_ADMINPASSWORD="my\sec ret"`, String.raw`my\sec`, /only up to its first blank\./, String.raw`my\sec`],
];
for (const [line, value, advice, rewritten] of earlier) {
  test(`up.sh stops at ${line} when MongoDB was set up with less of it`, () => {
    for (const host of [{ container: { [PASSWORD]: value } }, {}]) {
      const { updated, stderr } = update(line, host);
      assert.equal(updated, false);
      assert.match(stderr, /MONGODB_ADMINPASSWORD/);
      assert.match(stderr, advice);
      assert.doesNotMatch(stderr, /secret|my/);
      assert.ok(update(line, { ...host, env: { DATABASE_VALUES_CHECKED: '1' } }).updated);
    }
    assert.ok(update(`MONGODB_ADMINPASSWORD=${rewritten}`, { container: { [PASSWORD]: value } }).updated);
  });

  test(`up.sh goes on at ${line} without a volume, or when MongoDB has all of it`, () => {
    assert.ok(update(line, { volume: false }).updated);
    const whole = line.slice(line.indexOf('=') + 1).replace(/^"(.*)"$/, '$1');
    assert.ok(update(line, { container: { [PASSWORD]: whole } }).updated);
    assert.ok(update(line, { container: { [PASSWORD]: 'changed since' } }).updated);
  });
}

test('up.sh goes on with plain values, whatever the containers hold', () => {
  for (const line of ['MONGODB_ADMINPASSWORD=secret', 'MONGODB_ADMINPASSWORD="p@s/s:w%rd"', "INFLUXDB_ORG='org'"]) {
    assert.ok(update(line).updated);
    assert.ok(update(line, { container: { [PASSWORD]: 'other', DOCKER_INFLUXDB_INIT_ORG: 'other' } }).updated);
  }
});

test('up.sh stops at an InfluxDB organisation that was cut at its blank', () => {
  const { updated, stderr } = update('INFLUXDB_ORG="my org"', { container: { DOCKER_INFLUXDB_INIT_ORG: 'my' } });
  assert.equal(updated, false);
  assert.match(stderr, /INFLUXDB_ORG .*\n.*InfluxDB data/);
});

test('up.sh stops at a value compose read for itself, because an apostrophe kept the scripts from loading the file', () => {
  const line = "MONGODB_ADMINPASSWORD=se$cret\nSMTP_SENDER=it's";
  const { updated, stderr } = update(line, { container: { [PASSWORD]: 'se' }, compose: 'se' });
  assert.equal(updated, false);
  assert.match(stderr, /what docker compose made of it/);
});

/** Runs restore.sh and returns its outcome with every argument docker was given, a line each. */
const restore = (...files) => {
  const calls = join(dir, 'calls');
  rmSync(calls, { force: true });
  executable('docker', `printf '%s\\n' "$@" >> '${calls}'\ncase "$*" in *'ps -q'*) echo container ;; esac`);
  const password = `p@s/s:w%rd 'x`;
  writeFileSync(ENV_FILE, `MONGODB_ADMINUSERNAME=admin\nMONGODB_DATABASE=db\nMONGODB_ADMINPASSWORD="${password}"\n`);
  for (const file of files) writeFileSync(join(dir, file), '');
  const env = { PATH, TERPCONTROL_ENV_FILE: ENV_FILE, INFLUXDB_TOKEN: 't', INFLUXDB_BUCKET: 'b', INFLUXDB_ORG: 'o' };
  const { status, stderr } = spawnSync('bash', [join(ROOT, 'restore.sh'), join(dir, 'backup')], { env, encoding: 'utf8' });
  for (const file of files) rmSync(join(dir, file));
  return { status, stderr, password, args: existsSync(calls) ? readFileSync(calls, 'utf8').split('\n') : [] };
};

test('restore.sh hands MongoDB the password as it is', () => {
  const { status, password, args } = restore('backup.mongodump', 'backup.influxdump');
  assert.equal(status, 0);
  assert.ok(args.includes(`--password=${password}`));
  assert.ok(!args.some((arg) => arg.startsWith('mongodb://')));
});

test('restore.sh touches no database when one of the two files is missing', () => {
  const { status, stderr, args } = restore('backup.mongodump');
  assert.notEqual(status, 0);
  assert.match(stderr, /backup\.influxdump does not exist/);
  assert.ok(!args.includes('mongorestore') && !args.includes('cp'));
});

for (const shell of ['mongosh', 'mongo']) {
  test(`the MongoDB health check asks an image that has ${shell}`, () => {
    const check = readFileSync(join(ROOT, 'docker-compose.yaml'), 'utf8').match(/\['CMD-SHELL', '(.*--host mongodb.*)'\]/)[1];
    executable(shell, 'echo "$@"');
    const { status, stdout } = spawnSync('/bin/sh', ['-c', check.replaceAll('$$', '$')], { env: { PATH: dir }, encoding: 'utf8' });
    rmSync(join(dir, shell));
    assert.equal(status, 0);
    assert.match(stdout, /ping/);
  });
}
