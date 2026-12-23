import { jest } from '@jest/globals';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { AlarmDeliveryService } from '@modules/alarm/alarm-delivery.service';
import { MqttClientService } from '@modules/mqtt/mqtt-client.service';
import { logger } from '@utils/logger';
import { TUNNEL_WAIT_MS, TunnelService } from '@modules/tunnel/tunnel.service';

/**
 * A device carries one tunnelled connection at a time and every other one waits for its turn. A turn that never comes
 * ends that connection and nothing else.
 */

const DEVICE = 'device-1';
const LAN_HOST = 'http://192.0.2.1/hook';

describe('a connection waiting for its turn at the tunnel', () => {
  const unheard: unknown[] = [];
  const hear = (error: unknown) => unheard.push(error);
  const sockets: net.Socket[] = [];
  const publish = jest.fn();
  let tunnel: TunnelService;

  beforeEach(() => {
    // Only what the waiting is timed with: the sockets are real.
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'setInterval', 'clearInterval', 'performance'],
    });
    unheard.length = 0;
    publish.mockClear();
    process.on('unhandledRejection', hear);
    tunnel = new TunnelService({ publish } as unknown as MqttClientService);
  });

  afterEach(() => {
    tunnel.beforeApplicationShutdown();
    sockets.splice(0).forEach(socket => socket.destroy());
    process.off('unhandledRejection', hear);
    jest.useRealTimers();
  });

  const turnOfTheLoop = () => new Promise(resolve => setImmediate(resolve));
  const settle = async () => {
    for (let turn = 0; turn < 50; turn += 1) await turnOfTheLoop();
  };

  const connect = async (request: string | null) => {
    const url = new URL(await tunnel.createTunnelProxyServer(new URL(LAN_HOST), DEVICE));
    const socket = net.connect(Number(url.port), '127.0.0.1');
    socket.on('error', () => undefined);
    sockets.push(socket);
    await new Promise(resolve => socket.once('connect', resolve));
    if (request) socket.write(request);
    await settle();
    return socket;
  };

  it.each([
    ['that has sent its request', 'POST /hook HTTP/1.1\r\n\r\n'],
    ['that has sent nothing yet', null],
  ])('is closed when its turn never comes, one %s', async (_which, request) => {
    // Holds the turn: without a request of its own, nothing ends it for being idle.
    const first = await connect(null);
    const waiting = await connect(request);

    await jest.advanceTimersByTimeAsync(TUNNEL_WAIT_MS);
    await settle();

    expect(waiting.closed).toBe(true);
    expect(first.closed).toBe(false);
    expect(unheard).toEqual([]);
    // Another connection has the device's one tunnel: this one never says a word to it.
    expect(publish).not.toHaveBeenCalled();
  });

  it('is over with its client, and no word of it reaches the device or the log', async () => {
    const warn = jest.spyOn(logger, 'warn').mockClear();
    await connect(null);
    const gone = await connect(null);
    const waiting = await connect(null);
    gone.destroy();
    await settle();
    await jest.advanceTimersByTimeAsync(TUNNEL_WAIT_MS - 1);
    tunnel.beforeApplicationShutdown();
    await settle();
    await jest.advanceTimersByTimeAsync(1);
    await settle();

    expect(waiting.closed).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    // The one that had its turn is the only one the device has heard of.
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('is turned away where thirty are in line already', async () => {
    const waiting = [];
    for (let one = 0; one < 30; one += 1) waiting.push(await connect(null));
    const late = await connect('POST /hook HTTP/1.1\r\n\r\n');

    expect(late.closed).toBe(true);
    expect(waiting.some(socket => socket.closed)).toBe(false);
  });
});

describe('a webhook called through the tunnel', () => {
  it('gives the tunnel back with its answer, so the next one is not kept waiting', async () => {
    const called: string[] = [];
    const home = http.createServer((request, response) => {
      called.push(request.url!);
      response.end('ok');
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));

    // The device's side: a socket to the target per connection, its bytes sent back in order.
    const slots = new Map<string, net.Socket>();
    const publish = (_topic: string, text: string) => {
      const { connection_id, payload, disconnected, port } = JSON.parse(text);
      if (disconnected) return void slots.get(connection_id)?.destroy();
      let slot = slots.get(connection_id);
      if (!slot) {
        slot = net.connect(port, '127.0.0.1');
        slots.set(connection_id, slot);
        let sequence = 0;
        const say = (what: object) => tunnel.onTunnelReadDataReceived(DEVICE, JSON.stringify({ connection_id, sequence: sequence++, ...what }));
        slot.on('data', data => say({ payload: data.toString('base64') }));
        slot.on('error', () => undefined);
      }
      slot.write(Buffer.from(payload, 'base64'));
    };
    const tunnel = new TunnelService({ publish } as unknown as MqttClientService);
    const delivery = new AlarmDeliveryService({} as never, {} as never, {} as never, tunnel, null, {} as never);
    const target = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
    const webhook = { method: 'POST', headers: {}, tunnel: true, reportErrors: false };
    for (const id of ['one', 'two', 'three']) {
      const rule = {
        id,
        name: id,
        watch: { kind: 'reading' },
        delivery: { mode: 'custom', custom: { channel: 'webhook', target: `${target}/${id}`, webhook } },
      };
      delivery.deliver('triggered', { id, ruleId: id, deviceId: DEVICE, startedAt: new Date() } as never, rule as never, id, 32);
    }

    for (let look = 0; look < 300 && called.length < 3; look += 1) await new Promise(resolve => setTimeout(resolve, 10));
    expect(called.sort()).toEqual(['/one', '/three', '/two']);

    tunnel.beforeApplicationShutdown();
    slots.forEach(slot => slot.destroy());
    home.close();
  });
});
