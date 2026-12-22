import { createHash } from 'node:crypto';
import { Inject, Injectable, OnApplicationShutdown, OnModuleInit, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { VALUE_AGE } from '@fg2/shared-types/v1-schemas';
import { BackgroundWork } from '@common/background-work';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { logger } from '@utils/logger';
import { MqttClientService } from '../mqtt/mqtt-client.service';
import { DEVICE_GROW, DeviceGrowPort, GrowPush } from './device-grow.port';
import { announcesGrow, parseAct } from './grow-acts';
import { deviceTopic } from './topics';

type GrowPushState = NonNullable<StoredDevice['state']['growPush']>;

/** How often a grow-capable device online is looked at again. */
const TICK_MS = 60_000;

/** How many `act:` keys a device row remembers: four times the device's own queue, so no repeat outlives them. */
const ACT_KEYS_KEPT = 32;

/**
 * The `grow` command (docs/device-protocol.md 8.7) and the `act:` lines that answer it (6.4).
 *
 * A device is sent the command only once it announced `grow` in `caps`; firmware that does not know it would drop
 * it without a word anyway, but the rule is that nothing new is sent to a device that did not ask for it. It is sent
 * when the device fetches (it just connected), when it announces the capability, after every `act:` line (that push
 * is the device's acknowledgement), and whenever what it would say has changed: a once-a-minute pass over the
 * devices online compares a hash of the push with the last one sent, which is how a task added in the app, a phase
 * started or the day turning at the owner's midnight reach the display without a hook on every write in the app.
 */
@Injectable()
export class DeviceGrowPushService implements OnModuleInit, OnApplicationShutdown {
  private readonly work = new BackgroundWork();

  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    private readonly mqtt: MqttClientService,
    @Optional() @Inject(DEVICE_GROW) private readonly grow: DeviceGrowPort | null = null,
  ) {}

  public onModuleInit(): void {
    if (this.grow) this.work.repeat('The grow pushes', () => this.run(), TICK_MS);
  }

  public onApplicationShutdown(): void {
    this.work.stop();
  }

  /** The devices online that announce the screens, each sent what has changed. */
  public async run(now: Date = new Date()): Promise<void> {
    const since = new Date(now.getTime() - VALUE_AGE.staleSeconds * 1000);
    const devices = await this.devices
      .find({
        'state.lastSeenAt': { $gte: since },
        'state.hardware.caps': /grow/,
        // A device sent a push and since taken out of its place, or released, is told to show nothing.
        $or: [{ ownerId: { $ne: null }, spaceId: { $ne: null } }, { 'state.growPush': { $ne: null } }],
      })
      .lean<StoredDevice[]>();
    for (const device of devices) {
      await this.push(device, { force: false, now }).catch(error => logger.error(`Grow push to ${device.id} failed: ${String(error)}`));
    }
  }

  /**
   * Sends the device what its display should show, if it announced the screens. `force` sends it even when nothing
   * changed: the device has just connected, or is waiting for the answer to what it did.
   */
  public async push(device: StoredDevice, options: { force: boolean; now?: Date }): Promise<boolean> {
    if (!this.grow || !announcesGrow(device.state.hardware)) return false;

    const now = options.now ?? new Date();
    const push: GrowPush | null = await this.grow.pushFor(device, now);
    const last = device.state.growPush ?? null;

    // A device in no place has no grow and nowhere to write to: it shows nothing, as a device without the cloud does.
    // One that was sent a grow is told so once - taken out of its tent, or sold on, it would otherwise go on showing
    // the grow and its tasks, its next owner's display included, until it restarts.
    if (!push) {
      if (!last) return false;
      if (!(await this.claim(device.id, last, null, options.force))) return false;
      const sent = this.mqtt.publish(deviceTopic(device.id, 'command'), JSON.stringify({ action: 'grow', rev: last.rev + 1, none: true }));
      // Not sent is tried again by the next pass, which still finds it.
      if (!sent) await this.devices.updateOne({ id: device.id }, { $set: { 'state.growPush': last } });
      return sent;
    }

    const hash = createHash('sha1').update(JSON.stringify(push)).digest('hex').slice(0, 16);
    if (!options.force && last?.hash === hash) return false;

    const rev = (last?.rev ?? 0) + 1;
    if (!(await this.claim(device.id, last, { rev, hash, sentAt: now }, options.force))) return false;
    const sent = this.mqtt.publish(deviceTopic(device.id, 'command'), JSON.stringify({ action: 'grow', rev, ...push }));
    // Not sent - the broker away as the device connects - is sent by the next pass: what it holds is no longer what
    // was last sent.
    if (!sent) {
      await this.devices.updateOne({ id: device.id }, { $set: { 'state.growPush.hash': '' } });
      return false;
    }
    return true;
  }

  /**
   * Takes the next revision before it is published. The minute's pass runs beside the device's own messages, so it
   * takes it only if nothing was sent since it read the device: one that read the grow before an `act:` was written
   * must not overwrite the answer to it with what the display showed before. A forced push - the answer itself, or
   * a fetch - always takes it.
   */
  private async claim(deviceId: string, last: GrowPushState | null, next: GrowPushState | null, force: boolean): Promise<boolean> {
    const unchanged = last ? { 'state.growPush.rev': last.rev } : { 'state.growPush': null };
    const claimed = await this.devices.updateOne({ id: deviceId, ...(force ? {} : unchanged) }, { $set: { 'state.growPush': next } });
    return force || claimed.matchedCount > 0;
  }

  /**
   * An `act:` line. A line seen before - one the broker delivered twice; the device publishes each line once - is
   * dropped; every other one is handed to the diary, and the device is sent the push that shows the outcome. A line
   * the diary cannot take is logged and kept as seen: the device does not send it again, so there is nothing to wait
   * for.
   */
  public async act(device: StoredDevice, line: string, now: Date = new Date()): Promise<void> {
    const act = parseAct(line);
    if (!act || !this.grow) return;

    if (device.state.growActs?.includes(act.key)) return;

    await this.grow.act(device, act, now);
    await this.devices.updateOne({ id: device.id }, { $push: { 'state.growActs': { $each: [act.key], $slice: -ACT_KEYS_KEPT } } });

    const fresh = await this.devices.findOne({ id: device.id }).lean<StoredDevice>();
    if (fresh) await this.push(fresh, { force: true, now });
  }
}
