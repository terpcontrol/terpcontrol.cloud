import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { isDeepStrictEqual } from 'node:util';
import { AppliedClimate, DeviceConfiguration, GrowthStage } from '@fg2/shared-types/v1';
import {
  GERMINATION_CHOICES as GERMINATION_DEFAULTS,
  germinationChoicesOf,
  type GerminationChoiceValues,
} from '@fg2/shared-types/v1-schemas/climate-presets.js';
import {
  co2FanKey,
  co2FanOf,
  co2InjectFor,
  isSection,
  nestedAt,
  type Co2Fan,
  type FieldSetting,
} from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { SCHEDULED_MODES } from '@fg2/shared-types/v1-schemas/day-night.js';
import { badRequest, unprocessable } from '@common/v1/problem';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { MODEL_V1 } from '@database/models';
import { AwaitedClimate, ScheduleClock, StoredDevice } from '@database/schemas/v1/devices.schema';
import { StoredTargetChange } from '@database/schemas/v1/target-changes.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { logger } from '@utils/logger';
// The plan hands over what its step stored; the port it asks through is the plan's.
import { DeviceConfigurationWriter } from '../v1/plan/device-configuration.port';
import { STAGE_ALARMS, type StageAlarms } from '../v1/phase/stage-alarms.port';
import { recordTargets } from '../v1/phase/target-record';
import { CONFIGURATION_UPDATED, GERMINATION_CHOICES, changeLine, changeOf, linesJoined } from './change-lines';
import { HIDDEN_FIGURES, HUMIDIFIER_REST_BAND, heldTo } from './class-rules';
import { fieldChangesOf, refuseConflict, withFigures } from './configuration-fields';
import { DevicePublisherService } from './device-publisher.service';
import { presetConfiguration } from '../v1/space/climate-presets';
import { DEVICE_GERMINATION_SINK, type DeviceGerminationSink } from './device-sinks';
import { figureRefusals, withFiguresHeld } from './document-figures';
import { driftBetween, keepsTime, SCHEDULE_FOLLOWER, ScheduleFollower, sameClockTimes, scheduleClockOf, withClockTimesMoved } from './schedule-clock';
import { targetsOf } from '../v1/phase/phase-targets';
import { climateMoved, DRYING_FIGURES, inDrying, keptForDrying, leavesGermination, movedBy, recordedReturn, spellTurn } from './dark-spells';
import { withIdleFiguresKept } from './idle-figures';
import {
  ChoicesSaid,
  climateBefore,
  darkIn,
  decideWorkmode,
  FieldsIntent,
  hasWorkModes,
  inSpell,
  regulationSwitched,
  SEEDLING,
  SPELL_STAGES,
  standardOf,
  WriteIntent,
} from './work-modes';

/** What a write stored: the document before it and after it, and what germination is to do about the humidity before and after. */
interface Written {
  before: DeviceConfiguration | null;
  after: DeviceConfiguration;
  changed: boolean;
  /** Set where the write changed a choice of germination's (`GerminationChoices`): what held before it, and what holds now. */
  choices?: { before: GerminationChoiceValues; after: GerminationChoiceValues };
  /** Set where the write moved the place's thresholds: the climate they followed before, null for none. */
  bandsBefore?: AppliedClimate | null;
}

/**
 * The configuration document, which is the device's own.
 *
 * The cloud stores a copy and hands it back; the device decides what it means
 * and which keys exist. A key the device does not know is ignored, and
 * disappears the next time the device uploads its settings - which is why
 * nothing here adds a key of its own to what it is given.
 *
 * Three things are read and decided here all the same, on every write, because
 * every write is a whole document the firmware loads: the work mode, which says
 * whether and how the hardware regulates and is the server's to decide
 * (`work-modes.ts`); the figures a type's document is held to whoever wrote it
 * (`class-rules.ts`); and the settings a person changes one at a time, which are
 * checked against what the type offers (`configuration-fields.ts`).
 *
 * The device sends no acknowledgement and no echo, so a save is what was stored
 * and sent, never what the device is now running: it reports that itself, when a
 * setting is changed on the device.
 *
 * The one thing the server does read is the times of day, because they are
 * kept on the owner's wall clock (see `schedule-clock.ts`): every write
 * remembers the clock it was made on, and a write that leaves the times alone
 * while that clock has moved puts them where the wall clock says first.
 */
@Injectable()
export class DeviceConfigurationService implements DeviceConfigurationWriter {
  /** The write each device is in, which the next one waits for (`store`). */
  private readonly writing = new Map<string, Promise<unknown>>();

  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.targetChange) private readonly targetRecord: Model<StoredTargetChange>,
    private readonly publisher: DevicePublisherService,
    private readonly entries: EntryWriterService,
    @Optional() @Inject(SCHEDULE_FOLLOWER) private readonly followers: ScheduleFollower | null = null,
    // The alarms are asked for when they are needed rather than handed over here:
    // they reach back to this service through the grow and its climate (an
    // alert names the grow standing where it happened, and a grow writes its
    // climate here), and a cycle of providers is one Nest never finishes building.
    @Optional() @Inject(ModuleRef) private readonly modules: Pick<ModuleRef, 'get'> | null = null,
  ) {}

  /**
   * The whole document, as a client writes it with the targets, and a line in
   * the diary naming what moved and who moved it. A target changed by hand is as
   * much a thing that happened in the tent as a plan step is, and without the
   * line the timeline could not say who moved it or when. A save that changed
   * nothing writes nothing. A device whose control was switched off is switched
   * on again by it: somebody who sets targets wants them held. `drying` is
   * whether they are a drying room's, `germination` whether they are for
   * germinating in the dark, `choices` what germination does about the
   * humidity, and `applied` the climate preset they are, where one was applied
   * with them (see `WriteIntent`). `bands` puts the place's thresholds back on
   * a climate, or on none, where a save that moved them is taken back.
   *
   * What is stored is answered, with the climate the place's thresholds
   * followed before where the save moved them (`bandsBefore`), because it is not always what was sent: the
   * work mode is the server's, the figures a mode leaves alone are kept
   * (`idle-figures.ts`), and the type's rules hold the rest (`class-rules.ts`).
   *
   * A figure the device's firmware would misread - anything but a number where
   * it reads a number - or one outside the firmware's range is refused before
   * anything is written, every one of them named (`document-figures.ts`).
   */
  public async replace(
    deviceId: string,
    configuration: DeviceConfiguration,
    by: string | null = null,
    drying?: boolean,
    germination?: boolean,
    choices?: ChoicesSaid,
    applied?: AppliedClimate | null,
    bands?: AppliedClimate | null,
  ): Promise<{ configuration: DeviceConfiguration | null; bandsBefore?: AppliedClimate | null }> {
    const device = await this.typeAndDocument(deviceId);
    const refused = figureRefusals(device.type, configuration, { stored: device.configuration ?? null });
    if (refused.length > 0) throw badRequest('validation_failed', 'The settings do not fit what the device reads.', refused);

    const written = await this.store(deviceId, { kind: 'targets', drying, germination, choices, applied, bands }, () => configuration);
    if (written) await this.writeDown(deviceId, written, by);

    return { configuration: written?.after ?? null, ...(written && 'bandsBefore' in written ? { bandsBefore: written.bandsBefore } : {}) };
  }

  /**
   * A plan step's or a preset's settings, merged into what the device runs.
   *
   * The merge goes into each section rather than stopping at the top-level key:
   * a step that carries `day: { humidity }` changes the day's humidity and
   * leaves the day's temperature where it was. Replacing the whole section left
   * every figure the step did not name out of the document, and the firmware
   * reads a missing key as its compile-time default - so a figure the plan
   * screen shows as empty, "not written", reached the tent as a factory value.
   * A key whose value is not a section on both sides - a lamp's plain `day`
   * seconds, a list - is replaced as it always was.
   *
   * `stage` is the stage the climate is for, which decides the work mode: a
   * drying stage dries, germination germinates in the dark, and anything else
   * puts a device that was off, drying or germinating back on its own mode.
   * `choices` is what germination does about the humidity, where the climate
   * says so. `applied` is the climate preset the write puts the device on,
   * which names it on Steuerung from then on and which the place's thresholds
   * follow; null says the write names none and clears the name, and the
   * thresholds follow `stage`, as a plan step with figures but no preset does;
   * left out, the thresholds stay and the name goes only where a figure a preset
   * sets moves, as for a plan step that writes nothing but its stage. `by`,
   * where given, writes the diary line of the figures that moved, as `replace`
   * does: a climate written where no phase line says so.
   */
  public async applyConfiguration(
    deviceId: string,
    settings: DeviceConfiguration,
    stage: GrowthStage | null = null,
    choices?: ChoicesSaid,
    applied?: AppliedClimate | null,
    by?: string | null,
  ): Promise<boolean> {
    // Nothing to merge, or nothing to merge into, is no write: the firmware reads
    // every key a document leaves out as its compile-time default, so sending
    // either would reset tuning the cloud has no copy of. A stage with no
    // figures still decides the work mode, so it writes what the device runs -
    // and so does a climate of nothing for a device that germinates: only
    // germination is dark, so any other climate brings it back into the light
    // (a plan step that names nothing after a germination step).
    const intent: WriteIntent = { kind: 'climate', stage, requested: settings.workmode, stated: statedIn(settings), choices, applied };
    const written = await this.store(deviceId, intent, current =>
      !current || Object.keys(current).length === 0 || (Object.keys(settings).length === 0 && stage === null && current.workmode !== 'breed')
        ? null
        : mergeSections(current, settings),
    );
    if (written && by !== undefined) await this.writeDown(deviceId, written, by);
    else if (written) await this.writeRegulation(deviceId, written.before, written.after);

    return written?.changed ?? false;
  }

  /**
   * A drying spell or a germination ended at the device's own menu, `reported` being the document it sent. The menu
   * changes the work mode alone, so what the spell wrote over comes back as it does for the spell's own button in the
   * app: the figures, the climate's name and the place's thresholds. The line in the diary names no author; it is the
   * only word on figures nobody typed. Called in the device's turn (`inTurn`), which read what it stood on.
   */
  public async endedAtDevice(deviceId: string, reported: DeviceConfiguration, ending: FieldsIntent): Promise<void> {
    const written = await this.write(deviceId, ending, () => reported, new Date());
    if (written) await this.writeDown(deviceId, written, null);
  }

  /**
   * That a device's regulation went off or came on where nobody's save says so - by a phase, a plan step or the device's
   * own menu. The diary tells the time in between as one stretch and reads both its ends from these lines
   * (`controlOffRuns`), so an end left unsaid had it say "off" over a device that regulates.
   */
  public async writeRegulation(deviceId: string, before: DeviceConfiguration | null, after: DeviceConfiguration): Promise<void> {
    if (!regulationSwitched(before, after)) return;
    await this.writeLines(deviceId, [changeLine('workmode', before?.workmode, after.workmode)], after, null);
  }

  /**
   * Settings beyond the targets, by the names the device's type gives them
   * (`CONFIGURATION_FIELDS`), merged into the document it runs with every other
   * key kept, and written down in the diary like the targets are.
   *
   * A device that has never sent its document is refused rather than written
   * to: what would reach it is the change alone, and the firmware reads every key
   * a document leaves out as its default.
   */
  public async configure(deviceId: string, set: Record<string, FieldSetting>, by: string | null = null): Promise<boolean> {
    const device = await this.typeAndDocument(deviceId);
    if (sentNoSettings(device.configuration)) {
      throw unprocessable('device_sent_no_settings', 'This device has not sent its settings, so there is nothing to change them in.', [
        {
          field: 'set',
          code: 'no_settings_yet',
          detail: 'The device sends its settings once one is changed on the device itself while it is online.',
        },
      ]);
    }

    const changes = fieldChangesOf(device.type, set);
    const written = await this.store(deviceId, changes.intent, current => {
      if (!current) return null;
      const next = withFigures(current, changes.figures);
      refuseConflict(device.type, set, next);

      return next;
    });
    if (written) await this.writeDown(deviceId, written, by);

    return written?.changed ?? false;
  }

  /**
   * The AIR fan a stand-alone smart socket slows down while it doses CO2 in
   * windows, or none. The socket names the fan in its own document, and the
   * write follows it to the fan (`followCo2Fan`) - which is also what keeps the
   * fan in step whenever the socket's windows change later. A socket that has
   * never sent its document is refused as `configure` refuses it.
   */
  public async coupleCo2Fan(plugId: string, coupling: Co2Fan | null): Promise<void> {
    const plug = await this.typeAndDocument(plugId);
    if (plug.type !== 'plug') throw unprocessable('not_a_plug', 'Only a Plantalytix Socket slows a fan while it doses CO2.');
    if (sentNoSettings(plug.configuration)) {
      throw unprocessable('device_sent_no_settings', 'This device has not sent its settings, so there is nothing to change them in.');
    }
    if (coupling) {
      const fan = await this.devices.findOne({ id: coupling.fanId }, { type: 1 }).lean<Pick<StoredDevice, 'type'> | null>();
      if (fan?.type !== 'fan') throw unprocessable('not_a_fan', 'Only an AIR fan can be slowed while a socket doses CO2.');
    }

    await this.store(plugId, { kind: 'fields' }, current => (current ? { ...current, fan: co2FanKey(coupling) } : null));
  }

  private async typeAndDocument(deviceId: string): Promise<Pick<StoredDevice, 'type' | 'configuration'>> {
    const device = await this.devices
      .findOne({ id: deviceId }, { type: 1, configuration: 1 })
      .lean<Pick<StoredDevice, 'type' | 'configuration'> | null>();
    if (!device) throw new HttpException('Device not found', 404);

    return device;
  }

  /**
   * The document again, its times of day moved to where the owner's wall clock
   * now puts them - after summer time began or ended, or the owner named
   * another zone. What the schedule loop calls when it finds a clock has moved.
   */
  public async keepOnClock(deviceId: string, at: Date = new Date()): Promise<boolean> {
    return (await this.store(deviceId, { kind: 'clock' }, current => current, at))?.changed ?? false;
  }

  /**
   * The diary line of a write somebody made, naming the figures that moved;
   * nothing for a write that moved none.
   *
   * The two times of the light schedule are named together whenever either
   * moved: 24 hours and none are each written as a pair - a day that never
   * ends, a light that goes off as it comes on - and one of them alone reads as
   * a time of day that means nothing.
   *
   * Beside the lines go the work mode where it decides what a figure is, so
   * the screens can say the drying room's humidity moved rather than the
   * night's - drying and germination hold the night's figures round the clock,
   * and a smart socket's day is for its switch points or, dosing CO2, for
   * whether it doses at all; empty for any other - and the device's type,
   * because one place holds different things on different hardware: a smart
   * socket's `daynight` times are where its day starts, a controller's are its
   * lamp's. A line written before either carries the figures alone, or the
   * figures and the mode.
   */
  private async writeDown(deviceId: string, written: Written, by: string | null): Promise<void> {
    const moved = [...withScheduleWhole(changedFigures(written.before, written.after), written.after), ...choicesMoved(written.choices)];
    if (moved.length > 0) await this.writeLines(deviceId, moved, written.after, by);
  }

  private async writeLines(deviceId: string, moved: string[], after: DeviceConfiguration, by: string | null): Promise<void> {
    const device = await this.devices.findOne({ id: deviceId }, { spaceId: 1, type: 1 }).lean<Pick<StoredDevice, 'spaceId' | 'type'> | null>();
    const mode = typeof after.workmode === 'string' ? after.workmode : '';
    const decisive = mode === 'dry' || mode === 'breed' || device?.type === 'plug';
    await this.entries.write({
      source: 'device',
      authorId: by,
      values: { kind: 'system' },
      spaceId: device?.spaceId ?? null,
      deviceId,
      severity: 'info',
      message: {
        key: CONFIGURATION_UPDATED,
        params: [linesJoined(moved), decisive ? mode : '', device?.type ?? ''],
      },
    });
  }

  private store(
    deviceId: string,
    intent: WriteIntent,
    next: (current: DeviceConfiguration | null) => DeviceConfiguration | null,
    at: Date = new Date(),
  ): Promise<Written | null> {
    return this.inTurn(deviceId, () => this.write(deviceId, intent, next, at));
  }

  /**
   * One write of a device at a time: each reads the document, changes it and stores the whole of it, so of two at the
   * same moment one was lost. What the device sends takes its turn as well, and so does what it is answered: read
   * before a save and sent after it, the older settings went out last and the device ran them.
   */
  public async inTurn<T>(deviceId: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.writing.get(deviceId) ?? Promise.resolve()).then(work);
    const settled = turn.catch(() => undefined);
    this.writing.set(deviceId, settled);
    try {
      return await turn;
    } finally {
      if (this.writing.get(deviceId) === settled) this.writing.delete(deviceId);
    }
  }

  private async write(
    deviceId: string,
    intent: WriteIntent,
    next: (current: DeviceConfiguration | null) => DeviceConfiguration | null,
    at: Date,
  ): Promise<Written | null> {
    // Asked before anything is written: a caller that cannot be served should
    // find nothing changed, rather than a stored configuration it was told had
    // failed and a device that goes on running the old one.
    if (!this.publisher.canPublish) {
      throw new HttpException('Not connected to the message broker', 503);
    }

    const device = await this.devices
      .findOne(
        { id: deviceId },
        {
          type: 1,
          configuration: 1,
          ownerId: 1,
          scheduleClock: 1,
          baseWorkmode: 1,
          standardWorkmode: 1,
          beforeDrying: 1,
          beforeGermination: 1,
          germinationChoices: 1,
          restedHumidityBand: 1,
          appliedClimate: 1,
          climateBeforeSpell: 1,
          'state.hardware': 1,
        },
      )
      .lean<Pick<
        StoredDevice,
        | 'type'
        | 'configuration'
        | 'ownerId'
        | 'scheduleClock'
        | 'baseWorkmode'
        | 'standardWorkmode'
        | 'beforeDrying'
        | 'beforeGermination'
        | 'germinationChoices'
        | 'restedHumidityBand'
        | 'appliedClimate'
        | 'climateBeforeSpell'
        | 'state'
      > | null>();
    if (!device) {
      throw new HttpException('Device not found', 404);
    }

    const before = device.configuration ?? null;
    const asked = next(before);
    if (asked === null) return null;

    // The standard mode last run, which a return from another mode comes back to:
    // the one kept for it, or - where none was kept yet - the one it runs or rests on.
    const lastStandard = standardOf(device.standardWorkmode) ?? standardOf(standingNow(before)) ?? standardOf(device.baseWorkmode);
    const mode = decideWorkmode(device.type, before?.workmode, device.baseWorkmode, intent, lastStandard);
    const standard = standardOf(mode?.base) ?? lastStandard;
    // What a dark spell writes over is kept as it begins and comes back as it ends (`spellTurn`), but for the figures the
    // write brings itself: a save of the targets all of them, a preset, a phase or a step the ones it names, a setting
    // the one it moves. A curing step after a drying brings none and gets none: the room stays as the drying left it.
    const dried = inDrying(before, device.beforeDrying);
    // Switched off at its own menu a device still dries, until it regulates again (`inDrying`).
    const dries = mode?.workmode === 'dry' || (dried && before?.workmode === 'off' && mode?.workmode === 'off');
    const curing = dried && intent.kind === 'climate' && intent.stage === 'curing';
    const brings = (path: string): boolean =>
      intent.kind === 'targets' || curing || (intent.kind === 'climate' ? (intent.stated ?? []).includes(path) : movedBy(before, asked, path));
    // The record is asked for a spell from before anything was kept; one ended at the menu with nothing kept wrote over nothing.
    const atMenu = intent.kind === 'fields' && intent.atMenu === true;
    const turn = spellTurn({
      before,
      asked,
      memory: { beforeDrying: device.beforeDrying ?? null, beforeGermination: device.beforeGermination ?? null },
      workmode: mode?.workmode,
      base: mode?.base,
      dries,
      kept: !dried || dries ? {} : atMenu ? (device.beforeDrying ?? {}) : await this.keptFor(deviceId, device.beforeDrying, before),
      brings,
      seedsHumidity: true,
    });
    const bare = endsBare(intent, dried);
    // Germination ended without a climate of its own (`endsBare`) where no climate had a name before it ends on the
    // first climate with light, "Sämling · mit Licht" (Chris, 2026-11-16): figures, name and thresholds - the night
    // from before alone held the dark's thresholds over a day with light again.
    const seedling =
      !atMenu && bare && before?.workmode === 'breed' && SCHEDULED_MODES.includes(mode?.workmode ?? '') && device.climateBeforeSpell === null
        ? presetConfiguration(SEEDLING.stage, SEEDLING.preset, turn.configuration, device.type === 'fridge' || device.state?.hardware?.co2 === 'on')
        : null;
    const wanted = seedling ? mergeSections(turn.configuration, seedling) : turn.configuration;
    // What germination does about the humidity: what this write says, over what
    // the device keeps, over what holds where nobody said. The device keeps it
    // for the one germination: a write that ends germination lets it go, so the
    // next one starts from the defaults rather than from a choice made for
    // seeds months ago that no screen showed on the way in.
    const said = 'choices' in intent ? (intent.choices ?? null) : null;
    const kept = germinationChoicesOf(device.germinationChoices ?? null);
    const choices = germinationChoicesOf({ ...(device.germinationChoices ?? {}), ...(said ?? {}) });
    const ended = leavesGermination(before?.workmode, mode?.workmode);
    const idle = intent.kind === 'targets' && mode ? withIdleFiguresKept(turn.origin, wanted, mode.workmode) : wanted;
    const moded = mode ? { ...idle, workmode: mode.workmode } : idle;
    const band = humidifierBand(moded, !choices.humidifierHolds, device.restedHumidityBand ?? null);
    const held = heldTo(device.type, band.configuration);

    // Times a write sets are meant on the clock it is made on. Times it leaves
    // as they were are meant on the clock they were kept on, which may have
    // moved since - a plan step re-sent in the minute after the clocks went
    // back, a temperature saved from a page drawn before - so they are moved
    // along rather than taken as new.
    const clock = await this.ownersClock(device.ownerId, at);
    const drift = driftBetween(device.scheduleClock ?? null, clock);
    const timed = drift !== 0 && sameClockTimes(before, held) ? withClockTimesMoved(held, drift) : held;
    // Nothing the firmware would misread goes to the device, whatever wrote it: a
    // client is refused before this, but a plan step stored before steps were
    // checked, or a document stored before any of this, is put right here.
    const { configuration, dropped } = withFiguresHeld(device.type, timed, before);
    if (dropped.length > 0) logger.warn(`Device ${deviceId}: not sent as stored, as its firmware would misread them: ${dropped.join(', ')}`);
    const beforeDrying = device.type === 'fan' ? keptByAFan(intent, before, configuration, device.beforeDrying ?? null) : turn.beforeDrying;
    const named = namedAfter(
      bare,
      inSpell(before, device.baseWorkmode, device.beforeDrying),
      inSpell(configuration, mode?.base ?? device.baseWorkmode, beforeDrying),
      appliedOf(intent, before, held),
      device,
      seedling ? SEEDLING : null,
    );

    await this.devices.updateOne(
      { id: deviceId },
      {
        $set: {
          configuration,
          ...(isDeepStrictEqual(before, configuration) ? {} : { configurationChangedAt: at }),
          scheduleClock: keepsTime(configuration) ? clock : null,
          ...(mode ? { baseWorkmode: mode.base } : {}),
          ...(standard ? { standardWorkmode: standard } : {}),
          beforeDrying,
          beforeGermination: turn.beforeGermination,
          ...(band.rested !== undefined ? { restedHumidityBand: band.rested } : {}),
          ...named.set,
          ...(ended ? { germinationChoices: null } : said && Object.keys(said).length > 0 ? { germinationChoices: choices } : {}),
        },
        ...(named.forget ? { $unset: { climateBeforeSpell: '' } } : {}),
      },
    );
    await recordTargets(this.targetRecord, { id: deviceId, type: device.type }, before, configuration, at);

    // Not required after the write: the device asks for its configuration when
    // it connects and is answered from what is stored, so a send that fails
    // between the check above and here costs a delay, not the setting.
    this.publisher.configuration({ id: deviceId, type: device.type }, configuration);

    if (drift !== 0) await this.followers?.onScheduleMoved(deviceId, drift);
    if (device.type === 'plug') await this.followCo2Fan(deviceId, before, configuration);
    const taken = intent.kind === 'targets' && intent.bands !== undefined;
    const climate = taken ? intent.bands : (climateWritten(intent) ?? (seedling ? SEEDLING : undefined));
    const bands = climate === undefined ? await this.bandsAfterSpell(deviceId, named.endsOn) : await this.bandsFollow(deviceId, climate);
    // A device that germinates now - begun, chosen about, or sent its step again -
    // has its "too humid" told what it is to do there, rather than at the next
    // reading, and one asked to warn gets the stage's to warn with.
    if (configuration.workmode === 'breed') await this.tellAlarms(sink => sink.germinationChanged(deviceId), deviceId);
    // Switched off, its alarms and those of its place's other devices go quiet with the save as well.
    if (hasWorkModes(device.type) && configuration.workmode === 'off' && before?.workmode !== 'off')
      await this.tellAlarms(sink => sink.regulationStopped(deviceId), deviceId);
    // Its place's lamp modules go dark with it, and come back when it leaves germination or drying - and a dark climate
    // applied again brings a lamp that burns there back in line.
    const darkAfter = darkIn(device.type, configuration, mode?.base ?? device.baseWorkmode, beforeDrying);
    const appliedAgain = darkAfter && (intent.kind === 'targets' || intent.kind === 'climate') && !!intent.applied;
    if (appliedAgain || darkIn(device.type, before, device.baseWorkmode, device.beforeDrying) !== darkAfter) {
      const placed = await this.devices.findOne({ id: deviceId }, { spaceId: 1 }).lean<Pick<StoredDevice, 'spaceId'> | null>();
      await this.lampsFollow(placed?.spaceId ?? null);
    }

    const choicesChanged = !ended && (kept.warnTooHumid !== choices.warnTooHumid || kept.humidifierHolds !== choices.humidifierHolds);
    return {
      before,
      after: configuration,
      changed: JSON.stringify(before) !== JSON.stringify(configuration) || choicesChanged,
      ...(choicesChanged ? { choices: { before: kept, after: choices } } : {}),
      ...bands,
    };
  }

  /** The alarms are the alarm engine's, and one it could not be told about must not fail the write the device already has. */
  private async tellAlarms(say: (sink: DeviceGerminationSink) => Promise<void>, deviceId: string): Promise<void> {
    try {
      const sink = this.sink<DeviceGerminationSink>(DEVICE_GERMINATION_SINK);
      if (sink) await say(sink);
    } catch (error) {
      logger.error(`Could not tell the alarms what device ${deviceId} does now: ${error}`);
    }
  }

  /**
   * The place's thresholds follow the climate written there (`climateWritten`), or the one a save taken back puts
   * them back on - none for null; undefined moves nothing. Every write of a device's settings comes through `store`, so
   * this is the one place they are moved: a preset taken under Steuerung and its undo, a phase's climate, a plan step,
   * the claim's, a spell ended - none of them has to remember it. What they followed before is answered, so that
   * taking the write back can put them there again.
   */
  private async bandsFollow(deviceId: string, climate: AppliedClimate | null): Promise<{ bandsBefore?: AppliedClimate | null }> {
    const alarms = this.sink<StageAlarms>(STAGE_ALARMS);
    if (!alarms) return {};
    try {
      const bandsBefore = await alarms.climateHere(deviceId);
      if (climate) await alarms.followClimate(deviceId, climate.stage, climate.preset);
      else await alarms.leaveClimate(deviceId);
      return { bandsBefore };
    } catch (error) {
      logger.error(`Could not move the thresholds of device ${deviceId}'s place to the ${climate?.stage ?? 'no'} climate: ${error}`);
      return {};
    }
  }

  /**
   * The place's thresholds after a spell nobody gave a climate to end on: the ones the spell itself put there give way to
   * the climate it came from, or go where that had no name. A spell that never moved them - one tried at the device's
   * menu - leaves every rule as it is, with whatever a person made of it.
   */
  private async bandsAfterSpell(deviceId: string, endsOn: AppliedClimate | null | undefined): Promise<{ bandsBefore?: AppliedClimate | null }> {
    const alarms = endsOn === undefined ? null : this.sink<StageAlarms>(STAGE_ALARMS);
    if (!alarms) return {};
    try {
      const bandsBefore = await alarms.climateHere(deviceId);
      await alarms.leaveSpell(deviceId, endsOn ?? null);
      return { bandsBefore };
    } catch (error) {
      logger.error(`Could not take the thresholds of the spell device ${deviceId} ended back: ${error}`);
      return {};
    }
  }

  private sink<T>(token: string | symbol): T | null {
    try {
      return this.modules?.get<T>(token, { strict: false }) ?? null;
    } catch {
      // A server put together without the alarms - a test of this module alone - has nobody to tell.
      return null;
    }
  }

  /**
   * What a drying spell ended by itself brings back: what it kept when it
   * began, or - for a spell begun before anything was kept - the targets the
   * record holds from before it, the newest row that is not the drying room's.
   */
  private async keptFor(deviceId: string, kept: Record<string, number> | null, current: DeviceConfiguration | null): Promise<Record<string, number>> {
    if (kept && Object.keys(kept).length > 0) return kept;

    const now = JSON.stringify(targetsOf(current as Record<string, unknown> | null));
    const rows = await this.targetRecord.find({ deviceId }).sort({ at: -1, _id: -1 }).limit(50).lean<StoredTargetChange[]>();
    return recordedReturn(rows.find(row => row.targets !== null && JSON.stringify(row.targets) !== now)?.targets ?? null, current);
  }

  /**
   * A climate preset put on devices that have not sent their settings: each is put on it as they arrive
   * (`ClimatePresetsService.settingsArrived`), and the place's thresholds follow it now, as for any climate written.
   */
  public async awaitClimate(deviceIds: readonly string[], awaited: AwaitedClimate): Promise<void> {
    await this.devices.updateMany({ id: { $in: [...deviceIds] }, configuration: null }, { $set: { awaitedClimate: awaited } });
    if (deviceIds.length > 0) await this.bandsFollow(deviceIds[0], { stage: awaited.stage, preset: awaited.preset });
  }

  public async forgetGerminationChoices(deviceId: string): Promise<void> {
    await this.store(deviceId, { kind: 'fields', choices: GERMINATION_DEFAULTS }, current => current);
  }

  /**
   * The lamp modules of a place kept dark while its climate germinates or dries (ADR 0007; Chris, 2026-11-15): both
   * are dark, and a lamp module beside the controller has a brightness of its own that no work mode reaches - it burnt
   * on under "Keimung · dunkel". Each is put to nothing whenever the place goes dark or a lamp comes into a dark place,
   * its brightness from before kept (`limitBeforeDark`), and given back once the place is dark no longer or the lamp has
   * left it - unless somebody has set it since, which then stands. `deviceIds` names a device that has just left its
   * place. No lamp's write may fail what asked for it.
   *
   * An AIR fan the spell's climate was written into gets the one it held before back the same way
   * (`keptByAFan`). In a place with nothing that dries or germinates of itself the climate is the fan's own, and
   * stays until another is chosen.
   */
  public async lampsFollow(spaceId: string | null, deviceIds: readonly string[] = []): Promise<void> {
    const here = spaceId
      ? await this.devices
          .find({ spaceId }, { id: 1, type: 1, configuration: 1, baseWorkmode: 1, beforeDrying: 1 })
          .lean<Pick<StoredDevice, 'id' | 'type' | 'configuration' | 'baseWorkmode' | 'beforeDrying'>[]>()
      : [];
    const dark = here.some(device => darkIn(device.type, device.configuration ?? null, device.baseWorkmode, device.beforeDrying));
    const governed = here.some(device => hasWorkModes(device.type) && standingNow(device.configuration) !== null);
    if (!dark) await this.fansReturn([...(governed ? here.map(device => device.id) : []), ...deviceIds]);
    const lamps = await this.devices
      .find(
        { type: 'light', $or: [...(spaceId ? [{ spaceId }] : []), { id: { $in: [...deviceIds] } }] },
        { id: 1, spaceId: 1, configuration: 1, limitBeforeDark: 1 },
      )
      .lean<Pick<StoredDevice, 'id' | 'spaceId' | 'configuration' | 'limitBeforeDark'>[]>();

    for (const lamp of lamps) {
      const limit = lamp.configuration?.limit;
      const kept = lamp.limitBeforeDark ?? undefined;
      if (typeof limit !== 'number') continue;
      try {
        if (dark && lamp.spaceId === spaceId) {
          if (limit === 0) continue;
          if (kept === undefined) await this.devices.updateOne({ id: lamp.id }, { $set: { limitBeforeDark: limit } });
          const written = await this.store(lamp.id, { kind: 'fields' }, current => (current ? { ...current, limit: 0 } : null));
          if (written) await this.writeDown(lamp.id, written, null);
        } else if (kept !== undefined) {
          const written =
            limit === 0 ? await this.store(lamp.id, { kind: 'fields' }, current => (current ? { ...current, limit: kept } : null)) : null;
          await this.devices.updateOne({ id: lamp.id }, { $set: { limitBeforeDark: null } });
          if (written) await this.writeDown(lamp.id, written, null);
        }
      } catch (error) {
        logger.error(`Could not keep lamp ${lamp.id} to the dark of its place: ${error}`);
      }
    }
  }

  private async fansReturn(deviceIds: readonly string[]): Promise<void> {
    const fans = await this.devices
      .find({ id: { $in: [...deviceIds] }, type: 'fan', beforeDrying: { $ne: null } }, { id: 1, beforeDrying: 1 })
      .lean<Pick<StoredDevice, 'id' | 'beforeDrying'>[]>();

    for (const fan of fans) {
      try {
        const kept = Object.entries(fan.beforeDrying ?? {});
        const written = await this.store(fan.id, { kind: 'fields' }, current => (current ? withFigures(current, kept) : null));
        await this.devices.updateOne({ id: fan.id }, { $set: { beforeDrying: null } });
        if (written) await this.writeDown(fan.id, written, null);
      } catch (error) {
        logger.error(`Could not give fan ${fan.id} its climate back: ${error}`);
      }
    }
  }

  /**
   * A fan slowed for a socket's CO2 knows nothing of the socket: it is handed
   * the socket's dosing windows and runs slower in them. So whenever the
   * socket's document is written the fan's section is written from it again - a
   * fan the socket no longer names is told it is slowed for nothing, and while
   * the socket does not dose in windows its fan is told the same. Neither may
   * fail the socket's own write: the socket is where the person is.
   */
  private async followCo2Fan(plugId: string, before: DeviceConfiguration | null, after: DeviceConfiguration): Promise<void> {
    const was = co2FanOf(before);
    const now = co2FanOf(after);
    const inject = (fanId: string, section: Record<string, unknown>) =>
      this.store(fanId, { kind: 'fields' }, current =>
        current && JSON.stringify(current.co2inject ?? {}) !== JSON.stringify(section) ? { ...current, co2inject: section } : null,
      ).catch(error => logger.error(`Could not tell fan ${fanId} about the CO2 of socket ${plugId}: ${error}`));

    if (was && was.fanId !== now?.fanId) await inject(was.fanId, {});
    if (now) await inject(now.fanId, co2InjectFor(plugId, after, now.speed));
  }

  private async ownersClock(ownerId: string | null, at: Date): Promise<ScheduleClock | null> {
    if (!ownerId) return null;

    const owner = await this.users.findOne({ id: ownerId }, { preferences: 1 }).lean<Pick<StoredUser, 'preferences'> | null>();
    return scheduleClockOf(owner?.preferences, at);
  }
}

const standingNow = (configuration: DeviceConfiguration | null): string | null =>
  typeof configuration?.workmode === 'string' ? configuration.workmode : null;

/** The figures a dark spell may have written over that settings name, nested as the firmware writes them or flat as an older client did. */
const statedIn = (settings: DeviceConfiguration): string[] =>
  DRYING_FIGURES.filter(path => {
    const [section, key] = path.split('.');
    const nested = settings[section];
    return (isSection(nested) && nested[key] !== undefined) || settings[path] !== undefined;
  });

/**
 * The document with its humidifier rested or holding, and what is to be kept
 * of the band it rests with (undefined where that does not change).
 *
 * A humidifier is rested only in germination and only where the grower asked
 * for it, by widening the band it switches by until it never switches on
 * (`HUMIDIFIER_REST_BAND`): the firmware has no switch for it, and in
 * germination nothing else reads the band. The band it had is kept, and put
 * back the moment the humidifier holds again - germination ended, or the
 * grower changed their mind. A document with no `daynight` section has no band
 * to widen, and is not given one.
 */
const humidifierBand = (
  configuration: DeviceConfiguration,
  rests: boolean,
  kept: number | null,
): { configuration: DeviceConfiguration; rested?: number | null } => {
  const daynight = configuration.daynight;
  if (!isSection(daynight)) return { configuration };
  const band = daynight.targetHumidityDiff;
  const resting = band === HUMIDIFIER_REST_BAND;

  if (configuration.workmode === 'breed' && rests) {
    if (resting) return { configuration };
    return {
      configuration: { ...configuration, daynight: { ...daynight, targetHumidityDiff: HUMIDIFIER_REST_BAND } },
      rested: typeof band === 'number' ? band : null,
    };
  }

  if (!resting) return kept === null ? { configuration } : { configuration, rested: null };
  const { targetHumidityDiff: _rest, ...others } = daynight;
  return { configuration: { ...configuration, daynight: kept === null ? others : { ...others, targetHumidityDiff: kept } }, rested: null };
};

/**
 * The choices of germination a write changed, as lines of the same diary entry
 * the figures go in: `germination.warnTooHumid: false → true`. They are no
 * figure of the device's document - the alarm is the cloud's, and a resting
 * humidifier is a band the server writes and hides - so without them the
 * history could not say since when the humidifier rested or "Zu feucht" was
 * quiet.
 */
const choicesMoved = (choices: Written['choices']): string[] =>
  choices
    ? (['warnTooHumid', 'humidifierHolds'] as const)
        .filter(choice => choices.before[choice] !== choices.after[choice])
        .map(choice => changeLine(`${GERMINATION_CHOICES}.${choice}`, choices.before[choice], choices.after[choice]))
    : [];

/** A diary line is read, not scrolled: past this many figures the rest are counted rather than listed. */
const MOST_FIGURES = 12;

/**
 * "day.temperature: 24 → 25", one line per figure that moved, in the dotted
 * names the firmware's own diff has always written into these lines.
 */
const changedFigures = (before: unknown, after: unknown): string[] => {
  const lines = figuresMoved(before, after, '');
  return lines.length > MOST_FIGURES ? [...lines.slice(0, MOST_FIGURES), `… ${lines.length - MOST_FIGURES} more`] : lines;
};

const figuresMoved = (before: unknown, after: unknown, path: string): string[] => {
  if (isSection(before) && isSection(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap(key => figuresMoved(before[key], after[key], path ? `${path}.${key}` : key));
  }
  if (HIDDEN_FIGURES.has(path) || JSON.stringify(before) === JSON.stringify(after)) return [];

  return [changeLine(path || 'configuration', before, after)];
};

/**
 * Where a document keeps the two times its day starts and ends at: under
 * `daynight` on a controller, a fridge and a smart socket - on a socket no
 * lamp's, but when its switch points by night take over from those by day -
 * and at the top of a stand-alone LIGHT's. An AIR fan has none - its day is
 * what its light sensor sees, and its `day`/`night` are sections of figures.
 */
const LIGHT_WINDOWS = [
  ['daynight.day', 'daynight.night'],
  ['day', 'night'],
] as const;

/** Both times of the light schedule where one of them moved, the one that stayed written as itself on both sides. */
const withScheduleWhole = (lines: string[], after: DeviceConfiguration): string[] =>
  LIGHT_WINDOWS.reduce<string[]>((all, [on, off]) => {
    const named = (path: string) => all.some(line => changeOf(line)?.path === path);
    if (named(on) === named(off)) return all;

    const missing = named(on) ? off : on;
    const value = nestedAt(after, missing);
    return typeof value === 'number' ? [...all, changeLine(missing, value, value)].sort() : all;
  }, lines);

/** A device that has never sent its document: a write would reach it as the change alone. */
const sentNoSettings = (configuration: DeviceConfiguration | null | undefined): boolean => !configuration || Object.keys(configuration).length === 0;

const mergeSections = (current: DeviceConfiguration, settings: DeviceConfiguration): DeviceConfiguration =>
  Object.fromEntries(
    Object.entries({ ...current, ...settings }).map(([key, value]) => {
      const before = current[key];
      return [key, isSection(before) && isSection(value) ? { ...before, ...value } : value];
    }),
  );

/**
 * The climate preset a device is named by afterwards. A preset applied - from
 * Steuerung, by a phase, by a plan step that names one - is kept. A plan step
 * with figures that names none clears it, whatever it moves: naming its stage
 * would claim a preset nobody applied; one that writes no figures is a write
 * like any other here. Anything
 * else that moves a figure a preset sets - the targets or the light saved by
 * hand - clears it too: the figures are then the grower's own. A write that
 * moves none of them (regulation switched, the clock moved) leaves it as it
 * was. A spell ended by its own button comes back to the name from before it
 * (`namedAfter`).
 */
const appliedOf = (
  intent: WriteIntent,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): { appliedClimate?: AppliedClimate | null } => {
  if ((intent.kind === 'targets' || intent.kind === 'climate') && intent.applied !== undefined) return { appliedClimate: intent.applied };
  if (intent.kind === 'clock') return {};
  return climateMoved(before, after) ? { appliedClimate: null } : {};
};

/**
 * What an AIR fan, which has targets and no work mode, keeps of the climate it held before its
 * place's drying or germination was written into it. The spell is the place's, so it gives this back when that ends
 * (`lampsFollow`). Another climate, or figures set by hand, are the fan's own from then on.
 */
const keptByAFan = (
  intent: WriteIntent,
  before: DeviceConfiguration | null,
  after: DeviceConfiguration,
  kept: Record<string, number> | null,
): Record<string, number> | null => {
  const { applied } = 'applied' in intent ? intent : { applied: undefined };
  if (applied && SPELL_STAGES.includes(applied.stage)) return kept ?? keptForDrying(before);
  return applied || climateMoved(before, after) ? null : kept;
};

/**
 * A write that ends a spell without a climate of its own, which then ends on the climate the spell came from: the
 * spell's own button, and a plan step that writes nothing but a stage, or nothing, ending a germination as "Keimung
 * beenden" does - "Keimung, then Sämling" with no figures kept germination's thresholds, and a critical "too cold"
 * fired at the night's target. A drying spell ended by a curing step keeps its figures and thresholds: what dried goes
 * into jars, and nothing in the place needs the light of before.
 */
const endsBare = (intent: WriteIntent, dried: boolean): boolean =>
  intent.kind === 'fields' || (intent.kind === 'climate' && intent.applied === undefined && !(dried && intent.stage === 'curing'));

/**
 * The name a write leaves the device with (`appliedOf`), the one a spell (`was` in one, `is` in one) puts aside, and the climate the place's
 * thresholds follow for it (`endsOn`: undefined moves none, null drops them). A spell begun keeps the name the device
 * had, as it keeps the figures it writes over; ended without a climate of its own (`endsBare`) it gives both back, so the device ends on the
 * climate it came from - "Veg" before a germination is "Veg" after it. Where none had a name, a germination ends on
 * `seedling`, whose figures the write carries, and a drying spell gives the figures back and drops the stage
 * thresholds until a climate is written. A figure changed by hand while it runs, or a step re-sent, keeps what was put
 * aside: the end throws the spell's figures away, so a nudged spell ends on the climate it came from as an untouched
 * one does.
 */
const namedAfter = (
  bare: boolean,
  was: boolean,
  is: boolean,
  named: { appliedClimate?: AppliedClimate | null },
  device: Pick<StoredDevice, 'appliedClimate' | 'climateBeforeSpell'>,
  seedling: AppliedClimate | null,
): {
  set: { appliedClimate?: AppliedClimate | null; climateBeforeSpell?: AppliedClimate | null };
  forget: boolean;
  endsOn: AppliedClimate | null | undefined;
} => {
  if (!was && is) return { set: { ...named, climateBeforeSpell: device.appliedClimate ?? null }, forget: false, endsOn: undefined };
  if (was && !is && bare) {
    const endsOn = seedling ?? climateBefore(device);
    // Ended on figures nobody named, the place holds none of the spell's thresholds. One switched off is not ended (`is`).
    return { set: { appliedClimate: endsOn }, forget: true, endsOn };
  }
  return { set: named, forget: !is, endsOn: undefined };
};

/**
 * The climate a write puts the device on, which the place's thresholds follow: a preset taken - under Steuerung, by a
 * phase, the claim or a plan step - and the stage of a plan step that writes a climate without naming a preset
 * (`applied: null`). A plan step that writes nothing but a stage leaves `applied` out and writes none, and neither do
 * figures saved by hand, a regulation switched and the clock.
 */
const climateWritten = (intent: WriteIntent): AppliedClimate | null => {
  if ((intent.kind === 'targets' || intent.kind === 'climate') && intent.applied) return intent.applied;
  return intent.kind === 'climate' && intent.applied === null && intent.stage !== null ? { stage: intent.stage, preset: null } : null;
};
