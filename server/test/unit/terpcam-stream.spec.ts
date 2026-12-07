import { jest } from '@jest/globals';
import { CaptureService, terpCamStreamUrl } from '@modules/v1/camera/capture.service';

/**
 * A Terp Cam whose device switched the camera's own RTSP stream on is read off
 * that stream through the device's tunnel, like any camera on the tent's
 * network; one whose device says nothing of the kind keeps the relay.
 */

type Run = { stdout: Buffer; stderr: string; failure?: Error; timedOut?: boolean };
type RunFfmpeg = (url: string, camera: { url: string; transport: string }, probe: string[], timeoutMs: number) => Promise<Run>;

const TERPCAM = {
  id: 'camera-terpcam',
  kind: 'terpcam_controller',
  deviceId: 'device-1',
  did: 'AAC0000001ABCDE',
  ip: '10.0.0.40',
  secret: 'Sx4kq9Pz2mWa',
  url: null,
  transport: null,
  tunnel: false,
};

const devicesReporting = (hardware: Record<string, string>) => ({
  findOne: jest.fn(() => ({ lean: async () => ({ state: { hardware } }) })),
});

const build = (hardware: Record<string, string>) => {
  const tunnel = { createTunnelProxyServer: jest.fn(async () => 'rtsp://admin:Sx4kq9Pz2mWa@127.0.0.1:41234/tcp/av0_0') };
  const relay = { canReach: jest.fn(() => true), captureStill: jest.fn(async () => Buffer.from('relayed')) };
  const proxy = {
    url: 'rtsp://admin:Sx4kq9Pz2mWa@127.0.0.1:41999/tcp/av0_0',
    failure: jest.fn((): Error | undefined => undefined),
    close: jest.fn(),
  };
  const streamRelay = { enabled: jest.fn(() => true), openProxy: jest.fn(async () => proxy) };
  const service = new CaptureService(tunnel as never, relay as never, streamRelay as never, devicesReporting(hardware) as never);
  const run = jest.fn<RunFfmpeg>(async () => ({ stdout: Buffer.from('jpeg'), stderr: '' }));
  (service as unknown as { runFfmpegStill: RunFfmpeg }).runFfmpegStill = run;
  return { service, tunnel, relay, streamRelay, proxy, run };
};

describe('the stream a Terp Cam serves itself', () => {
  it('is read through its device tunnel at the address the device reported, over TCP', async () => {
    const { service, tunnel, relay, run } = build({ webcam_rtsp: 'on' });

    await expect(service.readStill(TERPCAM as never)).resolves.toEqual(Buffer.from('jpeg'));

    expect(relay.captureStill).not.toHaveBeenCalled();
    const [target, deviceId] = tunnel.createTunnelProxyServer.mock.calls[0] as unknown as [URL, string];
    expect(target.toString()).toBe('rtsp://admin:Sx4kq9Pz2mWa@10.0.0.40:10554/tcp/av0_0');
    expect(deviceId).toBe('device-1');
    expect(run.mock.calls[0][1]).toMatchObject({ transport: 'tcp' });
  });

  it('is not tried before the device has said where the camera answers', async () => {
    const { service, tunnel } = build({ webcam_rtsp: 'on' });

    await expect(service.readStill({ ...TERPCAM, ip: null } as never)).rejects.toThrow('not yet found its camera');
    expect(tunnel.createTunnelProxyServer).not.toHaveBeenCalled();
  });

  it('says so apart when the device finds nothing else on its network either', async () => {
    const { service } = build({ webcam_rtsp: 'on', lan_isolated: 'on' });

    await expect(service.readStill({ ...TERPCAM, ip: null } as never)).rejects.toThrow('nothing else on that network answers');
  });

  it('leaves a camera its device does not stream on the relay', async () => {
    for (const hardware of [{ webcam_rtsp: 'off' }, {}] as Record<string, string>[]) {
      const { service, tunnel, relay } = build(hardware);

      await expect(service.readStill(TERPCAM as never)).resolves.toEqual(Buffer.from('relayed'));
      expect(tunnel.createTunnelProxyServer).not.toHaveBeenCalled();
      expect(relay.captureStill).toHaveBeenCalled();
    }
  });
});

describe('a stream read through a device', () => {
  const RTSP = { id: 'camera-rtsp', kind: 'rtsp', deviceId: 'device-1', url: 'rtsp://u:p@192.0.2.30/live', transport: 'tcp', tunnel: true };

  it('goes over a relay where the device can carry one, and the proxy is closed after the read', async () => {
    const { service, tunnel, streamRelay, proxy, run } = build({ stream_relay: 'on' });

    await expect(service.readStill(RTSP as never)).resolves.toEqual(Buffer.from('jpeg'));

    expect(tunnel.createTunnelProxyServer).not.toHaveBeenCalled();
    const [target, deviceId] = streamRelay.openProxy.mock.calls[0] as unknown as [URL, string];
    expect(target.toString()).toBe('rtsp://u:p@192.0.2.30/live');
    expect(deviceId).toBe('device-1');
    expect(run.mock.calls[0][0]).toBe(proxy.url);
    expect(proxy.close).toHaveBeenCalled();
  });

  it('carries a Terp Cam serving its own stream the same way', async () => {
    const { service, tunnel, streamRelay } = build({ webcam_rtsp: 'on', stream_relay: 'on' });

    await expect(service.readStill(TERPCAM as never)).resolves.toEqual(Buffer.from('jpeg'));
    expect(tunnel.createTunnelProxyServer).not.toHaveBeenCalled();
    expect((streamRelay.openProxy.mock.calls[0] as unknown as [URL])[0].toString()).toBe('rtsp://admin:Sx4kq9Pz2mWa@10.0.0.40:10554/tcp/av0_0');
  });

  it('keeps the tunnel for firmware that does not say it can, and where no relay is configured', async () => {
    for (const [hardware, enabled] of [
      [{}, true],
      [{ stream_relay: 'off' }, true],
      [{ stream_relay: 'on' }, false],
    ] as [Record<string, string>, boolean][]) {
      const { service, tunnel, streamRelay } = build(hardware);
      streamRelay.enabled.mockReturnValue(enabled);

      await expect(service.readStill(RTSP as never)).resolves.toEqual(Buffer.from('jpeg'));
      expect(tunnel.createTunnelProxyServer).toHaveBeenCalled();
      expect(streamRelay.openProxy).not.toHaveBeenCalled();
    }
  });

  it('says why a relay did not open rather than what ffmpeg saw of it', async () => {
    const { service, proxy, run } = build({ stream_relay: 'on' });
    proxy.failure.mockReturnValue(new Error('the controller did not open the relay in time'));
    run.mockResolvedValue({ stdout: Buffer.alloc(0), stderr: 'Connection reset by peer', failure: new Error('exit 1') });

    await expect(service.readStill(RTSP as never)).rejects.toThrow('did not open the relay in time');
    expect(proxy.close).toHaveBeenCalled();
  });
});

describe('terpCamStreamUrl', () => {
  it('logs in as the admin account with the device password', () => {
    expect(terpCamStreamUrl('192.0.2.7', 'p@ss:w/rd')).toBe('rtsp://admin:p%40ss%3Aw%2Frd@192.0.2.7:10554/tcp/av0_0');
  });

  it('sends no login without a password', () => {
    expect(terpCamStreamUrl('192.0.2.7', null)).toBe('rtsp://192.0.2.7:10554/tcp/av0_0');
  });

  it('takes nothing but an IPv4 address', () => {
    for (const ip of [null, '', 'none', 'evil.test', '192.0.2.7:80/x', '192.0.2.7@evil.test']) {
      expect(terpCamStreamUrl(ip, 'secret')).toBeNull();
    }
  });
});
