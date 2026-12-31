import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { StoredDevice, StoredDeviceState } from '@database/schemas/v1/devices.schema';

/**
 * What the alarms are handed and what they ask of the parts beside them.
 *
 * Both ports are optional. An alert is recorded, written to the diary and
 * delivered by the rule's own e-mail or webhook whether or not either of them is
 * wired in, so a part that is not there yet costs the alarm nothing.
 */

/**
 * The little of a device an alarm is about: where it is, whether it is being
 * worked on, and whether its alarms rest - its type and what it runs, and what
 * the grower chose about germination.
 */
export type AlarmDevice = Pick<StoredDevice, 'id' | 'type' | 'spaceId' | 'ownerId' | 'germinationChoices'> & {
  state: Pick<StoredDeviceState, 'lastSeenAt' | 'maintenanceUntil'>;
  configuration?: { workmode?: unknown; mode?: unknown } | null;
  appliedClimate?: { stage?: string } | null;
};

/** What every read of a device for the alarms selects, so the shape and the projection cannot drift. */
export const ALARM_DEVICE_FIELDS = {
  id: 1,
  type: 1,
  spaceId: 1,
  ownerId: 1,
  'state.lastSeenAt': 1,
  'state.maintenanceUntil': 1,
  'configuration.workmode': 1,
  'configuration.mode': 1,
  germinationChoices: 1,
  'appliedClimate.stage': 1,
} as const;

/** Whether the alert was raised or is over. A repeat says `triggered` again. */
export type AlarmEvent = 'triggered' | 'resolved';

/** A message by the owner's own notification settings. Provided by the notifications part. */
export const ALARM_ROUTING = 'alarm:routing';

export interface AlarmRouting {
  /** `rule` is null for what the health loop raised without one; `value` is the reading at hand, which a repeat says. */
  deliver(event: AlarmEvent, alert: StoredAlert, rule: StoredAlarmRule | null, value: number | null): Promise<void>;
}
