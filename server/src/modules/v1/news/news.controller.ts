import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { News } from '@fg2/shared-types/v1';
import { news } from '@fg2/shared-types/v1-schemas';
import { AuthGuard } from '@common/auth/auth.guard';
import { V1Answer } from '../answer-shape';
import { NewsService } from './news.service';

@ApiTags('news')
@Controller('v1/news')
export class NewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "What's new: the app's releases with their change notes" })
  @V1Answer(news)
  public list(): Promise<News> {
    return this.news.news(new Date());
  }
}
