import { Module } from '@nestjs/common';
import { V1CommonModule } from '@common/v1/v1.module';
import { AccountModule } from '../account/account.module';
import { DeviceModule } from '../device/device.module';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

/** Reports about the software itself, for whoever does not have the app's own form at hand. */
@Module({
  imports: [V1CommonModule, AccountModule, DeviceModule],
  controllers: [FeedbackController],
  providers: [FeedbackService],
})
export class FeedbackModule {}
