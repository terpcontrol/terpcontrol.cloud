import { jest } from '@jest/globals';
import net from 'node:net';
import { MqttClientService } from '@modules/mqtt/mqtt-client.service';
import { TUNNEL_WAIT_MS, TunnelService } from '@modules/tunnel/tunnel.service';

/**
 * A device carries one tunnelled connection at a time and every other one waits for its turn. A turn that never comes
 * ends that connection and nothing else: nobody is waiting there who could be told, so an error left over would reach
 * the handler that ends the process.
 */

const DEVICE = 'device-1';
const LAN_HOST = 'http://192.0.2.1/hook';

describe('a connection waiting for its turn at the tunnel', () => {
  const unheard: unknown[] = [];
  const hear = (error: unknown) => unheard.push(error);
  const sockets: net.Socket[] = [];
  let tunnel: TunnelService;

  beforeEach(() => {
    // Only what the waiting is timed with: the sockets are real.
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'setInterval', 'clearInterval', 'performance'],
    });
    unheard.length = 0;
    process.on('unhandledRejection', hear);
    tunnel = new TunnelService({ publish: jest.fn() } as unknown as MqttClientService);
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
  });
});
