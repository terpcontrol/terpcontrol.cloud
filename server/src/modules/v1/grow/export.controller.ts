import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ExportState } from '@fg2/shared-types/v1';
import { exportState } from '@fg2/shared-types/v1-schemas';
import { AuthGuard } from '@common/auth/auth.guard';
import { SessionOnly } from '@common/auth/session-only.decorator';
import { AccessGuard, Caller, Requires } from '@common/v1/access.guard';
import { AccessContext } from '@common/v1/access.types';
import { forbidden } from '@common/v1/problem';
import { V1Answer } from '../answer-shape';
import { ExportService } from './export.service';

/**
 * Taking a copy of everything: one grow, or the whole account.
 *
 * Neither is answered as a file, because a zip of a season with its pictures in
 * it does not finish inside a request. A `POST` starts the job, a `GET` says
 * how far it is, and a `DELETE` gives it up; the file that comes of it is a
 * media row, downloaded like anything else in the bucket.
 *
 * The grow's export needs `own` rather than `view`. Everything else about a
 * grow is readable by a member, by a link and, for a public diary, by a
 * stranger, each of them narrowed to what they were granted; an export is
 * narrowed to nothing at all, so the only person it can be answered to is the
 * one whose grow it is. A demo session owns nothing and therefore exports
 * nothing.
 */
const STATE = 'The export last asked for, however far it is.';
const QUEUED =
  'The export is queued, or is the one already being built. The one before it is gone. Polled with a `GET` until `media.exportJob.status` is `ready`.';
const CANCELLED = 'Nothing is being built any more. A finished export is still there.';

@ApiTags('grows')
@Controller('v1')
export class ExportController {
  constructor(private readonly exports: ExportService) {}

  @Get('grows/:id/export')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'grow')
  @ApiOperation({ summary: 'The zip of one grow, and how far it is' })
  @V1Answer(exportState, { description: STATE })
  public grow(@Caller() ctx: AccessContext, @Param('id') id: string): Promise<ExportState> {
    return this.exports.state(owner(ctx), 'grow', id);
  }

  @Post('grows/:id/export')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'grow')
  @ApiOperation({ summary: 'Build a zip of one grow, in place of the last one: its diary, its CSVs, its photos and its cameras´ pictures' })
  @V1Answer(exportState, { status: HttpStatus.ACCEPTED, description: QUEUED })
  public async buildGrow(@Caller() ctx: AccessContext, @Param('id') id: string): Promise<ExportState> {
    await this.exports.ask(owner(ctx), 'grow', id);

    return this.grow(ctx, id);
  }

  @Delete('grows/:id/export')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'grow')
  @ApiOperation({ summary: 'Cancel the zip of one grow that is being built' })
  @V1Answer(exportState, { description: CANCELLED })
  public async cancelGrow(@Caller() ctx: AccessContext, @Param('id') id: string): Promise<ExportState> {
    await this.exports.cancel(owner(ctx), 'grow', id);

    return this.grow(ctx, id);
  }

  @Get('me/export')
  // The account's zip is a session's to build, so it is a session's to follow and to cancel (ADR 0008).
  @SessionOnly()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The zip of everything this account has, and how far it is' })
  @V1Answer(exportState, { description: STATE })
  public account(@Caller() ctx: AccessContext): Promise<ExportState> {
    return this.exports.state(owner(ctx), 'account', null);
  }

  @Post('me/export')
  // It carries the account's settings, webhook secrets included (ADR 0008).
  @SessionOnly()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Build a zip of everything this account has, in place of the last one' })
  @V1Answer(exportState, { status: HttpStatus.ACCEPTED, description: QUEUED })
  public async buildAccount(@Caller() ctx: AccessContext): Promise<ExportState> {
    await this.exports.ask(owner(ctx), 'account', null);

    return this.account(ctx);
  }

  @Delete('me/export')
  @SessionOnly()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Cancel the zip of this account that is being built' })
  @V1Answer(exportState, { description: CANCELLED })
  public async cancelAccount(@Caller() ctx: AccessContext): Promise<ExportState> {
    await this.exports.cancel(owner(ctx), 'account', null);

    return this.account(ctx);
  }
}

/**
 * Whose export it is. A demo session is a tour rather than an account: it has a
 * user id and owns nothing behind it, so an export of "everything it can see"
 * would be an export of somebody else's account.
 */
const owner = (ctx: AccessContext): string => {
  if (ctx.isDemo || ctx.userId === null) {
    throw forbidden('demo_session', "A demo session is a tour of somebody else's grow and has nothing of its own to export.");
  }

  return ctx.userId;
};
