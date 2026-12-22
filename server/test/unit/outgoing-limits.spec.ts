import { jest } from '@jest/globals';
import { createECDH, randomBytes } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { AlarmDeliveryService } from '@modules/alarm/alarm-delivery.service';
import { AlarmEngineService } from '@modules/alarm/alarm-engine.service';
import { AlarmHealthService } from '@modules/alarm/alarm-health.service';
import { AlarmRouting } from '@modules/alarm/alarm.types';
import { AlertService } from '@modules/alarm/alert.service';
import { DataService } from '@modules/data/data.service';
import { MailService } from '@modules/mail/mail.service';
import { TunnelService } from '@modules/tunnel/tunnel.service';
import { PushChannel } from '@modules/v1/notification/channels/push.channel';
import { WebhookChannel } from '@modules/v1/notification/channels/webhook.channel';
import { Announcement } from '@modules/v1/notification/notification.types';
import { TelegramBotService } from '@modules/v1/notification/telegram-bot.service';
import { useV1TestDatabase } from './support/v1-database';

/**
 * A receiver that takes the connection and never says anything.
 *
 * Every address a message goes to is somebody's own, and the alarms of a whole install are judged by the same process
 * that sends them - so such a receiver must cost its own message and nothing else.
 */

const OWNER = 'user-owner';
const db = useV1TestDatabase();

const message: Announcement = {
  category: 'alerts',
  subject: { type: 'alert', id: 'alert-1' },
  severity: 'critical',
  title: 'Offline',
  body: 'The tent has gone quiet.',
};

let mute: net.Server;
let connections: net.Socket[];
let port: number;
let limits: number[];

const until = async (what: () => boolean | Promise<boolean>, withinMs = 5000): Promise<void> => {
  const end = Date.now() + withinMs;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('did not come about in time');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

/** What became of the work, or that nothing has after two seconds. */
const outcome = (work: Promise<unknown>): Promise<unknown> =>
  Promise.race([
    work.then(
      answer => ({ answer }),
      (error: Error) => ({ failed: error.name }),
    ),
    new Promise(resolve => setTimeout(() => resolve('still waiting'), 2000).unref()),
  ]);

beforeEach(async () => {
  await db.reset();
  connections = [];
  mute = net.createServer(socket => {
    socket.on('error', () => undefined);
    socket.resume();
    connections.push(socket);
  });
  await new Promise<void>(resolve => mute.listen(0, '127.0.0.1', resolve));
  port = (mute.address() as AddressInfo).port;

  // The limits as they are asked for, run a hundred times as fast.
  limits = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  jest.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    limits.push(ms);
    return timeout(ms / 100);
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  connections.forEach(socket => socket.destroy());
  mute.close();
});

describe('a receiver that never answers', () => {
  it('is given up by the push channel, whose connections are closed', async () => {
    const [install, browser] = [createECDH('prime256v1'), createECDH('prime256v1')];
    install.setPrivateKey(Buffer.alloc(32, 7));
    browser.setPrivateKey(Buffer.alloc(32, 8));
    const config = {
      pushPublicKey: install.getPublicKey('base64url'),
      pushPrivateKey: install.getPrivateKey('base64url'),
      pushContact: 'mailto:somebody@test.invalid',
    };
    const keys = { p256dh: browser.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') };
    await db.pushSubscriptions.insertMany(
      ['a', 'b', 'c'].map(id => ({ id, userId: OWNER, createdAt: new Date(), userAgent: null, endpoint: `https://127.0.0.1:${port}/${id}`, keys })),
    );
    const channel = new PushChannel(db.pushSubscriptions, config as never);

    const sending = channel.send({ id: OWNER } as StoredUser, message);
    // One that does not answer does not keep the next from being asked.
    await until(() => connections.length === 3);

    expect(await outcome(sending)).toEqual({ answer: null });
    expect(limits).toEqual([10_000, 10_000, 10_000]);
    await until(() => connections.every(socket => socket.closed));
    expect(await db.pushSubscriptions.countDocuments({})).toBe(3);
  });

  it('is given up by the person´s own webhook', async () => {
    const webhook = { url: `http://127.0.0.1:${port}/`, method: 'POST', headers: {} };
    const person = { notifications: { channels: { webhook } } } as unknown as StoredUser;

    expect(await outcome(new WebhookChannel().send(person, message))).toEqual({ failed: 'TimeoutError' });
  });

  it('is given up by the Telegram bot', async () => {
    const real = globalThis.fetch;
    jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => real(`http://127.0.0.1:${port}/`, init));
    const bot = new TelegramBotService({ telegramBotToken: 'a-token' } as never, {} as never);

    expect(await outcome(bot.sendMessage('1', 'Offline'))).toEqual({ failed: 'TimeoutError' });
  });

  it('is given up by the mail transport, which takes a handful of its connections at a time', async () => {
    const mail = new MailService({ server: '127.0.0.1', port, secure: false, user: 'u', password: 'p', sender: 's@test.invalid' } as never);
    const { options } = (mail as unknown as { transport: { options: Record<string, unknown> } }).transport;
    expect(options).toMatchObject({ connectionTimeout: 30_000, greetingTimeout: 30_000, socketTimeout: 30_000 });

    for (let one = 0; one < 8; one += 1) mail.send({ to: 'a@test.invalid', subject: 'Offline', text: 'x' }).catch(() => undefined);
    await until(() => connections.length === 5);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(connections).toHaveLength(5);
  });
});

describe('an alarm whose receiver never answers', () => {
  const rule = (over: Record<string, unknown> = {}) => ({
    id: 'rule-1',
    createdAt: new Date(),
    deviceId: 'device-1',
    name: 'Too warm',
    watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
    forSeconds: 0,
    severity: 'warning',
    origin: 'human',
    enabled: true,
    cooldownSeconds: 0,
    repeatSeconds: 0,
    delivery: { mode: 'routing', custom: null },
    silencedUntil: null,
    ...over,
  });

  const build = (routing: AlarmRouting) => {
    const entries = new EntryWriterService(db.entries);
    const delivery = new AlarmDeliveryService(db.devices, entries, {} as MailService, {} as TunnelService, routing);
    const alerts = new AlertService(db.alerts, entries, delivery);
    const data = { newestSamplesOf: async () => ({ spokeAt: new Map(), unread: new Set() }) } as unknown as DataService;
    const engine = new AlarmEngineService(db.alarmRules, db.devices, data, alerts);
    return { engine, health: new AlarmHealthService(db.devices, db.alarmRules, db.cameras, engine, alerts, data) };
  };

  const device = (id: string, lastSeenAt: Date) => ({ id, type: 'controller', ownerId: OWNER, spaceId: null, state: { lastSeenAt } });

  it('does not keep the health loop from the devices after it', async () => {
    const gone = new Date(Date.now() - 20 * 60_000);
    await db.devices.insertMany([device('device-1', gone), device('device-2', gone)]);
    const asked: (string | null)[] = [];
    const { health } = build({
      deliver: (_event, alert) => {
        asked.push(alert.deviceId);
        return new Promise<void>(() => undefined);
      },
    });

    expect(await outcome(health.run())).toEqual({ answer: { devices: 2, unjudged: 0 } });
    expect(asked.sort()).toEqual(['device-1', 'device-2']);
    expect(await db.alerts.countDocuments({ kind: 'offline', resolvedAt: null })).toBe(2);
  });

  it('is judged though a device before it cannot be', async () => {
    const gone = new Date(Date.now() - 20 * 60_000);
    await db.devices.insertMany([device('device-1', gone), device('device-2', gone)]);
    const { engine, health } = build({ deliver: async () => undefined });
    const judge = engine.onVerdict.bind(engine);
    jest.spyOn(engine, 'onVerdict').mockImplementation(async (rule, about, ...rest) => {
      if (about.id === 'device-1') throw new Error('waited too long for device-1');
      await judge(rule, about, ...rest);
    });

    expect(await health.run()).toEqual({ devices: 2, unjudged: 1 });
    expect(await db.alerts.countDocuments({ deviceId: 'device-2', kind: 'offline' })).toBe(1);
  });

  it('is followed by its all-clear, never overtaken by it', async () => {
    await db.devices.create(device('device-1', new Date()));
    await db.alarmRules.create(rule() as unknown as StoredAlarmRule);
    const said: string[] = [];
    let answer: () => void = () => undefined;
    const { engine } = build({
      deliver: async event => {
        if (event === 'triggered') await new Promise<void>(resolve => (answer = resolve));
        said.push(event);
      },
    });
    const reads = (temperature: number, agoMs: number) =>
      engine.onSample({ deviceId: 'device-1', measuredAt: new Date(Date.now() - agoMs), values: { temperature }, outputs: {} });

    await reads(32, 2000);
    await reads(25, 1000);
    expect(await db.alerts.countDocuments({ resolvedAt: null })).toBe(0);
    expect(said).toEqual([]);

    answer();
    await until(() => said.length === 2);
    expect(said).toEqual(['triggered', 'resolved']);
  });

  const callsItsWebhook = async () => {
    await db.devices.create(device('device-1', new Date()));
    const webhook = { method: 'POST', headers: {}, tunnel: false, reportErrors: true, triggeredPayload: null, resolvedPayload: null };
    const custom = { channel: 'webhook', target: `http://127.0.0.1:${port}/`, includeDetails: false, webhook };
    await db.alarmRules.create(rule({ delivery: { mode: 'custom', custom } }) as unknown as StoredAlarmRule);
    const { engine } = build({ deliver: async () => undefined });

    await engine.onSample({ deviceId: 'device-1', measuredAt: new Date(), values: { temperature: 32 }, outputs: {} });
  };
  const reported = () => db.entries.findOne({ 'message.key': 'message-alarm-webhook-error' }).lean();

  it('is given up at its own webhook, and the diary says why where the rule asks for it', async () => {
    await callsItsWebhook();

    await until(async () => !!(await reported()));
    expect((await reported())?.message?.params).toEqual(['Too warm - No answer within 10 s']);
    await until(() => connections.length === 1 && connections[0].closed);
  });

  it('has been said once its webhook answered, though the answer never comes to its end', async () => {
    mute.on('connection', (socket: net.Socket) => socket.write('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n1'));
    await callsItsWebhook();

    await until(() => connections.length === 1 && connections[0].closed);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(await reported()).toBeNull();
  });
});
