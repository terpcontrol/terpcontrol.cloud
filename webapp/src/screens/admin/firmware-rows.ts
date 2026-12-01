import type { DeviceClass, Firmware, FleetClass, FleetFirmwareStats } from '@fg2/shared-types/v1';
import { RELEASE_CHANNELS } from '@fg2/shared-types/v1-schemas/firmware-channels.js';

/**
 * The rows of one class's build table, as the firmware screen lists them.
 *
 * A build carries two labels and only one of them names the build: `version` is
 * what the release was called when the build container registered it - one
 * release is one build per class, all with the same version - and `name` is the
 * class it was built for ("fridge"), which every build of that class shares.
 * So a build is shown, sorted and renamed by its version.
 */

/** One row: a build of the class with what the fleet says about it, or the devices running a build nobody registered. */
export interface BuildRow {
  build: Firmware | null;
  stats: FleetFirmwareStats | undefined;
}

export type BuildSort = 'registered' | 'build' | 'devices';

export interface Sorting {
  by: BuildSort;
  ascending: boolean;
}

/** The order the old fleet page listed them in: by registration, oldest first. */
export const OLD_ORDER: Sorting = { by: 'registered', ascending: true };

/**
 * The builds a grower may pick on the manual channel, which is what the old
 * page's "user-visible firmware only" switch narrowed the table to: every build
 * that was ever stable, everything registered after the newest of those, and
 * whatever a channel of the class points at. The server offers a device the
 * same set (`FleetService.offeredTo`), plus the builds that device runs.
 */
export const growersSee = (builds: Firmware[], deviceClass: DeviceClass): Firmware[] => {
  const stables = builds.filter(build => build.wasStable).map(build => Date.parse(build.createdAt));
  if (stables.length === 0) return builds;

  const cutoff = Math.max(...stables);
  const pointed = new Set(RELEASE_CHANNELS.map(channel => deviceClass.firmwareIds[channel]).filter(Boolean));
  return builds.filter(build => build.wasStable || Date.parse(build.createdAt) > cutoff || pointed.has(build.id));
};

const compare =
  (by: BuildSort) =>
  (one: BuildRow, other: BuildRow): number => {
    // Only real builds are sorted; the row for unregistered firmware stays last, as it always did.
    const a = one.build!;
    const b = other.build!;
    const byRegistration = Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id);
    if (by === 'build') return a.version.localeCompare(b.version, undefined, { numeric: true, sensitivity: 'base' }) || byRegistration;
    if (by === 'devices') return (one.stats?.total ?? 0) - (other.stats?.total ?? 0) || byRegistration;
    return byRegistration;
  };

/** A class's rows: its builds (narrowed to what growers see, if asked), sorted, then the devices on unregistered firmware. */
export const buildRows = (
  deviceClass: DeviceClass,
  builds: Firmware[],
  fleetClass: FleetClass | undefined,
  sorting: Sorting,
  onlyGrowersSee: boolean,
): BuildRow[] => {
  const ours = builds.filter(build => build.classId === deviceClass.id);
  const shown = onlyGrowersSee ? growersSee(ours, deviceClass) : ours;
  const statsOf = (id: string | null) => fleetClass?.firmwares.find(stats => stats.firmwareId === id);

  const rows = shown.map(build => ({ build, stats: statsOf(build.id) })).sort(compare(sorting.by));
  if (!sorting.ascending) rows.reverse();

  const unknown = statsOf(null);
  return unknown ? [...rows, { build: null, stats: unknown }] : rows;
};

/**
 * Whether a build can go. The server refuses only while a channel points at it;
 * the old page also held back a build devices still run, install or failed to
 * install, because deleting it leaves them with nothing to fetch or roll back to.
 */
export const deletable = (build: Firmware, classes: DeviceClass[], stats: FleetFirmwareStats | undefined): 'pointed' | 'used' | null => {
  if (classes.some(deviceClass => RELEASE_CHANNELS.some(channel => deviceClass.firmwareIds[channel] === build.id))) return 'pointed';
  if (stats && (stats.total > 0 || stats.updating > 0 || stats.failed > 0)) return 'used';
  return null;
};

/** The builds a rename reaches: the old page renamed every build of the release - one per class - at once. */
export const sameRelease = (build: Firmware, builds: Firmware[]): Firmware[] => builds.filter(other => other.version === build.version);
