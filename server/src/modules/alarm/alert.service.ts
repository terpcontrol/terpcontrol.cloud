import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { AlertKind, Severity } from '@fg2/shared-types/v1';
import { MODEL_V1 } from '@database/models';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { spanWords } from '@common/v1/words';
import { AlarmDeliveryService } from './alarm-delivery.service';
import { AlarmEvent } from './alarm.types';
import { statedBand, watchedOf } from './alarm.watch';

/**
 * An alert's life: one document from the moment something is wrong to the moment
 * it is over, rather than the pair of diary lines this used to be.
 *
 * Every change to it also writes the timeline entry that carries its id and
 * hands the message to the delivery, so the three cannot come apart - an alert
 * in the inbox that nobody was told about, or a mail about an episode the inbox
 * does not show, are the failures this file exists to prevent.
 */

/** What the alert is about, in the words a message uses for it. */
export interface AlertSubject {
  /** The rule's name, or the camera's. */
  name: string;
  kind: AlertKind;
  severity: Severity;
  /** Null for what the health loop raised without a rule. */
  rule: StoredAlarmRule | null;
  deviceId: string | null;
  cameraId: string | null;
  spaceId: string | null;
}

const ALARM_OVER = 'message-alarm-resolved';

@Injectable()
export class AlertService {
  constructor(
    @InjectModel(MODEL_V1.alert) private readonly alerts: Model<StoredAlert>,
    private readonly entries: EntryWriterService,
    private readonly delivery: AlarmDeliveryService,
  ) {}

  public openOfRule(ruleId: string): Promise<StoredAlert | null> {
    return this.alerts.findOne({ ruleId, resolvedAt: null }).sort({ startedAt: -1 }).lean();
  }

  public openOfCamera(cameraId: string): Promise<StoredAlert | null> {
    return this.alerts.findOne({ cameraId, resolvedAt: null }).sort({ startedAt: -1 }).lean();
  }

  /** When the device's latest offline episode ended: null where it never had one, or that one is still open. */
  public async backOnlineAt(deviceId: string): Promise<Date | null> {
    const last = await this.alerts
      .findOne({ deviceId, kind: 'offline' }, { resolvedAt: 1 })
      .sort({ startedAt: -1 })
      .lean<Pick<StoredAlert, 'resolvedAt'>>();
    return last?.resolvedAt ?? null;
  }

  /**
   * Something is wrong, from now until it is not.
   *
   * What the rule was called and what it watched is copied onto the episode
   * here, because here is the only moment it is the episode's own: a band may be
   * moved while the alert is open and the rule may be deleted afterwards
   * entirely, and neither of those should be able to change or erase what this
   * one was about.
   *
   * `told` false is an episode that comes out of a device's buffer: it is in the
   * inbox and the diary, and nobody is sent anything about it.
   */
  public async raise(subject: AlertSubject, value: number | null, at: Date, told = true): Promise<StoredAlert> {
    const alert: StoredAlert = {
      id: uuidv4(),
      createdAt: at,
      ruleId: subject.rule?.id ?? null,
      deviceId: subject.deviceId,
      cameraId: subject.cameraId,
      spaceId: subject.spaceId,
      kind: subject.kind,
      severity: subject.severity,
      startedAt: at,
      resolvedAt: null,
      rested: false,
      value,
      extremeValue: value,
      watched: subject.rule ? { name: subject.rule.name, watch: subject.rule.watch } : null,
    };

    await this.alerts.create(alert);
    if (told) await this.announce('triggered', subject, alert, value);
    else await this.writeEntry('triggered', subject, alert, value);
    return alert;
  }

  public byId(id: string): Promise<StoredAlert | null> {
    return this.alerts.findOne({ id }).lean<StoredAlert>();
  }

  /**
   * It is over. The worst of it stays on the alert, which is the record of the episode. `told` false ends it while
   * somebody works on the device, or where nobody was told of it: the diary says it is over, and no all-clear is sent.
   */
  public async settle(subject: AlertSubject, alert: StoredAlert, value: number | null, at: Date, told = true): Promise<void> {
    const extremeValue = subject.rule?.state.extremeValue ?? alert.extremeValue;
    const settled = { ...alert, resolvedAt: at, extremeValue };
    await this.alerts.updateOne({ id: alert.id }, { $set: { resolvedAt: at, extremeValue } });
    if (told) await this.announce('resolved', subject, settled, value);
    else await this.writeEntry('resolved', subject, settled, value);
  }

  /** The end `settle` wrote down without a word, said to whoever was told of the alarm. */
  public async tellOver(subject: AlertSubject, alert: StoredAlert, value: number | null): Promise<void> {
    this.delivery.deliver('resolved', alert, subject.rule, subject.name, value);
  }

  /**
   * An end nobody was told of did not hold: the alert is open again as if it had never been written, and the diary's
   * line of it goes. It stands where its device stands now and is as severe as its rule is now, as every open one is.
   */
  public async reopen(subject: AlertSubject, alert: StoredAlert): Promise<void> {
    await this.alerts.updateOne({ id: alert.id }, { $set: { resolvedAt: null, spaceId: subject.spaceId, severity: subject.severity } });
    await this.entries.takeBack(alert.id, ALARM_OVER);
  }

  /**
   * Its rule has stopped watching for a while - regulation is off, or the stage's "too humid" rests while the device
   * germinates - so the episode goes quiet rather than resolved: nobody is told, and the record says it was rested
   * (`rested`), so the inbox does not claim the reading came back. The diary says so in a line of its own, or the
   * alarm would stand open there for good.
   */
  public async quieten(subject: AlertSubject, alert: StoredAlert, at: Date): Promise<void> {
    await this.alerts.updateOne({ id: alert.id }, { $set: { resolvedAt: at, rested: true } });
    await this.writeEntry('rested', subject, { ...alert, resolvedAt: at }, alert.extremeValue ?? alert.value);
  }

  /**
   * That it is still on, said again because the rule asks to be reminded.
   * Nothing is written to the timeline: the episode is already in it, and a
   * repeat is not a second thing that happened.
   */
  public async repeat(subject: AlertSubject, alert: StoredAlert, value: number | null): Promise<void> {
    this.delivery.deliver('triggered', alert, subject.rule, subject.name, value);
  }

  /** The worst reading of the episode so far, kept on the alert and on the rule alike. */
  public async worsen(alert: StoredAlert, extremeValue: number): Promise<void> {
    await this.alerts.updateOne({ id: alert.id }, { $set: { extremeValue } });
  }

  private async announce(event: AlarmEvent, subject: AlertSubject, alert: StoredAlert, value: number | null): Promise<void> {
    await this.writeEntry(event, subject, alert, value);
    this.delivery.deliver(event, alert, subject.rule, subject.name, value);
  }

  private async writeEntry(event: AlarmEvent | 'rested', subject: AlertSubject, alert: StoredAlert, value: number | null): Promise<void> {
    const key = event === 'triggered' ? 'message-alarm-triggered' : event === 'rested' ? 'message-alarm-rested' : ALARM_OVER;

    await this.entries.write({
      source: 'alarm',
      authorId: null,
      values: { kind: 'alarm' },
      occurredAt: event === 'triggered' ? alert.startedAt : (alert.resolvedAt ?? undefined),
      // The place's, as a device's own lines are: every grow standing there reads it in its diary (`linesOfGrow`).
      growId: null,
      spaceId: subject.spaceId,
      deviceId: subject.deviceId,
      cameraId: subject.cameraId,
      alertId: alert.id,
      // An alarm is worth what its rule says it is worth; that it is over is not.
      severity: event === 'triggered' ? subject.severity : 'info',
      message: { key, params: [summary(subject, alert, value, event)] },
    });
  }
}

/**
 * The line the timeline shows, in the words it has always shown it in.
 *
 * Those words are a reading against its thresholds, which is what every alarm
 * the old app could raise was. Silence is not a reading: the health loop hands
 * `offline` and `camera_stale` the seconds since the device or the camera was
 * last heard from, and printing that as `value=374021.218` puts a figure on the
 * grow's own diary that means nothing to the person reading it - while the
 * alert beside it, from the same number, says "last heard 4 d ago". It is
 * written here as a span for that reason, and here rather than in the catalogue
 * because the whole line is already composed on this side.
 *
 * The shape of these lines is a contract, not prose: the webapp reads them back
 * into their parts (`webapp/src/i18n/alarm-line.ts`) and writes them in the
 * reader's language and decimals, as it must for the migrated diaries that hold
 * the same shape. A change here has to be made there as well.
 */
const summary = (subject: AlertSubject, alert: StoredAlert, value: number | null, event: AlarmEvent | 'rested'): string => {
  if (alert.kind === 'offline' || alert.kind === 'camera_stale') return silence(subject, alert, value, event);

  const band = statedBand(subject.rule);

  return (
    `${subject.name} (${watchedOf(subject.rule, alert)}), value=${value}` +
    (band ? `, upper threshold=${band.upper ?? 'n/a'}, lower threshold=${band.lower ?? 'n/a'}` : '') +
    (event === 'resolved' && band ? `, extreme value=${alert.extremeValue ?? 'n/a'}` : '')
  );
};

/**
 * How long it was quiet, for the two alarms that are about nothing arriving.
 *
 * A device that has gone away and a camera that has stopped delivering stills
 * are both raised by the health loop with the silence in seconds, so there is no
 * band to state and no reading to name: what the line has to say is when it was
 * last heard from before the alarm was raised, and how long the episode ran once
 * it was over. The name in front of it is the rule's - "Device offline" - or the
 * camera's, so neither line repeats the metric after it the way a threshold
 * alarm names the reading it watched.
 *
 * It says "last heard" rather than calling the span a silence of readings,
 * because the span is counted from the last thing the device was heard to say -
 * a stored reading as readily as a message - and the liveness vocabulary the
 * rest of the app uses was given that wording for exactly this distinction.
 *
 * The end of it counts from when the silence began - the alert's start less the
 * seconds it was raised with - rather than from the value it is handed: the loop
 * resolves an episode from a fresh measurement of the silence, which is a few
 * seconds by the time anything has been heard again, and "last heard 12 s ago"
 * is not what a four-day absence should be remembered as. Nor is the alert's own
 * length: it was raised ten minutes in, and "back after 2 min" of a twelve-minute
 * silence understated every outage by the patience before it.
 *
 * The raise carries the silence in seconds as well (`silent=`), which the span
 * rounds: the diary dates when the device fell silent from it, as Meldungen
 * dates it from the alert's own `value`, and read back from "11 min" the two
 * said 01:21 and 01:22 of one silence - an hour apart for one of days.
 */
const silence = (subject: AlertSubject, alert: StoredAlert, value: number | null, event: AlarmEvent | 'rested'): string => {
  if (event === 'resolved') {
    const episode = alert.resolvedAt ? (alert.resolvedAt.getTime() - alert.startedAt.getTime()) / 1000 + (alert.value ?? 0) : null;
    return episode === null ? `${subject.name}, back` : `${subject.name}, back after ${spanWords(episode)}`;
  }

  return value === null ? subject.name : `${subject.name}, last heard ${spanWords(value)} ago, silent=${value}`;
};
