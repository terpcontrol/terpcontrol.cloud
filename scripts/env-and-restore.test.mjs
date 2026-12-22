// What the shell scripts make of an env file, what restore.sh asks of the databases, and the MongoDB health check on an
// image with the old shell - with stand-ins for docker and mongo: `node --test scripts/env-and-restore.test.mjs`.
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
    ['  export VALUE=plain  \r', 'plain'],
    ['# VALUE=no', 'unset'],
    ['VALUE', 'unset'],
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

  for (const line of ['VALUE="secret', 'not a variable=secret', 'secret text']) {
    test(`${shell} stops at ${JSON.stringify(line)} and names the line, not its text`, () => {
      const { status, stdout, stderr } = load(shell, `A=1\n${line}\n`);
      assert.notEqual(status, 0);
      assert.equal(stdout, '');
      assert.match(stderr, /line 2 of/);
      assert.doesNotMatch(stderr, /secret/);
    });
  }
}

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
