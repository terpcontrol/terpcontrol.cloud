import { MigrationStep } from '../migration';
import { pictureBytesIntoTheBucket } from './001-picture-bytes-into-the-bucket';
import { users } from './002-users';
import { fleet } from './003-fleet';
import { spaces } from './004-spaces';
import { devices } from './005-devices';
import { plans } from './006-plans';
import { alarmRules } from './007-alarm-rules';
import { cameras } from './008-cameras';
import { planTemplates } from './009-plan-templates';
import { grows } from './010-grows';
import { entries } from './011-entries';
import { media } from './012-media';
import { retiredCollections } from './013-retired-collections';
import { oneLinePerTask } from './014-one-line-per-task';
import { warningsRouting } from './015-warnings-routing';
import { measurementBand } from './016-measurement-band';
import { entryCredentials } from './017-entry-credentials';
import { targetRecord } from './018-target-record';
import { workModes } from './019-work-modes';
import { retiredDryers } from './020-retired-dryers';
import { lightWindows } from './021-light-windows';
import { darkGermination } from './022-dark-germination';
import { fridgeCo2Sensor } from './023-fridge-co2-sensor';
import { orphanedAlerts } from './024-orphaned-alerts';
import { devicePlacements } from './026-device-placements';
import { emptyRooms } from './027-empty-rooms';
import { uniquePlaceNames } from './028-unique-place-names';
import { remindersOfEndedPlaces } from './029-reminders-of-ended-places';
import { openAlertsWhereTheDeviceStands } from './030-open-alerts-where-the-device-stands';
import { handSetPhases } from './031-hand-set-phases';
import { restingRemindersOfEndedGrows } from './032-resting-reminders-of-ended-grows';
import { oneClimateAPlace } from './033-one-climate-a-place-with-its-past';
import { fansWithoutALamp } from './034-fans-without-a-lamp';
import { lampsDarkWhereItIsDark } from './035-lamps-dark-where-it-is-dark';
import { co2FanWindows } from './036-co2-fan-windows';
import { firstStill } from './037-first-still';
import { co2AlarmAt8000 } from './038-co2-alarm-at-8000';
import { demoAccount } from './039-demo-account';
import { buildsOfPastUpdates } from './040-builds-of-past-updates';
import { endedAccess } from './041-ended-access';
import { filmsByTheirSpan } from './043-films-by-their-span';
import { cameraPlacements } from './044-camera-placements';
import { accountNamesAndFormerOwners } from './045-account-names-and-former-owners';
import { configurationChangedAt } from './046-configuration-changed-at';

/**
 * In order, and the order matters in eleven places:
 *
 * - the picture bytes move first, because that job looks for its documents in
 *   `images` and every step after it has moved that collection aside;
 * - the spaces are made before the devices, the plans, the alarms and the
 *   cameras, because all four point at one;
 * - the grows are reconstructed before the entries and the pictures that name
 *   the grow they happened in;
 * - the credentials are struck out of the diary after it has been built, so
 *   that a database being migrated for the first time and one migrated a
 *   release ago are left in the same state by the same step;
 * - the target record is opened from the devices' configuration, which is
 *   only in the new shape once the devices have been migrated, and the work
 *   modes are decided over the devices, plans and templates in that shape too;
 * - the dryers are deleted once everything that names one has been migrated,
 *   so that nothing a later step writes points at a device that is gone;
 * - the light windows are put into their shape over the devices, plans and
 *   templates in the new shape, after the work modes have cleared the steps,
 *   and the cycle each device runs is added to the record that step 018 opened;
 * - germination is renamed where it meant the seedling climate over the plans,
 *   templates, grows and diary lines in the new shape, reading the dark mode a
 *   step carries after the work modes have cleared `small` and `full` away;
 * - the rooms nothing is left in are ended before the names are made unique,
 *   so that an ended room takes no name from one that stays.
 * - the reminders of ended places go after the empty rooms have ended, so that
 *   a room ended by that step loses its own too;
 * - a fan slowed for a socket's CO2 is written from the socket's document in
 *   the new shape, so after the devices have been migrated.
 *
 * Everything else is independent, and every step is a no-op on a database that
 * does not have the collection it reads - which is what a fresh install is.
 */
export const MIGRATION_STEPS: MigrationStep[] = [
  pictureBytesIntoTheBucket,
  users,
  fleet,
  spaces,
  devices,
  plans,
  alarmRules,
  cameras,
  planTemplates,
  grows,
  entries,
  media,
  retiredCollections,
  oneLinePerTask,
  warningsRouting,
  measurementBand,
  entryCredentials,
  targetRecord,
  workModes,
  retiredDryers,
  lightWindows,
  darkGermination,
  fridgeCo2Sensor,
  orphanedAlerts,
  devicePlacements,
  emptyRooms,
  uniquePlaceNames,
  remindersOfEndedPlaces,
  openAlertsWhereTheDeviceStands,
  handSetPhases,
  restingRemindersOfEndedGrows,
  oneClimateAPlace,
  fansWithoutALamp,
  lampsDarkWhereItIsDark,
  co2FanWindows,
  firstStill,
  co2AlarmAt8000,
  demoAccount,
  buildsOfPastUpdates,
  endedAccess,
  filmsByTheirSpan,
  cameraPlacements,
  accountNamesAndFormerOwners,
  configurationChangedAt,
];
