import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { GrowChapters, GrowDiaryPage, GrowPicturesPage, GrowReport } from '@fg2/shared-types/v1';
import { growChapters, growDiaryPage, growPicturesPage, growReport } from '@fg2/shared-types/v1-schemas';
import { AccessGuard, CurrentGrant, Requires } from '@common/v1/access.guard';
import { Grant } from '@common/v1/access.types';
import { V1Query } from '@common/v1/validation';
import { OptionalSessionGuard } from '@common/auth/auth.guard';
import { V1Answer } from '../answer-shape';
import { GrowChaptersService } from './grow-chapters.service';
import { type DiaryQuery, GrowDiaryService, diaryQuery } from './grow-diary.service';
import { GrowReportService } from './report.service';
import { SHARED_READ_OPERATION } from '../../../openapi';

/**
 * The reads of the grow page that are not the grow itself: its diary day by
 * day, the same days read for their pictures alone, its chapters as the way into
 * both, and the report that tells it by them.
 *
 * All are reads of one grow and declare the need every read does, so a member
 * sees them, a share link reaches them clamped to its range, and a public grow
 * answers them to a stranger for as long as it ran.
 */
@ApiTags('grows')
@Controller('v1/grows')
export class GrowDiaryController {
  constructor(
    private readonly report: GrowReportService,
    private readonly diary: GrowDiaryService,
    private readonly chapters: GrowChaptersService,
  ) {}

  @Get(':id/diary')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({ summary: 'The grow’s diary, a card per day and a few weeks at a time, newest first', ...SHARED_READ_OPERATION })
  @V1Answer(growDiaryPage)
  public days(@CurrentGrant() grant: Grant, @Param('id') id: string, @V1Query(diaryQuery) query: DiaryQuery): Promise<GrowDiaryPage> {
    return this.diary.page(id, grant, query);
  }

  @Get(':id/pictures')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({
    summary: 'The pictures of the grow’s diary, the same weeks as its diary and with no climate, newest first',
    ...SHARED_READ_OPERATION,
  })
  @V1Answer(growPicturesPage)
  public pictures(@CurrentGrant() grant: Grant, @Param('id') id: string, @V1Query(diaryQuery) query: DiaryQuery): Promise<GrowPicturesPage> {
    return this.diary.pictures(id, grant, query);
  }

  @Get(':id/chapters')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({ summary: 'The phases of the grow with a picture and the films of each, oldest first', ...SHARED_READ_OPERATION })
  @V1Answer(growChapters)
  public async phases(@CurrentGrant() grant: Grant, @Param('id') id: string): Promise<GrowChapters> {
    return { items: await this.chapters.read(id, grant) };
  }

  @Get(':id/report')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({ summary: 'The grow as chapters, one per phase', ...SHARED_READ_OPERATION })
  @V1Answer(growReport)
  public read(@CurrentGrant() grant: Grant, @Param('id') id: string): Promise<GrowReport> {
    return this.report.read(id, grant);
  }
}
