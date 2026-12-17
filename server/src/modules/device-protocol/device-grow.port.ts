import { StoredDevice } from '@database/schemas/v1/devices.schema';

/**
 * The grow a device's display shows, and what the grower does about it there (docs/device-protocol.md 8.7, 6.4).
 *
 * The protocol module owns the wire - when the `grow` command goes out, its revision, the `act:` lines and their
 * idempotency - and the diary owns what they mean: which grow stands in the place, which tasks are open, how a
 * watering or a tick becomes an entry. Bound in `wiring.module.ts`, since the diary cannot be imported here.
 */

/** One open task as the device lists it: handle, kind letter (`w`, `f`, `c`), label, suggested litres, days overdue. */
export type GrowPushTask = [handle: string, kind: 'w' | 'f' | 'c', label: string, litres: number, overdueDays: number];

/** What the `grow` command says, its action and revision aside. */
export interface GrowPush {
  /** The device owner's UTC offset now, in minutes. */
  off: number;
  /** The grow standing in the place with the most plants there: name, day, stage index, stage week. */
  g: { n: string; d: number; s: number; w: number } | null;
  /** Up to five open tasks of the place and its grows, due by the end of the owner's day, soonest first. */
  t: GrowPushTask[];
  /** How many are open in all. */
  tn: number;
}

/** One `act:` line, read (`grow-acts.ts`). */
export interface DeviceAct {
  /** `<boot>.<seq>`: unique per line, the same when the device sends it twice. */
  key: string;
  /** When the knob was pressed, by the device's clock; null when it is no instant. */
  at: Date | null;
  rev: number;
  what: 'water' | 'feed' | 'training' | 'note' | 'done';
  args: string[];
}

export interface DeviceGrowPort {
  /** What to push to this device now; null where it stands in no place or belongs to nobody. */
  pushFor(device: StoredDevice, now?: Date): Promise<GrowPush | null>;
  /**
   * Writes what the line says. It never throws for a line it cannot act on - a task done already, a handle no longer
   * open, a device moved out of its place: the next push shows the device how things stand.
   */
  act(device: StoredDevice, act: DeviceAct, now?: Date): Promise<void>;
}

export const DEVICE_GROW = 'device-protocol:grow';
