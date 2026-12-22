import { jest } from '@jest/globals';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { TerpCamDirectService } from '@modules/v1/camera/terpcam-direct.service';
import { StreamRelayService } from '@modules/v1/camera/stream-relay.service';

/**
 * A stream camera behind a device, read over the relay the device dials in for
 * (`stream_relay`): ffmpeg connects to a local port, the device to the camera,
 * and the bytes cross the relay enciphered, one frame per chunk.
 */

const DEVICE = 'device-1';
const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);

type StreamAsked = { url: string; token: string; key: string; host: string; port: number };
type Upgrade = (req: http.IncomingMessage, conn: net.Socket, head: Buffer) => void;

const listening = async (server: net.Server) => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

/** The device's side of a stream relay, as firmware/src/terpcam.cpp streamRelay() does it. */
function deviceDialsIn(apiPort: number, { token, key, host, port }: StreamAsked, seen: { hungUp: boolean; frames: Buffer[] }): void {
  const keys = Buffer.from(key, 'hex');
  const up = createCipheriv('aes-128-ctr', keys.subarray(0, 16), Buffer.alloc(16));
  const down = createDecipheriv('aes-128-ctr', keys.subarray(16), Buffer.alloc(16));
  const cloud = net.connect(apiPort, '127.0.0.1');
  cloud.write(`GET /terpcam/relay HTTP/1.1\r\nHost: relay\r\nUpgrade: terpcam-relay\r\nConnection: Upgrade\r\n\r\n`);
  let head: Buffer | null = Buffer.alloc(0);
  let held: Buffer = Buffer.alloc(0);
  let camera: net.Socket;
  cloud.on('data', (data: Buffer) => {
    let chunk: Buffer = data;
    if (head) {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      chunk = head.subarray(end + 4);
      head = null;
      const header = Buffer.concat([Buffer.from(token, 'latin1'), Buffer.from([0])]);
      cloud.write(Buffer.concat([u16(header.length), header]));
      camera = net.connect(port, host);
      camera.on('data', data => cloud.write(up.update(Buffer.concat([u16(data.length), data]))));
      camera.on('close', () => cloud.end());
    }
    held = Buffer.concat([held, down.update(chunk)]);
    while (held.length >= 2) {
      const length = held.readUInt16BE(0);
      if (held.length < 2 + length) return;
      const payload = held.subarray(2, 2 + length);
      held = held.subarray(2 + length);
      seen.frames.push(Buffer.from(payload));
      if (length === 0) {
        camera.destroy();
        cloud.end();
        return;
      }
      camera.write(payload);
    }
  });
  cloud.on('close', () => (seen.hungUp = true));
}

describe('a stream carried over a relay', () => {
  const servers: net.Server[] = [];
  afterEach(() => servers.splice(0).forEach(server => server.close()));

  const setUp = async () => {
    // The camera: it answers each request with what it was asked, and closes when told "bye".
    const camera = net.createServer(conn => conn.on('data', data => (data.toString() === 'bye' ? conn.end() : conn.write(`camera:${data}`))));
    servers.push(camera);
    const cameraPort = await listening(camera);

    const asked: StreamAsked[] = [];
    const seen = { hungUp: false, frames: [] as Buffer[] };
    let apiPort = 0;
    const requestStreamRelay = (deviceId: string, relay: StreamAsked) => {
      if (deviceId !== DEVICE) return false;
      asked.push(relay);
      setImmediate(() => deviceDialsIn(apiPort, relay, seen));
      return true;
    };
    const direct = new TerpCamDirectService(
      {} as never,
      { requestRelay: () => true, requestStreamRelay } as never,
      { relayUrl: 'http://relay.invalid/terpcam/relay' } as never,
      {} as never,
    );
    const api = http.createServer((_req, res) => res.end());
    api.on('upgrade', (direct as unknown as { onUpgrade: Upgrade }).onUpgrade);
    servers.push(api);
    apiPort = await listening(api);

    const relay = new StreamRelayService(direct);
    const proxy = await relay.openProxy(new URL(`rtsp://u:p@127.0.0.1:${cameraPort}/live`), DEVICE, 30_000);
    return { relay, proxy, asked, seen, cameraPort };
  };

  const connect = (url: string) => net.connect(Number(new URL(url).port), '127.0.0.1');
  const nextData = (socket: net.Socket) => new Promise<string>(resolve => socket.once('data', data => resolve(data.toString())));

  it('asks the device for the camera the URL names, and keeps login and path for ffmpeg', async () => {
    const { proxy, asked, cameraPort } = await setUp();
    expect(proxy.url).toMatch(/^rtsp:\/\/u:p@127\.0\.0\.1:\d+\/live$/);

    const reader = connect(proxy.url);
    reader.write('OPTIONS');
    await expect(nextData(reader)).resolves.toBe('camera:OPTIONS');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ url: 'http://relay.invalid/terpcam/relay', host: '127.0.0.1', port: cameraPort });
    expect(asked[0].key).toMatch(/^[0-9a-f]{64}$/);
    reader.destroy();
    proxy.close();
  });

  it('tells the device when the reader is done, and the device hangs up', async () => {
    const { proxy, seen } = await setUp();
    const reader = connect(proxy.url);
    reader.write('DESCRIBE');
    await nextData(reader);

    reader.end();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(seen.frames.at(-1)).toEqual(Buffer.alloc(0));
    expect(seen.hungUp).toBe(true);
    proxy.close();
  });

  it('ends the reader when the camera closes the connection', async () => {
    const { proxy } = await setUp();
    const reader = connect(proxy.url);
    const ended = new Promise(resolve => reader.once('end', resolve));
    reader.write('bye');
    await expect(ended).resolves.toBeUndefined();
    reader.destroy();
    proxy.close();
  });

  it('opens one relay per device at a time', async () => {
    const { proxy, asked } = await setUp();
    const first = connect(proxy.url);
    first.write('one');
    await nextData(first);
    const second = connect(proxy.url);
    second.write('two');
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(asked).toHaveLength(1);

    const answered = nextData(second);
    first.end();
    await expect(answered).resolves.toBe('camera:two');
    expect(asked).toHaveLength(2);
    second.destroy();
    proxy.close();
  });

  it('says why when the device does not dial in', async () => {
    const direct = new TerpCamDirectService(
      {} as never,
      { requestRelay: () => true, requestStreamRelay: () => false } as never,
      { relayUrl: 'http://relay.invalid/terpcam/relay' } as never,
      {} as never,
    );
    const proxy = await new StreamRelayService(direct).openProxy(new URL('rtsp://192.0.2.9/live'), DEVICE, 30_000);
    const reader = connect(proxy.url);
    await new Promise(resolve => reader.once('close', resolve));
    expect(proxy.failure()?.message).toMatch('could not ask the controller');
    proxy.close();
  });

  it('outlives connections its proxy could not accept', async () => {
    const listen = jest.spyOn(net.Server.prototype, 'listen');
    const { proxy } = await setUp();
    const server = listen.mock.contexts.at(-1) as unknown as net.Server;
    listen.mockRestore();

    // Node raises an error nobody listens for as an uncaught exception, which ends the process.
    for (let refused = 0; refused < 2; refused += 1) expect(() => server.emit('error', new Error('accept EMFILE'))).not.toThrow();
    proxy.close();
  });
});

describe('an upgrade that is reset by its sender', () => {
  it.each([
    ['of a relay', '/terpcam/relay', 'terpcam-relay'],
    ['nothing here answers', '/nowhere', 'websocket'],
  ])('ends that connection alone, one %s', (_which, url, upgrade) => {
    const direct = new TerpCamDirectService({} as never, {} as never, { relayUrl: '' } as never, {} as never);
    const conn = new net.Socket();
    const answered = jest.spyOn(conn, 'write').mockReturnValue(true);
    const ended = jest.spyOn(conn, 'end').mockReturnValue(conn);
    (direct as unknown as { onUpgrade: Upgrade }).onUpgrade({ url, headers: { upgrade } } as unknown as http.IncomingMessage, conn, Buffer.alloc(0));

    expect(answered.mock.calls.length + ended.mock.calls.length).toBe(1);
    expect(() => conn.emit('error', new Error('read ECONNRESET'))).not.toThrow();
    conn.destroy();
  });
});
