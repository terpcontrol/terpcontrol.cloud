import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { Injectable } from '@nestjs/common';
import { logger } from '@utils/logger';
import { type RelaySocket, TerpCamDirectService } from './terpcam-direct.service';

/** The port a stream URL that names none is reached on, by its scheme; anything else is 80. */
const DEFAULT_PORTS: Record<string, number> = { 'rtsp:': 554, 'rtsps:': 322, 'rtmp:': 1935, 'rtmps:': 443, 'https:': 443 };

/**
 * The largest chunk sent down to the device in one frame. The firmware holds a
 * frame whole in a 2 KB buffer, and what goes this way - RTSP requests, RTCP
 * reports - is small anyway.
 */
const DOWN_CHUNK_BYTES = 1024;

/** A local address ffmpeg opens, carried to the camera by its device's relay. */
export interface StreamRelayProxy {
  /** The stream URL with its host and port swapped for the proxy's, login and path kept. */
  url: string;
  /** Why the last connection through the proxy got no relay, which ffmpeg cannot say: it only sees the connection drop. */
  failure(): Error | undefined;
  /** Stops taking connections; one still open ends with its relay. */
  close(): void;
}

/**
 * A stream camera on a device's network, read over the relay the device dials
 * in for rather than through the MQTT tunnel.
 *
 * The tunnel carries a connection as base64 in JSON, 127 bytes a message and a
 * few messages per pass of the device's loop, none while somebody is at its
 * display, over QoS 0 - and a single lost message stalls the connection, which
 * the server delivers strictly in order, until it times out. ffmpeg has to pull
 * the whole stream through that until a keyframe arrives, P-frames before it
 * included, so a camera read that way delivers a still only now and then. The
 * relay is a TCP connection of its own from the device to the API, carried by a
 * task of its own on the device: the Terp Cam's path, which got its stills
 * through where the tunnel did not.
 *
 * Only a device that reports `stream_relay=on` is asked; every other one keeps
 * the tunnel (`CaptureService`).
 */
@Injectable()
export class StreamRelayService {
  /**
   * One stream relay per device at a time, as the tunnel had one connection per
   * device: the device runs one relay at a time and ignores a second request,
   * which would only wait out the dial-in.
   */
  private readonly turns = new Map<string, Promise<void>>();

  constructor(private readonly relay: TerpCamDirectService) {}

  /** Whether streams can go over a relay at all on this server. */
  public enabled(): boolean {
    return this.relay.relaysStreams();
  }

  /**
   * Listen on a local port for `deviceId`'s stream at `streamUrl`: every
   * connection there is one relay, opened once the device's turn comes. `waitMs`
   * bounds the turn and the dial-in together.
   */
  public async openProxy(streamUrl: URL, deviceId: string, waitMs: number): Promise<StreamRelayProxy> {
    const host = streamUrl.hostname;
    const port = streamUrl.port ? parseInt(streamUrl.port, 10) : (DEFAULT_PORTS[streamUrl.protocol] ?? 80);
    let failure: Error | undefined;
    const server = createServer(client => {
      failure = undefined;
      this.carry(client, deviceId, host, port, waitMs).catch((error: Error) => {
        failure = error;
        client.destroy();
      });
    });
    await new Promise<void>((resolve, reject) => {
      // For the server's whole life: a connection that cannot be accepted later is an error of its own.
      server.on('error', reject);
      server.listen({ port: 0, host: '127.0.0.1' }, resolve);
    });
    const local = (server.address() as AddressInfo).port;
    const url = new URL(streamUrl.toString());
    url.hostname = '127.0.0.1';
    url.port = String(local);
    logger.info(`Stream relay proxy listening on ${local} for ${host}:${port} at device ${deviceId}`);
    return { url: url.toString(), failure: () => failure, close: () => closeServer(server) };
  }

  /** Carry one local connection to the camera over a relay of its own. */
  private async carry(client: Socket, deviceId: string, host: string, port: number, waitMs: number): Promise<void> {
    // ffmpeg writes its first request at once; it waits here until the relay is up.
    client.pause();
    const held: Buffer[] = [];
    let clientGone = false;
    client.on('data', chunk => held.push(chunk));
    client.on('error', () => undefined);
    client.once('close', () => (clientGone = true));

    const started = Date.now();
    const release = await this.turn(deviceId, waitMs);
    let socket: RelaySocket;
    try {
      if (clientGone) throw new Error('the stream reader went away before the relay opened');
      socket = await this.relay.openStreamRelay(deviceId, host, port, Math.max(0, waitMs - (Date.now() - started)));
    } catch (error) {
      release();
      throw error;
    }
    void socket.hungUp.then(release);

    socket.on('message', (chunk: Buffer) => {
      if (!client.destroyed) client.write(chunk);
    });
    // The device hangs up when the camera closes the connection, or when it is told to.
    void socket.hungUp.then(() => client.end());

    const send = (chunk: Buffer) => {
      for (let at = 0; at < chunk.length; at += DOWN_CHUNK_BYTES) socket.send(chunk.subarray(at, at + DOWN_CHUNK_BYTES));
    };
    client.removeAllListeners('data');
    held.forEach(send);
    client.on('data', send);
    if (clientGone) {
      void socket.close();
      return;
    }
    client.once('close', () => void socket.close());
    client.resume();
  }

  /**
   * Wait for the device's turn, for at most `waitMs`, and hand back what ends it.
   * One that is not given in time is given up, and the next in line waits only
   * for the one before.
   */
  private async turn(deviceId: string, waitMs: number): Promise<() => void> {
    const before = this.turns.get(deviceId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>(resolve => (release = resolve));
    const tail = before.then(() => mine);
    this.turns.set(deviceId, tail);
    void tail.then(() => {
      if (this.turns.get(deviceId) === tail) this.turns.delete(deviceId);
    });

    let timer: NodeJS.Timeout | undefined;
    const given = await Promise.race([
      before.then(() => true),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), waitMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    if (!given) {
      release();
      throw new Error('the device was still carrying another stream');
    }
    return release;
  }
}

function closeServer(server: Server): void {
  server.close(error => {
    if (error) logger.error(`Error closing stream relay proxy: ${error}`);
  });
}
