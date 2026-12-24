import { DateTime } from 'luxon';
import { CONFIGURATION_FIELDS, configurationFieldsOf } from '@fg2/shared-types/v1-schemas';
import { clientIdOf, clientNameOf, isAcceptableRedirect, isRegisteredRedirect, registeredClientOf } from '@modules/v1/api-tokens/oauth-clients';
import { TOPICS, TOPIC_NAMES, instructions } from '@modules/v1/mcp/guide';
import { MOST_ROWS, stepFor, tableOf } from '@modules/v1/mcp/history';
import { toolsFor } from '@modules/v1/mcp/mcp.service';
import { segment } from '@modules/v1/mcp/route-calls';
import {
  noteOf,
  settingToStore,
  settingsHeldBy,
  settingsTrouble,
  settingsOf,
  stepRead,
  stepToStore,
  targetsHeldBy,
  targetsOf,
  withTargets,
  lineRead,
  unreadBy,
} from '@modules/v1/mcp/settings';
import { clockOf, utcSecondsOf } from '@modules/v1/mcp/times';
import { READ_TOOLS } from '@modules/v1/mcp/read-tools';
import { WRITE_TOOLS, writtenValues } from '@modules/v1/mcp/write-tools';
import type { PlanStep } from '@fg2/shared-types/v1';

const SECRET = 'a-secret';
const ZONE = 'Europe/Berlin';

describe('an assistant as a client of the sign-in flow', () => {
  it('carries its registration in its id, and takes no id this install did not sign', () => {
    const client = { name: 'Claude', redirectUris: ['https://claude.ai/api/mcp/auth_callback'] };
    const id = clientIdOf(client, SECRET) as string;

    expect(registeredClientOf(id, SECRET)).toEqual(client);
    expect(registeredClientOf(id, 'another-secret')).toBeNull();

    const [payload, signature] = id.slice('mcp_'.length).split('.');
    const forged = Buffer.from(JSON.stringify(['Claude', 'https://attacker.example/'])).toString('base64url');
    expect(registeredClientOf(`mcp_${forged}.${signature}`, SECRET)).toBeNull();
    expect(registeredClientOf(`mcp_${payload}`, SECRET)).toBeNull();
    expect(registeredClientOf('garmin', SECRET)).toBeNull();
  });

  it('registers web pages over TLS, the own machine and known editors, and nothing a browser would run or misread', () => {
    for (const address of [
      'https://claude.ai/api/mcp/auth_callback',
      'http://localhost:4711/callback',
      'http://127.0.0.1/',
      'cursor://anysphere.cursor-mcp/oauth/callback',
    ]) {
      expect([address, isAcceptableRedirect(address)]).toEqual([address, true]);
    }
    for (const address of [
      'http://claude.ai/callback',
      'javascript://claude.ai/%0aalert(1)',
      'data:text/html,hello',
      'https://claude.ai@attacker.example/',
      'https://claude.ai/callback#part',
      'http://localhost.attacker.example/',
      'nothing',
      7,
    ]) {
      expect([address, isAcceptableRedirect(address)]).toEqual([address, false]);
    }
  });

  it('holds a request to the registered address, but for the port on the own machine', () => {
    const client = { name: 'Code', redirectUris: ['http://localhost/callback', 'https://claude.ai/cb'] };
    expect(isRegisteredRedirect(client, 'http://localhost:51234/callback')).toBe(true);
    expect(isRegisteredRedirect(client, 'http://localhost:51234/other')).toBe(false);
    expect(isRegisteredRedirect(client, 'http://127.0.0.1:51234/callback')).toBe(false);
    expect(isRegisteredRedirect(client, 'https://claude.ai:8443/cb')).toBe(false);
  });

  it('shows a name on one line, without what could turn it around, and the host where there is none', () => {
    expect(clientNameOf('  Claude\n\u202Eedoc ', [])).toBe('Claude edoc');
    expect(clientNameOf(undefined, ['https://claude.ai/cb'])).toBe('claude.ai');
    expect(clientNameOf('x'.repeat(200), [])).toHaveLength(60);
  });
});

describe("times on the account's clock", () => {
  const winter = DateTime.fromISO('2026-01-10T12:00:00Z');
  const summer = DateTime.fromISO('2026-07-10T12:00:00Z');

  it('go to the device in UTC and come back as they were', () => {
    expect(utcSecondsOf('06:30', ZONE, winter)).toBe(5.5 * 3600);
    expect(utcSecondsOf('06:30', ZONE, summer)).toBe(4.5 * 3600);
    expect(utcSecondsOf('00:30', ZONE, winter)).toBe(23.5 * 3600);
    expect(clockOf(23.5 * 3600, ZONE, winter)).toBe('00:30');
    expect(utcSecondsOf('24:00', ZONE)).toBeNull();
    expect(utcSecondsOf('soon', ZONE)).toBeNull();
  });
});

const controller = (configuration: Record<string, unknown> | null) => ({ type: 'controller', configuration, control: null });

describe('targets put into a document', () => {
  it('moves what was named and keeps everything else, unknown keys included', () => {
    const before = {
      workmode: 'small',
      'day.temperature': 24,
      day: { humidity: 60, odd: 1 },
      night: { temperature: 20, humidity: 55 },
      daynight: { day: 5 * 3600, night: 23 * 3600, linearChange: 1 },
      future: { key: true },
    };
    const after = withTargets(controller(before), { dayTemperature: 26, lightHours: 12 }, 'UTC');

    expect(after).toEqual({
      workmode: 'small',
      day: { temperature: 26, humidity: 60, odd: 1 },
      night: { temperature: 20, humidity: 55 },
      daynight: { day: 5 * 3600, night: 17 * 3600, linearChange: 1 },
      future: { key: true },
    });
    expect(before['day.temperature']).toBe(24);
    expect(targetsOf(controller(after), 'UTC')).toMatchObject({ dayTemperature: 26, lightsOnAt: '05:00', lightHours: 12 });
  });

  it('refuses what a device cannot hold, and a device that never sent its settings', () => {
    expect(() => withTargets(controller(null), { dayTemperature: 26 }, 'UTC')).toThrow(/not sent its settings/);
    expect(() => withTargets(controller({}), { dayTemperature: 60 }, 'UTC')).toThrow(/between 15 and 35/);
    expect(() => withTargets({ ...controller({}), type: 'fan' }, { co2: 900 }, 'UTC')).toThrow(/holds no target/);
    expect(() => withTargets({ ...controller({}), type: 'fan' }, { lightHours: 12 }, 'UTC')).toThrow(/change_settings/);
    expect(() => withTargets(controller({}), { lightsOnAt: 'noon' }, 'UTC')).toThrow(/HH:MM/);
  });
});

describe('settings in words', () => {
  it('has a note on every setting of every type of device', () => {
    const without = Object.keys(CONFIGURATION_FIELDS).flatMap(type =>
      Object.keys(configurationFieldsOf(type))
        .filter(name => !noteOf(name, type))
        .map(name => `${type}.${name}`),
    );
    expect(without).toEqual([]);
  });

  it('says a time as a time, a code as its word and a switch as on or off', () => {
    const plug = settingsOf(
      {
        type: 'plug',
        control: null,
        configuration: { workmode: 'timer', usedaynight: 1, daynight: { day: 3600 }, timer: { timeframes: [{ ontime: 7200, duration: 15 }] } },
      },
      'UTC',
    );
    expect(plug.plugMode.now).toBe('timer');
    expect(plug.dayNight.now).toBe(true);
    expect(plug.dayFrom).toMatchObject({ now: '01:00', allowed: 'HH:MM' });
    expect(plug.timerWindows.now).toEqual([{ at: '02:00', minutes: 15 }]);
    expect(settingsOf({ type: 'fan', control: null, configuration: { mode: 3 } }, 'UTC').fanMode.now).toBe('both');

    expect(settingToStore('timerWindows', [{ at: '02:00', minutes: 15 }], 'UTC')).toEqual([{ ontime: 7200, duration: 15 }]);
    expect(settingToStore('lightsOn', '06:00', 'UTC')).toBe(21600);
    expect(settingToStore('plugMode', 'heater', 'UTC')).toBe('heater');
  });
});

describe('a history as a table', () => {
  it('picks a round window that keeps the table short, and never more rows than the most', () => {
    expect(stepFor(24 * 3600)).toBe(600);
    expect(stepFor(30 * 24 * 3600)).toBe(6 * 3600);
    expect(stepFor(24 * 3600, 300)).toBe(300);
    expect((24 * 3600 * 30) / stepFor(24 * 3600 * 30, 60)).toBeLessThanOrEqual(MOST_ROWS);
  });

  it('puts the series side by side and sums each up', () => {
    const at = (hour: number) => `2026-01-10T0${hour}:00:00.000Z`;
    const table = tableOf(
      {
        deviceId: 'a',
        startsAt: at(0),
        endsAt: at(3),
        stepSeconds: 3600,
        metrics: [
          {
            metric: 'temperature',
            points: [
              { measuredAt: at(1), value: 20, min: 18 },
              { measuredAt: at(2), value: 25, max: 27 },
              { measuredAt: at(3), value: null },
            ],
          },
        ],
        outputs: [{ output: 'heater', points: [{ measuredAt: at(1), value: 0.333333 }] }],
      },
      ZONE,
    );
    expect(table.columns).toEqual(['windowEnds', 'temperature', 'output:heater']);
    expect(table.rows).toEqual([
      ['2026-01-10 02:00', 20, 0.33],
      ['2026-01-10 03:00', 25, null],
    ]);
    expect(table.summary.temperature).toEqual({ mean: 22.5, min: 18, max: 27, shareOfTimeCovered: 0.67 });
    // The highest mean of an on/off output is not the most it did.
    expect(table.summary['output:heater']).toEqual({ mean: 0.33, shareOfTimeCovered: 0.33 });
  });

  it('brings the days kept as one mean each into the rows, however many days a row is', () => {
    const day = (date: number) => `2026-01-0${date}T00:00:00.000Z`;
    const table = tableOf(
      {
        deviceId: 'a',
        startsAt: day(1),
        endsAt: day(9),
        stepSeconds: 4 * 24 * 3600,
        metrics: [{ metric: 'temperature', points: [2, 3, 4, 5, 6, 7, 8].map(date => ({ measuredAt: day(date), value: date })) }],
        outputs: [],
      },
      'UTC',
    );
    expect(table.rows.length).toBeLessThanOrEqual(3);
    expect(table.rows.at(-1)?.[0]).toBe('2026-01-09 00:00');
  });

  it('puts a day kept as one mean at its own end, and counts it as the day it is', () => {
    const at = (text: string) => `2026-01-${text}:00.000Z`;
    const table = tableOf(
      {
        deviceId: 'a',
        startsAt: at('01T00:00'),
        endsAt: at('03T00:00'),
        stepSeconds: 6 * 3600,
        metrics: [
          {
            metric: 'temperature',
            points: [
              { measuredAt: at('01T00:00'), value: 10 },
              { measuredAt: at('01T06:00'), value: null },
              ...['02T06:00', '02T12:00', '02T18:00', '03T00:00'].map(end => ({ measuredAt: at(end), value: 20 })),
            ],
          },
        ],
        outputs: [],
      },
      'UTC',
    );
    expect(table.rows.map(([end]) => end)).toEqual([
      '2026-01-02 00:00',
      '2026-01-02 06:00',
      '2026-01-02 12:00',
      '2026-01-02 18:00',
      '2026-01-03 00:00',
    ]);
    expect(table.summary.temperature).toMatchObject({ mean: 15, shareOfTimeCovered: 1 });
  });

  it('counts a window that the span cuts for what is left of it', () => {
    const table = tableOf(
      {
        deviceId: 'a',
        startsAt: '2026-01-01T09:00:00.000Z',
        endsAt: '2026-01-02T09:00:00.000Z',
        stepSeconds: 12 * 3600,
        metrics: [],
        outputs: [
          {
            output: 'light',
            // On until noon and from midnight: 3 hours of the first window, none of the second, all 9 of the last.
            points: [
              { measuredAt: '2026-01-01T12:00:00.000Z', value: 100 },
              { measuredAt: '2026-01-02T00:00:00.000Z', value: 0 },
              { measuredAt: '2026-01-02T09:00:00.000Z', value: 100 },
            ],
          },
        ],
      },
      'UTC',
    );
    expect(table.summary['output:light']).toEqual({ mean: 50, shareOfTimeCovered: 1 });
  });

  it('weighs what was sampled in a row of several days by the days it covers', () => {
    // The epoch began a Thursday, and so do windows of seven days: this one is Thursday 1 January to Thursday 8 January.
    const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
    const points = [...[1, 2, 3, 4].map(day => ({ measuredAt: at(day), value: 20 })), { measuredAt: at(8), value: 27, min: 25, max: 29 }];
    const metrics = [{ metric: 'temperature' as const, points }];
    const table = tableOf({ deviceId: 'a', startsAt: at(1), endsAt: at(8), stepSeconds: 7 * 86400, metrics, outputs: [] }, 'UTC');
    expect(table.rows).toEqual([['2026-01-08 00:00', 23]]);
    expect(table.summary.temperature).toEqual({ mean: 23, min: 20, max: 29, shareOfTimeCovered: 1 });
  });

  it('names a kept day by its own end in daily rows as well', () => {
    const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
    const points = [
      { measuredAt: at(1), value: 10 },
      { measuredAt: at(2), value: 11 },
      // The first day kept in detail, stamped at its end, with the extremes a window of samples has.
      { measuredAt: at(4), value: 12, min: 9, max: 14 },
    ];
    const table = tableOf(
      { deviceId: 'a', startsAt: at(1), endsAt: at(4), stepSeconds: 86400, metrics: [{ metric: 'temperature', points }], outputs: [] },
      'UTC',
    );
    expect(table.rows).toEqual([
      ['2026-01-02 00:00', 10],
      ['2026-01-03 00:00', 11],
      ['2026-01-04 00:00', 12],
    ]);

    // A later day without extremes is one that was sampled once.
    points.push({ measuredAt: at(5), value: 13 });
    const longer = {
      deviceId: 'a',
      startsAt: at(1),
      endsAt: at(5),
      stepSeconds: 86400,
      metrics: [{ metric: 'temperature' as const, points }],
      outputs: [],
    };
    expect(tableOf(longer, 'UTC').rows.at(-1)).toEqual(['2026-01-05 00:00', 13]);
  });
});

describe("a plan's step beside a change by hand", () => {
  const step = (given: Partial<PlanStep>): PlanStep => ({
    id: 's',
    name: 'S',
    stage: null,
    preset: null,
    duration: { value: 1, unit: 'days' },
    settings: {},
    lightHours: null,
    waitForConfirmation: false,
    confirmationMessage: null,
    germinationChoices: null,
    ...given,
  });

  it('undoes the targets it sets, and leaves the others', () => {
    const names = ['dayTemperature', 'co2', 'lightHours', 'lightsOnAt'];
    expect(targetsHeldBy(step({ settings: { day: { temperature: 25 } } }), names)).toEqual(['dayTemperature']);
    expect(targetsHeldBy(step({ lightHours: 12 }), names)).toEqual(['lightHours']);
    expect(targetsHeldBy(step({ settings: { 'co2.target': 900, daynight: { day: 3600 } } }), names)).toEqual(['co2', 'lightHours', 'lightsOnAt']);
  });

  it('brings back a device that was switched off, dried or germinated beside it, and not one it says nothing to', () => {
    const veg = step({ stage: 'vegetative', settings: { fans: { internal: 40 } } });
    expect(settingsHeldBy(veg, 'controller', { control: false })).toEqual(['control']);
    expect(settingsHeldBy(veg, 'controller', { control: true })).toEqual([]);
    expect(settingsHeldBy(veg, 'controller', { drying: true })).toEqual(['drying']);
    expect(settingsHeldBy(step({ stage: 'drying' }), 'controller', { drying: true })).toEqual([]);
    expect(settingsHeldBy(step({ stage: 'drying' }), 'controller', { drying: false })).toEqual(['drying']);
    expect(settingsHeldBy(veg, 'controller', { mode: 'germination' })).toEqual(['mode']);
    expect(settingsHeldBy(veg, 'controller', { mode: 'greenhouse', sunrise: 10 })).toEqual([]);
    expect(settingsHeldBy(veg, 'controller', { mode: 'drying' })).toEqual(['mode']);
    expect(settingsHeldBy(step({ stage: 'drying' }), 'controller', { mode: 'drying' })).toEqual([]);
    expect(settingsHeldBy(step({ stage: 'germination' }), 'controller', { mode: 'standard' })).toEqual(['mode']);
    expect(settingsHeldBy(step({}), 'controller', { control: false })).toEqual([]);
  });

  it("says its times on the account's clock and stores them as it was", () => {
    const stored = step({ settings: { day: { temperature: 25 }, daynight: { day: 5 * 3600, linearChange: 1 } } });
    const read = stepRead(stored, 'Asia/Tokyo');
    expect(read.settings).toEqual({ day: { temperature: 25 }, daynight: { day: '14:00', linearChange: 1 } });
    expect(stepToStore(read, 'Asia/Tokyo')).toEqual(stored);
    expect(lineRead('day.temperature: 24 → 25\ndaynight.day: 21600 → –', 'Asia/Tokyo')).toBe('day.temperature: 24 → 25\ndaynight.day: 15:00 → –');
    expect(lineRead('timer.timeframes: [] → [{"ontime":32400,"duration":5}]', 'Asia/Tokyo')).toBe(
      'timer.timeframes: [] → [{"at":"18:00","duration":5}]',
    );
  });

  it('finds the settings a stand-alone module would take and then do something else with', () => {
    const plug = (configuration: object, hardware: Record<string, string> = { protections: 'on' }) => ({
      type: 'plug',
      control: null,
      configuration: { workmode: 'off', usedaynight: false, cooler: { day: { on: 25, off: 30 }, night: { on: 25, off: 30 } }, ...configuration },
      state: { hardware },
    });
    const of = (device: ReturnType<typeof plug>, settings: Record<string, string | number | boolean>) => settingsTrouble(device, settings, 'UTC');

    expect(of(plug({}), { plugMode: 'cooler', coolerDayOn: 26 })).toContain('coolerDayOff 30');
    expect(of(plug({}), { plugMode: 'cooler', coolerDayOn: 26, coolerDayOff: 24 })).toBeNull();
    expect(of(plug({}), { heaterDayOn: 22, heaterDayOff: 21 })).toContain('below the switch-off point');
    expect(of(plug({}), { co2On: 900, co2Off: 800 })).toContain('co2Off');
    // What stands crossed already, and is not touched, keeps nobody from anything else.
    expect(of(plug({}), { dayFrom: '07:00' })).toBeNull();

    expect(of(plug({}), { heaterNightOn: 20, heaterNightOff: 21 })).toContain('dayNight');
    expect(of(plug({}), { heaterNightOn: 20, heaterNightOff: 21, dayNight: true })).toBeNull();

    expect(of(plug({}), { overheatOff: true, overheatAt: 32 })).toBeNull();
    expect(of(plug({}, {}), { overheatOff: true })).toContain('does not know');
    expect(of(plug({ workmode: 'timer' }), { overheatOff: true })).toContain('protect nothing');
    expect(of(plug({ workmode: 'timer' }), { overheatOff: false })).toBeNull();

    expect(of(plug({ daynight: { day: 3600, night: 3600 } }), { dayNight: true })).toContain('night for good');

    const fan = {
      type: 'fan',
      control: null,
      configuration: { min_speed: 100, day: { max_speed: 100 }, night: { max_speed: 100 } },
      state: { hardware: {} },
    };
    expect(settingsTrouble(fan, { mostDay: 60 }, 'UTC')).toContain('"least" would be 100, above mostDay 60');
    expect(settingsTrouble(fan, { mostDay: 60, least: 20 }, 'UTC')).toBeNull();

    const lamp = { type: 'light', control: null, configuration: { day: 18000, night: 64800 }, state: { hardware: {} } };
    expect(settingsTrouble(lamp, { lightsOff: '5:00' }, 'UTC')).toContain('dark for good');
    expect(settingsTrouble(lamp, { lightsOff: '04:59' }, 'UTC')).toBeNull();
  });

  it('puts a figure under its section, where it is checked and read, and names what the device would never read', () => {
    const device = { type: 'controller', control: null, configuration: { workmode: 'small', fans: { internal: 40 } } };
    const flat = step({ settings: { 'day.temperature': 25, day: { humidity: 60 }, 'daynight.day': '06:00' } });
    expect(stepToStore(flat, 'UTC').settings).toEqual({ day: { temperature: 25, humidity: 60 }, daynight: { day: 21600 } });
    expect(unreadBy(device, flat, undefined)).toEqual([]);
    expect(unreadBy(device, step({ settings: { fans: { internal: 50 } } }), undefined)).toEqual([]);

    const wrong = step({ settings: { dayTemperature: 25, day: { temp: 25 }, temperature: { day: 25 } } });
    expect(unreadBy(device, wrong, undefined)).toEqual(['dayTemperature', 'day.temp', 'temperature.day']);
    expect(unreadBy(device, wrong, wrong)).toEqual([]);
  });
});

describe('the tools', () => {
  it('that change something are kept apart from those that look', () => {
    expect(READ_TOOLS.filter(tool => !tool.readOnly)).toEqual([]);
    expect(WRITE_TOOLS.filter(tool => tool.readOnly)).toEqual([]);
  });

  it('write nothing into the diary that stops the devices or needs a picture', () => {
    expect(writtenValues.options.map(option => option.shape.kind.value).sort()).toEqual(['feed', 'measurement', 'note', 'training', 'water']);
  });
});

const NAMES_IN_THE_GUIDE = ['late_flowering', 'secondary_light', 'custom_timer'];

describe('what an assistant is told', () => {
  it('offers no tool that would only be refused', () => {
    const names = (mayChange: boolean, takesReports: boolean) => toolsFor(mayChange, takesReports).map(tool => tool.name);
    expect(names(true, true)).toContain('report_problem');
    expect(names(true, false)).not.toContain('report_problem');
    expect(names(true, false)).toContain('set_targets');
    expect(names(false, true)).not.toContain('report_problem');
  });

  it('fits into what clients keep of the instructions', () => {
    expect(instructions(true).length).toBeLessThanOrEqual(2000);
    expect(instructions(false).length).toBeLessThanOrEqual(2000);
  });

  it('has a text on every topic, short enough to read in one go, with no figure missing', () => {
    for (const topic of TOPIC_NAMES) {
      const text = TOPICS[topic].text();
      expect(text.length).toBeGreaterThan(300);
      expect(text.length).toBeLessThan(12_000);
      expect(text).not.toMatch(/undefined|NaN|\[object/);
    }
  });

  it('names no tool that does not exist', () => {
    const tools = [...READ_TOOLS, ...WRITE_TOOLS].map(tool => tool.name);
    const said = [instructions(true), instructions(false), ...TOPIC_NAMES.map(topic => TOPICS[topic].text())].join('\n');
    // Every other word written like a tool's name: topics, stages and presets, work modes, socket roles and kinds.
    const others = new Set<string>([...TOPIC_NAMES, ...NAMES_IN_THE_GUIDE]);
    const named = [...new Set([...said.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)].map(([name]) => name))];
    expect(named.filter(name => tools.includes(name)).length).toBeGreaterThan(10);
    expect(named.filter(name => !tools.includes(name) && !others.has(name))).toEqual([]);
  });
});

it('keeps an id an assistant made up inside its own segment of the path', () => {
  expect(segment('../me')).toBe('..%2Fme');
  expect(segment('a?b#c')).toBe('a%3Fb%23c');
  for (const up of ['', '.', '..']) expect(() => segment(up)).toThrow('nothing with that id');
});
