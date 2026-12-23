import { jest } from '@jest/globals';
import { createECDH, randomBytes } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { OutgoingMessagesService, sendOut } from '@common/outgoing-messages';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { NamesService } from '@common/v1/names.service';
import { logger } from '@utils/logger';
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
import { AccountMailService } from '@modules/v1/account/account-mail.service';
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
  const browsers = async (count: number) => {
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
      Array.from({ length: count }, (_, one) => ({
        id: `browser-${one}`,
        userId: OWNER,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, one)),
        userAgent: null,
        endpoint: `https://127.0.0.1:${port}/${one}`,
        keys,
      })),
    );
    return new PushChannel(db.pushSubscriptions, config as never);
  };

  it('is given up by the push channel, whose connections are closed', async () => {
    const channel = await browsers(3);

    const sending = channel.send({ id: OWNER } as StoredUser, message);
    // One that does not answer does not keep the next from being asked.
    await until(() => connections.length === 3);

    expect(await outcome(sending)).toEqual({ answer: null });
    expect(limits).toEqual([20_000, 10_000, 10_000, 10_000]);
    await until(() => connections.every(socket => socket.closed));
    expect(await db.pushSubscriptions.countDocuments({})).toBe(3);
  });

  it('costs an account a few pushes at a time, whatever it is told, and the channel half a minute', async () => {
    const channel = await browsers(20);
    const open = () => connections.filter(socket => !socket.closed).length;
    let most = 0;
    const watching = setInterval(() => (most = Math.max(most, open())), 1);

    const sending = Promise.all([channel.send({ id: OWNER } as StoredUser, message), channel.send({ id: OWNER } as StoredUser, message)]);
    expect(await outcome(sending)).toEqual({ answer: [null, null] });
    clearInterval(watching);

    expect(most).toBeGreaterThan(0);
    // One more for a connection whose end this side has not seen yet, five times over.
    expect(most).toBeLessThanOrEqual(10);
    // Of the forty, only those whose turn came before the message was given up.
    expect(connections.length).toBeLessThan(20);
  });

  it('is not collected without end: the oldest browser goes for the hundred-and-first', async () => {
    const channel = await browsers(100);
    const again = await channel.subscribe(OWNER, { endpoint: `https://127.0.0.1:${port}/0`, keys: { p256dh: 'p', auth: 'a' } });
    expect(again.id).toBe('browser-0');
    expect(await db.pushSubscriptions.countDocuments({})).toBe(100);

    const added = await channel.subscribe(OWNER, { endpoint: 'https://push.test.invalid/new', keys: { p256dh: 'p', auth: 'a' } });

    const kept = (await db.pushSubscriptions.find({}).lean()).map(one => one.id);
    expect(kept).toHaveLength(100);
    expect(kept).toContain(added.id);
    expect(kept).not.toContain('browser-0');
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

    // Somebody waiting to get into their account does not stand behind them.
    const account = new AccountMailService(mail, { appUrlExternal: null } as never);
    void account.activation('b@test.invalid', 'a-code');
    await until(() => connections.length === 6);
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
    const delivery = new AlarmDeliveryService(db.devices, entries, {} as MailService, {} as TunnelService, routing, {} as NamesService);
    const alerts = new AlertService(db.alerts, entries, delivery);
    const data = { newestSamplesOf: async () => ({ spokeAt: new Map(), unread: new Set() }) } as unknown as DataService;
    const engine = new AlarmEngineService(db.alarmRules, db.devices, data, alerts);
    return { engine, alerts, health: new AlarmHealthService(db.devices, db.alarmRules, db.cameras, engine, alerts, data) };
  };

  const device = (id: string, lastSeenAt: Date) => ({ id, type: 'controller', ownerId: OWNER, spaceId: null, state: { lastSeenAt } });

  it('does not keep the health loop from the devices after it', async () => {
    const gone = new Date(Date.now() - 20 * 60_000);
    await db.devices.insertMany([device('device-1', gone), device('device-2', gone)]);
    const asked: (string | null)[] = [];
    const answers: (() => void)[] = [];
    const { health } = build({
      deliver: (_event, alert) => {
        asked.push(alert.deviceId);
        return new Promise<void>(resolve => answers.push(resolve));
      },
    });

    expect(await outcome(health.run())).toEqual({ answer: { devices: 2, unjudged: 0 } });
    expect(asked.sort()).toEqual(['device-1', 'device-2']);
    expect(await db.alerts.countDocuments({ kind: 'offline', resolvedAt: null })).toBe(2);
    answers.forEach(answer => answer());
  });

  it('is raised for a camera though the one before it cannot be judged', async () => {
    const lastStillAt = new Date(Date.now() - 3 * 3_600_000);
    const camera = (id: string) => ({
      id,
      ownerId: OWNER,
      deviceId: null,
      spaceId: null,
      name: id,
      stillIntervalSeconds: 60,
      state: { lastStillAt },
    });
    await db.cameras.collection.insertMany([camera('camera-1'), camera('camera-2')].map(one => ({ ...one, removedAt: null })) as never);
    const { health, alerts } = build({ deliver: async () => undefined });
    const open = alerts.openOfCamera.bind(alerts);
    jest.spyOn(alerts, 'openOfCamera').mockImplementation(async id => {
      if (id === 'camera-1') throw new Error('no answer from the database');
      return open(id);
    });

    // The pass still counts as failed: that is how the install's health card hears of it.
    await expect(health.run()).rejects.toThrow('1 camera(s) could not be judged');
    expect((await db.alerts.find({}).lean()).map(alert => alert.cameraId)).toEqual(['camera-2']);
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

  it('gives way to a newer one after ten minutes in line, and the last one is always said', async () => {
    await db.devices.create(device('device-1', new Date()));
    await db.alarmRules.create(rule() as unknown as StoredAlarmRule);
    const said: string[] = [];
    let answer: () => void = () => undefined;
    const { engine } = build({
      deliver: async event => {
        said.push(event);
        if (said.length === 1) await new Promise<void>(resolve => (answer = resolve));
      },
    });
    const reads = (temperature: number, agoMs: number) =>
      engine.onSample({ deviceId: 'device-1', measuredAt: new Date(Date.now() - agoMs), values: { temperature }, outputs: {} });
    await reads(32, 3000);
    await reads(25, 2500);
    await reads(32, 2000);
    await reads(25, 1500);

    const now = Date.now.bind(Date);
    jest.spyOn(Date, 'now').mockImplementation(() => now() + 601_000);
    answer();

    await until(() => said.length === 2);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(said).toEqual(['triggered', 'resolved']);
  });

  const callsItsWebhook = async () => {
    await db.devices.create(device('device-1', new Date()));
    const webhook = { method: 'POST', headers: {}, tunnel: false, reportErrors: true, triggeredPayload: null, resolvedPayload: null };
    const custom = { channel: 'webhook', target: `http://127.0.0.1:${port}/`, includeDetails: false, webhook };
    await db.alarmRules.create(rule({ delivery: { mode: 'custom', custom } }) as unknown as StoredAlarmRule);
    const { engine } = build({ deliver: async () => undefined });

    await engine.onSample({ deviceId: 'device-1', measuredAt: new Date(), values: { temperature: 32 }, outputs: {} });
    return engine;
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

  it('is followed by its all-clear though its webhook answers by switching protocols', async () => {
    let calls = 0;
    mute.on('connection', (socket: net.Socket) =>
      socket.once('data', () => {
        calls += 1;
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n');
      }),
    );
    const engine = await callsItsWebhook();
    await engine.onSample({ deviceId: 'device-1', measuredAt: new Date(Date.now() + 1000), values: { temperature: 25 }, outputs: {} });

    await until(() => calls === 2);
    await until(async () => !!(await reported()));
    expect((await reported())?.message?.params).toEqual(['Too warm - Closed without an answer']);
  });

  it('is followed by its all-clear at its own webhook too, however long that takes to answer', async () => {
    const answers: (() => void)[] = [];
    const events: string[] = [];
    mute.on('connection', (socket: net.Socket) =>
      socket.on('data', data => {
        const event = /"event":"(\w+)"/.exec(String(data))?.[1];
        if (event) events.push(event);
        answers.push(() => socket.write('HTTP/1.1 204 No Content\r\n\r\n'));
      }),
    );
    const engine = await callsItsWebhook();
    await until(() => answers.length === 1);
    await engine.onSample({ deviceId: 'device-1', measuredAt: new Date(Date.now() + 1000), values: { temperature: 25 }, outputs: {} });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(events).toEqual(['triggered']);

    answers[0]();
    await until(() => events.length === 2);
    expect(events).toEqual(['triggered', 'resolved']);
  });
});

describe('messages still on their way when the server stops', () => {
  const stops = async (order: string[]) => {
    const tunnel = { beforeApplicationShutdown: () => void order.push('the tunnels end') };
    const providers = [OutgoingMessagesService, { provide: 'tunnel', useValue: tunnel }];
    const app = await NestFactory.createApplicationContext({ module: class {}, providers }, { logger: false });
    await app.close();
  };

  it('go out before the tunnels end, those sent meanwhile included', async () => {
    const order: string[] = [];
    const later = (what: string) => new Promise<void>(resolve => setTimeout(() => resolve(void order.push(what)), 50));
    sendOut(
      'An alarm',
      later('an alarm').then(() => sendOut('Its all-clear', later('its all-clear'))),
    );

    await stops(order);
    expect(order).toEqual(['an alarm', 'its all-clear', 'the tunnels end']);
  });

  it('are named and left behind once the server has waited long enough', async () => {
    const warn = jest.spyOn(logger, 'warn');
    let answer: () => void = () => undefined;
    sendOut('The alarm Too warm', new Promise<void>(resolve => (answer = resolve)));

    expect(await outcome(stops([]))).toEqual({ answer: undefined });
    expect(limits).toEqual([25_000]);
    expect(warn).toHaveBeenCalledWith('Stopping with 1 message(s) not gone out: The alarm Too warm');
    answer();
  });

  it('are waited for as an alarm sends them', async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>(resolve => (answer = resolve));
    const delivery = new AlarmDeliveryService({} as never, {} as never, {} as never, {} as never, { deliver: () => answered }, {} as never);
    delivery.deliver('triggered', { id: 'alert-1', deviceId: 'device-1' } as never, null, 'Offline', null);

    const stopping = stops([]);
    expect(await Promise.race([stopping.then(() => 'stopped'), new Promise(resolve => setTimeout(() => resolve('waits'), 50))])).toBe('waits');
    answer();
    await stopping;
  });
});
