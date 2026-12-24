#!/usr/bin/env node
// The change notes in changelog/: what a change does for a grower, one file per pull request. This script is
// their one reader - the agent hook and CI check them with it, the firmware release collects them per build with
// it, and the server image bundles the app's with it. The format and how to write a note: changelog/README.md.
//
//   changelog.mjs check                        every note parses and is there in every language of the app
//   changelog.mjs require [--base <ref>]       a branch that changes what a grower meets brings a note, and one
//                                              that changes a note's English changes its translations too
//   changelog.mjs firmware --from <sha> --to <sha> [--english]
//                                              the firmware notes added between two commits, per device type, as
//                                              JSON; --english leaves the translations out
//   changelog.mjs bundle                       every app note in the working tree, and every firmware note
//                                              written after the fact, as JSON (no git needed)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'changelog';
const AREAS = ['firmware', 'app'];
const TYPES = ['new', 'changed', 'fixed', 'removed', 'security', 'internal'];
export const DEVICES = ['fridge', 'controller', 'plug', 'fan', 'light'];
/** The languages a note is translated into: the app's catalogues without English, which `check` holds it to. */
export const TRANSLATED = ['de', 'es'];
const CATALOGUES = 'webapp/public/assets/i18n';
const MAX_TEXT = 400;
// German and Spanish say the same in more letters.
const MAX_TRANSLATION = 560;

// What a grower meets: what a firmware release builds from (deploy.yml's filters) and the app with the server
// behind it. Tests, docs, CI, the repository's scripts and the simulator change nothing they see.
const FIRMWARE_PATHS =
  /^firmware\/(src|src_hwtype|include|lib|boards|scripts)\/|^firmware\/(platformio\.ini|default_|fg_partitions\.csv$|pioenv\.py$)|^fw-buildcontainer\/|^build-fw\.sh$/;
const APP_PATHS =
  /^(webapp\/src|webapp\/public|server\/src|shared-types\/src)\/|^webapp\/(index\.html|nginx\.conf|vite\.config\.ts|package\.json)$|^server\/package\.json$|^docker-compose\.yaml$/;

// As an older commit has it: a note from before translations parses too.
const parsedOr = (id, source) => {
  try {
    return parseNote(id, source, { translated: false });
  } catch {
    return null;
  }
};

const existsAt = (ref, path) => {
  try {
    git('cat-file', '-e', `${ref}:${path}`);
    return true;
  } catch {
    return false;
  }
};

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const oneLine = (text) => text.trim().replace(/\s*\n\s*/g, ' ');

/**
 * A note's id is its file name; the English text follows the front matter, each translation its `## <language>`
 * heading. Only `check` insists on the translations: what a release and the server image read takes a note without
 * (`translated: false`), which is then read in English, rather than fail on it.
 */
export function parseNote(id, source, { translated = true } = {}) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
  if (!match) throw new Error(`${id}: starts with a front matter block between two --- lines`);
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const kv = /^([a-z]+(?:\.[a-z]+)?):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`${id}: "${line}" is not a "key: value" line`);
    fields[kv[1]] = kv[2].trim();
  }
  const list = (value) => (value ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  const area = list(fields.area);
  const devices = list(fields.devices);
  const [english, ...sections] = match[2].split(/^##[ \t]+(.*?)[ \t]*\r?$/m);
  const text = oneLine(english);
  const errors = [];

  for (const key of Object.keys(fields))
    if (!['area', 'devices', 'type', 'important', 'action', 'date', 'commit', ...TRANSLATED.map((language) => `action.${language}`)].includes(key))
      errors.push(`unknown field "${key}"`);
  if (!area.length || area.some((a) => !AREAS.includes(a))) errors.push(`area is ${AREAS.join(' and/or ')}`);
  if (!TYPES.includes(fields.type)) errors.push(`type is one of ${TYPES.join(', ')}`);
  if (fields.important !== undefined && !['true', 'false'].includes(fields.important)) errors.push('important is true or false');
  if (area.includes('firmware') && fields.type !== 'internal') {
    if (!devices.length) errors.push(`a firmware note names its devices: all, or some of ${DEVICES.join(', ')}`);
    if (devices.some((d) => d !== 'all' && !DEVICES.includes(d))) errors.push(`devices are all, or some of ${DEVICES.join(', ')}`);
    // `plug` is the Plantalytix Socket, a device of its own no longer sold. Smart sockets are Tasmota plugs a
    // fridge or controller switches over Wi-Fi; they run no firmware of this repository.
    const some = !devices.includes('all');
    const sockets = /smart[- ]?(socket|plug)s?|tasmota|wi-?fi socket|"?\b(exhaust|humidifier|dehumidifier)"? socket/i;
    if (some && devices.includes('plug') && devices.length < DEVICES.length && sockets.test(text))
      errors.push('smart sockets are the Tasmota plugs a fridge or controller switches: name those devices, not plug (the Plantalytix Socket)');
    if (/plantalytix/i.test(text) && !(devices.length === 1 && devices[0] === 'plug'))
      errors.push('only a note for the Plantalytix Socket alone (devices: plug) names it');
  }
  if (fields.date !== undefined && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(fields.date) || Number.isNaN(Date.parse(fields.date))))
    errors.push('date is the moment the change went live, as git log --format=%cI prints it');
  else if (fields.date !== undefined && Date.parse(fields.date) > Date.now()) errors.push('date is when the change went live, not one to come');
  const commits = list(fields.commit);
  if (fields.commit !== undefined && (!commits.length || commits.some((sha) => !/^[0-9a-f]{7,40}$/.test(sha))))
    errors.push('commit is the sha of the merge commit the change went live with, or several, comma-separated');
  if (fields.date && area.includes('firmware') && fields.type !== 'internal' && !fields.commit)
    errors.push('a firmware note written after the fact names the commit it went live with, which its build is found by');
  if (!text) errors.push('the text below the front matter says what changes for a grower');
  if (text.length > MAX_TEXT) errors.push(`the text is at most ${MAX_TEXT} characters - one or two sentences`);

  const translations = {};
  for (let at = 0; at < sections.length; at += 2) {
    const language = sections[at];
    if (!TRANSLATED.includes(language)) errors.push(`"## ${language}" is no language of the app: ${TRANSLATED.join(', ')}`);
    else if (translations[language]) errors.push(`"## ${language}" stands there twice`);
    else if (oneLine(sections[at + 1])) translations[language] = { text: oneLine(sections[at + 1]), action: fields[`action.${language}`] || null };
  }
  // An internal note is never shown, so nobody has to translate it.
  if (translated && fields.type !== 'internal')
    for (const language of TRANSLATED) {
      const said = translations[language];
      if (!said?.text) errors.push(`the text in "${language}" is missing, under a line "## ${language}"`);
      else if (said.text === text) errors.push(`the text under "## ${language}" is the English one`);
      else if (said.text.length > MAX_TRANSLATION) errors.push(`the text under "## ${language}" is at most ${MAX_TRANSLATION} characters`);
      if (Boolean(fields.action) !== Boolean(fields[`action.${language}`]))
        errors.push(fields.action ? `action.${language} is missing: what to do once is said in every language` : `action.${language} translates no action`);
    }
  if (errors.length) throw new Error(`${id}: ${errors.join('; ')}`);

  return {
    id,
    area,
    devices: devices.includes('all') ? [...DEVICES] : devices,
    type: fields.type,
    important: fields.important === 'true',
    action: fields.action || null,
    text,
    translations,
    date: fields.date ? new Date(fields.date).toISOString() : null,
    commits,
  };
}

/** What a client is given: the fields of the ChangeNote contract. */
const published = ({ id, type, important, action, text, translations }) => ({ id, type, important, action, text, translations });

/** What a note says, in English: a note that says the same is the same news, whatever its translations. */
const said = (note) => JSON.stringify([note.text, note.type, note.important, note.action]);

/**
 * What the server is given: the app's notes, and the firmware notes written after the fact (`date`), which no
 * release carried and the server attaches to the first build of their device types from that moment on.
 */
const bundled = ({ area, devices, date, commits, ...note }) => ({ ...published(note), area, devices, date, commits });

const noteFiles = (names) => names.filter((name) => name.startsWith(`${DIR}/`) && name.endsWith('.md') && !name.endsWith('/README.md'));
const idOf = (path) => path.slice(DIR.length + 1, -3);
const flag = (args, name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

function check() {
  const names = existsSync(join(ROOT, DIR)) ? readdirSync(join(ROOT, DIR)).map((name) => `${DIR}/${name}`) : [];
  const errors = [];
  for (const path of noteFiles(names)) {
    try {
      parseNote(idOf(path), readFileSync(join(ROOT, path), 'utf8'));
    } catch (error) {
      errors.push(error.message);
    }
  }
  // A language the app learns is one the notes have to learn too.
  if (existsSync(join(ROOT, CATALOGUES))) {
    const spoken = readdirSync(join(ROOT, CATALOGUES)).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
    const missing = spoken.filter((language) => language !== 'en' && !TRANSLATED.includes(language));
    if (missing.length) errors.push(`the app speaks ${missing.join(', ')}: add it to TRANSLATED in scripts/changelog.mjs and translate the notes`);
  }
  if (errors.length) {
    console.error(`Change notes that do not parse (format: ${DIR}/README.md):\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`${noteFiles(names).length} change notes parse.`);
}

/** What a translation is made from, without case, punctuation and line breaks: a comma leaves it as good as it was. */
const words = (text) => (text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';

/**
 * The parts of a note - its text, its action - whose English changed on this branch while a translation stayed as it
 * was, as "de" or "es (action)". Read commit by commit, so English reworked after the note was translated on
 * the same branch is seen too; a checkout without the branch's commits (CI's merge) is held against its base alone.
 */
function outdated(path, fork) {
  const commits = git('log', '--reverse', '--format=%H', `${fork}..HEAD`, '--', path).split('\n').filter(Boolean);
  const states = [fork, ...commits]
    .filter((sha) => existsAt(sha, path))
    .map((sha) => parsedOr(idOf(path), git('show', `${sha}:${path}`)))
    .filter(Boolean);
  const now = parsedOr(idOf(path), readFileSync(join(ROOT, path), 'utf8'));
  if (!now || now.type === 'internal' || !states.length) return [];
  const stale = [];
  for (const part of ['text', 'action'])
    for (const language of TRANSLATED) {
      const pair = (note) => [words(note[part]), note.translations[language]?.[part] ?? ''];
      const [english, translation] = pair(now);
      // The newest state whose English was another: a translation still the one of then was not made from today's.
      const pairs = states.map(pair);
      const before = pairs.findLastIndex(([was]) => was !== english);
      // English that came back to what it was finds its translation as it was.
      const again = pairs.slice(0, Math.max(before, 0)).some(([was, its]) => was === english && its === translation);
      if (before >= 0 && translation && pairs[before][1] === translation && !again) stale.push(part === 'text' ? language : `${language} (action)`);
    }
  return stale;
}

/**
 * The files the branch changes against its base, committed or not: the hook runs before anything is committed,
 * CI after. A note the branch only edits counts - a follow-up to a change that already has one.
 */
function requireNote(args) {
  const base = flag(args, '--base') ?? 'origin/master';
  const fork = git('merge-base', base, 'HEAD').trim();
  const changed = new Set(
    [git('diff', '--name-only', fork), git('ls-files', '--others', '--exclude-standard')].join('\n').split('\n').filter(Boolean),
  );
  // A firmware note written after the fact went out with the build of its commit and no release carries it: an edit
  // that keeps `date` would never reach a device.
  // Correcting only where it is attached - `commit`, `devices` - is no new text: the server attaches it where it
  // was missing, and keeping `date` keeps it from being announced again.
  const stale = noteFiles([...changed])
    .filter((path) => existsSync(join(ROOT, path)) && existsAt(fork, path))
    .map((path) => [parsedOr(idOf(path), readFileSync(join(ROOT, path), 'utf8')), parsedOr(idOf(path), git('show', `${fork}:${path}`))])
    .filter(([note, was]) => note && note.date !== null && note.area.includes('firmware') && note.type !== 'internal' && (!was || said(note) !== said(was)))
    .map(([note]) => note);
  if (stale.length) {
    console.error(
      `This branch edits firmware notes written after the fact (${stale.map((note) => note.id).join(', ')}): drop their \`date\` and \`commit\`, so the next release carries the new text (${DIR}/README.md).`,
    );
    process.exit(1);
  }
  const touches = [...changed].filter((path) => FIRMWARE_PATHS.test(path) || APP_PATHS.test(path));
  const edited = noteFiles([...changed]).filter((path) => existsSync(join(ROOT, path)));
  if (edited.length) check();
  const behind = edited.map((path) => [path, outdated(path, fork)]).filter(([, languages]) => languages.length);
  if (behind.length) {
    console.error(
      [
        'The English of these change notes changed and their translations did not:',
        ...behind.map(([path, languages]) => `- ${path}: ${languages.join(', ')}`),
        `Every language says the same: rewrite the translations from the new English (${DIR}/README.md, Languages).`,
      ].join('\n'),
    );
    process.exit(1);
  }
  // A better translation of an older note tells nothing about this branch's change.
  const notes = edited.filter((path) => {
    const was = existsAt(fork, path) ? parsedOr(idOf(path), git('show', `${fork}:${path}`)) : null;
    return !was || said(was) !== said(parsedOr(idOf(path), readFileSync(join(ROOT, path), 'utf8')));
  });
  if (!touches.length || notes.length) return;
  console.error(
    [
      `This branch changes what a grower meets (${touches.slice(0, 5).join(', ')}${touches.length > 5 ? ', ...' : ''}) and adds no change note.`,
      `Add one file ${DIR}/<short-slug>.md as ${DIR}/README.md describes: one or two sentences from the grower's side, in English, ${TRANSLATED.join(' and ')}.`,
      'Only what is notable is told: a change that is small, cosmetic or rare, or only about running a server, gets a note with "type: internal".',
    ].join('\n'),
  );
  process.exit(1);
}

/**
 * The notes added or changed between two commits, for each device type: a build's sha finds its notes this way.
 * One feature is one note, so a later pull request on the same feature edits that note rather than adding one;
 * the edited note comes with the new build as well, as it stands at `to`, and every reader keeps the newest text
 * of a note id once. An edit that leaves what the note says and whom it is for - a translation - is no news and
 * rides along with no build; the server gives it to the builds that have the note (FleetService.giveTranslations).
 */
function firmware(args) {
  const from = flag(args, '--from');
  const to = flag(args, '--to') ?? 'HEAD';
  const added = from
    ? git('diff', '--name-only', '--no-renames', '--diff-filter=AM', `${from}..${to}`, '--', DIR).split('\n')
    : git('ls-tree', '-r', '--name-only', to, '--', DIR).split('\n');
  const same = (note, was) => was && said(note) === said(was) && String(note.area) === String(was.area) && String(note.devices) === String(was.devices) && note.date === was.date;
  const notes = noteFiles(added.filter(Boolean))
    .map((path) => [path, parseNote(idOf(path), git('show', `${to}:${path}`), { translated: false })])
    .filter(([path, note]) => !(from && existsAt(from, path) && same(note, parsedOr(note.id, git('show', `${from}:${path}`)))))
    .map(([, note]) => (args.includes('--english') ? { ...note, translations: undefined } : note))
    // A note written after the fact went out with the build of its date, which the server attaches it to.
    .filter((note) => note.area.includes('firmware') && note.type !== 'internal' && note.date === null);
  const byDevice = Object.fromEntries(DEVICES.map((device) => [device, notes.filter((note) => note.devices.includes(device)).map((note) => ({ ...published(note), devices: note.devices }))]));
  process.stdout.write(JSON.stringify(byDevice));
}

function bundle() {
  const names = existsSync(join(ROOT, DIR)) ? readdirSync(join(ROOT, DIR)).map((name) => `${DIR}/${name}`) : [];
  // Every note rides along: an internal one is taken back from What's new and the builds, and a firmware note
  // gives its device types to builds that took it from a server that did not keep them.
  const notes = noteFiles(names).map((path) => parseNote(idOf(path), readFileSync(join(ROOT, path), 'utf8'), { translated: false }));
  process.stdout.write(JSON.stringify(notes.map(bundled)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  const commands = { check, require: requireNote, firmware, bundle };
  if (!commands[command]) {
    console.error('usage: changelog.mjs check | require [--base <ref>] | firmware --from <sha> --to <sha> [--english] | bundle');
    process.exit(2);
  }
  commands[command](args);
}
