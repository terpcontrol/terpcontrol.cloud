import { DateTime } from 'luxon';
import type { AlarmRule, AlarmRulePage, Device } from '@fg2/shared-types/v1';

const BASE: Device = {
  id: 'device-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  type: 'controller',
  classId: null,
  serialNumber: 42,
  ownerId: 'user-1',
  spaceId: 'space-1',
  name: null,
  firmware: { channel: 'stable', targetId: null },
  configuration: null,
  settings: { vpdLeafOffsetDay: -2, vpdLeafOffsetNight: 0, ppfdLuxFactor: 0.015 },
  control: null,
  state: {
    lastSeenAt: '2026-01-01T00:00:00.000Z',
    claimedAt: '2026-01-01T00:00:00.000Z',
    firmwareId: null,
    updateStartedAt: null,
    updateEndedAt: null,
    updateFailedAt: null,
    maintenanceUntil: null,
    hardware: {},
    socketStateChangedAt: {},
    socketsReportedAt: null,
  },
};

/** A claimed controller in the reader's own tent, with what a test is about set over it; `state` is merged rather than replaced. */
export const deviceWith = ({ state, ...over }: Partial<Omit<Device, 'state'>> & { state?: Partial<Device['state']> } = {}): Device => ({
  ...BASE,
  ...over,
  state: { ...BASE.state, ...state },
});

/** A device's rules as the server lists them: one page, with the counts over all of them. */
export const rulePage = (items: AlarmRule[]): AlarmRulePage => ({
  items,
  nextCursor: null,
  counts: {
    total: items.length,
    enabled: items.filter(rule => rule.enabled).length,
    triggered: items.filter(rule => rule.enabled && rule.state.triggered).length,
  },
});

/** How the app writes a day with its hour: with the year where that is not the one the reader is in, as in every test run after New Year's Eve. */
export const datedClock = (at: DateTime): string =>
  at.toFormat(at.hasSame(DateTime.now().setZone(at.zone), 'year') ? 'd LLL HH:mm' : 'd LLL yyyy HH:mm');

/** A day of 2026 the app writes without its year only while that year lasts: "18 Sep", then "18 Sep 2026". */
export const in2026 = (day: string): string => (DateTime.now().year === 2026 ? day : `${day} 2026`);
