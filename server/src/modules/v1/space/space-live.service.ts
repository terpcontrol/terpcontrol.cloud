import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { SpaceLive, SpaceLiveDevice, TimelineDevice } from '@fg2/shared-types/v1';
import { fromTheNight } from '@fg2/shared-types/v1-schemas';
import { lastStillSeen, seenIn } from '@common/v1/camera-placements';
import { CALLED_FIELDS, devicesCalledIn } from '@common/v1/device-called';
import { Stood, stoodIn } from '@common/v1/device-placements';
import { Span } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { StoredTargetChange } from '@database/schemas/v1/target-changes.schema';
import { DataService, LiveReading } from '@modules/data/data.service';
import type { Settling } from '../device/held-targets';
import { VERDICT_STEP_SECONDS } from '../overview/climate-verdict';
import { settlingsOf } from '../phase/target-record';
import { co2MorningOf, liveOfDevice, mergeLive } from './space-live';

/**
 * The newest reading of every device standing in a space, as one answer. One
 * Influx query per device, which is the cost the home screen pays per card; the
 * home reads every space's devices in one go and hands them in, so it pays it
 * once per device and not once per space per device.
 */
@Injectable()
export class SpaceLiveService {
  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    private readonly data: DataService,
    @Optional() @InjectModel(MODEL_V1.targetChange) private readonly targetRecord: Model<StoredTargetChange> | null = null,
  ) {}

  /**
   * In the order they were claimed, which is the order a card lists them in.
   *
   * The hardware report comes with them because a target is only a target where
   * something can measure whether it is being held: the CO2 setpoint of a
   * controller with no sensor fitted is a figure the tent cannot be judged on,
   * and it is dropped where the device itself says there is none.
   */
  public async devicesIn(spaceIds: string[]): Promise<StoredDevice[]> {
    return this.devices
      .find({ spaceId: { $in: spaceIds } }, { id: 1, type: 1, spaceId: 1, configuration: 1, createdAt: 1, 'state.hardware': 1 })
      .sort({ createdAt: 1, id: 1 })
      .lean<StoredDevice[]>();
  }

  /**
   * Every device that stood in a place inside a stretch of time, each with the
   * part of the stretch it stood there: what a read about the past is made of,
   * where `devicesIn` is what a read about now is made of.
   */
  public stoodIn(spaceIds: string[], span: Span): Promise<Stood[]> {
    return stoodIn(this.devices, spaceIds, span, {
      ...CALLED_FIELDS,
      configuration: 1,
      'state.hardware': 1,
      // Where its readings begin for whoever holds it now (`readsFromOf`).
      'state.claimedAt': 1,
      'state.readsFrom': 1,
    });
  }

  /** What the devices some lines of a place name are called there (`calledIn`). */
  public calledIn(deviceIds: readonly (string | null)[], ownerId: string): Promise<TimelineDevice[]> {
    return devicesCalledIn(this.devices, deviceIds, ownerId);
  }

  /**
   * Each device's newest reading and what it aims at, with the hour after a
   * change somebody made to its targets or its mode (`settlingsOf`): a fridge
   * just set from 25 °C to 20 °C is on its way there, not too warm.
   */
  public async readingsOf(devices: StoredDevice[], now: Date = new Date()): Promise<SpaceLiveDevice[]> {
    const settling = await this.settlingOf(devices, now);
    return Promise.all(devices.map(async device => this.judgedLive(device, await this.data.live(device.id), now, settling.get(device.id) ?? null)));
  }

  /**
   * `liveOfDevice`, with a CO2 card above its band by day told whether that is
   * still what the night left: read through the verdict's windows, so the card
   * and the day's verdict say the same of the morning. The extra read is only
   * paid where the card would otherwise say too high.
   */
  public async judgedLive(device: StoredDevice, reading: LiveReading, now: Date, settling: Settling | null): Promise<SpaceLiveDevice> {
    const live = liveOfDevice({ device, reading }, now, settling);
    const morning = co2MorningOf(device, live, now);
    if (!morning) return live;

    const points = await this.data.points(device.id, 'co2', { startsAt: morning.startsAt, endsAt: now, stepSeconds: VERDICT_STEP_SECONDS });
    return fromTheNight(
      points.map(point => point.value),
      morning.high,
    )
      ? liveOfDevice({ device, reading }, now, settling, true)
      : live;
  }

  /** The hour after a change, per device still in one; none where the record cannot be read here. */
  private settlingOf(devices: StoredDevice[], now: Date = new Date()): ReturnType<typeof settlingsOf> {
    return this.targetRecord ? settlingsOf(this.targetRecord, devices, now) : Promise.resolve(new Map());
  }

  public async liveOf(spaceId: string): Promise<SpaceLive> {
    const [devices, cameras] = await Promise.all([
      this.devicesIn([spaceId]).then(rows => this.readingsOf(rows)),
      this.cameras.find({ spaceId, removedAt: null }, { id: 1, spaceId: 1, placements: 1, 'state.lastStillAt': 1 }).lean<CameraDocument[]>(),
    ]);

    return {
      spaceId,
      ...mergeLive(devices),
      devices,
      cameras: seenIn(cameras, [spaceId]).map(camera => ({ cameraId: camera.id, lastStillAt: lastStillSeen(camera)?.toISOString() ?? null })),
    };
  }
}
