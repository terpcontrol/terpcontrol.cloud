import { jest } from '@jest/globals';
import { OutputMetric, SeriesPoint } from '@fg2/shared-types/v1';
import { MAINTENANCE_SETTLE_SECONDS, RECEIPT_SECONDS } from '@fg2/shared-types/v1-schemas';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { OutgoingMessagesService } from '@common/outgoing-messages';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { NamesService } from '@common/v1/names.service';
import { AlarmDeliveryService } from '@modules/alarm/alarm-delivery.service';
import { AlarmEngineService } from '@modules/alarm/alarm-engine.service';
import { AlarmHealthService } from '@modules/alarm/alarm-health.service';
import { AlarmRuleService } from '@modules/alarm/alarm-rule.service';
import { AlertService } from '@modules/alarm/alert.service';
import { DataService, DeviceSince } from '@modules/data/data.service';
import { MailService } from '@modules/mail/mail.service';
import { TunnelService } from '@modules/tunnel/tunnel.service';
import { useV1TestDatabase } from './support/v1-database';

/**
 * The state machine, against a real database: a rule and its state are one
 * document and an alert is one document from trigger to resolution, so what is
 * worth checking is that the two agree - one open alert per episode, the worst
 * reading on both, and nothing said while somebody is working on the tent.
 *
 * The health loop is the same machine asked about silence rather than about a
 * reading, and is checked here for that reason.
 */

const DEVICE = 'device-1';
const SPACE = 'space-1';
const OWNER = 'user-1';

/** Ten minutes of silence is what counts as gone. */
const GONE_MS = 11 * 60 * 1000;

const db = useV1TestDatabase();
let engine: AlarmEngineService;
let health: AlarmHealthService;
let episodes: AlertService;
let mailed: string[];
/** What stood in those mails under the subject. */
let texts: string[];

/** What the measurement store answers a rule reading its own past back: set per case. */
let stored: SeriesPoint[];
let seriesReads: number;

/**
 * What the store answers when the health loop asks when a device last wrote
 * anything: empty unless a case says the device went on reporting after the
 * cloud's own note of it stopped being written, which is the migrated fleet.
 */
let heard: Map<string, Date>;
let heardAsked: DeviceSince[][];

/** Devices the store is to refuse to answer for, which is what a store that is slow or down looks like from the loop. */
let unread: string[];

/** A minute apart, oldest first, ending at `endingAt` - the shape `DataService` answers a window in. */
const series = (values: (number | null)[], endingAt: number = Date.now()): SeriesPoint[] =>
  values.map((value, index) => ({ measuredAt: new Date(endingAt - (values.length - 1 - index) * 60_000).toISOString(), value }));

const ruleFor = (over: Partial<StoredAlarmRule> = {}): StoredAlarmRule => ({
  id: 'rule-1',
  createdAt: new Date(),
  deviceId: DEVICE,
  name: 'Too warm',
  watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
  forSeconds: 0,
  severity: 'warning',
  origin: 'human',
  presetId: null,
  presetKey: null,
  enabled: true,
  cooldownSeconds: 0,
  repeatSeconds: 0,
  delivery: { mode: 'routing', custom: null },
  silencedUntil: null,
  state: { triggered: false, lastTriggeredAt: null, lastResolvedAt: null, extremeValue: null, lastSampleAt: null },
  ...over,
});

/** Judged, and what is sent for it out: the judging itself does not wait for that. */
const reads = async (temperature: number, at: Date) => {
  await engine.onSample({ deviceId: DEVICE, measuredAt: at, values: { temperature }, outputs: {} });
  await new OutgoingMessagesService().onModuleDestroy();
};

/** The same message, read for what the controller was driving rather than for what it measured. */
const drives = (outputs: Partial<Record<OutputMetric, number>>, at: Date) =>
  engine.onSample({ deviceId: DEVICE, measuredAt: at, values: {}, outputs });

const storedRule = async (): Promise<StoredAlarmRule> => (await db.alarmRules.findOne({ id: 'rule-1' }).lean<StoredAlarmRule>())!;

const openAlert = () => db.alerts.findOne({ resolvedAt: null }).lean<StoredAlert>();

const device = (over: Record<string, unknown> = {}) =>
  db.devices.create({ id: DEVICE, type: 'controller', ownerId: OWNER, spaceId: SPACE, state: { lastSeenAt: new Date() }, ...over });

beforeEach(async () => {
  await db.reset();
  mailed = [];
  texts = [];
  stored = [];
  seriesReads = 0;
  heard = new Map();
  heardAsked = [];
  unread = [];

  const send = async (message: { subject: string; text: string }) => {
    mailed.push(message.subject);
    texts.push(message.text);
  };
  const mail = { send } as unknown as MailService;
  const entries = new EntryWriterService(db.entries);
  const delivery = new AlarmDeliveryService(
    db.devices,
    entries,
    mail,
    {} as TunnelService,
    null,
    new NamesService(db.spaces, db.devices, db.cameras, db.users),
  );
  const answer = async () => {
    seriesReads += 1;
    return stored;
  };
  const newestSamplesOf = async (asked: readonly DeviceSince[]) => {
    heardAsked.push(asked.map(one => ({ ...one })));
    const answered = asked.filter(one => !unread.includes(one.deviceId)).map(one => one.deviceId);

    return {
      spokeAt: new Map([...heard].filter(([id]) => answered.includes(id))),
      unread: new Set(asked.map(one => one.deviceId).filter(id => unread.includes(id))),
    };
  };
  const data = { points: jest.fn(answer), outputPoints: jest.fn(answer), newestSamplesOf: jest.fn(newestSamplesOf) } as unknown as DataService;
  const alertService = new AlertService(db.alerts, entries, delivery);
  episodes = alertService;

  engine = new AlarmEngineService(db.alarmRules, db.devices, data, alertService);
  health = new AlarmHealthService(db.devices, db.alarmRules, db.cameras, engine, alertService, data);
});

describe('a reading leaving its band', () => {
  beforeEach(async () => {
    await device();
    await db.alarmRules.create(ruleFor());
  });

  it('opens one alert and one entry, and holds the rule to it', async () => {
    await reads(32, new Date());

    const alert = await openAlert();
    expect(alert).toMatchObject({ ruleId: 'rule-1', deviceId: DEVICE, spaceId: SPACE, kind: 'threshold', severity: 'warning', value: 32 });
    expect((await storedRule()).state.triggered).toBe(true);

    const entries = await db.entries.find({}).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'alarm', source: 'alarm', alertId: alert!.id, severity: 'warning' });
    expect(entries[0].message?.key).toBe('message-alarm-triggered');
  });

  it('keeps the worst reading of the episode on the rule and on the alert', async () => {
    await reads(32, new Date(Date.now() - 2000));
    await reads(35, new Date(Date.now() - 1000));

    expect((await storedRule()).state.extremeValue).toBe(35);
    expect((await openAlert())?.extremeValue).toBe(35);
  });

  it('closes the alert when the reading comes back, and says what the worst of it was', async () => {
    await reads(35, new Date(Date.now() - 2000));
    await reads(25, new Date(Date.now() - 1000));

    expect(await openAlert()).toBeNull();
    const alert = await db.alerts.findOne({ ruleId: 'rule-1' }).lean<StoredAlert>();
    expect(alert?.resolvedAt).toBeInstanceOf(Date);
    expect(alert?.extremeValue).toBe(35);

    const rule = await storedRule();
    expect(rule.state.triggered).toBe(false);
    expect(rule.state.extremeValue).toBeNull();
    expect((await db.entries.find({}).lean()).map(entry => entry.message?.key)).toEqual(['message-alarm-triggered', 'message-alarm-resolved']);
  });

  it('opens no second alert while the first is open', async () => {
    await reads(32, new Date(Date.now() - 2000));
    await reads(33, new Date(Date.now() - 1000));

    expect(await db.alerts.countDocuments({})).toBe(1);
  });
});

describe('what keeps an alarm quiet', () => {
  it('says nothing while somebody is working on the tent', async () => {
    await device({ state: { lastSeenAt: new Date(), maintenanceUntil: new Date(Date.now() + 60_000) } });
    await db.alarmRules.create(ruleFor());

    await reads(32, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
    expect((await storedRule()).state.triggered).toBe(false);
  });

  /**
   * The quiet outlasts the window by `MAINTENANCE_SETTLE_SECONDS`: a tent whose
   * heater has been off while somebody had their hands in it is not back at its
   * targets the second the door shuts. The app promises that span now, so the
   * span has to be the contract's own and not a number this file happens to
   * hold - a window that had only just run out still says nothing, and one that
   * ran out longer ago than the settling does.
   */
  it('goes on saying nothing for the settling the contract names, and speaks again after it', async () => {
    await device({ state: { lastSeenAt: new Date(), maintenanceUntil: new Date(Date.now() - 1_000) } });
    await db.alarmRules.create(ruleFor());

    await reads(32, new Date());
    expect((await storedRule()).state.triggered).toBe(false);

    await db.devices.updateOne(
      { id: DEVICE },
      { $set: { 'state.maintenanceUntil': new Date(Date.now() - (MAINTENANCE_SETTLE_SECONDS + 60) * 1000) } },
    );
    await reads(32, new Date());

    expect((await storedRule()).state.triggered).toBe(true);
  });

  /**
   * The quiet has to cover the repeat as well as the turn, or it only holds for
   * an episode that has not started yet. A rule already triggered when the
   * window opens went on announcing itself every minute right through it, which
   * is the one case the window exists for: somebody steps into a tent that is
   * already complaining. What is watched here is the rule's own
   * `lastTriggeredAt`, because that instant moves for a repeat and for nothing
   * else once the episode is open - and it moves again on the first sample after
   * the quiet has run out, because the tent is still wrong and nobody has been
   * told since.
   */
  it('holds the repeat of an episode that was already open, and repeats again once the quiet is over', async () => {
    const announcedAt = new Date(Date.now() - 120_000);
    await device({ state: { lastSeenAt: new Date(), maintenanceUntil: new Date(Date.now() + 60_000) } });
    await db.alarmRules.create(
      ruleFor({
        repeatSeconds: 60,
        state: { triggered: true, lastTriggeredAt: announcedAt, lastResolvedAt: null, extremeValue: 32, lastSampleAt: null },
      }),
    );

    await reads(32, new Date());
    expect((await storedRule()).state.lastTriggeredAt).toEqual(announcedAt);

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.maintenanceUntil': null } });
    await reads(32, new Date(Date.now() + 1_000));

    expect((await storedRule()).state.lastTriggeredAt!.getTime()).toBeGreaterThan(announcedAt.getTime());
  });

  /**
   * The quiet holds back what is said, not the end of an episode: an alert open when maintenance began, whose
   * reading came back while the door was open, stood open over a good reading until the settle ran out - and the
   * record called eighteen minutes twenty-seven. It ends when the reading recovers, says so in the diary, and sends
   * nobody the all-clear.
   */
  it('ends an episode whose reading recovers during maintenance then, with its true length and nothing sent', async () => {
    const startedAt = new Date(Date.now() - 18 * 60_000);
    await device({ state: { lastSeenAt: new Date(), maintenanceUntil: new Date(Date.now() + 10 * 60_000) } });
    await db.alarmRules.create(
      ruleFor({
        delivery: { mode: 'custom', custom: { channel: 'email', target: 'somebody@example.com', includeDetails: false, webhook: null } },
        state: { triggered: true, lastTriggeredAt: startedAt, lastResolvedAt: null, extremeValue: 32, lastSampleAt: null },
      }),
    );
    await db.alerts.create({
      id: 'alert-1',
      createdAt: startedAt,
      ruleId: 'rule-1',
      deviceId: DEVICE,
      cameraId: null,
      spaceId: SPACE,
      kind: 'threshold',
      severity: 'warning',
      startedAt,
      resolvedAt: null,
      value: 32,
      extremeValue: 32,
      watched: null,
    });

    await reads(25, new Date());

    expect(await openAlert()).toBeNull();
    const alert = await db.alerts.findOne({ id: 'alert-1' }).lean<StoredAlert>();
    expect(alert!.resolvedAt!.getTime() - startedAt.getTime()).toBeLessThan(18 * 60_000 + 5_000);
    expect(alert!.rested).not.toBe(true);
    expect((await storedRule()).state.triggered).toBe(false);
    expect((await db.entries.find({}).lean()).map(entry => entry.message?.key)).toEqual(['message-alarm-resolved']);
    expect(mailed).toEqual([]);

    // A reading out of its band again while the quiet lasts raises nothing.
    await reads(33, new Date(Date.now() + 1_000));
    expect(await openAlert()).toBeNull();
  });

  it('says the all-clear once, rather than repeating it for as long as nothing goes wrong', async () => {
    const clearedAt = new Date(Date.now() - 120_000);
    await device();
    await db.alarmRules.create(
      ruleFor({
        repeatSeconds: 60,
        state: {
          triggered: false,
          lastTriggeredAt: new Date(Date.now() - 600_000),
          lastResolvedAt: clearedAt,
          extremeValue: null,
          lastSampleAt: null,
        },
      }),
    );

    await reads(25, new Date());

    expect((await storedRule()).state.lastResolvedAt).toEqual(clearedAt);
  });

  it('repeats an e-mail while the alarm lasts, but never sooner than five minutes after the last one', async () => {
    const mailRule = (lastTriggeredAt: Date) =>
      ruleFor({
        repeatSeconds: 60,
        delivery: { mode: 'custom', custom: { channel: 'email', target: 'somebody@example.com', includeDetails: false, webhook: null } },
        state: { triggered: true, lastTriggeredAt, lastResolvedAt: null, extremeValue: 32, lastSampleAt: null },
      });
    await device();
    await db.alerts.create({
      id: 'alert-1',
      createdAt: new Date(),
      ruleId: 'rule-1',
      deviceId: DEVICE,
      cameraId: null,
      spaceId: SPACE,
      kind: 'threshold',
      severity: 'warning',
      startedAt: new Date(Date.now() - 600_000),
      resolvedAt: null,
      value: 32,
      extremeValue: 32,
      watched: null,
    });

    await db.alarmRules.create(mailRule(new Date(Date.now() - 120_000)));
    await reads(32, new Date());
    expect(mailed).toEqual([]);

    await db.alarmRules.deleteMany({});
    await db.alarmRules.create(mailRule(new Date(Date.now() - 360_000)));
    await reads(32, new Date(Date.now() + 1_000));
    expect(mailed).toEqual(['[TERP CONTROL] Controller: Too warm']);
  });

  it('waits out the cooldown before triggering again', async () => {
    await device();
    await db.alarmRules.create(
      ruleFor({ cooldownSeconds: 600, state: { ...ruleFor().state, lastTriggeredAt: new Date(), lastResolvedAt: new Date() } }),
    );

    await reads(32, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  it('leaves a disabled rule alone', async () => {
    await device();
    await db.alarmRules.create(ruleFor({ enabled: false }));

    await reads(32, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  it('records a silenced rule without sending anything', async () => {
    await device();
    await db.alarmRules.create(
      ruleFor({
        silencedUntil: new Date(Date.now() + 60_000),
        delivery: { mode: 'custom', custom: { channel: 'email', target: 'somebody@example.com', includeDetails: true, webhook: null } },
      }),
    );

    await reads(32, new Date());

    expect(await db.alerts.countDocuments({})).toBe(1);
    expect(mailed).toEqual([]);
  });
});

/**
 * Owner's decision G2: while a device germinates, the stage's "too humid" rests
 * unless the grower asks to be warned, and warns at germination's own line
 * where they did. Germination is the work mode, so the engine reads it off the
 * device on every sample; nothing is written on the rule, which keeps what the
 * person set on it and its band, and watches by them again the moment
 * germination ends. A rule a person wrote is theirs and watches throughout.
 */
describe('a "too humid" alarm while the device germinates', () => {
  const tooHumid = (over: Partial<StoredAlarmRule> = {}) =>
    ruleFor({
      name: 'Too humid',
      origin: 'preset',
      presetKey: 'too_humid',
      presetId: 'vegetative',
      watch: { kind: 'reading', metric: 'humidity', upper: 70, lower: null },
      ...over,
    });
  const humid = (humidity: number, at: Date = new Date()) =>
    engine.onSample({ deviceId: DEVICE, measuredAt: at, values: { humidity, temperature: 24 }, outputs: {} });
  const germinating = (choices: Record<string, boolean> | null = null) =>
    device({ configuration: { workmode: 'breed', night: { temperature: 24, humidity: 60 } }, germinationChoices: choices });

  it("rests the stage's by default, and says nothing about air far wetter than its line", async () => {
    await germinating();
    await db.alarmRules.create(tooHumid());

    await humid(95);

    expect(await db.alerts.countDocuments({})).toBe(0);
    expect((await storedRule()).enabled).toBe(true);
  });

  it("warns where the grower asked to, at germination's line rather than the band of the stage before", async () => {
    await germinating({ warnTooHumid: true, humidifierHolds: true });
    await db.alarmRules.create(tooHumid());

    // Over the veg band of 70 %, and where a germination box is meant to be.
    await humid(85, new Date(Date.now() - 2_000));
    expect(await db.alerts.countDocuments({})).toBe(0);

    await humid(95, new Date(Date.now() - 1_000));
    const alert = await openAlert();
    expect(alert?.watched?.watch).toMatchObject({ metric: 'humidity', upper: 90 });
    // The rule keeps its own band for after germination.
    expect((await storedRule()).watch).toMatchObject({ upper: 70 });
  });

  it('leaves a person\'s own alarm watching, and what is not a "too humid" alarm: the temperature, and a band kept from both sides', async () => {
    await germinating();
    await db.alarmRules.create(ruleFor({ id: 'rule-1' }));
    await db.alarmRules.create(tooHumid({ id: 'rule-2', watch: { kind: 'reading', metric: 'humidity', upper: 70, lower: 40 } }));
    await db.alarmRules.create(tooHumid({ id: 'rule-3', origin: 'human', presetKey: null, presetId: null }));

    await engine.onSample({ deviceId: DEVICE, measuredAt: new Date(), values: { humidity: 95, temperature: 32 }, outputs: {} });

    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(3);
  });

  it('lets an episode it had open go quiet, said to have rested and with no all-clear, and watches again once germination ends', async () => {
    await device({ configuration: { workmode: 'small' } });
    await db.alarmRules.create(tooHumid());
    await humid(80, new Date(Date.now() - 3_000));
    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(1);

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'configuration.workmode': 'breed' } });
    await humid(85, new Date(Date.now() - 2_000));

    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(0);
    expect(await db.alerts.findOne({}).lean<StoredAlert>()).toMatchObject({ rested: true });
    expect((await storedRule()).state.triggered).toBe(false);
    // Closed without a word: the diary holds the alarm and no all-clear for it.
    expect(await db.entries.countDocuments({ 'message.key': 'message-alarm-resolved' })).toBe(0);

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'configuration.workmode': 'small' } });
    await humid(85, new Date(Date.now() - 1_000));
    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(1);
    expect(await openAlert()).toMatchObject({ rested: false });
  });

  it("rests a lamp module's and a fan's too beside a germinating controller, and in a fan's place put on germination alone", async () => {
    const LAMP = 'lamp-1';
    await germinating();
    await db.devices.create({ id: LAMP, type: 'light', ownerId: OWNER, spaceId: SPACE, state: { lastSeenAt: new Date() } });
    await db.alarmRules.create(tooHumid({ deviceId: LAMP }));
    const lamp = (humidity: number, at: Date) => engine.onSample({ deviceId: LAMP, measuredAt: at, values: { humidity }, outputs: {} });

    await lamp(95, new Date(Date.now() - 3_000));
    expect(await db.alerts.countDocuments({})).toBe(0);

    // Asked to warn, it watches at germination's line, as the controller's does.
    await db.devices.updateOne({ id: DEVICE }, { $set: { germinationChoices: { warnTooHumid: true, humidifierHolds: true } } });
    await lamp(85, new Date(Date.now() - 2_000));
    expect(await db.alerts.countDocuments({})).toBe(0);
    await lamp(95, new Date(Date.now() - 1_000));
    expect((await openAlert())?.watched?.watch).toMatchObject({ upper: 90 });

    // A fan alone in its place goes by the germination climate it was put on.
    await db.reset();
    await db.devices.create({
      id: 'fan-1',
      type: 'fan',
      ownerId: OWNER,
      spaceId: SPACE,
      appliedClimate: { stage: 'germination', preset: null },
      state: { lastSeenAt: new Date() },
    });
    await db.alarmRules.create(tooHumid({ deviceId: 'fan-1' }));
    await engine.onSample({ deviceId: 'fan-1', measuredAt: new Date(), values: { humidity: 95 }, outputs: {} });
    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  it('goes quiet the moment it is asked to, rather than at the next reading', async () => {
    await device({ configuration: { workmode: 'small' } });
    await db.alarmRules.create(tooHumid());
    await humid(80, new Date(Date.now() - 3_000));
    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(1);

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'configuration.workmode': 'breed' } });
    await engine.restNow(DEVICE);

    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(0);
    expect(await db.alerts.findOne({}).lean<StoredAlert>()).toMatchObject({ rested: true });
  });
});

/** Nothing holds a climate while regulation is off, so a reading out of its band is no fault then (Chris, 2026-12-31). */
describe('the alarms of a device whose regulation is off', () => {
  const off = { configuration: { workmode: 'off' } };
  const sample = (values: Record<string, number>, secondsAgo: number, deviceId = DEVICE) =>
    engine.onSample({ deviceId, measuredAt: new Date(Date.now() - secondsAgo * 1000), values, outputs: { dehumidifier: 0 } });

  it('rests every reading and output, whoever wrote the rule, and goes on watching for too much CO2', async () => {
    await device(off);
    await db.alarmRules.create([
      ruleFor({ id: 'warm' }),
      ruleFor({ id: 'cold', origin: 'preset', watch: { kind: 'reading', metric: 'temperature', upper: null, lower: 16 } }),
      ruleFor({ id: 'dry', watch: { kind: 'reading', metric: 'humidity', upper: null, lower: 40 } }),
      ruleFor({ id: 'co2-empty', watch: { kind: 'reading', metric: 'co2', upper: null, lower: 300 } }),
      ruleFor({ id: 'co2-high', watch: { kind: 'reading', metric: 'co2', upper: 8000, lower: null } }),
      ruleFor({ id: 'still', watch: { kind: 'output_level', output: 'dehumidifier', upper: null, lower: 1 } }),
    ]);

    await sample({ temperature: 35, humidity: 20, co2: 200 }, 3);
    await sample({ temperature: 5, humidity: 20, co2: 200 }, 2);
    expect(await db.alerts.countDocuments({})).toBe(0);

    await sample({ co2: 9000 }, 1);
    expect(await openAlert()).toMatchObject({ ruleId: 'co2-high' });
  });

  it('lets an open episode go quiet without an all-clear, and watches again once regulation is on', async () => {
    await device({ configuration: { workmode: 'small' } });
    await db.alarmRules.create(ruleFor());
    await sample({ temperature: 35 }, 3);
    expect(await openAlert()).not.toBeNull();

    await db.devices.updateOne({ id: DEVICE }, { $set: off });
    await engine.restNow(DEVICE);
    expect(await openAlert()).toBeNull();
    const rested = await db.alerts.findOne({}).lean<StoredAlert>();
    expect(rested).toMatchObject({ rested: true });
    expect(await db.entries.countDocuments({ 'message.key': 'message-alarm-resolved' })).toBe(0);
    // The diary is told as well, or the alarm would stand open there.
    expect(await db.entries.findOne({ 'message.key': 'message-alarm-rested' }).lean()).toMatchObject({
      alertId: rested!.id,
      severity: 'info',
      occurredAt: rested!.resolvedAt,
      message: { params: ['Too warm (temperature), value=35, upper threshold=30, lower threshold=n/a'] },
    });
    await sample({ temperature: 35 }, 2);
    expect(await openAlert()).toBeNull();

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'configuration.workmode': 'small' } });
    await sample({ temperature: 35 }, 1);
    expect(await openAlert()).toMatchObject({ rested: false });
  });

  it('watches again at once on a device whose clock is an hour behind', async () => {
    const behind = 3600;
    await device({ configuration: { workmode: 'small' } });
    await db.alarmRules.create(ruleFor());
    await sample({ temperature: 35 }, behind + 3);
    expect(await openAlert()).not.toBeNull();

    await db.devices.updateOne({ id: DEVICE }, { $set: off });
    await engine.restNow(DEVICE);
    expect(await openAlert()).toBeNull();

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'configuration.workmode': 'small' } });
    await sample({ temperature: 35 }, behind + 2);
    expect(await openAlert()).not.toBeNull();
  });

  describe('a rule on CO2 with both limits', () => {
    const co2 = ruleFor({ watch: { kind: 'reading', metric: 'co2', upper: 5000, lower: 300 } });

    it('goes on watching for too much and rests on too little', async () => {
      await device(off);
      await db.alarmRules.create(co2);

      await sample({ co2: 100 }, 3);
      expect(await db.alerts.countDocuments({})).toBe(0);
      await sample({ co2: 20_000 }, 2);
      expect(await openAlert()).toMatchObject({ value: 20_000 });
      await engine.restNow(DEVICE);
      expect(await openAlert()).not.toBeNull();
      await sample({ co2: 100 }, 1);
      expect(await db.alerts.findOne({}).lean<StoredAlert>()).toMatchObject({ rested: false, resolvedAt: expect.any(Date) });
    });

    it.each(['at once', 'at the next reading'])('lets an alarm on too little go quiet %s, without an all-clear', async when => {
      await device({ configuration: { workmode: 'small' } });
      await db.alarmRules.create(co2);
      await sample({ co2: 100 }, 3);
      expect(await openAlert()).toMatchObject({ value: 100 });

      await db.devices.updateOne({ id: DEVICE }, { $set: off });
      if (when === 'at once') await engine.restNow(DEVICE);
      else await sample({ co2: 100 }, 2);
      expect(await db.alerts.findOne({}).lean<StoredAlert>()).toMatchObject({ rested: true, resolvedAt: expect.any(Date) });

      await sample({ co2: 100 }, 1);
      expect(await db.alerts.countDocuments({})).toBe(1);
      expect(await db.entries.countDocuments({ 'message.key': 'message-alarm-resolved' })).toBe(0);
    });
  });

  it('takes a work mode the firmware does not know for off, as the firmware does', async () => {
    await device({ configuration: { workmode: 'exp' } });
    await db.alarmRules.create(ruleFor());

    await sample({ temperature: 35 }, 1);
    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  it("rests a lamp module's beside it, but not where another controller there regulates, nor a plug's that holds a reading itself", async () => {
    await device(off);
    await db.devices.create({ id: 'lamp', type: 'light', ownerId: OWNER, spaceId: SPACE });
    await db.devices.create({ id: 'plug', type: 'plug', ownerId: OWNER, spaceId: SPACE, configuration: { workmode: 'heater' } });
    await db.alarmRules.create([ruleFor({ id: 'lamp-warm', deviceId: 'lamp' }), ruleFor({ id: 'plug-warm', deviceId: 'plug' })]);

    await sample({ temperature: 35 }, 3, 'lamp');
    expect(await db.alerts.countDocuments({})).toBe(0);
    await sample({ temperature: 35 }, 3, 'plug');
    expect(await openAlert()).toMatchObject({ ruleId: 'plug-warm' });

    await db.devices.create({ id: 'fridge', type: 'fridge', ownerId: OWNER, spaceId: SPACE, configuration: { workmode: 'small' } });
    await sample({ temperature: 35 }, 1, 'lamp');
    expect(await db.alerts.countDocuments({ ruleId: 'lamp-warm', resolvedAt: null })).toBe(1);
  });

  it.each([
    [0, 0],
    [1, 1],
  ])('rests an AIR fan at a fixed speed beside it, and not one that follows a reading (mode %i)', async (mode, alerts) => {
    await device(off);
    await db.devices.create({ id: 'fan', type: 'fan', ownerId: OWNER, spaceId: SPACE, configuration: { mode } });
    await db.alarmRules.create(ruleFor({ deviceId: 'fan' }));

    await sample({ temperature: 35 }, 1, 'fan');
    expect(await db.alerts.countDocuments({})).toBe(alerts);
  });

  it('does not take a plug switched off for a place whose regulation is off', async () => {
    await db.devices.create({ id: DEVICE, type: 'plug', ownerId: OWNER, spaceId: SPACE, ...off });
    await db.alarmRules.create(ruleFor());

    await sample({ temperature: 35 }, 1);
    expect(await openAlert()).not.toBeNull();
  });

  it('still says that the device is offline', async () => {
    await device({ ...off, state: { lastSeenAt: new Date(Date.now() - GONE_MS) } });

    await health.run();
    expect(await openAlert()).toMatchObject({ kind: 'offline' });
  });
});

describe('a rule on an output', () => {
  it('trips on the output running at all, and lets go when it stops', async () => {
    await device();
    await db.alarmRules.create(ruleFor({ name: 'Fridge never stops', watch: { kind: 'output_running', output: 'dehumidifier' } }));

    await drives({ dehumidifier: 1 }, new Date(Date.now() - 2000));

    const alert = await openAlert();
    expect(alert).toMatchObject({ ruleId: 'rule-1', deviceId: DEVICE, kind: 'threshold', value: 1 });
    expect((await storedRule()).state.triggered).toBe(true);

    await drives({ dehumidifier: 0 }, new Date(Date.now() - 1000));

    expect(await openAlert()).toBeNull();
    // Running is running: there is no worse reading to keep than the one that
    // opened it, which is what the old alarm on a compressor always recorded.
    expect((await db.alerts.findOne({ ruleId: 'rule-1' }).lean<StoredAlert>())?.extremeValue).toBe(1);
  });

  it('trips on an output leaving its band, in the numbers the series carries', async () => {
    await device();
    await db.alarmRules.create(
      ruleFor({ name: 'Heater working too hard', watch: { kind: 'output_level', output: 'heater', upper: 0.8, lower: null } }),
    );

    await drives({ heater: 0.5 }, new Date(Date.now() - 3000));
    expect(await db.alerts.countDocuments({})).toBe(0);

    await drives({ heater: 0.95 }, new Date(Date.now() - 2000));
    expect(await openAlert()).toMatchObject({ ruleId: 'rule-1', value: 0.95 });

    await drives({ heater: 1 }, new Date(Date.now() - 1000));
    expect((await storedRule()).state.extremeValue).toBe(1);
  });

  it('is left alone by a message that says nothing about its output', async () => {
    await device();
    await db.alarmRules.create(ruleFor({ watch: { kind: 'output_running', output: 'light' } }));

    await reads(32, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
    expect((await storedRule()).state.lastSampleAt).toBeNull();
  });
});

/**
 * A patient rule is the one an in-memory clock cannot answer on its own: the
 * engine is a fresh one in every case here, which is what a restart leaves
 * behind, and the only thing that remembers the episode is the stored series.
 *
 * The eleven fridge alarms the migration brought over are exactly this shape -
 * "the compressor has not stopped in an hour" - so a clock that starts again
 * with the server is an alarm that a continuously running fridge never raises.
 */
describe('a rule that waits', () => {
  /** An hour of the compressor running, which is the episode the rule is there for. */
  const anHourOfRunning = () => {
    stored = series(Array.from({ length: 65 }, () => 1));
  };

  const patientRule = (over: Partial<StoredAlarmRule> = {}) =>
    db.alarmRules.create(
      ruleFor({ name: 'Fridge never stops', watch: { kind: 'output_running', output: 'dehumidifier' }, forSeconds: 3600, ...over }),
    );

  beforeEach(async () => {
    await device();
  });

  it('triggers on the first sample after a restart when the series says the hour is already up', async () => {
    anHourOfRunning();
    await patientRule();

    await drives({ dehumidifier: 1 }, new Date());

    expect(seriesReads).toBe(1);
    expect(await openAlert()).toMatchObject({ ruleId: 'rule-1', value: 1 });
  });

  it('starts the hour again where the series says the output stopped in the meantime', async () => {
    stored = series([1, 1, 1, 0, 1, 1]);
    await patientRule();

    await drives({ dehumidifier: 1 }, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  it('starts the hour now where the series holds nothing to read', async () => {
    stored = [];
    await patientRule();

    await drives({ dehumidifier: 1 }, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  it('reads its past back once and then watches for itself', async () => {
    anHourOfRunning();
    await patientRule({ cooldownSeconds: 3600 });

    await drives({ dehumidifier: 1 }, new Date(Date.now() - 2000));
    await drives({ dehumidifier: 1 }, new Date(Date.now() - 1000));

    expect(seriesReads).toBe(1);
  });

  it('counts from the last reading this process saw inside the band', async () => {
    await db.alarmRules.create(ruleFor({ forSeconds: 60 }));

    await reads(20, new Date(Date.now() - 20 * 60 * 1000));
    await reads(32, new Date(Date.now() - 19 * 60 * 1000));

    // Twenty minutes inside, then outside: the hour-old reading is what the
    // duration is counted from, and nothing was read back for it.
    expect(seriesReads).toBe(0);
    expect(await openAlert()).toMatchObject({ ruleId: 'rule-1', value: 32 });
  });

  it('leaves an episode that is already open alone, however little the series reaches back', async () => {
    // A minute of running, which is a fraction of the hour the rule waits for:
    // the episode was opened before the restart and is not over.
    stored = series([1, 1]);
    await patientRule({ state: { ...ruleFor().state, triggered: true, extremeValue: 1, lastTriggeredAt: new Date(Date.now() - 3 * 3600_000) } });

    await drives({ dehumidifier: 1 }, new Date());

    expect((await storedRule()).state.triggered).toBe(true);
    expect(await db.alerts.countDocuments({})).toBe(0);
    // The duration was answered when it triggered; nothing is read back for it.
    expect(seriesReads).toBe(0);
  });

  it('starts the duration again across a gap, because a device that was away held nothing', async () => {
    await db.alarmRules.create(ruleFor({ forSeconds: 60 }));

    await reads(20, new Date(Date.now() - 20 * 60 * 1000));
    await reads(32, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
    // The gap answers it; the stored series is not asked about a device that
    // was demonstrably not reporting.
    expect(seriesReads).toBe(0);
  });

  describe('through a firmware update of six minutes', () => {
    const START = Date.now() - 3600_000;
    const minute = (at: number): Date => new Date(START + at * 60_000);
    const readsEveryMinute = async (temperature: number, from: number, to: number) => {
      for (let at = from; at <= to; at += 1) await reads(temperature, minute(at));
    };

    beforeEach(() => db.alarmRules.create(ruleFor({ forSeconds: 600 })));

    it('does not count the silence as time out of the band', async () => {
      await readsEveryMinute(20, 0, 2);
      await readsEveryMinute(32, 8, 17);
      expect(await db.alerts.countDocuments({})).toBe(0);

      await reads(32, minute(18));
      expect(await openAlert()).toMatchObject({ ruleId: 'rule-1', value: 32 });
    });

    it('still counts what was measured out of the band before it', async () => {
      await readsEveryMinute(20, 0, 0);
      await readsEveryMinute(32, 1, 6);
      await readsEveryMinute(32, 12, 15);
      expect(await db.alerts.countDocuments({})).toBe(0);

      await reads(32, minute(16));
      expect(await db.alerts.countDocuments({})).toBe(1);
    });

    it('does not count it where a restarted server reads it back from the series either', async () => {
      const at = Date.now();
      stored = series([20, null, null, null, null, null, null, 32, 32, 32], at - 60_000);

      await reads(32, new Date(at));
      expect(await db.alerts.countDocuments({})).toBe(0);
      expect(seriesReads).toBe(1);
    });
  });
});

/**
 * A device keeps its readings while it is offline and hands them all over within a second once it is back. What they
 * say happened then: the record gets it, at its own times, and somebody's phone only where it still holds.
 */
describe('readings a device kept while it was offline', () => {
  const mailing = {
    mode: 'custom' as const,
    custom: { channel: 'email' as const, target: 'somebody@example.test', includeDetails: false, webhook: null },
  };
  const ago = (seconds: number): Date => new Date(Date.now() - seconds * 1000);

  beforeEach(() => device());

  it('counts a rule`s duration on the readings` own clock, not on when they arrived', async () => {
    await db.alarmRules.create(ruleFor({ forSeconds: 300, delivery: mailing }));

    await reads(25, ago(480));
    await reads(33, ago(420));
    await reads(33, ago(415));
    await reads(25, ago(410));
    await reads(25, new Date());

    expect(await db.alerts.countDocuments({})).toBe(0);
    expect(mailed).toEqual([]);
  });

  it('keeps an episode that is already over in the record, at the times it had, and tells nobody', async () => {
    await db.alarmRules.create(ruleFor({ forSeconds: 60, delivery: mailing }));
    const [inside, began, raised, over] = [ago(480), ago(420), ago(360), ago(300)];

    await reads(25, inside);
    await reads(33, began);
    await reads(34, raised);
    await reads(25, over);
    await reads(25, new Date());

    const alerts = await db.alerts.find({}).lean<StoredAlert[]>();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ startedAt: began, resolvedAt: over, extremeValue: 34 });
    expect((await db.entries.find({}).sort({ occurredAt: 1 }).lean()).map(entry => [entry.message?.key, entry.occurredAt])).toEqual([
      ['message-alarm-triggered', began],
      ['message-alarm-resolved', over],
    ]);
    expect(mailed).toEqual([]);
  });

  it('says one that is still on once, with the first reading of now', async () => {
    await db.alarmRules.create(ruleFor({ delivery: mailing }));

    await reads(33, ago(300));
    await reads(33, ago(240));
    expect(mailed).toEqual([]);

    await reads(33, new Date());
    await reads(33, new Date(Date.now() + 1000));
    expect(mailed).toHaveLength(1);
    expect(await db.alerts.countDocuments({})).toBe(1);

    await reads(25, new Date(Date.now() + 2000));
    expect(mailed).toHaveLength(2);
  });

  it('does not let an episode nobody was told about hold back the next one', async () => {
    await db.alarmRules.create(ruleFor({ cooldownSeconds: 900, delivery: mailing }));

    await reads(33, ago(300));
    await reads(25, ago(240));
    await reads(33, new Date());

    expect(await db.alerts.countDocuments({})).toBe(2);
    expect(mailed).toHaveLength(1);
  });

  it('sends the all-clear of an alarm that was told before the device went away', async () => {
    await db.alarmRules.create(ruleFor({ delivery: mailing }));
    await reads(33, ago(1));
    expect(mailed).toHaveLength(1);

    await db.alarmRules.updateOne({ id: 'rule-1' }, { $set: { 'state.lastSampleAt': ago(600) } });
    await reads(25, ago(300));
    expect(await openAlert()).toBeNull();
    expect(mailed).toHaveLength(1);

    await reads(25, new Date());
    await reads(25, new Date(Date.now() + 1000));
    expect(mailed).toHaveLength(2);
    expect(mailed[1]).toContain('over');
  });

  it('still says the alarm of a device whose clock runs behind', async () => {
    await db.alarmRules.create(ruleFor({ delivery: mailing }));

    await reads(33, ago(600));
    await reads(33, ago(599.9));

    expect(mailed).toHaveLength(1);
  });

  /**
   * Whole outages on a clock of their own: a reading every five seconds, the last 120 of an outage kept back and handed
   * over within moments, as the firmware does it.
   */
  describe('played through an outage', () => {
    const START = Date.parse('2026-12-22T10:00:00Z');
    const REAL_TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'] as const;
    const BUFFERED = 120;
    const detailed = { ...mailing, custom: { ...mailing.custom, includeDetails: true } };
    const second = (at: number): Date => new Date(START + at * 1000);

    beforeEach(() => jest.useFakeTimers({ now: START, doNotFake: [...REAL_TIMERS, 'nextTick', 'queueMicrotask', 'performance', 'hrtime'] }));
    afterEach(() => jest.useRealTimers());

    /** What a server that has just been started knows: what is stored, and nothing else. */
    const restart = () => {
      const { data, alerts } = engine as unknown as { data: DataService; alerts: AlertService };
      engine = new AlarmEngineService(db.alarmRules, db.devices, data, alerts);
    };

    interface Outage {
      off: number;
      on: number;
      /** How many seconds the device's clock is ahead. */
      clock?: number;
      /** Once the buffer is in, before the first reading of now. */
      handedOver?: () => Promise<unknown> | void;
    }

    const play = async (temperature: (at: number) => number, until: number, { off, on, clock = 0, handedOver }: Outage) => {
      const kept: number[] = [];
      for (let at = 0; at <= until; at += 5) {
        if (at >= off && at < on) {
          if (kept.length < BUFFERED) kept.push(at);
          continue;
        }
        jest.setSystemTime(second(at));
        if (at === on) {
          for (const [index, one] of kept.entries()) {
            jest.setSystemTime(second(at + index * 0.02));
            await reads(temperature(one), second(one + clock));
          }
          await handedOver?.();
        }
        await reads(temperature(at), second(at + clock));
      }
    };

    /** Out of its band from 10:01 on, but for the one reading at 10:25. */
    const oneGoodReading = (at: number): number => (at < 60 || at === 1500 ? 25 : 33);
    /** The same, and back in it for good at 10:25. */
    const backForGood = (at: number): number => (at < 60 || at >= 1500 ? 25 : 33);
    const outage = { off: 1400, on: 5000 };
    const patient = (over: Partial<StoredAlarmRule> = {}) => db.alarmRules.create(ruleFor({ forSeconds: 1200, delivery: mailing, ...over }));

    it('goes on as one alarm where the good reading in the buffer did not last', async () => {
      await patient();

      await play(oneGoodReading, 7200, outage);

      const alerts = await db.alerts.find({}).lean<StoredAlert[]>();
      expect(alerts).toHaveLength(1);
      expect(alerts[0].resolvedAt).toBeNull();
      expect((await db.entries.find({}).lean()).map(entry => entry.message?.key)).toEqual(['message-alarm-triggered']);
      expect(mailed).toHaveLength(1);
    });

    it('writes the end down with the buffer, and holds what it says over a restart until a reading of now agrees', async () => {
      await patient();
      let known: StoredAlert | null = null;
      let saidByThen = 0;
      const handedOver = async () => {
        known = await db.alerts.findOne({}).lean<StoredAlert>();
        saidByThen = mailed.length;
        restart();
      };

      await play(backForGood, 5100, { ...outage, handedOver });

      expect(known).toMatchObject({ resolvedAt: second(1500), extremeValue: 33 });
      expect(saidByThen).toBe(1);
      expect(mailed).toHaveLength(2);
      expect(mailed[1]).toContain('over');
      expect((await storedRule()).state.endHeld).toBeNull();
    });

    it('asks no second patience of it after a restart either', async () => {
      await patient();

      await play(oneGoodReading, 5000, { ...outage, handedOver: restart });

      expect(await openAlert()).toMatchObject({ startedAt: second(1255), resolvedAt: null });
      expect((await storedRule()).state).toMatchObject({ triggered: true, extremeValue: 33 });
    });

    describe('back in its band from 10:11:40 on, for the rest of the buffer', () => {
      const long = { off: 600, on: 5000 };
      const calmUntil = (again: number) => (at: number) => (at < 60 || (at >= 700 && at < again) ? 25 : 33);
      const alarms = async () =>
        (await db.alerts.find({}).sort({ startedAt: 1 }).lean<StoredAlert[]>()).map(alert => [alert.startedAt, alert.resolvedAt]);

      it.each([0, 1800])('is another alarm where it is out again long after, and that one says so (repeat %i s)', async repeatSeconds => {
        await db.alarmRules.create(ruleFor({ forSeconds: 300, repeatSeconds, delivery: detailed }));

        await play(calmUntil(3000), 5600, { ...long, handedOver: restart });

        expect(await alarms()).toEqual([
          [second(355), second(700)],
          [second(5295), null],
        ]);
        expect(mailed.map(subject => subject.includes('over'))).toEqual([false, false]);
        expect(texts[0]).not.toContain('since');
        expect(texts[1]).toContain('new since 11:28');
      });

      it('goes on as one where it is out again within ten minutes', async () => {
        await db.alarmRules.create(ruleFor({ forSeconds: 300, delivery: detailed }));

        await play(calmUntil(1250), 1500, { off: 600, on: 1250 });

        expect(await alarms()).toEqual([[second(355), null]]);
        expect(mailed).toHaveLength(1);
      });

      it('tells the end after all where the reading that was out again on return did not last', async () => {
        await db.alarmRules.create(ruleFor({ forSeconds: 300, delivery: detailed }));

        await play(at => (at === 5000 ? 33 : calmUntil(6000)(at)), 5100, long);

        expect(await alarms()).toEqual([[second(355), second(700)]]);
        expect(mailed.map(subject => subject.includes('over'))).toEqual([false, true]);
        expect(texts[1]).toContain('Lasted 5 min');
      });
    });

    it('does not take a few messages a bad link lets out one by one for a clock that is off', async () => {
      await db.alarmRules.create(ruleFor({ delivery: mailing }));
      const arrives = async (measured: number, at: number) => {
        jest.setSystemTime(second(at));
        await reads(measured >= 600 && measured < 660 ? 33 : 25, second(measured));
      };

      for (let at = 0; at < 300; at += 5) await arrives(at, at);
      // Four of the buffer five seconds apart, the rest of it at once.
      for (let at = 300; at < 820; at += 5) await arrives(at, at < 320 ? at + 500 : 820 + (at - 320) / 250);
      for (let at = 825; at < 1000; at += 5) await arrives(at, at);

      expect(await db.alerts.find({}).lean<StoredAlert[]>()).toMatchObject([{ startedAt: second(600), resolvedAt: second(660) }]);
      expect(mailed).toEqual([]);
    });

    it('says an alarm at once after a clock an hour fast has been put right', async () => {
      await db.alarmRules.create(ruleFor({ delivery: mailing }));

      for (let at = 0; at <= 300; at += 5) {
        jest.setSystemTime(second(at));
        await reads(at < 300 ? 25 : 33, second(at < 200 ? at + 3600 : at));
      }

      expect(mailed).toHaveLength(1);
      expect(await openAlert()).toMatchObject({ startedAt: second(300) });
    });

    it('leaves an end it still holds alone once a newer alarm has been said', async () => {
      await db.alarmRules.create(ruleFor({ delivery: mailing }));
      await reads(33, second(0));
      const said = (await openAlert())!;
      // What a server that knew nothing of ends held back leaves behind.
      await db.alerts.updateOne({ id: said.id }, { $set: { resolvedAt: second(1) } });
      await db.alerts.create({ ...said, _id: undefined, id: 'newer', startedAt: second(2) });
      await db.alarmRules.updateOne({ id: 'rule-1' }, { $set: { 'state.endHeld': said.id } });

      jest.setSystemTime(second(60));
      await reads(33, second(60));
      expect((await openAlert())?.id).toBe('newer');

      jest.setSystemTime(second(65));
      await reads(25, second(65));
      expect(await openAlert()).toBeNull();
      expect(mailed).toHaveLength(2);
    });

    it('holds the end of each rule for itself', async () => {
      await patient();
      await patient({ id: 'rule-2', name: 'Much too warm', watch: { kind: 'reading', metric: 'temperature', upper: 40, lower: null } });

      await play(at => (at < 60 || at === 1500 ? 25 : at > 1500 ? 35 : 45), 5100, outage);

      const alerts = await db.alerts.find({}).lean<StoredAlert[]>();
      expect(alerts.map(alert => [alert.ruleId, alert.resolvedAt]).sort()).toEqual([
        ['rule-1', null],
        ['rule-2', second(1500)],
      ]);
      expect(mailed).toHaveLength(3);
      expect(mailed[2]).toContain('Much too warm');
    });

    it.each([
      ['switched off', { enabled: false }],
      ['pointed at another reading', { watch: { kind: 'reading' as const, metric: 'humidity' as const, upper: 60, lower: null } }],
    ])('says no end of a rule that was %s meanwhile', async (_, change) => {
      await patient();
      const rules = new AlarmRuleService(db.alarmRules, db.alerts);
      const handedOver = async () => rules.update(await storedRule(), change);

      await play(backForGood, 5000, { ...outage, handedOver });
      await engine.onSample({ deviceId: DEVICE, measuredAt: second(5005), values: { temperature: 25, humidity: 50 }, outputs: {} });

      expect(mailed).toHaveLength(1);
      expect((await storedRule()).state.endHeld).toBeNull();
      expect(await openAlert()).toBeNull();
    });

    it('ends no alarm before it began, whatever the device`s clock says', async () => {
      await db.alarmRules.create(ruleFor({ delivery: mailing }));

      // Ten seconds slow: raised by the server's clock, over by the device's a reading later.
      await play(at => (at === 595 ? 33 : 25), 1200, { off: 600, on: 1100, clock: -10 });

      const [alert] = await db.alerts.find({}).lean<StoredAlert[]>();
      expect(alert.resolvedAt!.getTime()).toBeGreaterThanOrEqual(alert.startedAt.getTime());
    });

    it.each([
      ['ahead', 1800],
      ['behind', -1800],
    ])('tells a buffer from readings of now on a device whose clock is half an hour %s', async (_, clock) => {
      await db.alarmRules.create(ruleFor({ delivery: mailing }));

      // Too warm from 10:11:40 to 10:13:20 only, all of it in the buffer.
      await play(at => (at >= 700 && at < 800 ? 33 : 25), 1300, { off: 600, on: 1100, clock });

      const alerts = await db.alerts.find({}).lean<StoredAlert[]>();
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ startedAt: second(700), resolvedAt: second(800) });
      expect(mailed).toEqual([]);
    });

    it('leaves nobody with an alarm they were not told the end of, wherever the outage falls', async () => {
      for (let seed = 1; seed <= 12; seed++) {
        let state = seed * 7919;
        const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
        const off = 300 + 5 * Math.floor(random() * 100);
        const on = off + 20 + 5 * Math.floor(random() * 200);
        const flips: number[] = [];
        for (let at = 0; at < 2400; flips.push(at)) at += 5 * Math.ceil(random() * (random() < 0.5 ? 6 : 120));

        await Promise.all([db.alarmRules.deleteMany({}), db.alerts.deleteMany({})]);
        mailed = [];
        texts = [];
        restart();
        await db.alarmRules.create(ruleFor({ forSeconds: [0, 60, 300][seed % 3], delivery: detailed }));
        const warm = (at: number) => (flips.filter(flip => flip <= at).length % 2 === 1 ? 33 : 25);
        await play(warm, 2400, { off, on });

        const alerts = await db.alerts.find({}).lean<StoredAlert[]>();
        const open = alerts.filter(alert => alert.resolvedAt === null).length;
        const said = mailed.map((subject, index) => (subject.includes('over') ? 'over' : texts[index].includes('new since') ? 'new' : 'alarm'));
        // An alarm, its end or a new one that says so: never an end nobody waits for, and none missing.
        const waiting = said.map((_, index) => index > 0 && said[index - 1] !== 'over');
        expect({ seed, said }).toEqual({ seed, said: said.map((one, index) => (waiting[index] ? (one === 'new' ? 'new' : 'over') : 'alarm')) });
        expect({ seed, open: said.length > 0 && said.at(-1) !== 'over' ? 1 : 0 }).toEqual({ seed, open });
        expect(alerts.filter(alert => alert.resolvedAt && alert.resolvedAt < alert.startedAt)).toEqual([]);
      }
    });
  });
});

describe('the health loop', () => {
  it('keeps an offline rule for every claimed device and raises when one goes quiet', async () => {
    await device({ state: { lastSeenAt: new Date(Date.now() - GONE_MS) } });

    await health.run(new Date());

    const kept = await db.alarmRules.findOne({ deviceId: DEVICE, 'watch.metric': 'offline' }).lean<StoredAlarmRule>();
    expect(kept).toMatchObject({ origin: 'always', enabled: true });
    expect(await openAlert()).toMatchObject({ kind: 'offline', ruleId: kept!.id, deviceId: DEVICE });
  });

  it('closes it when the device is heard from again', async () => {
    await device({ state: { lastSeenAt: new Date(Date.now() - GONE_MS) } });
    await health.run(new Date());

    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.lastSeenAt': new Date() } });
    await health.run(new Date(Date.now() + 1000));

    expect(await openAlert()).toBeNull();
  });

  /**
   * The migrated fleet: the old cloud recorded a last connection and the
   * devices went on writing samples for another half day, so the note on the
   * document is older than the truth and a silence counted from it is longer
   * than the account's own stored readings show.
   */
  it('counts the silence from a stored reading that is newer than the note on the device', async () => {
    const at = new Date();
    await device({ state: { lastSeenAt: new Date(at.getTime() - 4 * 24 * 3600_000 - 13 * 3600_000) } });
    heard.set(DEVICE, new Date(at.getTime() - 4 * 24 * 3600_000 - 90 * 60_000));

    await health.run(at);

    expect(await openAlert()).toMatchObject({ kind: 'offline', value: 4 * 24 * 3600 + 90 * 60 });
    expect((await db.entries.find({}).lean()).map(entry => entry.message?.params[0])).toEqual([
      'Device offline, last heard 4 d 1 h ago, silent=351000',
    ]);
  });

  /**
   * The device stamps a sample in whole seconds by its clock, the cloud its note when the message arrives: 17:43:59
   * and 17:44:00. Start said "offline seit 17:43" of the last value and Meldungen 17:44 of the same silence.
   */
  it('dates a silence from the sample the last message carried, not from the moment it arrived', async () => {
    const at = new Date();
    const sample = new Date(at.getTime() - 20 * 60_000);
    await device({ state: { lastSeenAt: new Date(sample.getTime() + 1_300) } });
    heard.set(DEVICE, sample);

    await health.run(at);

    expect(await openAlert()).toMatchObject({ kind: 'offline', value: 20 * 60 });
  });

  /**
   * The alert was stamped a moment after the pass its seconds were counted to: its start, `startedAt` less `value`,
   * fell a second after the last sample, and a last word in a minute's final second split the minute between Start
   * and Meldungen again.
   */
  it('stamps a silence at the pass its seconds are counted to, so it begins on the last sample', async () => {
    const at = new Date(Date.now() - 5_000);
    const sample = new Date(at.getTime() - 20 * 60_000 - 250);
    await device({ state: { lastSeenAt: sample } });
    heard.set(DEVICE, sample);

    await health.run(at);

    const alert = (await openAlert())!;
    expect(alert.startedAt.getTime()).toBe(at.getTime());
    expect(alert.startedAt.getTime() - alert.value! * 1000).toBe(sample.getTime());
  });

  it('calls no device gone that the store heard from since the note was written', async () => {
    const at = new Date();
    await device({ state: { lastSeenAt: new Date(at.getTime() - GONE_MS) } });
    heard.set(DEVICE, new Date(at.getTime() - 60_000));

    await health.run(at);

    expect(await db.alerts.countDocuments({})).toBe(0);
  });

  /**
   * The quiet half of the fleet is asked about and the rest is not: a reading
   * can only shorten a silence, so a device the note still calls present has
   * no answer the store could change. Each of them is asked from its own last
   * message, which is the only instant that can answer anything about it - and
   * is what keeps a read off the whole bucket back to the oldest silence on the
   * install.
   */
  it('asks the store only about the devices the note already calls gone, each from its own last message', async () => {
    const seen = new Date(Date.now() - GONE_MS);
    await device({ state: { lastSeenAt: seen } });
    await db.devices.create({ id: 'device-2', type: 'controller', ownerId: OWNER, spaceId: SPACE, state: { lastSeenAt: new Date() } });

    await health.run(new Date());

    // A moment before it: the sample that message carried may be stamped a little earlier.
    expect(heardAsked).toEqual([[{ deviceId: DEVICE, since: new Date(seen.getTime() - RECEIPT_SECONDS * 1000) }]]);
  });

  it('raises for a camera that has stopped delivering stills', async () => {
    await device();
    await db.cameras.create({
      id: 'camera-1',
      ownerId: OWNER,
      kind: 'terpcam_controller',
      name: 'Tent',
      deviceId: DEVICE,
      spaceId: SPACE,
      stillIntervalSeconds: 30,
      state: { lastStillAt: new Date(Date.now() - GONE_MS) },
    });

    await health.run(new Date());

    expect(await db.alerts.findOne({ kind: 'camera_stale' }).lean<StoredAlert>()).toMatchObject({ cameraId: 'camera-1', ruleId: null });
  });

  /**
   * The stale warning is opted out of, never into. What matters is what a
   * camera nobody has said anything about does - including one written before
   * the switch existed, which carries no value for it at all.
   */
  it('warns about a camera that predates the switch, and fills the switch in', async () => {
    await device();
    await db.cameras.collection.insertOne({
      id: 'camera-old',
      createdAt: new Date(),
      ownerId: OWNER,
      kind: 'terpcam_controller',
      name: 'Carried over',
      deviceId: DEVICE,
      spaceId: SPACE,
      stillIntervalSeconds: 30,
      nightOff: false,
      maintenanceOff: false,
      removedAt: null,
      state: { lastStillAt: new Date(Date.now() - GONE_MS) },
    });

    await health.run(new Date());

    expect(await db.alerts.countDocuments({ kind: 'camera_stale' })).toBe(1);
    expect((await db.cameras.findOne({ id: 'camera-old' }).lean())?.staleWarning).toBe(true);
  });

  it('says nothing about a camera whose warning has been switched off', async () => {
    await device();
    await db.cameras.create({
      id: 'camera-1',
      ownerId: OWNER,
      kind: 'terpcam_controller',
      name: 'Tent',
      deviceId: DEVICE,
      spaceId: SPACE,
      stillIntervalSeconds: 30,
      staleWarning: false,
      state: { lastStillAt: new Date(Date.now() - GONE_MS) },
    });

    await health.run(new Date());

    expect(await db.alerts.countDocuments({ kind: 'camera_stale' })).toBe(0);
  });

  it('says nothing about a camera whose controller is itself away', async () => {
    await device({ state: { lastSeenAt: new Date(Date.now() - GONE_MS) } });
    await db.cameras.create({
      id: 'camera-1',
      ownerId: OWNER,
      kind: 'terpcam_controller',
      name: 'Tent',
      deviceId: DEVICE,
      spaceId: SPACE,
      stillIntervalSeconds: 30,
      state: { lastStillAt: new Date(Date.now() - GONE_MS) },
    });

    await health.run(new Date());

    expect(await db.alerts.countDocuments({ kind: 'camera_stale' })).toBe(0);
  });

  /** Every reconnect raised "Terp Cam ohne Bild", judged by a still from before the outage, in the pass that closed the offline alarm. */
  it('counts a Terp Cam´s silence from its controller´s return, not from the last still before the outage', async () => {
    const away = new Date(Date.now() - 2 * 3600_000);
    await device({ state: { lastSeenAt: away } });
    await db.cameras.create({
      id: 'camera-1',
      ownerId: OWNER,
      kind: 'terpcam_controller',
      name: 'Tent',
      deviceId: DEVICE,
      spaceId: SPACE,
      stillIntervalSeconds: 30,
      state: { lastStillAt: away },
    });
    await health.run(new Date(away.getTime() + GONE_MS + 60_000));
    expect(await openAlert()).toMatchObject({ kind: 'offline' });

    const back = new Date();
    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.lastSeenAt': back } });
    await health.run(back);
    expect(await db.alerts.find({}).lean<StoredAlert[]>()).toEqual([expect.objectContaining({ kind: 'offline', resolvedAt: expect.any(Date) })]);

    const later = new Date(back.getTime() + GONE_MS);
    await db.devices.updateOne({ id: DEVICE }, { $set: { 'state.lastSeenAt': later } });
    await health.run(later);
    expect(await openAlert()).toMatchObject({ kind: 'camera_stale', cameraId: 'camera-1' });
  });
});

/**
 * The words the diary gets. An alarm's line is composed here rather than in the
 * catalogue, so what it says about silence is only ever as good as this - and
 * the seconds the health loop measures a silence in are not a figure anybody
 * reads, while the same number is drawn on the alert card as "last heard 4 d
 * ago".
 */
describe('the line an alarm writes into the diary', () => {
  const said = async (): Promise<string[]> => (await db.entries.find({}).sort({ createdAt: 1 }).lean()).map(entry => entry.message?.params[0] ?? '');

  it('says when a device was last heard rather than how many seconds ago that is', async () => {
    const quietSince = new Date(Date.now() - 374_021_218);
    await device({ state: { lastSeenAt: quietSince } });

    await health.run(new Date());

    // The span is what a person reads; the seconds after it are what the diary dates the silence's start by, as Meldungen does.
    const [line] = await said();
    expect(line).toMatch(/^Device offline, last heard 4 d 7 h ago, silent=374021\.\d+$/);
    const alert = (await openAlert())!;
    expect(Number(/silent=(.+)$/.exec(line)![1])).toBe(alert.value);
  });

  it('says the same for a camera that has stopped delivering stills, which has no rule to name it', async () => {
    await device();
    await db.cameras.create({
      id: 'camera-1',
      ownerId: OWNER,
      kind: 'terpcam_controller',
      name: 'Fridgegrow',
      deviceId: DEVICE,
      spaceId: SPACE,
      stillIntervalSeconds: 30,
      state: { lastStillAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
    });

    await health.run(new Date());

    expect(await said()).toEqual([expect.stringMatching(/^Fridgegrow, last heard 2 h ago, silent=7200(\.\d+)?$/)]);
  });

  it('counts the end of an absence from when the silence began rather than from the alert or the silence it was resolved on', async () => {
    const subject = {
      name: 'Device offline',
      kind: 'offline' as const,
      severity: 'critical' as const,
      rule: null,
      deviceId: DEVICE,
      cameraId: null,
      spaceId: SPACE,
    };
    const startedAt = new Date(Date.now() - 90 * 60 * 1000);

    const alert = await episodes.raise(subject, 660, startedAt);
    // What the loop hands the resolution is a fresh reading of the silence, and
    // by then the device has just spoken: the absence is the hour and a half of
    // the alert and the eleven minutes before it was raised, not the twelve
    // seconds that ended it.
    await episodes.settle(subject, alert, 12, new Date());

    expect(await said()).toEqual(['Device offline, last heard 11 min ago, silent=660', 'Device offline, back after 1 h 41 min']);
  });

  it('leaves a threshold alarm in the words it has always used', async () => {
    await device();
    await db.alarmRules.create(ruleFor());

    await reads(32, new Date());

    expect(await said()).toEqual(['Too warm (temperature), value=32, upper threshold=30, lower threshold=n/a']);
  });
});

/**
 * What an episode keeps of the rule that raised it: the rule's name and watch as
 * they stood when it opened, so that editing the rule afterwards or deleting it
 * cannot change or erase what the record says it was about.
 *
 * The episodes of a deleted rule stay. An alert is the account of something that
 * really happened in somebody's tent, and deleting the rule that caught it is not
 * a statement that it did not happen - so the delete closes the one episode still
 * open and leaves the record standing, able to say what it watched.
 */
describe('what an episode keeps of the rule that raised it', () => {
  const ruleService = () => new AlarmRuleService(db.alarmRules, db.alerts);

  /**
   * The copy is taken as the episode opens and is never rewritten by an edit:
   * a band moved while the episode is still open is today's rule, and the
   * episode was raised against yesterday's.
   */
  it('keeps the band an episode was raised against when the rule is moved while it is open', async () => {
    await device();
    const rule = ruleFor({ name: 'Too warm' });
    await db.alarmRules.create(rule);

    await reads(32, new Date());
    const raised = (await openAlert())!;
    expect(raised.watched).toMatchObject({ name: 'Too warm', watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null } });

    await ruleService().update(rule, { watch: { kind: 'reading', metric: 'temperature', upper: 60, lower: null } });

    const kept = (await db.alerts.findOne({ id: raised.id }).lean<StoredAlert>())!;
    expect(kept.watched).toMatchObject({ watch: { upper: 30 } });
  });

  it('leaves its episode behind, closes it, and leaves it able to say what it watched', async () => {
    await device();
    const rule = ruleFor({ name: 'Too warm' });
    await db.alarmRules.create(rule);

    await reads(32, new Date());
    const raised = (await openAlert())!;

    await ruleService().remove(rule);

    const left = (await db.alerts.findOne({ id: raised.id }).lean<StoredAlert>())!;
    expect(left.resolvedAt).toBeInstanceOf(Date);
    expect(left.watched).toMatchObject({ name: 'Too warm', watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null } });
  });

  /**
   * An episode raised before the copy was written down carries none, and once
   * the rule is gone there is nowhere left to get one. The rule's last word on
   * the way out is not quite the episode's own - a band may have moved since -
   * but it names the right rule and the right metric, which is the whole
   * difference between a card reading "temperature 32 °C › 30" and one reading
   * "alarm 32".
   */
  it('gives an older episode the last word of its rule on the way out, rather than leaving it about nothing', async () => {
    await device();
    const rule = ruleFor({ name: 'Too warm' });
    await db.alarmRules.create(rule);

    await reads(32, new Date());
    const raised = (await openAlert())!;
    await db.alerts.updateOne({ id: raised.id }, { $set: { watched: null } });

    await ruleService().remove(rule);

    const left = (await db.alerts.findOne({ id: raised.id }).lean<StoredAlert>())!;
    expect(left.watched).toMatchObject({ name: 'Too warm', watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null } });
  });
});
