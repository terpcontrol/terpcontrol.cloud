import type { DeviceConfiguration } from '@fg2/shared-types/v1';
import { isSection } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { SCHEDULED_MODES } from '@fg2/shared-types/v1-schemas/day-night.js';
import { HUMIDIFIER_REST_BAND } from './class-rules';

/**
 * What the server keeps beside a germinating device, and what becomes of it
 * when germination ends.
 *
 * Germination writes over the night (`beforeGermination`), may rest a
 * humidifier by widening its band (`restedHumidityBand`), and goes by what the
 * grower chose about the humidity (`germinationChoices`). All three belong to
 * the one germination. Ended by the cloud - a preset, a phase, a plan step, the
 * operating mode, a targets save - `DeviceConfigurationService` puts the night
 * and the band back and lets them go. Ended on the device itself, from its own
 * menu, by a mode with a day and a night, it ends the same way
 * (`DeviceConfigurationService.endedAtDevice`); this is what is left for the
 * ingest, a device set from germination to drying there.
 */

/** The work modes germination is left for: those that hold a day and a night again, which get the night from before germination back, and drying. */
const LEFT_FOR = [...SCHEDULED_MODES, 'dry'];

/** Whether a write takes a device out of germination: from `breed` to a mode that regulates otherwise. Switched off it still germinates. */
export const leavesGermination = (before: unknown, after: unknown): boolean =>
  before === 'breed' && typeof after === 'string' && LEFT_FOR.includes(after);

/**
 * A document a device sent from its own menu, with the humidifier's band put
 * back where germination rested it (the firmware's own where none was kept, by
 * `heldTo`). Null where the device has not left germination, and there is
 * nothing to return or let go.
 */
export const leftAtDevice = (
  stored: DeviceConfiguration | null,
  reported: DeviceConfiguration,
  memory: { restedHumidityBand?: number | null },
): DeviceConfiguration | null => {
  if (!leavesGermination(stored?.workmode, reported.workmode)) return null;

  const daynight = reported.daynight;
  const band = memory.restedHumidityBand ?? null;
  if (band === null || !isSection(daynight) || daynight.targetHumidityDiff !== HUMIDIFIER_REST_BAND) return reported;

  return { ...reported, daynight: { ...daynight, targetHumidityDiff: band } };
};

/** What the server lets go of once germination has ended: the night it kept, the band it rested, and the grower's choices for it. */
export const GERMINATION_FORGOTTEN = { beforeGermination: null, restedHumidityBand: null, germinationChoices: null } as const;
