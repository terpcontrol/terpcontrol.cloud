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

const ON_A_TERMINAL = `import os, pty, subprocess, sys
ours, theirs = pty.openpty()
subprocess.call(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=theirs, stderr=theirs)
os.write(theirs, b'.')
sys.stdout.write(os.read(ours, 65536).decode())`;

/**
 * Runs a script with an env file holding `line`, on a host where the containers hold `container` (a value per variable
 * of the container, or none), the volume of project `project` exists or none, and compose itself reads `compose` out of
 * the line. `terminal` gives it one to write to.
 */
const run = (line, { script = ['up.sh'], container = {}, project = 'folder', compose = '', env = {}, terminal = false } = {}) => {
  const calls = join(dir, 'calls');
  rmSync(calls, { force: true });
  writeFileSync(join(dir, 'container'), Object.entries(container).map(([name, value]) => `${name}=${value}\n`).join(''));
  writeFileSync(join(dir, 'compose'), `${line.split('=')[0]}=${compose}\n`);
  executable(
    'docker',
    `echo "$*" >> '${calls}'
p="\${COMPOSE_PROJECT_NAME:-folder}"
case "$*" in
  *'ps -aq'*) [ ! -s '${dir}/container' ] || echo id ;;
  *'ps -q'*) echo id ;;
  inspect*) cat '${dir}/container' ;;
  *'config --environment') cat '${dir}/compose' ;;
  *config) printf "networks:\\n  mongodata:\\n    name: no\\nvolumes:\\n  influxdata:\\n    name: \${p}_influx\\n  mongodata:\\n    name: \${p}_mongo\\n" ;;
  'volume inspect ${project}_'*) ;;
  compose*' exec '*) exit 1 ;;
  compose*) ;;
  *) exit 1 ;;
esac`,
  );
  writeFileSync(ENV_FILE, `${line}\n`);
  const command = ['/bin/bash', join(ROOT, script[0]), ...script.slice(1)];
  if (terminal) command.unshift('python3', '-c', ON_A_TERMINAL);
  const { stdout, stderr } = spawnSync(command[0], command.slice(1), {
    env: { PATH, TERPCONTROL_ENV_FILE: ENV_FILE, ...env },
    encoding: 'utf8',
  });
  const said = stdout + stderr;
  return { stopped: said.includes('Nothing was changed'), pulled: readFileSync(calls, 'utf8').includes(' pull'), said };
};

const PASSWORD = 'MONGO_INITDB_ROOT_PASSWORD';
const SIMPLE = /only what stands before the first blank, without quotes and backslashes/;
const CHECKED = { DATABASE_VALUES_CHECKED: '1' };

// A line, what the earlier scripts made of it, and whether the simple rule leads back there.
for (const [line, value, simple] of [
  ['MONGODB_ADMINPASSWORD="my secret"', 'my', true],
  ['MONGODB_ADMINPASSWORD=my secret', 'my', true],
  [String.raw`MONGODB_ADMINPASSWORD=my\secret`, 'mysecret', true],
  ['MONGODB_ADMINPASSWORD=my"sec"ret', 'mysecret', true],
  [String.raw`MONGODB_ADMINPASSWORD=my\\secret`, String.raw`my\secret`, false],
  [String.raw`MONGODB_ADMINPASSWORD="my\sec ret"`, String.raw`my\sec`, false],
]) {
  test(`up.sh stops at ${line} when MongoDB was set up with less of it`, () => {
    for (const container of [{ [PASSWORD]: value }, {}]) {
      const { stopped, pulled, said } = run(line, { container });
      assert.ok(stopped && !pulled, said);
      assert.match(said, /MONGODB_ADMINPASSWORD/);
      // A log may be public: neither the value nor how it is written.
      assert.doesNotMatch(said, /secret|my|blank|CHECKED/);

      const shown = run(line, { container, terminal: true });
      assert.ok(shown.stopped && !shown.pulled, shown.said);
      assert.doesNotMatch(shown.said, /secret|my/);
      assert.equal(SIMPLE.test(shown.said), simple);
      // Going on is offered, and possible, only where nothing tells what the database has.
      const known = PASSWORD in container;
      assert.equal(shown.said.includes('DATABASE_VALUES_CHECKED=1'), !known);
      assert.equal(run(line, { container, env: CHECKED }).pulled, !known);
    }
    for (const written of [simple ? value : `'${value}'`]) {
      assert.ok(run(`MONGODB_ADMINPASSWORD=${written}`, { container: { [PASSWORD]: value } }).pulled);
    }
  });

  test(`up.sh goes on at ${line} without a volume, or when MongoDB has all of it`, () => {
    const whole = line.slice(line.indexOf('=') + 1).replace(/^"(.*)"$/, '$1');
    assert.ok(run(line, { project: 'none' }).pulled);
    assert.ok(run(line, { container: { [PASSWORD]: whole } }).pulled);
    assert.ok(run(line, { container: { [PASSWORD]: 'changed since' } }).pulled);
  });
}

test('up.sh goes on where nothing is read differently, or no database is concerned', () => {
  const other = { [PASSWORD]: 'other', DOCKER_INFLUXDB_INIT_ORG: 'other', DOCKER_INFLUXDB_INIT_PASSWORD: 'long' };
  for (const line of [
    'MONGODB_ADMINPASSWORD=secret',
    'MONGODB_ADMINPASSWORD="p@s/s:w%rd"',
    'MONGODB_ADMINPASSWORD=secret\r\nMONGODB_DATABASE="db"\r',
    "INFLUXDB_ORG='org'",
    'INFLUXDB_PASSWORD="long pass word"',
  ]) {
    for (const container of [{}, other]) assert.ok(run(line, { container }).pulled, line);
  }
  assert.ok(run('MONGODB_ADMINPASSWORD="my secret"', { script: ['up.sh', 'webapp'] }).pulled);
  assert.ok(!run('MONGODB_ADMINPASSWORD="my secret"', { script: ['up.sh', 'server'] }).pulled);
});

test('up.sh stops at a value compose read for itself, because an apostrophe kept the scripts from loading the file', () => {
  const line = "MONGODB_ADMINPASSWORD=se$cret\nSMTP_SENDER=it's";
  assert.ok(run(line, { container: { [PASSWORD]: 'se' }, compose: 'se' }).stopped);
});

test('up.sh does not start a second stack when DOCKER_COMPOSE_NAME takes effect for the first time', () => {
  const line = "DOCKER_COMPOSE_NAME=named\nSMTP_SENDER=it's";
  const { pulled, said } = run(line);
  assert.ok(!pulled);
  assert.match(said, /DOCKER_COMPOSE_NAME .* empty stack beside/);
  assert.match(said, /belongs to that stack, take the line out.* new stack, .*DATABASE_VALUES_CHECKED=1/);
  assert.ok(run(line, { env: CHECKED }).pulled);
  assert.ok(run(line, { project: 'named' }).pulled);
  assert.ok(run(line, { project: 'none' }).pulled);
  assert.ok(run('DOCKER_COMPOSE_NAME=named').pulled);
});

test('backup.sh stops only for what it uses, and says that there is no backup', () => {
  const backup = (line, ...args) => run(line, { script: ['backup.sh', ...args], env: { BACKUP_FILENAME: join(dir, 'b') } });
  const { stopped, said } = backup('INFLUXDB_TOKEN="my token"');
  assert.ok(stopped);
  assert.match(said, /BACKUP FAILED/);
  assert.ok(!backup('INFLUXDB_TOKEN="my token"', 'mongo').stopped);
  assert.ok(!backup('INFLUXDB_ORG="my org"').stopped);
  assert.ok(!backup('MONGODB_DATABASE="my db"').stopped);
  assert.ok(backup('MONGODB_ADMINPASSWORD="my secret"', 'mongo').stopped);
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
