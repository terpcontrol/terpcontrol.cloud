import { DeviceAct } from './device-grow.port';

/** The prefix of what a device did at its display (docs/device-protocol.md 6.4). Never a diary line itself. */
export const GROW_ACT_PREFIX = 'act:';

/** The word a build puts into `caps` when it takes the `grow` command. */
export const GROW_CAPABILITY = 'grow';

const ACTS: readonly DeviceAct['what'][] = ['water', 'feed', 'training', 'note', 'done'];

/** Whether the device's last hardware report announced the grow screens. */
export const announcesGrow = (hardware: Record<string, unknown> | null | undefined): boolean => {
  const caps = hardware?.caps;
  return (
    typeof caps === 'string' &&
    caps
      .split(',')
      .map(word => word.trim())
      .includes(GROW_CAPABILITY)
  );
};

/**
 * `act:<boot>.<seq>,<epoch>,<rev>,<what>[,<args>...]`, or null for anything that is not such a line. The epoch is
 * seconds by the device's clock; one that reads before 2024 is a clock never set and gives no instant.
 */
export const parseAct = (line: string): DeviceAct | null => {
  if (!line.startsWith(GROW_ACT_PREFIX)) return null;

  const [key, epoch, rev, what, ...args] = line.slice(GROW_ACT_PREFIX.length).trim().split(',');
  if (!key || !/^[0-9a-f]{1,8}\.\d{1,10}$/i.test(key)) return null;
  if (!ACTS.includes(what as DeviceAct['what'])) return null;

  const seconds = Number(epoch);
  const at = Number.isInteger(seconds) && seconds >= 1_704_067_200 ? new Date(seconds * 1000) : null;

  return {
    key: key.toLowerCase(),
    at,
    rev: Number.isInteger(Number(rev)) ? Number(rev) : 0,
    what: what as DeviceAct['what'],
    args: args.map(arg => arg.trim()),
  };
};
