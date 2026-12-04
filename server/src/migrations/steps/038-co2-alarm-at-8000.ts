import { CO2_ALARM_PPM } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { MigrationContext, MigrationStep } from '../migration';

const ALARM_RULES = 'alarmRules';

/** Where the stage rule "CO₂ too high" rang before it was raised. */
const FORMER_CO2_ALARM_PPM = 1500;

/**
 * Raises the stage rule "CO₂ too high" from 1500 ppm to `CO2_ALARM_PPM`.
 *
 * A stage writes its rules when it is set, so a rule written before the line
 * moved keeps ringing at 1500 until the grower changes stage - and a closed
 * fridge breathes its CO₂ past that every night. Only a stage rule still at
 * exactly 1500 is moved: a rule the grower made, or one they set to another
 * line, is theirs. A moved rule no longer matches, so a second run writes
 * nothing.
 */
export const co2AlarmAt8000: MigrationStep = {
  name: '038-co2-alarm-at-8000',

  async run(context: MigrationContext): Promise<void> {
    const filter = { origin: 'preset', presetKey: 'co2_high', 'watch.upper': FORMER_CO2_ALARM_PPM };
    const rules = context.db.collection(ALARM_RULES);

    context.count('alarmRules.raised', await rules.countDocuments(filter));
    if (!context.dryRun) await rules.updateMany(filter, { $set: { 'watch.upper': CO2_ALARM_PPM } });
  },
};
