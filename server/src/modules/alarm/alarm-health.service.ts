import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { CAMERA_STILLS, OFFLINE_RULE_NAME, RECEIPT_SECONDS, VALUE_AGE, heardAt, repeatSecondsOf } from '@fg2/shared-types/v1-schemas';
import { MODEL_V1 } from '@database/models';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { BackgroundWork } from '@common/background-work';
import { isOffline } from '@common/v1/value-age';
import { errorText } from '@utils/error-text';
import { logger } from '@utils/logger';
import { DataService, NewestSamples } from '../data/data.service';
import { AlarmEngineService } from './alarm-engine.service';
import { AlertService } from './alert.service';
import { ALARM_DEVICE_FIELDS, AlarmDevice } from './alarm.types';

/**
 * The alarms nothing reports.
 *
 * Every rule but these is answered by a reading arriving; silence is not a
 * reading, so a loop has to go and look. It asks two questions of the fleet: has
 * a device stopped saying anything, and has a camera stopped delivering
 * pictures. The first goes through the same state machine as every other rule -
 * the device carries an `offline` rule the cloud keeps for it - and the second
 * raises an alert of its own, because no threshold can express it.
 *
 * Both are on out of the box and both can be turned off: the offline rule by
 * disabling or silencing it, the stale warning by the switch on the camera. A
 * grower who wants neither says so once; nobody has to go and switch them on.
 */

const TICK_MS = 60 * 1000;

/** What one pass did, which is what the health card is drawn from and what a test reads. */
interface AlarmHealthPass {
  /** Claimed devices the pass went round. */
  devices: number;
  /**
   * Devices it could not decide about, because the store did not say whether
   * they had written anything since the cloud last heard them, or because
   * judging them failed. Their alarms were left as they stood.
   */
  unjudged: number;
}

/** The same, with the instant it finished, which is the half a screen needs and a test does not. */
type LastAlarmHealthPass = AlarmHealthPass & { ranAt: Date };

/**
 * How the loop itself is doing: its last completed pass, and the run of
 * failures since - which is the fact a bare log line could not carry.
 */
interface AlarmHealthState {
  last: LastAlarmHealthPass | null;
  /** Passes that have failed since the last one that completed. */
  failures: number;
  /** When the most recent of them failed, so a run that has stopped can be told from one that has not. */
  failedAt: Date | null;
}

@Injectable()
export class AlarmHealthService implements OnModuleInit, OnApplicationShutdown {
  private readonly work = new BackgroundWork();

  /**
   * The last pass and the failures after it, kept by this process and stored
   * nowhere, exactly as the retention sweep keeps its own night. A restart
   * answering "no pass yet" is honest; a row read back out of the database
   * would report a pass this server knows nothing about.
   */
  private state: AlarmHealthState = { last: null, failures: 0, failedAt: null };

  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.alarmRule) private readonly rules: Model<StoredAlarmRule>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    private readonly engine: AlarmEngineService,
    private readonly alerts: AlertService,
    private readonly data: DataService,
  ) {}

  public onModuleInit(): void {
    this.work.repeat('The alarm health loop', () => this.tick(), TICK_MS);
  }

  public onApplicationShutdown(): void {
    logger.info('Stopping the alarm health loop');
    this.work.stop();
  }

  /**
   * How the loop is doing, for the install's health card.
   *
   * It is answered rather than only logged because this loop is the whole
   * install's last line: while it cannot complete a pass there is no offline
   * alarm and no camera-stale alarm anywhere, and every alerts inbox on the
   * install says that nothing has gone wrong. A loop that fails every minute
   * writes a line a minute and looks, from every screen, exactly like a fleet
   * where nothing is the matter - which is the state this install spent a
   * hundred and seventy-five consecutive passes in without anyone seeing it.
   */
  public get health(): AlarmHealthState {
    return this.state;
  }

  /** One tick: a pass, and the note of how it went. The failure is re-thrown so the loop logs it as it always did. */
  private async tick(): Promise<void> {
    try {
      const pass = await this.run();
      this.state = { last: { ranAt: new Date(), ...pass }, failures: 0, failedAt: null };
    } catch (error) {
      this.state = { ...this.state, failures: this.state.failures + 1, failedAt: new Date() };
      throw error;
    }
  }

  /** One pass over the fleet. Public so it can be run once, in a test or by hand. */
  public async run(at: Date = new Date()): Promise<AlarmHealthPass> {
    // A device nobody has claimed has nobody to tell, and so has no offline rule.
    const devices = await this.devices.find({ ownerId: { $ne: null } }, ALARM_DEVICE_FIELDS).lean<AlarmDevice[]>();
    const heard = await this.spokeAt(devices, at);

    await this.keepStaleWarningOptOut();
    const unjudged = new Set(heard.unread);
    for (const device of devices) {
      // One device must not end the pass for every one after it.
      try {
        await this.checkDevice(device, at, heard);
      } catch (error) {
        unjudged.add(device.id);
        logger.error(`Failed judging whether device ${device.id} is offline: ${errorText(error)}`);
      }
    }
    await this.checkCameras(new Map(devices.map(device => [device.id, device])), at, heard);

    return { devices: devices.length, unjudged: unjudged.size };
  }

  /**
   * When each device was really last heard, which for most of the fleet is the
   * cloud's own note of it and for the rest is a stored reading that is newer
   * than the note.
   *
   * The newest reading is read from the measurement store rather than carried
   * on the device document, because a field on the document could only be
   * filled by a message arriving - and it is exactly the devices that have
   * stopped sending messages whose note is wrong. A device claimed into this
   * cloud has its note stamped by the same ingest that writes the sample, so
   * such a field would repeat `lastSeenAt` for the whole healthy fleet and
   * stand empty on the migrated devices this exists for, until a backfill went
   * to the store anyway. The proof lives in the store, so that is where it is
   * asked for, and there is one answer rather than two that can drift.
   *
   * Only the devices the note already calls gone are asked about. One heard
   * from within the last ten minutes is not about to be called offline, and a
   * reading could only agree with it - the correction shortens a silence and
   * never invents one - so the read covers exactly the devices whose answer it
   * could change. Each of them is asked about from its own last message, because
   * no sample older than that can answer the question being put to it: has this
   * device written anything since the cloud last heard from it. That is also
   * what keeps a pass answerable at all - a single read over the whole set has
   * to reach back to the oldest silence in it, which on a migrated fleet is most
   * of a year of every series in the store.
   */
  private spokeAt(devices: readonly AlarmDevice[], at: Date): Promise<NewestSamples> {
    const quiet = devices.filter(device => device.state.lastSeenAt !== null && isOffline(device.state.lastSeenAt, at));

    // From a moment before the last message: the sample it carried may be stamped a little earlier (`heardAt`).
    return this.data.newestSamplesOf(
      quiet.map(device => ({ deviceId: device.id, since: new Date(device.state.lastSeenAt!.getTime() - RECEIPT_SECONDS * 1000) })),
    );
  }

  /** The instant this device is dated by: its last message, or a stored reading that came after it. */
  private spokeLast(device: AlarmDevice, heard: NewestSamples): Date | null {
    return heardAt(device.state.lastSeenAt, heard.spokeAt.get(device.id) ?? null);
  }

  /**
   * The stale warning is opted out of rather than into, so a camera that
   * predates the switch has to come up with it on.
   *
   * A schema default only reaches a document being written, and the cameras a
   * migration carried over were written from the old shape by a transform that
   * never heard of this field - so several hundred of them would otherwise
   * arrive with the warning silently off and somebody would have to turn each
   * one on by hand. Filling it in here rather than in a migration step keeps
   * that true whichever way a row arrived, and costs a query that matches
   * nothing from the second pass onwards.
   */
  private async keepStaleWarningOptOut(): Promise<void> {
    await this.cameras.updateMany({ staleWarning: { $exists: false } }, { $set: { staleWarning: true } });
  }

  private async checkDevice(device: AlarmDevice, at: Date, heard: NewestSamples): Promise<void> {
    // A device that has never reported is not a device that has stopped: it is
    // one nobody has plugged in yet, and saying so every minute helps nobody.
    if (!device.state.lastSeenAt) return;

    await this.keepOfflineRule(device);
    // A device the store could not be asked about keeps its rule and keeps
    // whatever its alarm already said. The correction the store supplies can
    // only shorten a silence, so asserting one without it would be asserting
    // the longest silence the cloud can imagine on the strength of not having
    // looked - which is the sentence this loop was taught not to write.
    if (heard.unread.has(device.id)) return;

    // The silence is counted from when the device was last heard and not from
    // the cloud's note of it, so the span the diary states cannot be one the
    // same account's own stored readings run past.
    const spokeLast = this.spokeLast(device, heard)!;
    const quietSeconds = (at.getTime() - spokeLast.getTime()) / 1000;

    for (const rule of await this.rules.find({ deviceId: device.id, 'watch.metric': 'offline' }).lean<StoredAlarmRule[]>()) {
      // `forSeconds` is patience on top of what already counts as gone, so that
      // a rule asking for an hour means an hour of silence, not an hour of alert.
      const gone = isOffline(spokeLast, at) && quietSeconds >= VALUE_AGE.staleSeconds + rule.forSeconds;
      await this.engine.onVerdict(rule, device, quietSeconds, gone, at);
    }
  }

  /**
   * The rule the cloud keeps for every device it knows. It is a rule like any
   * other once it exists - it can be silenced, disabled or given a delivery of
   * its own - and it is written once rather than at the moment a device is
   * claimed, so a device that predates this loop gets one too.
   */
  private async keepOfflineRule(device: AlarmDevice): Promise<void> {
    await this.rules
      .findOneAndUpdate(
        { deviceId: device.id, 'watch.metric': 'offline', origin: 'always' },
        {
          $setOnInsert: {
            id: uuidv4(),
            createdAt: new Date(),
            deviceId: device.id,
            name: OFFLINE_RULE_NAME,
            // Field by field rather than as one object: the metric is already in
            // the query the upsert builds the document from, and an update that
            // wrote the whole subdocument would collide with it.
            'watch.kind': 'reading',
            'watch.output': null,
            'watch.upper': null,
            'watch.lower': null,
            // A controller that has gone quiet is the one alarm nothing else
            // can raise, so it is critical and, like every critical alarm, said
            // again until the device is back. Once written it is the
            // grower's rule: a severity or a repeat they changed stays changed.
            severity: 'critical',
            repeatSeconds: repeatSecondsOf('critical'),
            origin: 'always',
          },
        },
        { upsert: true, setDefaultsOnInsert: true },
      )
      .lean();
  }

  private async checkCameras(devices: Map<string, AlarmDevice>, at: Date, heard: NewestSamples): Promise<void> {
    let failed = 0;
    for (const camera of await this.cameras.find({ removedAt: null }).lean<CameraDocument[]>()) {
      // Nor must one camera end it for the ones after it.
      try {
        await this.checkCamera(camera, devices, at, heard);
      } catch (error) {
        failed += 1;
        logger.error(`Failed judging whether camera ${camera.id} is stale: ${errorText(error)}`);
      }
    }
    if (failed > 0) throw new Error(`${failed} camera(s) could not be judged`);
  }

  private async checkCamera(camera: CameraDocument, devices: Map<string, AlarmDevice>, at: Date, heard: NewestSamples): Promise<void> {
    // Nothing to compare against: a camera that has never delivered a picture
    // is a setup that is not finished, which its own page says better than an
    // alert would.
    if (!camera.state.lastStillAt || this.cannotJudge(camera, devices, heard)) return;

    const open = await this.alerts.openOfCamera(camera.id);
    const quietSeconds = (at.getTime() - camera.state.lastStillAt.getTime()) / 1000;
    // Judged by the stills it has missed, with a floor under that: a camera
    // asked every 30 seconds is not stale after two minutes, and one asked
    // every hour is not stale after a quarter of an hour.
    const missedSeconds = Math.max(camera.stillIntervalSeconds * CAMERA_STILLS.offlineAfter, VALUE_AGE.staleSeconds);
    const stale = quietSeconds >= missedSeconds;

    if (!stale && open) await this.alerts.settle(subjectOf(camera), open, quietSeconds, at);
    // A picture always ends an alert; only raising one asks whether the tent
    // is switched off - a controller in `workmode: off` is not driving it, so
    // nothing asks its camera for a picture.
    const switchedOff = !!camera.deviceId && devices.get(camera.deviceId)?.configuration?.workmode === 'off';
    if (stale && !open && !switchedOff && (await this.quietSinceAsked(camera, camera.state.lastStillAt, at)) >= missedSeconds) {
      await this.alerts.raise(subjectOf(camera), quietSeconds, at);
    }
  }

  /**
   * When silence says nothing about the camera. A camera somebody has switched
   * the warning off for, one that is allowed to go dark at night, one switched
   * off while somebody works on the tent, and one behind a controller that is
   * itself away are all quiet for a reason - and the device's own offline alert
   * already says the last out loud.
   *
   * Nothing is resolved either while this holds: an alert raised before the tent
   * went dark stays open until a picture arrives.
   */
  private cannotJudge(camera: CameraDocument, devices: Map<string, AlarmDevice>, heard: NewestSamples): boolean {
    // Somebody has said they do not want to hear about this one. Compared
    // against `false` rather than read as a truth, so that a row written
    // before the field existed - and not yet filled in - is warned about
    // rather than quietly dropped.
    if (camera.staleWarning === false) return true;
    if (camera.nightOff) return true;

    const device = camera.deviceId ? devices.get(camera.deviceId) : undefined;
    if (!device) return !!camera.deviceId;
    if (camera.maintenanceOff && device.state.maintenanceUntil && device.state.maintenanceUntil.getTime() > Date.now()) return true;
    // Whether the controller is away is the question the store was not able to
    // answer, and the camera's verdict rests on it; so this pass says nothing
    // about this camera either, rather than half of something.
    if (heard.unread.has(device.id)) return true;

    // The same instant the device's own alert is dated by: one file deciding a
    // device is away by two different clocks is the drift this is fixing.
    return isOffline(this.spokeLast(device, heard));
  }

  /**
   * How long the camera has been asked for a picture and given none. A Terp Cam is asked through its controller,
   * so while that was away nobody asked: its silence counts from the controller's return, or the first pass after
   * a reconnect judged it by a still from before the outage and called it dark before it could deliver one.
   */
  private async quietSinceAsked(camera: CameraDocument, lastStillAt: Date, at: Date): Promise<number> {
    const back = camera.deviceId ? await this.alerts.backOnlineAt(camera.deviceId) : null;
    const since = Math.max(lastStillAt.getTime(), back?.getTime() ?? 0);
    return (at.getTime() - since) / 1000;
  }
}

const subjectOf = (camera: CameraDocument) => ({
  name: camera.name,
  kind: 'camera_stale' as const,
  severity: 'warning' as const,
  rule: null,
  deviceId: camera.deviceId,
  cameraId: camera.id,
  spaceId: camera.spaceId,
});
