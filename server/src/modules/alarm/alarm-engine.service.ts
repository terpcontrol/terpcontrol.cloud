import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Mutex, MutexInterface, withTimeout } from 'async-mutex';
import { Metric, OutputMetric, SeriesPoint } from '@fg2/shared-types/v1';
import { MAINTENANCE_SETTLE_SECONDS, VALUE_AGE, mailFloorSecondsOf } from '@fg2/shared-types/v1-schemas';
import { restsNow, watchNow } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { MODEL_V1 } from '@database/models';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { MetricSample, MetricSampleSink } from '@modules/device-protocol/device-sinks';
import { DataService } from '../data/data.service';
import { AlertService, AlertSubject } from './alert.service';
import { ALARM_DEVICE_FIELDS, AlarmDevice } from './alarm.types';
import { bandOf, isOutOfBounds, watchedValue } from './alarm.watch';
import { germinationHere } from './place-germination';

/**
 * The state machine: what a device just said, the rules watching it, and the
 * alert that opens or closes as a result. A rule watches a reading the device
 * measures or an output it drives, and from here on the two are one thing - the
 * watch answers what tripped it, and everything after that is the same.
 *
 * A rule is only as good as its patience. It triggers when the reading has been
 * out of its band for `forSeconds`, waits out its cooldown before saying so
 * again, repeats itself while nothing changes, and stays quiet while somebody is
 * working on the tent. What is stored for all of that is the rule's own `state`,
 * so a restart picks the episode up where it left off.
 */

/**
 * The device suppresses its own alarms while in maintenance; the cloud's stay
 * quiet a little longer, because a tent is not back at its targets the moment
 * the door shuts. How much longer is the contract's, not this file's: the
 * screens that offer a maintenance window have to promise the same span, and
 * for a while they promised the window alone and were ten minutes short.
 */
const MAINTENANCE_COOLDOWN_MS = MAINTENANCE_SETTLE_SECONDS * 1000;

/** Below this, the duration is noise against the interval a device reports at. */
const MEANINGFUL_FOR_SECONDS = 4;

/** A repeat any more eager than this is a message a minute, whatever the rule says. */
const MINIMUM_REPEAT_SECONDS = 60;

/** A device quiet for this long is away rather than steady: what it reports next starts a new episode. */
const GAP_MS = VALUE_AGE.staleSeconds * 1000;

/** Longer than the slowest device leaves between two readings: nothing was measured meanwhile, so it is no time out of the band either. */
const SILENCE_MS = VALUE_AGE.liveSeconds * 1000;

/** A reading this much older than the device's usual ones may come out of the buffer it fills while it is offline. */
const CURRENT_MS = 15_000;

/** How far the age of two readings in a row may differ and still be one clock that is off, rather than a buffer being emptied. */
const STEADY_LAG_MS = 2000;

/** How many readings in a row have to be equally old before a device's clock is taken to have moved: a bad link can let a buffer out one by one for a moment. */
const CLOCK_MOVED_AFTER = 6;

/** How long a point takes to be worth reading back: the tail of the window is skipped. */
const SETTLED_MS = 4000;

const MUTEX_TIMEOUT_MS = 300000;

/** Who hears of a turn: everybody the rule tells, nobody, or everybody once a current reading confirms it. */
type Said = 'now' | 'never' | 'later';

@Injectable()
export class AlarmEngineService implements MetricSampleSink {
  constructor(
    @InjectModel(MODEL_V1.alarmRule) private readonly rules: Model<StoredAlarmRule>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    private readonly data: DataService,
    private readonly alerts: AlertService,
  ) {}

  /** One device at a time: two samples evaluated beside each other would each act on the other's episode. */
  private readonly locks = new Map<string, MutexInterface>();

  /** Per device, the newest sample seen, to tell a steady reading from one either side of a gap. */
  private readonly lastSampleSeen = new Map<string, number>();

  /** Per device, the last reading that arrived: when it was measured, how old it was then, and how many before it were as old. */
  private readonly lastArrived = new Map<string, { at: number; lag: number; steady: number }>();

  /** Per device, how old its readings are when they arrive one after the other: how far its clock is off. */
  private readonly usualLag = new Map<string, number>();

  /** Per rule, when the reading was last inside its band. The answer to "for how long already". */
  private readonly insideSince = new Map<string, number>();

  /** Everything a device reported at one instant, against every rule watching one of those readings or outputs. */
  public async onSample(sample: MetricSample): Promise<void> {
    const metrics = Object.keys(sample.values) as Metric[];
    const outputs = Object.keys(sample.outputs) as OutputMetric[];
    if (metrics.length === 0 && outputs.length === 0) return;

    const at = sample.measuredAt.getTime();
    const replayed = this.isReplayed(sample.deviceId, at);
    // What a buffer tells happened when the device says, put right by how far its clock is off, as the server's own stamps are.
    const now = replayed ? new Date(at + this.clockOff(sample.deviceId)) : new Date();
    const release = await this.lock(sample.deviceId);

    try {
      const device = await this.deviceOf(sample.deviceId);
      if (!device) return;

      const rules = await this.rules
        .find({ deviceId: device.id, $or: [{ 'watch.metric': { $in: metrics } }, { 'watch.output': { $in: outputs } }] })
        .lean<StoredAlarmRule[]>();
      if (rules.length === 0) return;
      // Germination and regulation being off are the place's: a lamp module's rules rest beside its controller's.
      const { workmode, choices } = await germinationHere(this.devices, device);
      for (const stored of rules) {
        const value = watchedValue(stored.watch, sample);
        // Asked before the band is, because deciding that costs a query into the
        // stored series for a rule that is patient.
        if (value === undefined || this.saysNothingNew(stored, sample.measuredAt)) continue;
        if (restsNow(stored, workmode, choices) || beganOnRestingSide(stored, workmode)) {
          await this.rest(stored, device, at);
          continue;
        }

        // The band the rule watches where the device is now - the stage's "too
        // humid" watches germination's own line while its place germinates - is
        // the band it is judged, raised and remembered by.
        const rule = { ...stored, watch: watchNow(stored, workmode) };
        const outOfBand = await this.isOutOfBand(rule, device.id, value, at);
        await this.evaluate(rule, device, value, sample.measuredAt, outOfBand, now, replayed);
      }
    } finally {
      this.lastSampleSeen.set(sample.deviceId, Math.max(this.lastSampleSeen.get(sample.deviceId) ?? 0, at));
      release();
    }
  }

  /**
   * Whether a reading is one the device kept while it was offline and hands over now, all of them within moments: what
   * it says happened then and may long be over. A device whose clock is off sends readings that are old or from the
   * future all the time, but each as much as the one before - those are the tent now, an alarm from them has to be
   * said, and a buffer is told by how much older than those its readings are.
   */
  private isReplayed(deviceId: string, at: number): boolean {
    const lag = Date.now() - at;
    const before = this.lastArrived.get(deviceId);
    const asOld = !!before && Math.abs(lag - before.lag) <= STEADY_LAG_MS;
    // One message delivered twice is as old as itself, and says nothing about the clock.
    const steady = asOld ? before.steady + (at - before.at > STEADY_LAG_MS ? 1 : 0) : 0;
    this.lastArrived.set(deviceId, { at, lag, steady });

    if (asOld) {
      // The first age known is better than none; one that is known moves only for readings that keep to another.
      if (steady >= CLOCK_MOVED_AFTER || (steady > 0 && !this.usualLag.has(deviceId))) this.usualLag.set(deviceId, lag);
      return false;
    }
    return lag - (this.usualLag.get(deviceId) ?? 0) > CURRENT_MS;
  }

  /** How far a device's clock is off, in ms; nothing for one that is merely as late as a message takes. */
  private clockOff(deviceId: string): number {
    const usual = this.usualLag.get(deviceId) ?? 0;
    return Math.abs(usual) > CURRENT_MS ? usual : 0;
  }

  /**
   * A verdict nothing measured: the health loop decides whether a device is gone
   * from when it was last heard from, and hands it to the same state machine so
   * that an `offline` rule triggers, waits and repeats like every other one.
   */
  public async onVerdict(rule: StoredAlarmRule, device: AlarmDevice, value: number, outOfBand: boolean, at: Date): Promise<void> {
    const release = await this.lock(device.id);
    try {
      // Stamped at the pass's moment, which the silence it counts is counted to: its start is then the last sample.
      await this.evaluate(rule, device, value, at, outOfBand, at);
    } finally {
      release();
    }
  }

  /**
   * A rule that is off, and a sample no newer than the one the rule was last
   * evaluated against - a device that reconnects and replays its buffer sends
   * plenty of those.
   */
  private saysNothingNew(rule: StoredAlarmRule, at: Date): boolean {
    return !rule.enabled || (rule.state.lastSampleAt?.getTime() ?? 0) >= at.getTime();
  }

  /**
   * The three things a sample can do to a rule, and which of them the quiet of a
   * maintenance window covers.
   *
   * It covers everything that would be said out loud, which is the turn and the
   * repeat alike. Holding the turn alone kept the promise for an episode that
   * had yet to begin and broke it for one that was already open: the repeat went
   * on going out every minute right through the window, so a rule announced
   * itself twenty-six times inside the twenty-five minutes that the panel asking
   * for the window, the banner over the rules, the chip on Home and the alert's
   * own card had all just called quiet. A repeat is not the lesser half of a
   * raise - routed, it reaches the same phone - and the person it reaches is the
   * one standing in the tent with their hands in it, which is the case this
   * whole feature exists for.
   *
   * The worst reading is still written down, because writing it down tells
   * nobody anything. An episode that runs through a window really does get worse
   * while nothing is being said, and an all-clear afterwards naming a gentler
   * extreme than the tent actually reached would be the record lying about the
   * one stretch nobody was watching.
   *
   * The quiet holds back what is said, not an episode ending: a reading back in
   * its band while somebody works on the tent ends the alert then, with nothing
   * sent. Held until the settle ran out, an alert stood open over a good
   * reading for up to ten minutes after the door shut, and the record called a
   * stretch of eighteen minutes twenty-seven.
   *
   * A `replayed` reading says nothing out loud either: it goes to the record,
   * dated `now` = when it was measured, and whether anybody is told waits for
   * the first reading that says how it is now. An alarm people know of ends in
   * the record the same way, and that end is held (`endHeld`): said once a
   * current reading agrees, or taken back where the tent is soon out of its band again.
   */
  private async evaluate(
    stored: StoredAlarmRule,
    device: AlarmDevice,
    value: number,
    at: Date,
    outOfBand: boolean,
    now: Date,
    replayed = false,
  ): Promise<void> {
    if (this.saysNothingNew(stored, at)) return;
    const { rule, goesOn } = await this.confirmEnd(stored, device, value, at, now, replayed);
    const out = outOfBand || goesOn;

    const workedOn = this.isWorkedOn(device, now);
    if (out !== rule.state.triggered && (!workedOn || !out)) {
      // An alarm somebody was told about gets its all-clear; one nobody heard of needs none.
      const heard = out || (!workedOn && !rule.state.untold);
      await this.turn(rule, device, value, at, out, heard ? (replayed ? 'later' : 'now') : 'never', now);
      return;
    }

    if (rule.state.triggered && Number.isFinite(value)) await this.worsen(rule, value, at);
    if (!workedOn && !replayed) await this.repeat(rule, device, value, at);
  }

  /**
   * What becomes of an end held back (`endHeld`), and the rule as it stands after it.
   *
   * A reading of now that is in the band confirms it, and it is said. One out of the band within `GAP_MS` of the end,
   * out of the buffer or not, means the alarm people know of goes on as one: the end is taken back, and the patience
   * it has served is not asked again. Later than that the end was one, and what comes is another alarm with a patience
   * of its own. The end stays held until that one is said, which then says that it is new (`alarmWords`) and takes the
   * place of the "over" - or until the reading is back without it, so that nobody is left waiting.
   */
  private async confirmEnd(
    rule: StoredAlarmRule,
    device: AlarmDevice,
    value: number,
    at: Date,
    now: Date,
    replayed: boolean,
  ): Promise<{ rule: StoredAlarmRule; goesOn: boolean }> {
    const { endHeld, triggered, untold } = rule.state;
    if (!endHeld || !Number.isFinite(value)) return { rule, goesOn: false };

    const newerSaid = triggered && !untold;
    const out = isOutOfBounds(rule.watch, value);
    if (replayed && !out && !newerSaid) return { rule, goesOn: false };

    const alert = newerSaid ? null : await this.alerts.byId(endHeld);
    const goesOn = !!alert && out && !triggered && now.getTime() - (alert.resolvedAt?.getTime() ?? 0) <= GAP_MS;
    if (alert && out && !goesOn) return { rule, goesOn };

    const state = { ...rule.state, endHeld: null, ...(goesOn ? { triggered: true, extremeValue: alert.extremeValue } : {}) };
    await this.write(rule, at, { 'state.endHeld': null, 'state.triggered': state.triggered, 'state.extremeValue': state.extremeValue });

    const after = { ...rule, state };
    if (alert && goesOn) await this.alerts.reopen(subjectOf(after, device), alert);
    else if (alert && !this.isWorkedOn(device, now)) await this.alerts.tellOver(subjectOf(after, device), alert, value);

    return { rule: after, goesOn };
  }

  private isWorkedOn(device: AlarmDevice, now: Date): boolean {
    return !!device.state.maintenanceUntil && device.state.maintenanceUntil.getTime() + MAINTENANCE_COOLDOWN_MS > now.getTime();
  }

  /**
   * The rules of a device that rest now, rested at once rather than at its next
   * reading: regulation has just been switched off, or a choice about
   * germination saved, and the alert that rests by it should not stand open on
   * the screen it was saved from until the device next reports.
   */
  public async restNow(deviceId: string): Promise<void> {
    const release = await this.lock(deviceId);
    try {
      const device = await this.deviceOf(deviceId);
      if (!device) return;

      const { workmode, choices } = await germinationHere(this.devices, device);
      const rules = await this.rules.find({ deviceId, enabled: true }).lean<StoredAlarmRule[]>();
      for (const rule of rules) {
        if (!restsNow(rule, workmode, choices) && !beganOnRestingSide(rule, workmode)) continue;
        // Dated by the device's last reading, not by the server's clock: a device whose clock is behind would find every
        // reading older than the rest, and the rule would sleep on for as long after regulation is on again.
        const seen = this.lastSampleSeen.get(deviceId);
        await this.rest(rule, device, seen ?? rule.state.lastSampleAt?.getTime() ?? Date.now(), seen ?? Date.now());
      }
    } finally {
      release();
    }
  }

  /**
   * A rule that rests (`restsNow`) - regulation is off, or it is the stage's
   * "too humid" while its device germinates and the grower asked for no
   * warning: it watches nothing until that ends. An episode it had open goes quiet - nothing is said, neither the
   * alarm again nor an all-clear the reading did not earn, and the alert says it
   * was rested rather than resolved - and its duration starts over once it
   * watches again, so the end of the rest is not met with an alarm for the
   * hours it lasted. `measuredAt` is the reading it rests from, on the device's own clock; `since` is what its
   * duration counts from.
   */
  private async rest(rule: StoredAlarmRule, device: AlarmDevice, measuredAt: number, since = measuredAt): Promise<void> {
    this.insideSince.set(rule.id, since);
    const at = new Date(measuredAt);
    // An end held back goes quiet with the rule: by the time it watches again it is old news.
    if (rule.state.endHeld) await this.write(rule, at, { 'state.endHeld': null });
    if (!rule.state.triggered) return;

    const alert = await this.alerts.openOfRule(rule.id);
    await this.write(rule, at, { 'state.triggered': false, 'state.extremeValue': null, 'state.lastResolvedAt': new Date() });
    if (alert) await this.alerts.quieten(subjectOf(rule, device), alert, new Date());
  }

  /**
   * The turn itself: what is written down first, and what is said afterwards. A raise that is said `later` leaves
   * `untold` behind, which is what the first current reading, the all-clear and the cooldown go by; an end that is
   * leaves `endHeld`. An end lies no earlier than its start, whatever the device's clock says.
   * `now` is when a verdict's value was counted to: a silence raised a second later than its seconds were counted
   * began a second after the device's last word, and one whose last word fell in a minute's last second split that
   * minute between Start and Meldungen.
   */
  private async turn(rule: StoredAlarmRule, device: AlarmDevice, value: number, at: Date, outOfBand: boolean, said: Said, now: Date): Promise<void> {
    const subject = subjectOf(rule, device);

    if (!outOfBand) {
      const alert = await this.alerts.openOfRule(rule.id);
      const over = alert && alert.startedAt > now ? alert.startedAt : now;
      await this.write(rule, at, {
        'state.triggered': false,
        'state.extremeValue': null,
        'state.lastResolvedAt': over,
        ...(said === 'later' && alert ? { 'state.endHeld': alert.id } : {}),
      });
      if (alert) await this.alerts.settle(subject, alert, value, over, said === 'now');
      return;
    }

    const told = said === 'now';
    const cooldownSeconds = Math.max(rule.cooldownSeconds, mailFloorSecondsOf(rule.delivery));
    // The cooldown spaces what is said: an episode nobody was told about does not hold back the next one that somebody is.
    const lastSaid = told && rule.state.untold ? 0 : (rule.state.lastTriggeredAt?.getTime() ?? 0);
    if (now.getTime() - lastSaid < cooldownSeconds * 1000) return;

    await this.write(rule, at, {
      'state.triggered': true,
      'state.extremeValue': value,
      'state.lastTriggeredAt': now,
      'state.untold': !told,
    });
    await this.alerts.raise(subject, value, now, told);
  }

  /**
   * The worst reading of an open episode, on the rule and on the alert alike. A
   * rule with no band has no worse: an output that is running is running, and
   * what was written down when it started is the whole of it.
   */
  private async worsen(rule: StoredAlarmRule, value: number, at: Date): Promise<void> {
    const band = bandOf(rule.watch);
    let extreme = rule.state.extremeValue ?? value;
    if (band?.upper != null && value > band.upper) extreme = Math.max(extreme, value);
    if (band?.lower != null && value < band.lower) extreme = Math.min(extreme, value);
    if (extreme === rule.state.extremeValue) return;

    await this.write(rule, at, { 'state.extremeValue': extreme });
    const alert = await this.alerts.openOfRule(rule.id);
    if (alert) await this.alerts.worsen(alert, extreme);
  }

  /**
   * The alarm is still on and the rule asks to be told so again. Only an open
   * episode repeats: the all-clear is said once, when it happens. Repeating it
   * too kept telling everyone a rule reaches - every phone the routing grid
   * names - that something was over, every half hour for as long as nothing went
   * wrong again, which is the opposite of what "repeat while it lasts" offers.
   *
   * A mail repeats too, as the sheet offers the repeat whoever is told, but
   * never more often than a mail may trigger: five minutes apart at the least.
   *
   * The repeat stops for a device somebody is working on, because the screens
   * that offer the window promise that nothing is raised on it; a reminder a
   * grower cannot tell apart from the alarm it repeats is not the exception that
   * promise can afford. `evaluate()` is where that is decided, so a repeat that
   * reaches here is one the quiet does not cover.
   *
   * An episode that began in a replayed buffer has been said to nobody yet: the
   * first current reading that still finds it on says it, whatever the rule
   * repeats.
   */
  private async repeat(rule: StoredAlarmRule, device: AlarmDevice, value: number, at: Date): Promise<void> {
    if (!rule.state.triggered) return;

    const since = rule.state.lastTriggeredAt?.getTime() ?? 0;
    const every = Math.max(rule.repeatSeconds, mailFloorSecondsOf(rule.delivery));
    const due = rule.repeatSeconds >= MINIMUM_REPEAT_SECONDS && since > 0 && since + every * 1000 < Date.now();
    if (!due && !rule.state.untold) return;

    await this.write(rule, at, { 'state.lastTriggeredAt': new Date(), 'state.untold': false });

    const alert = await this.alerts.openOfRule(rule.id);
    if (alert) await this.alerts.repeat(subjectOf(rule, device), alert, value);
  }

  private async write(rule: StoredAlarmRule, at: Date, state: Record<string, unknown>): Promise<void> {
    const lastSampleAt = new Date(Math.max(rule.state.lastSampleAt?.getTime() ?? 0, at.getTime()));
    await this.rules.updateOne({ id: rule.id }, { $set: { ...state, 'state.lastSampleAt': lastSampleAt } });
  }

  /**
   * Whether the reading is outside what the rule allows, for long enough.
   *
   * `forSeconds` is answered from what this process has watched where it can be,
   * and from the stored series where it cannot - a rule that has never seen a
   * good reading since the server started would otherwise have to wait its whole
   * duration again after every restart. Either way it is counted on the readings'
   * own clock: a buffer arrives within a second, whatever it tells about. Time without readings, such as a firmware
   * update, is not part of it (`acrossSilence`).
   */
  private async isOutOfBand(rule: StoredAlarmRule, deviceId: string, value: number, at: number): Promise<boolean> {
    if (!Number.isFinite(value)) return rule.state.triggered;

    const outside = isOutOfBounds(rule.watch, value);
    if (rule.forSeconds <= MEANINGFUL_FOR_SECONDS) return outside;

    if (!outside) {
      this.insideSince.set(rule.id, at);
      return false;
    }

    // An episode that is already open has served its duration: "for how long"
    // was answered when it triggered. Asking it again of a series that only
    // reaches back `forSeconds` would let a restart sound the all-clear on
    // something that never stopped, and raise it again a sample later.
    if (rule.state.triggered) return true;

    const seenBefore = this.lastSampleSeen.get(deviceId);

    const known = this.insideSince.get(rule.id);

    if (seenBefore !== undefined && (known !== undefined || at - seenBefore >= GAP_MS)) {
      this.insideSince.set(rule.id, acrossSilence(known ?? at, seenBefore, at));
    } else if (known === undefined) {
      // Nothing watched yet, and no gap to say the device was away either -
      // which is a server that has just started. The series is what remembers
      // the episode across that, and the answer has to be kept: a rule that
      // waits an hour would otherwise restart its clock on every restart, and
      // a fridge that never stops running would never raise the alarm it exists
      // for.
      this.insideSince.set(rule.id, (await this.outOfBoundsSince(rule, deviceId, at)) ?? at - 5000);
    }

    const since = this.insideSince.get(rule.id);
    return since === undefined || at - since >= rule.forSeconds * 1000;
  }

  /**
   * Since when the stored series says the value has been out of the band: the
   * instant it was last inside it, or - where the window holds nothing inside it
   * at all - the oldest point it holds, because that is how far back the episode
   * demonstrably reaches. Silences in the series, the one before this reading
   * included, are left out as they are while watching.
   *
   * Null where the window holds no measurement at all. A device with no history
   * says nothing about how long anything has been wrong, and the rule's clock
   * then starts at this reading rather than triggering on silence.
   */
  private async outOfBoundsSince(rule: StoredAlarmRule, deviceId: string, at: number): Promise<number | null> {
    // The last few seconds are left out: a point that is still being written
    // reads as an empty window rather than as a good reading.
    const until = at - SETTLED_MS;
    const window = { startsAt: new Date(until - rule.forSeconds * 1000), endsAt: new Date(until), stepSeconds: 5 };
    const points: SeriesPoint[] =
      rule.watch.kind === 'reading'
        ? await this.data.points(deviceId, rule.watch.metric, window)
        : await this.data.outputPoints(deviceId, rule.watch.output, window);

    // An empty window is a gap in the series, not a measurement of nothing.
    const measured = points.filter((point): point is SeriesPoint & { value: number } => point.value !== null);
    if (measured.length === 0) return null;

    const from = Math.max(0, measured.map(point => isOutOfBounds(rule.watch, point.value)).lastIndexOf(false));
    const times = [...measured.slice(from).map(point => Date.parse(point.measuredAt)), at];
    const since = times.reduce((counted, time, index) => (index === 0 ? time : acrossSilence(counted, times[index - 1], time)), times[0]);

    return isNaN(since) ? null : since;
  }

  private async deviceOf(deviceId: string): Promise<AlarmDevice | null> {
    return this.devices.findOne({ id: deviceId }, ALARM_DEVICE_FIELDS).lean<AlarmDevice>();
  }

  private lock(deviceId: string): Promise<MutexInterface.Releaser> {
    let mutex = this.locks.get(deviceId);
    if (!mutex) {
      mutex = withTimeout(new Mutex(), MUTEX_TIMEOUT_MS, new Error('The alarm engine waited too long for device ' + deviceId));
      this.locks.set(deviceId, mutex);
    }

    return mutex.acquire();
  }
}

/**
 * Since when a value counts as out of its band, once a reading at `at` follows the one at `before`. A silence between
 * them moves the start by its own length, so what was measured on either side of it still adds up; after a gap the
 * device was away, and the duration starts again.
 */
const acrossSilence = (since: number, before: number, at: number): number => {
  const silence = at - before;
  if (silence >= GAP_MS) return at - 5000;

  return silence > SILENCE_MS ? since + silence : since;
};

/**
 * Whether a rule's open episode is on the limit that rests by itself - too little CO2 while regulation is off, of a rule
 * that goes on watching for too much. That limit gone, its reading would pass for one that came back, all-clear and all.
 */
const beganOnRestingSide = (rule: StoredAlarmRule, workmode: unknown): boolean => {
  const watch = watchNow(rule, workmode);
  const { triggered, extremeValue } = rule.state;
  return workmode === 'off' && watch !== rule.watch && triggered && extremeValue !== null && !isOutOfBounds(watch, extremeValue);
};

const subjectOf = (rule: StoredAlarmRule, device: AlarmDevice): AlertSubject => ({
  name: rule.name,
  kind: rule.watch.kind === 'reading' && rule.watch.metric === 'offline' ? 'offline' : 'threshold',
  severity: rule.severity,
  rule,
  deviceId: device.id,
  cameraId: null,
  spaceId: device.spaceId,
});
