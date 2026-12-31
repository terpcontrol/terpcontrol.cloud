import type { Device, Plan, PlanStep } from '@fg2/shared-types/v1';
import {
  type ConfigurationField,
  type FieldSetting,
  TARGET_RANGES,
  type TargetPath,
  activeStep,
  configurationFieldsOf,
  durationMs,
  elapsedMs,
  figureAt,
  isSection,
  lightWindowOf,
  lightWindowTimes,
  sectionOf,
  valueAt,
  workModeOf,
} from '@fg2/shared-types/v1-schemas';
import { clockOf, isoOf, utcSecondsOf } from './times';

/**
 * A device's document in words an assistant can use, and what it wants changed
 * put back into the document: names instead of paths, the account's clock
 * instead of UTC seconds, and the range beside every figure.
 */

/** What each setting does. A test holds this list against the fields the contract offers. */
export const SETTING_NOTES: Readonly<Record<string, string>> = {
  control:
    'Whether the device regulates at all. Off switches heating, light, CO2 and drying off, and nearly every alarm rests meanwhile; on starts them again.',
  drying:
    'Drying spell: night temperature and humidity round the clock, dark, no CO2. On keeps the present night targets - apply_climate_preset "drying" brings the ones for it - and starts a device that is off. Lamp modules in the same space go dark with it. Off goes back to the mode before.',
  mode: 'Work mode, see get_guide topic "climate_control". Changing it changes what light, CO2 and cooling do. Of targets it moves only a few by itself, which the answer names; apply_climate_preset sets a stage with all its figures.',
  energySaving: 'The back-wall fan stands still while the compressor rests.',
  germinationWarnTooHumid: 'Whether the "too humid" alarm goes on warning during germination.',
  germinationHumidifier: 'Whether a humidifier socket holds the humidity during germination.',
  compressorRest: 'Seconds the compressor rests at least between two runs. Shorter wears it out.',
  sunrise: 'Minutes the lamp takes to come up when the light comes on.',
  sunset: 'Minutes the lamp takes to go down before the light goes off.',
  co2Night: 'Dose CO2 in the dark as well. Only useful for roots in deep water culture; leaves take none up at night.',
  maintenanceLight: 'The lamp stays dimly on during maintenance, at night too.',
  clipFan: 'Per cent of the clip fan.',
  innerFans: 'Per cent the inner circulation fans run at least; a hot heater speeds them up.',
  plugMode:
    'What the socket switches by: its own sensor (heater, cooler, humidify, dehumidify, co2), its timer, or off. "co2" needs the CO2 sensor on it, or it stays off.',
  dayNight:
    'Off: the day switch points hold round the clock, the night ones are unused, and CO2 is dosed at night too. On: from nightFrom the night points hold, and in plugMode "co2" nothing is dosed at night.',
  dayFrom: 'When the day switch points begin.',
  nightFrom: 'When the night switch points begin.',
  co2On: 'Switch on below this many ppm.',
  co2Off: 'Switch off above this many ppm.',
  co2Dosing: '"const" doses all the time below the switch-on point, "periodic" only for co2For minutes every co2Every minutes.',
  co2Every: 'Minutes from one dosing window to the next.',
  co2For: 'Minutes a dosing window lasts; shorter than co2Every.',
  timerWindows: 'Daily windows as a list of {"at":"HH:MM","minutes":n}. Replaces the whole list.',
  overheatOff: 'Switch off when it gets too warm, whatever the switch points want. Not in plugMode "timer", which nothing overrules.',
  overheatAt: 'Too warm above this many °C.',
  overheatBack: 'Released once it is this many degrees cooler.',
  coldOff: 'Switch off when it gets too cold. Not in plugMode "timer".',
  coldAt: 'Too cold below this many °C.',
  coldBack: 'Released once it is this many degrees warmer.',
  leastTimes: 'Keep least on and off times. Not in plugMode "timer".',
  leastOnSeconds: 'Seconds it stays on at least.',
  leastOffSeconds: 'Seconds it stays off at least.',
  fanMode: 'What the speed follows: "fixed", "temperature", "humidity", or "both" (whichever is further over its target).',
  fixedDay: 'Per cent by day in the fixed mode.',
  fixedNight: 'Per cent by night in the fixed mode.',
  mostDay: 'The most it runs at by day, in per cent.',
  mostNight: 'The most it runs at by night, in per cent.',
  least: 'The least it runs at, in per cent. Not above mostDay and mostNight.',
  lightsOn: 'When the light comes on. The same time as lightsOff leaves the lamp dark for good.',
  lightsOff: 'When the light goes off. For light round the clock set it a minute before lightsOn, with sunrise and sunset 0.',
  brightness: 'The most the lamp gets to, in per cent. 0 while its space germinates or dries: it is kept dark on purpose then, so leave it.',
};

/** Whether a socket raises what it switches by, and so comes on below its switch-on point rather than above it. */
const isRising = (mode: string): boolean => mode === 'heater' || mode === 'humidify' || mode === 'co2';

const SWITCH_POINT = /^(heater|cooler|humidify|dehumidify)(Day|Night)(On|Off)$/;

export const noteOf = (name: string, type: string): string | null => {
  // One name, two devices: a lamp starts dimming where a socket switches off.
  if (type === 'light' && name === 'overheatAt')
    return 'The lamp dims from this many °C and is off 1 °C above it, to protect itself and the plants. Keep it well over the day temperature.';
  const point = SWITCH_POINT.exec(name);
  if (point) {
    const [, mode, half, edge] = point;
    const above = isRising(mode) === (edge === 'Off');
    const where = `In plugMode "${mode}": switches ${edge.toLowerCase()} ${above ? 'above' : 'below'} this reading`;
    return half === 'Night' ? `${where} by night, if dayNight is on.` : `${where} by day, and round the clock if dayNight is off.`;
  }
  return SETTING_NOTES[name] ?? null;
};

/** The settings that are times of day, which an assistant reads and writes as "HH:MM". */
const TIMES_OF_DAY = new Set(['dayFrom', 'nightFrom', 'lightsOn', 'lightsOff']);

type Shape = Pick<Device, 'type' | 'configuration' | 'control'>;

const controlValue = (name: string, control: Device['control']): unknown => {
  if (!control) return null;
  switch (name) {
    case 'control':
      return control.running;
    case 'drying':
      return control.drying;
    case 'mode':
      return workModeOf(control);
    case 'energySaving':
      return control.energySaving;
    case 'germinationWarnTooHumid':
      return control.germinationChoices.warnTooHumid;
    case 'germinationHumidifier':
      return control.germinationChoices.humidifierHolds;
    default:
      return null;
  }
};

const currentValue = (name: string, field: ConfigurationField, device: Shape, zone: string): unknown => {
  if (field.kind !== 'windows' && field.path === null) return controlValue(name, device.control);
  const stored = valueAt(device.configuration, field.path as string);
  if (stored === undefined || stored === null) return null;
  if (TIMES_OF_DAY.has(name)) return typeof stored === 'number' ? clockOf(stored, zone) : null;
  if (field.kind === 'switch') return stored === true || (typeof stored === 'number' && stored > 0);
  if (field.kind === 'choice' && field.codes) return field.options[field.codes.indexOf(Number(stored))] ?? stored;
  if (field.kind === 'windows') {
    return Array.isArray(stored)
      ? stored.filter(isSection).map(window => ({ at: clockOf(Number(window.ontime), zone), minutes: Number(window.duration) }))
      : null;
  }
  return stored;
};

const allowedOf = (name: string, field: ConfigurationField): string => {
  if (TIMES_OF_DAY.has(name)) return 'HH:MM';
  switch (field.kind) {
    case 'number':
      return `${field.min} to ${field.max}, step ${field.step}`;
    case 'choice':
      return field.options.join(' | ');
    case 'windows':
      return `at most ${field.most} windows`;
    default:
      return 'true | false';
  }
};

/** Every setting `change_settings` takes for this device: what it is now, what it may be, and what it does. */
export const settingsOf = (device: Shape, zone: string): Record<string, { now: unknown; allowed: string; note: string | null }> =>
  Object.fromEntries(
    Object.entries(configurationFieldsOf(device.type)).map(([name, field]) => [
      name,
      { now: currentValue(name, field, device, zone), allowed: allowedOf(name, field), note: noteOf(name, device.type) },
    ]),
  );

export type SettingInput = number | boolean | string | { at: string; minutes: number }[];

/** What the assistant wrote, as the route takes it. Only times differ; everything else is the route's to check. */
export const settingToStore = (name: string, value: SettingInput, zone: string): FieldSetting => {
  if (Array.isArray(value)) return value.map(window => ({ ontime: timeToStore(name, window.at, zone), duration: window.minutes }));
  return TIMES_OF_DAY.has(name) && typeof value === 'string' ? timeToStore(name, value, zone) : value;
};

const PROTECTIONS = /^(overheat|cold|least)[A-Z]/;

/**
 * What a set of settings would come to that the route stores and the device
 * then does something else with. Only what the change touches is looked at, as
 * it would stand afterwards, so that nothing old keeps anybody from changing
 * something else.
 */
export const settingsTrouble = (
  device: Shape & { state: Pick<Device['state'], 'hardware'> },
  settings: Readonly<Record<string, SettingInput>>,
  zone: string,
): string | null => {
  const now = settingsOf(device, zone);
  const next = (name: string): unknown => settings[name] ?? now[name]?.now;
  const touched = (...names: string[]): boolean => names.some(name => name in settings);
  const moment = (name: string): unknown => {
    const value = next(name);
    return typeof value === 'string' ? (utcSecondsOf(value, zone) ?? value) : value;
  };

  if (device.type === 'light') {
    // The firmware takes two equal times for a day of no length, not for one without end.
    return touched('lightsOn', 'lightsOff') && moment('lightsOn') === moment('lightsOff')
      ? 'With lightsOn and lightsOff at the same time the lamp stays dark for good. For light round the clock set lightsOff a minute before lightsOn.'
      : null;
  }

  if (device.type === 'fan') {
    const least = next('least');
    const above = ['mostDay', 'mostNight'].filter(name => {
      const most = next(name);
      return touched('least', name) && typeof least === 'number' && typeof most === 'number' && least > most;
    });
    return above.length > 0
      ? `"least" would be ${least}, above ${above.map(name => `${name} ${next(name)}`).join(' and ')}. Give "least" as well: it is the lowest speed, and the fan regulates between the two.`
      : null;
  }

  if (device.type !== 'plug') return null;
  const mode = next('plugMode');

  const protections = Object.keys(settings).filter(name => PROTECTIONS.test(name));
  if (protections.length > 0 && device.state.hardware.protections !== 'on') {
    return `The firmware of this socket does not know ${protections.join(', ')} yet and would not protect anything. It needs an update first (in the app).`;
  }
  if (mode === 'timer' && protections.some(name => settings[name] === true)) {
    return `In plugMode "timer" the socket follows its windows alone, and ${protections.join(', ')} would protect nothing.`;
  }

  const byNight = Object.keys(settings).filter(name => SWITCH_POINT.exec(name)?.[2] === 'Night');
  if (byNight.length > 0 && next('dayNight') !== true) {
    return `${byNight.join(', ')} would be unused: with dayNight off the day switch points hold at night too. Set dayNight true with it, and look at dayFrom, nightFrom and the day points.`;
  }

  if (
    touched('dayNight', 'dayFrom', 'nightFrom') &&
    next('dayNight') === true &&
    next('dayFrom') !== null &&
    moment('dayFrom') === moment('nightFrom')
  ) {
    return 'With dayFrom and nightFrom at the same time it is night for good. Give two different times.';
  }

  const pairs = [
    ...['heater', 'cooler', 'humidify', 'dehumidify'].flatMap(of => [
      { of, on: `${of}DayOn`, off: `${of}DayOff`, used: mode === of },
      { of, on: `${of}NightOn`, off: `${of}NightOff`, used: mode === of && next('dayNight') === true },
    ]),
    { of: 'co2', on: 'co2On', off: 'co2Off', used: mode === 'co2' },
  ];
  for (const { of, on, off, used } of pairs) {
    if (!touched(on, off) && !(used && touched('plugMode', 'dayNight'))) continue;
    const [from, until] = [next(on), next(off)];
    if (typeof from !== 'number' || typeof until !== 'number') continue;
    if (isRising(of) ? from >= until : from <= until) {
      return `${on} would be ${from} and ${off} ${until}, and the socket would keep switching back and forth. For "${of}" the switch-on point has to be ${isRising(of) ? 'below' : 'above'} the switch-off point: give both.`;
    }
  }
  return null;
};

const timeToStore = (name: string, clock: string, zone: string): number => {
  const seconds = utcSecondsOf(clock, zone);
  if (seconds === null) throw new Error(`${name}: "${clock}" is no time of day. Write it as HH:MM on the account's clock.`);
  return seconds;
};

/* --------------------------------------------------------------- the targets */

export interface Targets {
  dayTemperature?: number;
  nightTemperature?: number;
  dayHumidity?: number;
  nightHumidity?: number;
  co2?: number;
  lightLimit?: number;
  /** "HH:MM" on the account's clock. */
  lightsOnAt?: string;
  lightHours?: number;
}

type Figure = Exclude<keyof Targets, 'lightsOnAt' | 'lightHours'>;

export const TARGET_PATHS: Readonly<Record<Figure, TargetPath>> = {
  dayTemperature: 'day.temperature',
  nightTemperature: 'night.temperature',
  dayHumidity: 'day.humidity',
  nightHumidity: 'night.humidity',
  co2: 'co2.target',
  lightLimit: 'lights.limit',
};

const FIGURES = Object.keys(TARGET_PATHS) as Figure[];

/** A fan holds a temperature and a humidity, and its day is what its light sensor sees. */
const FAN_FIGURES: readonly Figure[] = ['dayTemperature', 'nightTemperature', 'dayHumidity', 'nightHumidity'];

/** The targets a type of device holds; none for a lamp or a socket, whose figures are settings. */
export const targetFiguresOf = (type: string): readonly Figure[] =>
  type === 'fridge' || type === 'controller' ? FIGURES : type === 'fan' ? FAN_FIGURES : [];

const holdsLight = (type: string): boolean => type === 'fridge' || type === 'controller';

export const targetsOf = (device: Shape, zone: string): Required<{ [K in keyof Targets]: Targets[K] | null }> | null => {
  if (!device.configuration || targetFiguresOf(device.type).length === 0) return null;
  const figure = (name: Figure) => (targetFiguresOf(device.type).includes(name) ? figureAt(device.configuration, TARGET_PATHS[name]) : null);
  const window = lightWindowOf(figureAt(device.configuration, 'daynight.day'), figureAt(device.configuration, 'daynight.night'));
  return {
    dayTemperature: figure('dayTemperature'),
    nightTemperature: figure('nightTemperature'),
    dayHumidity: figure('dayHumidity'),
    nightHumidity: figure('nightHumidity'),
    co2: figure('co2'),
    lightLimit: figure('lightLimit'),
    lightsOnAt: holdsLight(device.type) ? clockOf(window.lightsOn, zone) : null,
    lightHours: holdsLight(device.type) ? window.lightHours : null,
  };
};

/**
 * The document with the wanted targets in it and everything else as it was.
 * The document is written whole, so what is not asked for is carried over; the
 * flat spelling of a figure an older app wrote goes where its section is
 * written, so that one document never states a figure twice.
 */
export const withTargets = (device: Shape, wanted: Targets, zone: string): Record<string, unknown> => {
  if (!device.configuration) throw new Error('This device has not sent its settings yet, so nothing can be changed. It has to be online once first.');
  const next: Record<string, unknown> = { ...device.configuration };
  const put = (path: string, value: number): void => {
    const [section, key] = path.split('.');
    delete next[path];
    next[section] = { ...sectionOf(next, section), [key]: value };
  };

  for (const name of FIGURES) {
    const value = wanted[name];
    if (value === undefined) continue;
    if (!targetFiguresOf(device.type).includes(name)) throw new Error(`A ${device.type} holds no target "${name}".`);
    const { min, max } = TARGET_RANGES[TARGET_PATHS[name]];
    if (value < min || value > max) throw new Error(`${name} has to be between ${min} and ${max}.`);
    put(TARGET_PATHS[name], value);
  }

  if (wanted.lightsOnAt !== undefined || wanted.lightHours !== undefined) {
    if (!holdsLight(device.type)) throw new Error(`A ${device.type} keeps its light times as settings; use change_settings.`);
    const window = lightWindowOf(figureAt(next, 'daynight.day'), figureAt(next, 'daynight.night'));
    const times = lightWindowTimes({
      lightsOn: wanted.lightsOnAt === undefined ? window.lightsOn : timeToStore('lightsOnAt', wanted.lightsOnAt, zone),
      lightHours: wanted.lightHours ?? window.lightHours,
    });
    put('daynight.day', times.day);
    put('daynight.night', times.night);
  }
  return next;
};

/* ------------------------------------------------------------- a plan's steps */

type Settings = PlanStep['settings'];
type WithSettings = { settings: Settings };

/** Where a document keeps a time of day as UTC seconds: a section of its own, and a lamp module's two at the top. */
const isClock = (path: string): boolean => ['daynight.day', 'daynight.night', 'day', 'night'].includes(path);

/** Every figure of a document by its dotted path. */
const leavesOf = (document: Record<string, unknown> | null, under = ''): string[] =>
  Object.entries(document ?? {}).flatMap(([key, value]) => (isSection(value) ? leavesOf(value, `${under}${key}.`) : [`${under}${key}`]));

/** A document with every figure under its section: "day.temperature" beside `day` is one figure said twice, and only the section is read and checked. */
const nested = (settings: Settings): Settings => {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    const [section, ...rest] = key.split('.');
    if (rest.length > 0) next[section] = { ...sectionOf(next, section), [rest.join('.')]: value };
    else next[key] = isSection(value) ? { ...value, ...sectionOf(next, key) } : value;
  }
  return next;
};

const withClocks = <T extends WithSettings>(step: T, turned: (value: unknown) => unknown): T => {
  const walk = (document: Record<string, unknown>, under: string): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(document).map(([key, value]) => [
        key,
        isSection(value) ? walk(value, `${under}${key}.`) : isClock(`${under}${key}`) ? turned(value) : value,
      ]),
    );
  return { ...step, settings: walk(step.settings, '') };
};

/** A step as an assistant reads it: its own times of day on the account's clock. */
export const stepRead = <T extends WithSettings>(step: T, zone: string): T =>
  withClocks({ ...step, settings: nested(step.settings) }, value => (typeof value === 'number' ? clockOf(value, zone) : value));

/** And back, as the route stores it. */
export const stepToStore = <T extends WithSettings>(step: T, zone: string): T =>
  withClocks({ ...step, settings: nested(step.settings) }, value => (typeof value === 'string' ? timeToStore('settings', value, zone) : value));

/**
 * What a step names that its device would never read. The route stores a step's
 * settings as they come, so a misspelt one is a step that quietly does nothing
 * for weeks. Known is what the contract names for the type, what the device's
 * own document holds, and what the step held before.
 */
export const unreadBy = (device: Shape, step: WithSettings, before: WithSettings | undefined): string[] => {
  const known = new Set([
    ...targetFiguresOf(device.type).map(name => TARGET_PATHS[name] as string),
    ...(holdsLight(device.type) ? ['daynight.day', 'daynight.night'] : []),
    ...Object.values(configurationFieldsOf(device.type)).flatMap(field => (field.path === null ? [] : [field.path])),
    ...leavesOf(nested(device.configuration ?? {})),
    ...leavesOf(nested(before?.settings ?? {})),
  ]);
  return leavesOf(nested(step.settings)).filter(path => !known.has(path));
};

/** A change of a device's document as its diary line says it, with a time of day on the account's clock. */
export const lineRead = (line: string, zone: string): string =>
  line
    .replace(/^(daynight\.day|daynight\.night|day|night): (.*) → (.*)$/gm, (_all, path: string, from: string, to: string) => {
      const read = (said: string): string => (/^\d+$/.test(said) ? clockOf(Number(said), zone) : said);
      return `${path}: ${read(from)} → ${read(to)}`;
    })
    .replace(/"ontime":(\d+)/g, (_all, seconds: string) => `"at":"${clockOf(Number(seconds), zone)}"`);

/** What a path of the document is called in the tools. */
export const nameOfPath = (path: string, type: string): string =>
  Object.entries(TARGET_PATHS).find(([, of]) => of === path)?.[0] ??
  Object.entries(configurationFieldsOf(type)).find(([, field]) => field.path === path)?.[0] ??
  path;

/** A figure of the document as it is told: a time of day on the account's clock. */
export const figureRead = (path: string, value: unknown, zone: string): unknown =>
  isClock(path) && typeof value === 'number' ? clockOf(value, zone) : value;

const LIGHT_PATHS = ['daynight.day', 'daynight.night'];

/** Every path of the document a target is kept under. */
const pathsOfTarget = (name: string): readonly string[] =>
  name in TARGET_PATHS ? [TARGET_PATHS[name as Figure]] : ['lightsOnAt', 'lightHours'].includes(name) ? LIGHT_PATHS : [];

const states = (step: PlanStep, path: string): boolean => valueAt(step.settings, path) !== undefined;

/** Which of these targets a plan's step sets itself, and so sends again every hour. */
export const targetsHeldBy = (step: PlanStep, names: readonly string[]): string[] =>
  names.filter(name => (name === 'lightHours' && step.lightHours !== null) || pathsOfTarget(name).some(path => states(step, path)));

/**
 * The same of settings by name. The work mode is not written in a step, but
 * every step that writes a climate decides it: it brings a device back from
 * being off, drying or germinating, unless the step is that stage itself.
 */
export const settingsHeldBy = (step: PlanStep, type: string, wanted: Readonly<Record<string, unknown>>): string[] => {
  const fields = configurationFieldsOf(type);
  const writes = Object.keys(step.settings).length > 0 || step.lightHours !== null || step.stage !== null;
  const ofItsOwn = step.stage === 'germination' || step.stage === 'drying' ? step.stage : null;
  const fixed = !['small', 'full', undefined].includes(workmodeIn(step));
  const goes = (mode: unknown): boolean => fixed || (ofItsOwn ?? null) !== (mode === 'germination' || mode === 'drying' ? mode : null);
  return Object.keys(wanted).filter(name => {
    if (name === 'control') return writes && wanted.control === false;
    if (name === 'drying') return writes && (wanted.drying === true) !== (step.stage === 'drying');
    if (name === 'mode') return writes && goes(wanted.mode);
    if (name === 'germinationWarnTooHumid' || name === 'germinationHumidifier')
      return step.stage === 'germination' && step.germinationChoices !== null;
    const field = fields[name];
    return field !== undefined && typeof field.path === 'string' && states(step, field.path);
  });
};

const workmodeIn = (step: PlanStep): string | undefined => {
  const { workmode } = step.settings;
  return typeof workmode === 'string' ? workmode : undefined;
};

/**
 * When the present step is over, as the engine reads it: by the clock while the
 * plan runs, as time left while it is paused. More time for a step moves its
 * start, so the start alone says neither.
 */
export const stepClockOf = (plan: Plan, zone: string) => {
  const step = activeStep(plan);
  if (!step || (plan.state.status !== 'running' && plan.state.status !== 'paused')) return {};
  const now = Date.now();
  const left = durationMs(step.duration) - elapsedMs(plan.state, now);
  if (!Number.isFinite(left)) return { stepEnds: 'never by itself' };
  return plan.state.status === 'running'
    ? { [step.waitForConfirmation ? 'stepAsksForConfirmation' : 'stepEnds']: isoOf(new Date(now + left).toISOString(), zone) }
    : { stepHoursLeft: Math.max(0, Math.round((left / 3600_000) * 10) / 10) };
};
