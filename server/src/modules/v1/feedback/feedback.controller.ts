import { Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FeedbackCreate, FeedbackPreview, FeedbackSent } from '@fg2/shared-types/v1';
import { feedbackCreate, feedbackPreview, feedbackSent } from '@fg2/shared-types/v1-schemas';
import { AuthGuard } from '@common/auth/auth.guard';
import { CurrentUser } from '@common/auth/current-user.decorator';
import { AuthContext } from '@common/auth/token.service';
import { RateLimitGuard, RateLimited } from '@common/rate-limit.guard';
import { Caller } from '@common/v1/access.guard';
import { AccessContext } from '@common/v1/access.types';
import { V1Body } from '@common/zod-validation.pipe';
import { V1Answer } from '../answer-shape';
import { FeedbackCaller, FeedbackService } from './feedback.service';

const from = (ctx: AccessContext, auth: AuthContext): FeedbackCaller => ({ ...ctx, forMcp: 'forMcp' in auth && auth.forMcp === true });

@ApiTags('feedback')
@Controller('v1/feedback')
@UseGuards(AuthGuard, RateLimitGuard)
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post('previews')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'What a report about the software would publish, word for word' })
  @V1Answer(feedbackPreview)
  public preview(
    @Caller() ctx: AccessContext,
    @CurrentUser() auth: AuthContext,
    @V1Body(feedbackCreate) body: FeedbackCreate,
  ): Promise<FeedbackPreview> {
    return this.feedback.preview(from(ctx, auth), body);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RateLimited({ limit: 3, message: 'Too many reports at once, please try again in a minute.' })
  @ApiOperation({ summary: 'Report a bug, a wish or a question about the software, as a public issue' })
  @V1Answer(feedbackSent, { status: HttpStatus.CREATED })
  public send(@Caller() ctx: AccessContext, @CurrentUser() auth: AuthContext, @V1Body(feedbackCreate) body: FeedbackCreate): Promise<FeedbackSent> {
    return this.feedback.send(from(ctx, auth), body);
  }
}
