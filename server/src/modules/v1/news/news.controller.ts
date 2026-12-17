import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { News } from '@fg2/shared-types/v1';
import { news } from '@fg2/shared-types/v1-schemas';
import { AuthGuard } from '@common/auth/auth.guard';
import { Caller } from '@common/v1/access.guard';
import { AccessContext } from '@common/v1/access.types';
import { V1Answer } from '../answer-shape';
import { NewsService } from './news.service';

@ApiTags('news')
@Controller('v1/news')
export class NewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "What's new: the app's releases and the firmware updates this account's devices installed, with their change notes" })
  @V1Answer(news)
  public list(@Caller() ctx: AccessContext): Promise<News> {
    return this.news.news(ctx, new Date());
  }
}
