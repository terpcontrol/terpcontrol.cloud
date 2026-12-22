import { Injectable } from '@nestjs/common';
import type { PlanStep } from '@fg2/shared-types/v1';
import { NamesService } from '@common/v1/names.service';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import { PlanAnnouncer } from '@modules/v1/plan/plan-announcer.port';
import { planAnnouncement } from './notification-messages';
import { NotificationService } from './notification.service';
import { RecipientsService } from './recipients.service';

/**
 * The plan's side of the routing grid.
 *
 * A plan already has a delivery of its own - an address written on the recipe,
 * which predates anybody's notification settings and is untouched. This is the
 * other half: the people who keep the tent, each told on the channels they
 * themselves asked for. That is why it is the tent rather than the device that
 * the message names, and why the plan's own address is not written to from here.
 */
@Injectable()
export class PlanAnnouncerService implements PlanAnnouncer {
  constructor(
    private readonly notifications: NotificationService,
    private readonly recipients: RecipientsService,
    private readonly names: NamesService,
  ) {}

  /**
   * It answers whether there is anybody left to reach. Somebody who has been
   * told is done with; so is somebody whose grid asks for nothing on this row,
   * because no later pass would tell them either. Somebody who is muted or in
   * their own night is neither, and is what makes the plan try again.
   */
  public async askedToConfirm(plan: StoredPlan, step: PlanStep): Promise<boolean> {
    const message = planAnnouncement(plan, step, await this.names.of(plan));
    let settled = true;

    for (const userId of await this.recipients.forDevice(plan.deviceId)) {
      if (await this.notifications.told(userId, message.subject)) continue;
      if ((await this.notifications.tell(userId, message)).length > 0) continue;

      settled = settled && !(await this.notifications.silenced(userId, message.severity));
    }

    return settled;
  }
}
