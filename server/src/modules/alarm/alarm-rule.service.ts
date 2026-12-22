import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { AlarmRuleCreate, AlarmRuleUpdate, AlarmWatch } from '@fg2/shared-types/v1';
import { alarmFiguresRefused } from '@fg2/shared-types/v1-schemas/alarm-figures.js';
import { MODEL_V1 } from '@database/models';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { CursorPage, findPage } from '@common/v1/pages';
import { PageQuery } from '@common/v1/validation';
import { badRequest, conflict, notFound, unprocessable } from '@common/v1/problem';
import { watchedName } from './alarm.watch';

/**
 * What a person does to their rules. The engine's half of a rule - everything
 * under `state` - is never written here: a client says what to watch for, and
 * where the watching has got to is the server's alone.
 */

@Injectable()
export class AlarmRuleService {
  constructor(
    @InjectModel(MODEL_V1.alarmRule) private readonly rules: Model<StoredAlarmRule>,
    @InjectModel(MODEL_V1.alert) private readonly alerts: Model<StoredAlert>,
  ) {}

  public list(deviceId: string, query: PageQuery): Promise<CursorPage<StoredAlarmRule>> {
    return findPage(this.rules, [{ deviceId }], query);
  }

  /** What every rule of a device comes to, whichever page of them is read. */
  public async counts(deviceId: string): Promise<{ total: number; enabled: number; triggered: number }> {
    const [total, enabled, triggered] = await Promise.all([
      this.rules.countDocuments({ deviceId }),
      this.rules.countDocuments({ deviceId, enabled: true }),
      this.rules.countDocuments({ deviceId, enabled: true, 'state.triggered': true }),
    ]);
    return { total, enabled, triggered };
  }

  public async byId(id: string): Promise<StoredAlarmRule> {
    const rule = await this.rules.findOne({ id }).lean<StoredAlarmRule>();
    if (!rule) throw notFound('alarm_rule_not_found', 'There is no alarm rule with that id.');

    return rule;
  }

  public async create(deviceId: string, body: AlarmRuleCreate): Promise<StoredAlarmRule> {
    refuseOutOfRange(body);
    refuseContradiction(body.watch);
    const rule: StoredAlarmRule = {
      ...body,
      id: uuidv4(),
      createdAt: new Date(),
      deviceId,
      // A rule written here was written by a person; a preset's and the cloud's
      // own are made where they are decided.
      origin: 'human',
      presetId: null,
      presetKey: null,
      silencedUntil: null,
      state: { triggered: false, lastTriggeredAt: null, lastResolvedAt: null, extremeValue: null, lastSampleAt: null },
    };

    await this.rules.create(rule);
    return rule;
  }

  /**
   * An alert is the record of an episode and keeps the severity it was raised
   * with, so re-grading a rule leaves everything it has ever closed alone. What
   * is still open is not a record yet but a thing happening now, and how bad it
   * is is whatever the rule says today: the inbox, the coloured edge on its
   * card and the row of the routing grid the all-clear goes out on all read the
   * alert rather than the rule, so an open episode left at the old grade would
   * be the cloud saying two different things about one tent.
   */
  public async update(rule: StoredAlarmRule, body: AlarmRuleUpdate): Promise<StoredAlarmRule> {
    if (rule.origin === 'always' && body.watch !== undefined && !watchesTheSame(body.watch, rule.watch)) {
      throw conflict('always_rule_metric', 'The rule the cloud keeps for this device watches whether it is there. Disable it instead.');
    }
    refuseOutOfRange(body, rule);
    if (body.watch !== undefined) refuseContradiction(body.watch);

    // An end still held back is of what the rule watched before: no reading of something else can confirm it.
    if (body.watch !== undefined && !watchesTheSame(body.watch, rule.watch)) {
      await this.rules.updateOne({ id: rule.id }, { $set: { 'state.endHeld': null } });
    }

    const switchedOff = body.enabled === false && rule.enabled;
    const changed = await this.change(rule, body);
    if (body.severity !== undefined && body.severity !== rule.severity) {
      await this.alerts.updateMany({ ruleId: rule.id, resolvedAt: null }, { $set: { severity: body.severity } });
    }
    // A rule that is off judges no sample, so nothing would ever close what it
    // has open: that goes quiet as a deleted rule's does, and switching it on
    // again starts from a clean state rather than from an episode nobody holds.
    if (switchedOff) {
      await this.rules.updateOne({ id: rule.id }, { $set: { 'state.triggered': false, 'state.extremeValue': null, 'state.endHeld': null } });
      await this.alerts.updateMany({ ruleId: rule.id, resolvedAt: null }, { $set: { resolvedAt: new Date() } });
      return { ...changed, state: { ...changed.state, triggered: false, extremeValue: null } };
    }

    return changed;
  }

  /**
   * A rule the cloud keeps for every device is not a person's to remove - the
   * loop would write it again within the minute, which reads as a delete that
   * did not work. Disabling or silencing it says the same thing and holds.
   *
   * What it raised is not deleted with it. An alert is the account of something
   * that really happened in a tent, and retiring the rule that caught it is not
   * a statement that the night it caught never happened - so the episodes stay,
   * and the only thing the delete does to them is close the one still open.
   * What they must not do is go on naming a rule nobody can look up, which is
   * what turned a deleted rule's history into cards reading "alarm" and a bare
   * figure: an episode that opened after this was written already carries what
   * it watched, and one that opened before it is given the rule's last word on
   * the way out, which is the best answer that still exists by then.
   */
  public async remove(rule: StoredAlarmRule): Promise<void> {
    if (rule.origin === 'always') {
      throw conflict('always_rule_kept', 'The rule the cloud keeps for this device cannot be deleted. Disable or silence it instead.');
    }

    await this.alerts.updateMany({ ruleId: rule.id, watched: null }, { $set: { watched: { name: rule.name, watch: rule.watch } } });
    await this.rules.deleteOne({ id: rule.id });
    // Its open episode goes quiet rather than resolved: nothing is watching it
    // any more, and an all-clear would claim the reading came back.
    await this.alerts.updateMany({ ruleId: rule.id, resolvedAt: null }, { $set: { resolvedAt: new Date() } });
  }

  public silence(rule: StoredAlarmRule, forSeconds: number): Promise<StoredAlarmRule> {
    return this.change(rule, { silencedUntil: new Date(Date.now() + forSeconds * 1000) });
  }

  public unsilence(rule: StoredAlarmRule): Promise<StoredAlarmRule> {
    return this.change(rule, { silencedUntil: null });
  }

  private async change(rule: StoredAlarmRule, fields: Partial<StoredAlarmRule>): Promise<StoredAlarmRule> {
    const changed = await this.rules.findOneAndUpdate({ id: rule.id }, { $set: fields }, { returnDocument: 'after' }).lean<StoredAlarmRule>();
    if (!changed) throw notFound('alarm_rule_not_found', 'There is no alarm rule with that id.');

    return changed;
  }
}

/**
 * Whether a watch still watches the thing the rule was written for. A band may
 * be moved and a duration may be changed; what the rule is *about* is what the
 * cloud's own rule may not be turned into something else.
 */
const watchesTheSame = (watch: AlarmWatch, current: AlarmWatch): boolean =>
  watch.kind === current.kind && watchedName(watch) === watchedName(current);

/** Refused as a target out of its range is, naming every figure at once (`alarm-figures.ts`). */
const refuseOutOfRange = (body: AlarmRuleUpdate, stored: StoredAlarmRule | null = null): void => {
  const refused = alarmFiguresRefused(body, stored);
  if (refused.length === 0) return;

  throw badRequest(
    'validation_failed',
    'The rule carries a figure outside its range.',
    refused.map(({ field, value, range: { min, max } }) => ({
      field,
      code: value > max ? 'too_big' : 'too_small',
      detail: `It has to be between ${min} and ${max}.`,
    })),
  );
};

/**
 * A rule rings above `upper` and below `lower`, so it is quiet only between
 * them: one whose lower limit is not below its upper one - over 70 and under 80
 * - is quiet at no value and rings at every reading. It is refused rather than
 * saved, as a figure nobody could reach.
 */
const refuseContradiction = (watch: AlarmWatch): void => {
  if (watch.kind === 'output_running' || watch.upper === null || watch.lower === null || watch.lower < watch.upper) return;

  throw unprocessable('limits_contradict', 'A rule is quiet only between its two limits, and these leave no room between them.', [
    {
      field: 'watch.lower',
      code: 'not_below_upper',
      detail: `It would ring below ${watch.lower} and above ${watch.upper}, which is every value: the lower limit lies below the upper one.`,
    },
  ]);
};
