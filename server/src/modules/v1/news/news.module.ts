import { Module } from '@nestjs/common';
import { V1CommonModule } from '@common/v1/v1.module';
import { ModelsModule } from '@database/models.module';
import { FleetModule } from '@modules/v1/fleet/fleet.module';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';

/** What's new: the change notes of the app's releases; a server start also takes in what its image knows about firmware notes. */
@Module({
  imports: [ModelsModule, V1CommonModule, FleetModule],
  controllers: [NewsController],
  providers: [NewsService],
})
export class NewsModule {}
