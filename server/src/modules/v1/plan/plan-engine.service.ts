import { Inject, Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { AppliedClimate, GrowthStage, PlanStep } from '@fg2/shared-types/v1';
import { activeStep, isOver, nextStepIndex } from '@fg2/shared-types/v1-schemas/plan-clock.js';
import { BackgroundWork } from '@common/background-work';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import { logger } from '@utils/logger';
import { DEVICE_CONFIGURATION_WRITER, DeviceConfigurationWriter } from './device-configuration.port';
import { PlanProgressService } from './plan-progress.service';
import { settingsSent, stepWrites } from './plan-steps';

/** The loop that walks the running plans: what is over moves on, and what is running is kept on its step. */

const TICK_MS = 20 * 1000;

/** A step is re-sent at most once an hour, and only to a device that is answering. */
const REAPPLY_INTERVAL_MS = 60 * 60 * 1000;
const APPLY_LAST_SEEN_MS = 60 * 1000;

/** As much of a device as a send is decided by. */
type Answering = Pick<StoredDevice, 'state' | 'configuration'>;

@Injectable()
export class PlanEngineService implements OnModuleInit, OnApplicationShutdown {
  private readonly work = new BackgroundWork();

  constructor(
    @InjectModel(MODEL_V1.plan) private readonly plans: Model<StoredPlan>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @Inject(DEVICE_CONFIGURATION_WRITER) private readonly configuration: DeviceConfigurationWriter,
    private readonly progress: PlanProgressService,
  ) {}

  /** The loop used to start as this file was imported, before the database was necessarily up. */
  public onModuleInit(): void {
    this.work.repeat('The grow plans', () => this.run(), TICK_MS);
  }

  public onApplicationShutdown(): void {
    this.work.stop();
  }

  /**
   * One pass over every plan that is running. A paused one keeps its clock where
   * it stopped and is not read. `now` is the whole pass's, so a plan is not
   * measured against a clock that moved while the plan before it was written.
   */
  public async run(now: Date = new Date()): Promise<void> {
    const plans = await this.plans.find({ 'state.status': 'running' }).lean<StoredPlan[]>().exec();

    for (const plan of plans) {
      // A pass walks every plan and awaits as it goes, so it can outlive the
      // server; stopping here keeps it off a connection that is closing.
      if (this.work.isStopped) break;

      // One plan must not end the pass: its device may have been given up since
      // the list was read, and this runs on a timer with no caller to report to.
      try {
        await this.runPlan(plan, now);
      } catch (error) {
        logger.error(`Failed running the grow plan of device ${plan.deviceId}: ${error}`);
      }
    }
  }

  /**
   * One plan's turn, read again as it comes: the plans before it send mail, and one paused in that time is not run.
   *
   * A last step that ran out before the device could be sent it is stored for the device first, which fetches it when
   * it is back: with no step after it to send, a tent offline over the plan's end stayed on the step before for good.
   */
  private async runPlan(listed: StoredPlan, now: Date): Promise<void> {
    const plan = await this.plans.findOne({ id: listed.id, 'state.status': 'running' }).lean<StoredPlan>().exec();
    const step = plan && activeStep(plan);
    if (!step) return;
    if (!isOver(plan, now.getTime())) return void (await this.applyStep(plan, now));

    const unsent = nextStepIndex(plan) === null && plan.state.lastAppliedAt === null;
    const served = unsent ? await this.applyStep(plan, now, { answering: false }) : plan;
    if (!served) return;

    const current = step.waitForConfirmation ? await this.progress.awaitConfirmation(served, now) : await this.progress.moveOn(served, now, null);
    if (current) await this.applyStep(current, now);
  }

  /**
   * The step is re-sent hourly, because a device that was reconfigured by hand,
   * or that came back with an older document, is otherwise left running
   * something the plan did not ask for. A device that is not answering is left
   * alone: the send would be recorded as done for the hour it covers.
   *
   * A device that has never sent its own document is left alone too, and for
   * good. The merge has nothing to merge into, so what would reach the hardware
   * is the step's few sections as the whole configuration, and the firmware
   * reads every key that is missing from one as its compile-time default - which
   * would put the work mode, the light schedule, the dehumidifier's timings and
   * the dimming ramps back to factory values that were never the tent's and that
   * nothing here has a copy of. Refusing the plan when it is written keeps this
   * from being reached at all; this guard is for the plans written before that
   * refusal existed, and for the same reason: a write nothing can undo is worse
   * than a step that does not arrive. Neither is announced from here - the plan
   * screen says it, in the sentence the manual targets page says it in - and
   * `lastAppliedAt` is left alone, as it is for a device that is not answering,
   * so the step goes out on the pass after the document finally arrives.
   *
   * Answers the plan as it stands after, and null where somebody moved it
   * meanwhile: a preset pauses the plan and writes its climate, and the step
   * sent after it wrote over the climate just chosen.
   */
  private async applyStep(plan: StoredPlan, now: Date, { answering = true } = {}): Promise<StoredPlan | null> {
    const step = activeStep(plan);
    if (!step || plan.state.status !== 'running') return plan;

    const { lastAppliedAt } = plan.state;
    if (lastAppliedAt && lastAppliedAt.getTime() > now.getTime() - REAPPLY_INTERVAL_MS) return plan;

    const device = await this.deviceFor(plan.deviceId);
    if (answering && !this.isAnswering(device, now)) return plan;
    // A step that names a stage writes even with no figures of its own: the
    // stage decides the work mode, and a drying step dries. A step that names
    // nothing at all still brings a device it finds germinating back into the
    // light, once, as it begins: only germination is dark, and "a week of
    // germination, then go on" is a germination step followed by the one
    // "+ Schritt hinzufügen" makes, which carries nothing. Sent nothing, the
    // seedlings stood in the dark for the step's whole length and after the
    // plan's end. Its hourly re-send writes nothing, as it says.
    const endsGermination = !stepWrites(step) && plan.state.lastAppliedAt === null && device?.configuration?.workmode === 'breed';
    const writes = stepWrites(step) || endsGermination;
    if (writes && Object.keys(device?.configuration ?? {}).length === 0) return plan;
    if (!(await this.progress.stands(plan))) return null;

    try {
      // A step that writes nothing is sent nothing: an empty document is not an
      // empty change to the firmware, which rebuilds its whole settings from it.
      // One that only names a stage sends the document the device already runs,
      // with the work mode that stage asks for, and so does one that ends a
      // germination, with the standard mode and the night from before it.
      const sent = settingsSent(step, device?.configuration ?? null);
      // A germination step's choices go with it, every hour: the plan holds what
      // germination does about the humidity as it holds the figures it writes.
      const choices = step.stage === 'germination' ? (step.germinationChoices ?? undefined) : undefined;
      const applied = climateOf(step);
      if (writes && (await this.configuration.applyConfiguration(plan.deviceId, sent, step.stage, choices, applied))) {
        logger.info(`Applied recipe step ${plan.state.activeStepIndex} to device ${plan.deviceId}`);
      }

      // That it was applied is written down only once it has been, so a send
      // that failed is tried again on the next pass rather than being marked
      // done for the hour the check covers.
      return await this.progress.storeWhereItStood(plan, { ...plan.state, lastAppliedAt: now });
    } catch (error) {
      logger.error(`Could not apply recipe step ${plan.state.activeStepIndex} to device ${plan.deviceId}: ${error}`);
      return plan;
    }
  }

  /** The two things a send is decided by, read in one go: when the device last spoke, and whether it ever sent its settings. */
  private deviceFor(deviceId: string): Promise<Answering | null> {
    return this.devices.findOne({ id: deviceId }, { 'state.lastSeenAt': 1, configuration: 1 }).lean<Answering | null>().exec();
  }

  private isAnswering(device: Answering | null, now: Date): boolean {
    const lastSeenAt = device?.state?.lastSeenAt;
    return !!lastSeenAt && lastSeenAt.getTime() >= now.getTime() - APPLY_LAST_SEEN_MS;
  }
}

/** The stages a device is held in round the clock, in the dark: their stage is the climate, figures or none. */
const DARK_STAGES: readonly (GrowthStage | null)[] = ['germination', 'drying'];

/**
 * The climate a step puts the device on, which names it on Steuerung and which the place's thresholds follow. Only a
 * step that writes figures of its own - targets or light hours - or a dark stage writes a climate: its preset where it
 * names one and the figures are there, else its stage alone (null, which clears a name). A step that writes nothing
 * but a stage that is not dark leaves the device's name and the place's thresholds as they are (undefined): naming its
 * stage would claim a climate the device does not hold, and its hourly re-send would undo one written since. Where it
 * ends a germination, the germination ends as its own button ends it, on the climate it came from (`endsBare`).
 */
const climateOf = (step: PlanStep): AppliedClimate | null | undefined => {
  const figures = Object.keys(step.settings ?? {}).length > 0 || (step.lightHours ?? null) !== null;
  if (!figures && !DARK_STAGES.includes(step.stage)) return undefined;
  return figures && step.stage !== null && step.preset !== null ? { stage: step.stage, preset: step.preset } : null;
};
