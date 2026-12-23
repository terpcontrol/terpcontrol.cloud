import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter } from 'mongoose';
import type { PhaseTargets, PlanStep, PlanTransitionKind } from '@fg2/shared-types/v1';
import { activeStep, nextStepIndex } from '@fg2/shared-types/v1-schemas/plan-clock.js';
import { sendOut } from '@common/outgoing-messages';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { StoredPlan, StoredPlanState } from '@database/schemas/v1/plans.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { logger } from '@utils/logger';
import { MailService } from '@modules/mail/mail.service';
import { aimedAt } from '../device/held-targets';
import { PhaseWriterService } from '../phase/phase-writer.service';
import { PLAN_ANNOUNCER, PlanAnnouncer } from './plan-announcer.port';
import { completed, running } from './plan-steps';

/**
 * Everything that happens when a plan moves: the tick decides *when*, a
 * transition decides *that*, and both leave the same marks behind - the new
 * state, the diary line, the mail, and the phase a step's stage puts the grow
 * into.
 *
 * The state is written down before anything is sent or announced. Sending can
 * fail - there may be no broker, and the device may have been given up since the
 * plan was read - and a step change worked out but never stored is worked out
 * again twenty seconds later, with another diary entry and another mail each
 * time.
 */

/** How long an ask that has not reached anybody yet waits before it is put again. */
const ASK_RETRY_MS = 5 * 60 * 1000;

/** Where a plan's device stands, which is what a diary line is filed under. */
interface DevicePlace {
  spaceId: string | null;
  growId: string | null;
  ownerId: string | null;
  /** What the device aims at, which a phase takes down. */
  targets: PhaseTargets | null;
}

@Injectable()
export class PlanProgressService {
  constructor(
    @InjectModel(MODEL_V1.plan) private readonly plans: Model<StoredPlan>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    private readonly entries: EntryWriterService,
    private readonly phases: PhaseWriterService,
    private readonly mail: MailService,
    @Optional() @Inject(PLAN_ANNOUNCER) private readonly announcer: PlanAnnouncer | null = null,
  ) {}

  /**
   * On to the step that follows: the next one, the first one again when the plan
   * loops, or the end of it. `transition` names the person's doing; the engine
   * simply running out the clock passes null.
   *
   * A plan that was paused stays paused on the step it moved to, with that
   * step's clock not yet started and the reason it was paused kept: somebody
   * who paused a plan - or a preset that paused it so as not to be undone - has
   * not asked for it to run again by passing over a step. The step's stage is
   * still the grow's, as it would be on a running plan, because resuming a
   * paused plan writes no phase of its own.
   *
   * What a person asks for is done to the plan as it is; the engine's own move
   * is made only while the plan stands where it read it (`storeWhereItStood`),
   * and null says it does not.
   */
  public moveOn(plan: StoredPlan, now: Date, transition: PlanTransitionKind, by?: string | null): Promise<StoredPlan>;
  public moveOn(plan: StoredPlan, now: Date, transition: null): Promise<StoredPlan | null>;
  public async moveOn(plan: StoredPlan, now: Date, transition: PlanTransitionKind | null, by: string | null = null): Promise<StoredPlan | null> {
    const next = nextStepIndex(plan);
    const looped = next !== null && next !== plan.state.activeStepIndex + 1;
    const paused = plan.state.status === 'paused';
    const state: StoredPlanState =
      next === null
        ? completed()
        : paused
          ? { ...running(next, now), status: 'paused', stepStartedAt: null, pauseReason: plan.state.pauseReason }
          : running(next, now);
    const moved = transition === null ? await this.storeWhereItStood(plan, state) : await this.store(plan, state);
    if (!moved) return null;
    const step = activeStep(moved);

    logger.info(
      next === null
        ? `Recipe completed for device ${plan.deviceId}`
        : `${looped ? 'Looping recipe to step' : 'Advancing to next recipe step'} ${next} for device ${plan.deviceId}`,
    );

    const place = await this.place(moved);
    const number = moved.state.activeStepIndex + 1;

    const news =
      next === null || !step
        ? {
            key: 'message-recipe-completed',
            params: [],
            subject: `Plan completed on device ${plan.deviceId}`,
            text: `The plan has completed all its steps on device ${plan.deviceId}.`,
          }
        : looped
          ? {
              key: 'message-recipe-looped',
              params: [step.name],
              subject: `Plan started over at step 1 on device ${plan.deviceId}`,
              text: `The plan has gone back to step 1 (${step.name}).`,
            }
          : {
              key: 'message-recipe-advanced',
              params: [`${number} (${step.name})`],
              subject: `Plan advanced to step ${number} on device ${plan.deviceId}`,
              text: `The plan has advanced to step ${number} (${step.name}).`,
            };

    await this.announce(moved, place, transition, by, news.key, news.params);
    this.notify(moved, place, 'on_step', news.subject, news.text);
    if (next !== null && step) await this.setPhase(moved, place, step);

    return moved;
  }

  /**
   * A step somebody has to confirm has run out. The plan stands still until a
   * person answers, and the engine comes past every twenty seconds, so both
   * halves of the asking are written down: the plan's own mail and diary line go
   * out on the first pass and never again, and the ask that goes to the people
   * who keep the tent is kept up until it has reached them. Null where somebody
   * moved the plan meanwhile.
   */
  public async awaitConfirmation(plan: StoredPlan, now: Date): Promise<StoredPlan | null> {
    const step = activeStep(plan);
    if (!step) return plan;

    const current = await this.askToConfirm(plan, step, now);
    if (!current || current.state.confirmationNotifiedAt) return current;

    const asked = await this.storeWhereItStood(current, { ...current.state, confirmationNotifiedAt: now });
    if (!asked) return null;
    const place = await this.place(asked);
    const number = asked.state.activeStepIndex + 1;
    const message = step.confirmationMessage || 'No additional information provided.';

    await this.announce(asked, place, null, null, 'message-recipe-step-awaiting-confirmation', [`${number} (${step.name}) - ${message}`]);
    this.notify(
      asked,
      place,
      'any',
      `Plan step ${number} waiting for confirmation on device ${plan.deviceId}`,
      `Please confirm the completion of step #${number} ${step.name}: ${message}`,
    );

    return asked;
  }

  /**
   * The same news, to the people who keep the tent rather than to the address
   * the plan carries. The two are different settings and both are honoured: the
   * plan's mail is what its author asked of this recipe, and the routing grid is
   * what each person asked of their own phone - so a plan that sends nothing of
   * its own is still announced to whoever wanted to hear about it.
   *
   * The ask belongs to the waiting step rather than to the pass that first
   * noticed it. A pass that falls inside somebody's quiet hours says nothing,
   * and an ask left at that would mean a person never learning that their plan
   * is waiting; so it stays outstanding and is put again, and their night ending
   * is enough for it to go out. What is written down is when it was last tried
   * and whether it has landed - the engine comes past every twenty seconds, and
   * a question worth asking twice is not worth asking three times a minute.
   *
   * Nobody being told must never stop the plan. The step has been worked out as
   * waiting and would not be worked out again.
   */
  private async askToConfirm(plan: StoredPlan, step: PlanStep, now: Date): Promise<StoredPlan | null> {
    const { confirmationAskedAt, confirmationAskTriedAt } = plan.state;
    if (confirmationAskedAt) return plan;
    if (confirmationAskTriedAt && confirmationAskTriedAt.getTime() > now.getTime() - ASK_RETRY_MS) return plan;

    let settled = false;
    try {
      // Nothing wired in to announce with is nothing left to reach, so the ask
      // is over rather than outstanding.
      settled = (await this.announcer?.askedToConfirm(plan, step)) ?? true;
    } catch (error) {
      logger.error(`Failed announcing the confirmation of recipe step ${plan.state.activeStepIndex} on device ${plan.deviceId}: ${error}`);
    }

    return this.storeWhereItStood(plan, { ...plan.state, confirmationAskedAt: settled ? now : null, confirmationAskTriedAt: now });
  }

  /**
   * A step somebody activated: starting a plan that was stopped, resuming one
   * that has run to its end, or going on with the step somebody chose. The
   * clock starts over, and the step's stage is the grow's, exactly as when the
   * engine reaches the step itself. `growId` is the grow a plan at rest is started for, the one its screen named.
   */
  public async activate(
    plan: StoredPlan,
    index: number,
    now: Date,
    transition: PlanTransitionKind,
    by: string | null,
    growId?: string,
  ): Promise<StoredPlan> {
    // A plan started afresh is the grow's it was started for - the place's lead, which the screen named - while that
    // stands there (`place`); one going on keeps the grow it was started for.
    const fresh = plan.state.status === 'stopped' || plan.state.status === 'completed';
    const startedFor = growId ?? null;
    if (fresh && (plan.growId ?? null) !== startedFor) await this.plans.updateOne({ id: plan.id }, { $set: { growId: startedFor } }).exec();
    const started = await this.store(fresh ? { ...plan, growId: startedFor } : plan, running(index, now));
    const step = activeStep(started);
    if (!step) return started;

    const place = await this.place(started);
    const key = transition === 'goto' ? 'message-recipe-step-chosen' : 'message-recipe-step-manually-activated';
    await this.announce(started, place, transition, by, key, [`${index + 1} (${step.name})`]);
    await this.setPhase(started, place, step);

    return started;
  }

  /**
   * What the engine writes about a plan it read a moment ago: its state, only where the plan still stands where it did
   * then, and null where somebody paused, moved, extended or edited it meanwhile. A pass walks every plan and
   * tells of each in between, and written unasked its state put a plan paused in that time back to running.
   */
  public async storeWhereItStood(plan: StoredPlan, state: StoredPlanState): Promise<StoredPlan | null> {
    const written = await this.plans.updateOne(standingWhere(plan), { $set: { state } }).exec();
    return written.matchedCount > 0 ? { ...plan, state } : null;
  }

  /** Whether the plan still stands where it was read. */
  public async stands(plan: StoredPlan): Promise<boolean> {
    return (await this.plans.exists(standingWhere(plan))) !== null;
  }

  /** The plan as it stands after a state a person gave it - a pause, a resumed clock, more time. */
  public async store(plan: StoredPlan, state: StoredPlanState): Promise<StoredPlan> {
    await this.plans.updateOne({ id: plan.id }, { $set: { state } }).exec();
    return { ...plan, state };
  }

  private async setPhase(plan: StoredPlan, place: DevicePlace, step: PlanStep): Promise<void> {
    // A plan step without a stage leaves the grow where it is, and a controller
    // running in a space nobody grows in invents no grow to put a phase on.
    if (!step.stage || !place.growId) return;

    await this.phases.setPhase({
      growId: place.growId,
      stage: step.stage,
      preset: step.preset,
      source: 'plan',
      setBy: null,
      plantIds: null,
      deviceId: plan.deviceId,
      spaceId: place.spaceId,
      targets: place.targets,
    });
  }

  /** The diary line, when the plan writes them. `transition` is null for what the engine did on its own. */
  private async announce(
    plan: StoredPlan,
    place: DevicePlace,
    transition: PlanTransitionKind | null,
    by: string | null,
    key: string,
    params: string[],
  ): Promise<void> {
    if (!plan.notify.writeEntries) return;

    await this.entries.write({
      source: 'plan',
      authorId: by,
      growId: place.growId,
      spaceId: place.spaceId,
      deviceId: plan.deviceId,
      severity: 'info',
      message: { key, params },
      values: { kind: 'plan', planId: plan.id, stepIndex: plan.state.activeStepIndex, transition },
    });
  }

  /**
   * The mail the plan sends. `on_step` goes only to a plan that asked for every
   * step; `any` is the confirmation, which any setting but `off` is asked about.
   * It is not waited for: the pass sending it walks the plans of every account.
   */
  private notify(plan: StoredPlan, place: DevicePlace, when: 'on_step' | 'any', subject: string, text: string): void {
    if (plan.notify.mode === 'off' || (when === 'on_step' && plan.notify.mode !== 'on_step')) return;

    sendOut(`The plan mail for device ${plan.deviceId}`, this.sendMail(plan, place, subject, text));
  }

  private async sendMail(plan: StoredPlan, place: DevicePlace, subject: string, text: string): Promise<void> {
    const to = plan.notify.email ?? (await this.ownerAddress(place.ownerId));
    if (!to) return;

    await this.mail.send({ to, subject: `[TERP CONTROL] ${subject}`, text });
  }

  private async ownerAddress(ownerId: string | null): Promise<string | null> {
    if (!ownerId) return null;

    const owner = await this.users.findOne({ id: ownerId }, { email: 1 }).lean<{ email: string }>().exec();
    return owner?.email ?? null;
  }

  /**
   * Where the plan's device stands, and the grow its steps move: the one the plan was started for while it stands
   * there, so a second grow begun beside it is not put into the plan's stages - else the grow the place leads with,
   * standing there longest as on every screen, which the plan keeps from then on (`growId`, which the plan screen
   * names).
   */
  private async place(plan: StoredPlan): Promise<DevicePlace> {
    const device = await this.devices
      .findOne({ id: plan.deviceId }, { type: 1, spaceId: 1, ownerId: 1, configuration: 1 })
      .lean<Pick<StoredDevice, 'type' | 'spaceId' | 'ownerId' | 'configuration'>>()
      .exec();
    const spaceId = device?.spaceId ?? null;
    const kept = plan.growId ?? null;
    const growId = kept && (await this.phases.standsIn(kept, spaceId)) ? kept : await this.phases.leadGrowIn(spaceId);
    if (growId !== kept) await this.plans.updateOne({ id: plan.id }, { $set: { growId } }).exec();

    return { spaceId, growId, ownerId: device?.ownerId ?? null, targets: device ? aimedAt(device.type, device.configuration) : null };
  }
}

/** The plan in the state it was read in: everything of it a person's own move changes. */
const standingWhere = ({ id, state }: StoredPlan): QueryFilter<StoredPlan> => ({
  id,
  'state.status': state.status,
  'state.activeStepIndex': state.activeStepIndex,
  'state.stepStartedAt': state.stepStartedAt ?? null,
  'state.pausedElapsedMs': state.pausedElapsedMs,
  'state.lastAppliedAt': state.lastAppliedAt ?? null,
});
