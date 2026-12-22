import { AlarmRuleCreate, AlarmWatch } from '@fg2/shared-types/v1';
import { alarmRuleCreate, alarmRuleUpdate } from '@fg2/shared-types/v1-schemas';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { ProblemException } from '@common/v1/problem';
import { AlarmRuleService } from '@modules/alarm/alarm-rule.service';
import { useV1TestDatabase } from './support/v1-database';

/**
 * What a person may write into a rule. A blank name was a fault of the server's
 * on a new rule and a nameless mail on a changed one; a limit of 265 °C or a
 * wait of ten weeks was a critical rule that could never fire.
 */
const db = useV1TestDatabase();
const rules = () => new AlarmRuleService(db.alarmRules, db.alerts);

const body = (over: Partial<AlarmRuleCreate> = {}): AlarmRuleCreate => ({
  name: 'Too warm',
  watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
  forSeconds: 600,
  severity: 'critical',
  enabled: true,
  cooldownSeconds: 0,
  repeatSeconds: 0,
  delivery: { mode: 'routing', custom: null },
  ...over,
});

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    ({ problem: { status, code, errors } }: ProblemException) => ({ status, code, errors }),
  );

describe('the name of a rule', () => {
  it.each(['', '  '])('cannot be "%s", on a new rule or a changed one', name => {
    expect(alarmRuleCreate.safeParse(body({ name })).success).toBe(false);
    expect(alarmRuleUpdate.safeParse({ name }).success).toBe(false);
  });

  it('is left out of a change that does not touch it', () => {
    expect(alarmRuleUpdate.parse({ enabled: false })).toEqual({ enabled: false });
  });
});

describe('the figures of a rule', () => {
  it('are refused outside their range, all of them at once', async () => {
    const watch: AlarmWatch = { kind: 'reading', metric: 'temperature', upper: 999, lower: -300 };

    expect(await refusal(rules().create('device-1', body({ watch, forSeconds: 5_999_940, repeatSeconds: -300 })))).toEqual({
      status: 400,
      code: 'validation_failed',
      errors: [
        { field: 'watch.upper', code: 'too_big', detail: 'It has to be between -20 and 60.' },
        { field: 'watch.lower', code: 'too_small', detail: 'It has to be between -20 and 60.' },
        { field: 'forSeconds', code: 'too_big', detail: 'It has to be between 0 and 86400.' },
        { field: 'repeatSeconds', code: 'too_small', detail: 'It has to be between 0 and 604800.' },
      ],
    });
    expect(await db.alarmRules.countDocuments()).toBe(0);
  });

  it('are held to what the output`s own series carries', async () => {
    const level = (output: 'fan' | 'heater' | 'co2', upper: number): AlarmWatch => ({ kind: 'output_level', output, upper, lower: null });

    expect(await refusal(rules().create('device-1', body({ watch: level('heater', 80) })))).toMatchObject({ errors: [{ field: 'watch.upper' }] });
    await rules().create('device-1', body({ watch: level('fan', 80) }));
    await rules().create('device-1', body({ watch: level('co2', 45_000) }));
  });

  it('may stay as they are stored, so an old rule can still be renamed, and may not be moved to another odd one', async () => {
    const watch: AlarmWatch = { kind: 'reading', metric: 'temperature', upper: 999, lower: null };
    await db.alarmRules.create({ ...(await rules().create('device-1', body())), id: 'odd', watch, forSeconds: -300 });
    const odd = (await db.alarmRules.findOne({ id: 'odd' }).lean<StoredAlarmRule>())!;

    expect(await rules().update(odd, { name: 'Summer', watch, forSeconds: -300 })).toMatchObject({ name: 'Summer', watch: { upper: 999 } });
    expect(await refusal(rules().update(odd, { watch: { ...watch, upper: 998 } }))).toMatchObject({ status: 400 });
    // The same figure on another reading is a new one.
    expect(await refusal(rules().update(odd, { watch: { kind: 'reading', metric: 'humidity', upper: 999, lower: null } }))).toMatchObject({
      status: 400,
    });
  });
});
