import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CAPTURE_BUDGET_SECONDS } from '@fg2/shared-types/v1-schemas';
import { withoutCredentials } from '@common/log-path';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { TunnelService } from '@modules/tunnel/tunnel.service';
import { CameraWithSecret } from './cameras.service';
import { runFfmpeg, streamSlot } from './ffmpeg';
import { orientationArgs, orientationOf } from './orientation';
import { StreamRelayService, type StreamRelayProxy } from './stream-relay.service';
import { saidOfStream } from './stream-url';
import { TerpCamDirectService } from './terpcam-direct.service';

/**
 * One still, from whichever camera is asked and by whichever path reaches it.
 * The schedule is the poller's; what a single read costs and which path it takes
 * is here.
 *
 * A Terp Cam is read off its video stream by this server, over a relay the
 * device it is paired at opens to the cloud - or, where its device switched the
 * camera's own RTSP stream on at pairing and says so (`webcam_rtsp=on`), off that
 * stream, through the device, like any other camera on the tent's network.
 * Every other camera is an address ffmpeg opens, through a device in the tent
 * where the stream only exists on the tent's own network.
 *
 * Through a device means over a relay it dials in for where it says it can
 * (`stream_relay=on`, `StreamRelayService`), and through its MQTT tunnel where
 * it does not - firmware from before the stream relay.
 *
 * Either way a read has `CAPTURE_BUDGET_SECONDS` from the moment it is asked
 * for, its wait for a turn at ffmpeg included, and every step inside it is
 * given what is left of that where it is less than the step's own limit. The
 * poller and the test button run the same read, so a picture somebody is
 * waiting for is never held up for longer than the schedule allows a camera.
 */

/** How long one ffmpeg run may take on a stream before it is ended. */
const FFMPEG_TIMEOUT_MS = 90_000;

/** A run is not started with less of the budget left than this: it could not connect and decode a keyframe. */
const MIN_RUN_MS = 10_000;

// When the connection to a camera drops mid-frame (e.g. through a firmware tunnel),
// ffmpeg still emits the partially decoded frame and exits successfully, only noting
// the corruption on stderr at warning level. Frames whose stderr matches one of these
// decoder/demuxer corruption indicators are discarded instead of saved.
const FFMPEG_CORRUPT_FRAME_PATTERN =
  /EOI missing|No JPEG data found|error while decoding|concealing \d+|Packet corrupt|corrupt decoded frame|incomplete frame|RTP: missed|truncat/i;

/**
 * A corrupt frame means the camera was reachable and streaming, so unlike
 * connection failures it does not count towards the retry backoff.
 */
export class CorruptFrameError extends Error {}

/**
 * A Terp Cam serving its own stream whose device has not reported where on its
 * network the camera answers - right after pairing, while the device sweeps its
 * LAN for it, or after the camera moved. Nothing was asked of the camera, so it
 * does not count towards the backoff either: the device says so when it has
 * found it, and then the camera is read at once.
 */
export class CameraNotFoundYetError extends Error {
  /**
   * `isolated`: the device's last sweep of its network reached nothing but the
   * router (`lan_isolated=on`) - a guest Wi-Fi or client isolation, where it
   * will not find the camera however long it looks. Said apart, because the
   * grower has to change the Wi-Fi rather than wait.
   */
  constructor(isolated = false) {
    super(
      isolated
        ? 'the device has not yet found its camera on its network: nothing else on that network answers it'
        : 'the device has not yet found its camera on its network',
    );
  }
}

// A single still needs no stream analysis as long as ffmpeg can read the frame
// size straight from the camera's parameter sets, so the probe budget is kept
// minimal: raising it makes ffmpeg analyse until it can also estimate the frame
// rate, which measurably doubles the time a still takes. Some cameras do not
// have those parameter sets ready on every connect, and ffmpeg then gives up
// within this budget with "Could not find codec parameters". That is rare and
// clears by itself, so rather than slow down every poll, spend the larger
// budget only on the run that reported it — without the retry a single such
// connect would push the camera into the poll backoff.
const FFMPEG_FAST_PROBE_ARGS = ['-probesize', '32', '-analyzeduration', '0'];
const FFMPEG_FULL_PROBE_ARGS = ['-probesize', '5000000', '-analyzeduration', '5000000'];
const FFMPEG_MISSING_CODEC_PARAMS_PATTERN = /Could not find codec parameters/i;

/**
 * What ffmpeg is run with for one still off `streamUrl`: only keyframes are
 * decoded, and the first is handed on at once. `nobuffer` keeps a live stream
 * from being buffered while ffmpeg looks at it, by dropping what it reads while
 * it does - over HTTP that is a snapshot URL's one and only JPEG, and ffmpeg 8
 * then encodes nothing. So an HTTP(S) address is read without it.
 */
export const stillArgs = (
  streamUrl: string,
  camera: Pick<CameraWithSecret, 'url' | 'transport'> & Partial<Pick<CameraWithSecret, 'orientation'>>,
  probeArgs: string[],
): string[] => [
  ...(camera.url?.startsWith('rtsp://') ? ['-rtsp_transport', camera.transport ?? 'tcp'] : []),
  ...(/^https?:/i.test(camera.url ?? '') ? [] : ['-fflags', 'nobuffer']),
  '-flags',
  'low_delay',
  ...probeArgs,
  '-skip_frame',
  'nokey',
  '-i',
  streamUrl,
  ...orientationArgs(orientationOf(camera)),
  '-q:v',
  '20',
  '-vframes',
  '1',
  '-f',
  'mjpeg',
  '-',
];

/**
 * Where a Terp Cam serving its own stream is read on its device's network: the
 * full-resolution main stream, logged in to with the password its device gave
 * it. Null while the device has not reported where the camera answers. The
 * address goes into a URL the tunnel connects to, so it is taken only as an
 * IPv4 address.
 */
export const terpCamStreamUrl = (ip: string | null, secret: string | null): string | null => {
  if (!ip || !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return null;
  const url = new URL(`rtsp://${ip}:10554/tcp/av0_0`);
  if (secret) {
    url.username = 'admin';
    url.password = secret;
  }
  return url.toString();
};

@Injectable()
export class CaptureService {
  constructor(
    private readonly tunnel: TunnelService,
    private readonly terpCamDirect: TerpCamDirectService,
    private readonly streamRelay: StreamRelayService,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
  ) {}

  /**
   * One still, turned the way the camera is set to be. A Terp Cam is read in
   * full resolution or not at all: there is no smaller picture to fall back on,
   * and a poll left without one is better than a downgraded one in the
   * timelapse.
   */
  public async readStill(camera: CameraWithSecret): Promise<Buffer> {
    const deadline = Date.now() + CAPTURE_BUDGET_SECONDS * 1000;
    if (camera.kind === 'rtsp') return streamSlot(() => this.readFromStream(camera, deadline));
    // Whether the device reads its Terp Cam off the camera's own stream rather than over the relay.
    const hardware: Record<string, string> = camera.kind === 'terpcam_controller' && camera.deviceId ? await this.hardwareOf(camera.deviceId) : {};
    if (hardware.webcam_rtsp === 'on') {
      const url = terpCamStreamUrl(camera.ip, camera.secret);
      if (!url) throw new CameraNotFoundYetError(hardware.lan_isolated === 'on');
      return streamSlot(() => this.readFromStream({ ...camera, url, transport: 'tcp', tunnel: true }, deadline));
    }
    if (!this.terpCamDirect.canReach(camera)) {
      throw new Error('this camera answers to no device that could bridge it to this server');
    }
    return this.terpCamDirect.captureStill(camera, deadline);
  }

  /** Whether the device carries a stream over a relay of its own rather than its MQTT tunnel. */
  private async relaysStreams(deviceId: string): Promise<boolean> {
    return this.streamRelay.enabled() && (await this.hardwareOf(deviceId)).stream_relay === 'on';
  }

  private async hardwareOf(deviceId: string): Promise<Record<string, string>> {
    const device = await this.devices
      .findOne({ id: deviceId }, { 'state.hardware.webcam_rtsp': 1, 'state.hardware.stream_relay': 1, 'state.hardware.lan_isolated': 1 })
      .lean<{ state?: { hardware?: Record<string, string> } }>();
    return device?.state?.hardware ?? {};
  }

  private async readFromStream(camera: CameraWithSecret, deadline: number): Promise<Buffer> {
    if (!camera.url) {
      throw new Error('this camera has no stream address');
    }
    const left = () => deadline - Date.now();
    if (left() < MIN_RUN_MS) {
      throw new Error(`timed out waiting for a turn at ffmpeg: no picture within the ${CAPTURE_BUDGET_SECONDS / 60} minutes a read has`);
    }

    // A camera that is only visible from the tent is read through a device
    // standing there, which answers on a local port: over a relay where the
    // device can open one, else through its MQTT tunnel.
    let relay: StreamRelayProxy | undefined;
    let streamUrl = camera.url;
    if (camera.tunnel && camera.deviceId) {
      if (await this.relaysStreams(camera.deviceId)) {
        relay = await this.streamRelay.openProxy(new URL(camera.url), camera.deviceId, left());
        streamUrl = relay.url;
      } else {
        streamUrl = await this.tunnel.createTunnelProxyServer(new URL(camera.url), camera.deviceId);
      }
    }
    try {
      return await this.readThrough(streamUrl, { ...camera, url: camera.url }, left, relay);
    } finally {
      relay?.close();
    }
  }

  private async readThrough(
    streamUrl: string,
    camera: CameraWithSecret & { url: string },
    left: () => number,
    relay: StreamRelayProxy | undefined,
  ): Promise<Buffer> {
    let attempt = await this.runFfmpegStill(streamUrl, camera, FFMPEG_FAST_PROBE_ARGS, Math.min(FFMPEG_TIMEOUT_MS, left()));
    if (attempt.failure && FFMPEG_MISSING_CODEC_PARAMS_PATTERN.test(attempt.stderr) && left() >= MIN_RUN_MS) {
      attempt = await this.runFfmpegStill(streamUrl, camera, FFMPEG_FULL_PROBE_ARGS, Math.min(FFMPEG_TIMEOUT_MS, left()));
    }

    if (attempt.failure) {
      // What ffmpeg wrote says why, where its exit message only says that it
      // failed - and the caller puts this reason in front of a person. Redacted
      // because ffmpeg quotes the whole command line back, URL credentials and
      // all, and this text reaches a log and a diary entry; and in the address
      // the person gave, not the tunnel's port here. A run that was ended for
      // taking too long says so: what it wrote until then is not why.
      // A relay that never opened is why, not the dropped connection ffmpeg saw.
      const reason =
        relay?.failure()?.message ??
        (attempt.failure instanceof CorruptFrameError || attempt.timedOut
          ? attempt.failure.message
          : attempt.stderr.trim() || attempt.failure.message);
      attempt.failure.message = withoutCredentials(saidOfStream(reason, streamUrl, camera.url));
      throw attempt.failure;
    }

    return attempt.stdout;
  }

  private async runFfmpegStill(
    streamUrl: string,
    camera: Pick<CameraWithSecret, 'url' | 'transport' | 'orientation'>,
    probeArgs: string[],
    timeoutMs: number,
  ): Promise<{ stdout: Buffer; stderr: string; failure?: Error; timedOut?: boolean }> {
    const { error, stdout, stderr } = await runFfmpeg(
      stillArgs(streamUrl, camera, probeArgs),
      // Decoder messages about corrupt/truncated frames (e.g. "EOI missing,
      // emulating") are logged at warning level, so "error" would hide them.
      { loglevel: 'warning', timeoutMs, maxBuffer: 5 * 1024 * 1024 },
    );

    // Ended by the timeout above rather than finished. execFile also kills a
    // run whose output overflows, which is a failure of another kind.
    const timedOut = !!error?.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
    const corruptionIndicator = !error && FFMPEG_CORRUPT_FRAME_PATTERN.exec(stderr)?.[0];
    const failure = timedOut
      ? new Error(`timed out after ${Math.round(timeoutMs / 1000)} s without a picture`)
      : (error ??
        (corruptionIndicator
          ? new CorruptFrameError(`discarding corrupt frame ("${corruptionIndicator}")`)
          : stdout.length === 0
            ? new Error('ffmpeg produced no output')
            : undefined));
    return { stdout, stderr, failure, timedOut };
  }
}
