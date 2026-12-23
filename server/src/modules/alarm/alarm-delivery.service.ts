import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { Model } from 'mongoose';
import { MODEL_V1 } from '@database/models';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { ANSWER_WITHIN_MS } from '@common/answer-limit';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { sendOut } from '@common/outgoing-messages';
import { logger } from '@utils/logger';
import { applyWebhookTemplate } from '@utils/webhookTemplate';
import { MailService } from '../mail/mail.service';
import { TUNNEL_WAIT_MS, TunnelService } from '../tunnel/tunnel.service';
import { ALARM_ROUTING, AlarmEvent, AlarmRouting } from './alarm.types';
import { statedBand, watchedOf } from './alarm.watch';

/**
 * Where an alarm is said out loud.
 *
 * A rule either addresses itself - the e-mail address or the webhook it was
 * written with, templates, headers and tunnel included - or it leaves the
 * question to the person's notification settings. The first is this file, kept
 * as it has always worked because the webhooks it calls are somebody's home
 * automation and their payloads are a contract with it. The second is handed to
 * the notifications part.
 *
 * An alert the health loop raised has no rule and is therefore always routed.
 */

/** Two targets in one field: what to tell when it triggers, and what to tell when it is over. */
const TARGET_SEPARATOR = '|';

/** After this long in line a message gives way to a newer one of its rule. The last one is always said: it is the one that counts. */
const IN_LINE_MS = 600_000;

@Injectable()
export class AlarmDeliveryService {
  /** Per rule or camera, what is still going out. */
  private readonly goingOut = new Map<string, Promise<void>>();

  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    private readonly entries: EntryWriterService,
    private readonly mail: MailService,
    private readonly tunnel: TunnelService,
    @Optional() @Inject(ALARM_ROUTING) private readonly routing: AlarmRouting | null = null,
  ) {}

  /**
   * A rule that is silenced sends nothing. The alert is still opened and still
   * written to the diary: a silence says "do not tell me", not "do not watch".
   *
   * The caller does not wait for it: the health loop judges every device of the
   * install one after another and the engine holds a device's readings, and
   * neither may stand still for a receiver that does not answer. What one rule
   * says still goes out in its order, the all-clear after the alarm.
   */
  public deliver(event: AlarmEvent, alert: StoredAlert, rule: StoredAlarmRule | null, name: string, value: number | null): void {
    if (rule && rule.silencedUntil && rule.silencedUntil.getTime() > Date.now()) return;

    const about = alert.ruleId ?? alert.cameraId ?? alert.id;
    const before = this.goingOut.get(about);
    const since = Date.now();
    const send = async () => {
      if (Date.now() - since <= IN_LINE_MS || this.goingOut.get(about) === last) await this.send(event, alert, rule, name, value);
      else logger.error(`Not sent, as it is old and a newer one waits: the alarm ${name} ${event} for device ${alert.deviceId}`);
    };
    const last = before ? before.then(send) : send();

    this.goingOut.set(about, last);
    void last.then(() => {
      if (this.goingOut.get(about) === last) this.goingOut.delete(about);
    });
    sendOut(`The alarm ${name} ${event} for device ${alert.deviceId}`, last);
  }

  /** Never rejects: nobody is waiting who could be told. */
  private async send(event: AlarmEvent, alert: StoredAlert, rule: StoredAlarmRule | null, name: string, value: number | null): Promise<void> {
    const custom = rule?.delivery.mode === 'custom' ? rule.delivery.custom : null;
    if (!custom) {
      await this.route(event, alert, rule);
      return;
    }

    try {
      if (custom.channel === 'email') await this.sendMail(event, alert, rule, custom, name, value);
      else await this.callWebhook(event, alert, rule, custom, name, value);
    } catch (error) {
      logger.error(`Failed to deliver the alarm ${name} for device ${alert.deviceId}: ${error}`);
    }
  }

  private async route(event: AlarmEvent, alert: StoredAlert, rule: StoredAlarmRule | null): Promise<void> {
    if (!this.routing) return;

    try {
      await this.routing.deliver(event, alert, rule);
    } catch (error) {
      logger.error(`Failed to route the alert ${alert.id}: ${error}`);
    }
  }

  private async sendMail(
    event: AlarmEvent,
    alert: StoredAlert,
    rule: StoredAlarmRule | null,
    custom: NonNullable<StoredAlarmRule['delivery']['custom']>,
    name: string,
    value: number | null,
  ): Promise<void> {
    const subject = `[TERP CONTROL] Alarm ${name} ${event} for Device ${alert.deviceId}`;
    const bounds = statedBand(rule);
    const details =
      `Sensor: ${watchedOf(rule, alert)}\n` +
      (bounds
        ? `Threshold: ${bounds.upper !== null ? `Upper: ${bounds.upper}` : ''} ${bounds.lower !== null ? `Lower: ${bounds.lower}` : ''}\n`
        : '') +
      `Value: ${value}\n` +
      `Alarm Name: ${name}\n` +
      `Alarm ID: ${alert.ruleId ?? alert.id}\n` +
      (event === 'resolved' && bounds ? `Extreme Value: ${alert.extremeValue}\n` : '');

    const text = `An alarm has been ${event} for device ${alert.deviceId}.\n\n` + (custom.includeDetails ? details : '');
    const target = targetFor(custom.target, event);
    await this.mail.send({ to: target, subject, text });

    logger.info(`Alarm email sent to ${target} for device ${alert.deviceId} and ${watchedOf(rule, alert)}.`);
  }

  private async callWebhook(
    event: AlarmEvent,
    alert: StoredAlert,
    rule: StoredAlarmRule | null,
    custom: NonNullable<StoredAlarmRule['delivery']['custom']>,
    name: string,
    value: number | null,
  ): Promise<void> {
    let target = targetFor(custom.target, event);
    if (!target) {
      logger.error(`No webhook URL provided for the alarm ${name} on device ${alert.deviceId}`);
      return;
    }

    const webhook = custom.webhook;
    const bounds = statedBand(rule);
    // The keys are what somebody's home automation reads, so they are the ones
    // the cloud has always sent even where the model now names the field otherwise.
    const fields = {
      deviceId: alert.deviceId,
      sensorType: watchedOf(rule, alert),
      value,
      upperThreshold: bounds?.upper ?? undefined,
      lowerThreshold: bounds?.lower ?? undefined,
      timestamp: new Date().toISOString(),
      event,
      alarmName: name,
      alarmId: alert.ruleId ?? alert.id,
    };
    const extremeValue = event === 'resolved' && bounds ? (alert.extremeValue ?? undefined) : undefined;
    const defaultPayload = JSON.stringify({ ...fields, lastTriggeredAt: alert.startedAt.getTime(), extremeValue });

    const template = event === 'triggered' ? webhook?.triggeredPayload : webhook?.resolvedPayload;
    let payload = template || defaultPayload;

    // {{placeholder}} templating applies only to user-authored payloads and
    // the target URL; the default payload is already structured JSON.
    if (template?.includes('{{') || target.includes('{{')) {
      const device = alert.deviceId ? await this.devices.findOne({ id: alert.deviceId }, { name: 1 }).lean() : null;
      const variables: Record<string, unknown> = { ...fields, deviceName: device?.name || alert.deviceId, extremeValue };
      if (template) payload = applyWebhookTemplate(template, variables, 'json');
      target = applyWebhookTemplate(target, variables, 'url');
    }

    const originalUrl = new URL(target);
    const tunnelled = webhook?.tunnel && alert.deviceId;
    const targetUrl = tunnelled ? new URL(await this.tunnel.createTunnelProxyServer(originalUrl, tunnelled)) : originalUrl;
    const isHttps = originalUrl.protocol?.startsWith('https');
    const send = isHttps ? httpsRequest : httpRequest;
    // Through the tunnel it may first have to wait for a camera being read there.
    const limitMs = tunnelled ? TUNNEL_WAIT_MS : ANSWER_WITHIN_MS;
    const limit = AbortSignal.timeout(limitMs);

    const call = send(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method: webhook?.method ?? 'POST',
        headers: {
          Host: originalUrl.host,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...(webhook?.headers ?? {}),
        },
        signal: limit,
        // A connection kept for a next call would keep the device's only tunnel.
        agent: tunnelled ? false : undefined,
      },
      response => {
        // Read to its end, so the connection is given back.
        response.resume();
        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
          logger.info(`Webhook triggered successfully for device ${alert.deviceId} and alarm ${name}.`);
        } else {
          logger.error(`Failed to trigger webhook for device ${alert.deviceId} and alarm ${name}. Status: ${response.statusCode}`);
        }
      },
    );

    call.end(payload);

    // The status is what counts, not an answer that breaks off after it.
    const failure = await new Promise<Error | null>(resolve => {
      call.once('response', () => resolve(null));
      call.on('error', resolve);
      // Neither comes for an answer that switches protocols.
      call.once('close', () => resolve(new Error('Closed without an answer')));
    });
    if (!failure) return;

    const message = limit.aborted ? `No answer within ${limitMs / 1000} s` : failure.message || String(failure) || 'Unknown error';
    logger.error(`Failed to trigger webhook for device ${alert.deviceId} and alarm ${name}: ${message}`);
    if (webhook?.reportErrors) await this.reportError(alert, name, message);
  }

  private reportError(alert: StoredAlert, name: string, message: string): Promise<unknown> {
    return this.entries.write({
      source: 'alarm',
      authorId: null,
      values: { kind: 'alarm' },
      deviceId: alert.deviceId,
      spaceId: alert.spaceId,
      alertId: alert.id,
      severity: 'warning',
      message: { key: 'message-alarm-webhook-error', params: [`${name} - ${message}`] },
    });
  }
}

/** One target for the trigger and another for the all-clear, as a single field with a separator. */
const targetFor = (target: string, event: AlarmEvent): string => {
  if (target.indexOf(TARGET_SEPARATOR) >= 0) return target.split(TARGET_SEPARATOR)[event === 'triggered' ? 0 : 1].trim();
  return target.trim();
};
