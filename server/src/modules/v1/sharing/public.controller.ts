import { Controller, Get, HttpStatus, Param, Req, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GrowDiaryWeek, GrowPicturesPage, GrowReport, PublicGrowPage, PublicUserPage, SharedResolution } from '@fg2/shared-types/v1';
import { growPicturesPage, growReport, publicGrowPage, publicUserPage, publicWeekPage, sharedResolution } from '@fg2/shared-types/v1-schemas';
import { RateLimited, RateLimitGuard } from '@common/rate-limit.guard';
import { Caller } from '@common/v1/access.guard';
import { AccessContext } from '@common/v1/access.types';
import { CursorPage } from '@common/v1/pages';
import { V1Query } from '@common/v1/validation';
import { pictureSizeQuery, renderSizeOf } from '@modules/v1/camera/media-presentation.service';
import { MediaDeliveryService } from '@modules/v1/camera/media-delivery.service';
import { type DiaryQuery, diaryQuery } from '@modules/v1/diary/grow-diary.service';
import { PUBLIC_OPERATION } from '../../../openapi';
import { ApiPictureBytes, V1Answer } from '../answer-shape';
import { CARD_CACHE_SECONDS, CARD_HEIGHT, CARD_WIDTH } from './link-card';
import { PublicPagesService } from './public-pages.service';

/**
 * What somebody who is not signed in can read: a diary its grower made public,
 * the diaries of a person who published a profile, and the picture a chat
 * window draws for either.
 *
 * None of these routes has an auth guard on it, because there is nothing to
 * authenticate: the address is the whole of the request. What may be seen is
 * still `access()`'s decision - a public grow is granted `view` for as long as
 * it ran, and every read below is clamped to that.
 *
 * What they do carry is a budget each. These are the only routes here that
 * anybody at all can call, and they are not cheap: resolving a link is a write
 * and a diary's weeks of time-series reads, and a card is a
 * 1200x630 composite. Without one, the cost of making this server work is a
 * loop. The budgets are per address and per route, so a burst on the pictures of
 * one diary cannot shut the pages themselves.
 */

/** A rendered card is a PNG and nothing else. */
const CARD_BYTES = { 'image/png': { schema: { type: 'string', format: 'binary' } } };

/**
 * A diary draws a picture per day and a reader pages back through months of
 * it, so one reader scrolling one diary is a couple of hundred picture
 * requests. The budget has to be a diary and not a screenful, or reading a long
 * one throttles itself.
 */
const PICTURES_PER_MINUTE = 600;

@ApiTags('public')
@Controller('v1')
@UseGuards(RateLimitGuard)
export class PublicController {
  constructor(
    private readonly pages: PublicPagesService,
    private readonly delivery: MediaDeliveryService,
  ) {}

  @Get('shared/:token')
  @RateLimited({ limit: 30, message: 'Too many requests for shared diaries, please try again later.' })
  @ApiOperation({ summary: 'What a share link leads to', ...PUBLIC_OPERATION })
  @V1Answer(sharedResolution)
  public resolve(@Param('token') token: string): Promise<SharedResolution> {
    return this.pages.resolve(token);
  }

  /**
   * The earlier weeks of a diary somebody was sent a link to. The page itself
   * carries the newest of them, so this is what the "earlier weeks" control
   * follows, and it is the same read under the same link - the token is the
   * whole of the request here as it is there.
   */
  @Get('shared/:token/weeks')
  @RateLimited({ limit: 30, message: 'Too many requests for shared diaries, please try again later.' })
  @ApiOperation({ summary: 'The weeks before the ones a shared diary carried', ...PUBLIC_OPERATION })
  @V1Answer(publicWeekPage)
  public sharedWeeks(@Param('token') token: string, @V1Query(diaryQuery) query: DiaryQuery): Promise<CursorPage<GrowDiaryWeek>> {
    return this.pages.sharedWeeks(token, query);
  }

  /** The other tabs of a shared diary, each read when it is opened and each under the same link. */
  @Get('shared/:token/pictures')
  @RateLimited({ limit: 30, message: 'Too many requests for shared diaries, please try again later.' })
  @ApiOperation({ summary: 'The pictures of a shared diary, a few weeks at a time, newest first', ...PUBLIC_OPERATION })
  @V1Answer(growPicturesPage)
  public sharedPictures(@Param('token') token: string, @V1Query(diaryQuery) query: DiaryQuery): Promise<GrowPicturesPage> {
    return this.pages.sharedPictures(token, query);
  }

  @Get('shared/:token/report')
  @RateLimited({ limit: 30, message: 'Too many requests for shared diaries, please try again later.' })
  @ApiOperation({ summary: 'A shared diary as chapters, one per phase', ...PUBLIC_OPERATION })
  @V1Answer(growReport)
  public sharedReport(@Param('token') token: string): Promise<GrowReport> {
    return this.pages.sharedReport(token);
  }

  @Get('public/grows/:slug')
  @RateLimited({ limit: 30, message: 'Too many requests for public diaries, please try again later.' })
  @ApiOperation({ summary: 'A public grow diary', ...PUBLIC_OPERATION })
  @V1Answer(publicGrowPage)
  public async grow(@Caller() ctx: AccessContext, @Param('slug') slug: string): Promise<PublicGrowPage> {
    const { grow, grant } = await this.pages.publicGrow(ctx, slug);
    return this.pages.growPage(grow, grant);
  }

  /**
   * The weeks before the ones the page carried, for a diary at its own address.
   *
   * A diary that ran longer than a page holds is otherwise a diary whose first
   * months have no address at all, and the page is the wrong place to grow: it
   * would mean reading the grow, its plants, its owner and its totals again for
   * every screenful. So the weeks alone are asked for, through the same grant
   * the page was built from.
   */
  @Get('public/grows/:slug/weeks')
  @RateLimited({ limit: 30, message: 'Too many requests for public diaries, please try again later.' })
  @ApiOperation({ summary: 'The weeks before the ones a public diary carried', ...PUBLIC_OPERATION })
  @V1Answer(publicWeekPage)
  public async weeks(
    @Caller() ctx: AccessContext,
    @Param('slug') slug: string,
    @V1Query(diaryQuery) query: DiaryQuery,
  ): Promise<CursorPage<GrowDiaryWeek>> {
    const { grow, grant } = await this.pages.publicGrow(ctx, slug);
    return this.pages.weeksPage(grow, grant, query);
  }

  /** The other tabs of a public diary, each read when it is opened and each through the grant the page was built from. */
  @Get('public/grows/:slug/pictures')
  @RateLimited({ limit: 30, message: 'Too many requests for public diaries, please try again later.' })
  @ApiOperation({ summary: 'The pictures of a public diary, a few weeks at a time, newest first', ...PUBLIC_OPERATION })
  @V1Answer(growPicturesPage)
  public async pictures(
    @Caller() ctx: AccessContext,
    @Param('slug') slug: string,
    @V1Query(diaryQuery) query: DiaryQuery,
  ): Promise<GrowPicturesPage> {
    const { grow, grant } = await this.pages.publicGrow(ctx, slug);
    return this.pages.picturesPage(grow, grant, query);
  }

  @Get('public/grows/:slug/report')
  @RateLimited({ limit: 30, message: 'Too many requests for public diaries, please try again later.' })
  @ApiOperation({ summary: 'A public diary as chapters, one per phase', ...PUBLIC_OPERATION })
  @V1Answer(growReport)
  public async report(@Caller() ctx: AccessContext, @Param('slug') slug: string): Promise<GrowReport> {
    const { grow, grant } = await this.pages.publicGrow(ctx, slug);
    return this.pages.reportPage(grow, grant);
  }

  /**
   * A picture of that grow, and of no other. The generic media route cannot
   * answer this one: a camera's still belongs to a camera rather than to a grow,
   * so what makes it public is the grow it was taken in - which only this route
   * knows, because the grow is in its path.
   */
  @Get('public/grows/:slug/media/:id')
  @RateLimited({ limit: PICTURES_PER_MINUTE, message: 'Too many pictures asked for, please try again later.' })
  @ApiOperation({ summary: 'A picture of a public grow', ...PUBLIC_OPERATION })
  @ApiPictureBytes()
  public async picture(
    @Caller() ctx: AccessContext,
    @Param('slug') slug: string,
    @Param('id') id: string,
    @V1Query(pictureSizeQuery) query: z.infer<typeof pictureSizeQuery>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { grow, grant } = await this.pages.publicGrow(ctx, slug);
    const picture = await this.pages.pictureOf(grow, grant, id);

    return this.delivery.deliver(request, reply, picture, renderSizeOf(query), grant.redacted);
  }

  @Get('public/grows/:slug/card.png')
  @RateLimited({ limit: 60, message: 'Too many cards asked for, please try again later.' })
  @ApiOperation({ summary: 'The share card of a public grow', ...PUBLIC_OPERATION })
  @ApiResponse({ status: HttpStatus.OK, description: `The card, ${CARD_WIDTH}x${CARD_HEIGHT}.`, content: CARD_BYTES })
  public async growCard(@Caller() ctx: AccessContext, @Param('slug') slug: string, @Res() reply: FastifyReply): Promise<void> {
    // The decision first and every time, so that a grow gone private stops
    // answering at once whatever the cache still holds of it.
    const { grow } = await this.pages.publicGrow(ctx, slug);
    await this.sendCard(reply, await this.pages.growCardPng(grow));
  }

  @Get('public/users/:handle')
  @RateLimited({ limit: 30, message: 'Too many requests for public profiles, please try again later.' })
  @ApiOperation({ summary: 'The public diaries of one person', ...PUBLIC_OPERATION })
  @V1Answer(publicUserPage)
  public async user(@Param('handle') handle: string): Promise<PublicUserPage> {
    const { author, grows } = await this.pages.publicUser(handle);
    return this.pages.userPage(author, grows);
  }

  /**
   * A profile's card. The route table of the record names only the grow's, but
   * `/@{handle}` needs an `og:image` of its own and the shell is built from the
   * same `LinkCard` the picture is - a shell whose picture came from somewhere
   * else is exactly what that shape exists to prevent.
   */
  @Get('public/users/:handle/card.png')
  @RateLimited({ limit: 60, message: 'Too many cards asked for, please try again later.' })
  @ApiOperation({ summary: 'The share card of a public profile', ...PUBLIC_OPERATION })
  @ApiResponse({ status: HttpStatus.OK, description: `The card, ${CARD_WIDTH}x${CARD_HEIGHT}.`, content: CARD_BYTES })
  public async userCard(@Param('handle') handle: string, @Res() reply: FastifyReply): Promise<void> {
    const { author, grows } = await this.pages.publicUser(handle);
    await this.sendCard(reply, await this.pages.userCardPng(author, grows));
  }

  private async sendCard(reply: FastifyReply, png: Buffer): Promise<void> {
    await reply.header('Content-type', 'image/png').header('Cache-Control', `public, max-age=${CARD_CACHE_SECONDS}`).send(png);
  }
}
