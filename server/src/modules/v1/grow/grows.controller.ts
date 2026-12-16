import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type {
  GrowCreate,
  GrowListItem,
  GrowPage,
  GrowSeries,
  GrowUpdate,
  HarvestCreate,
  HarvestResult,
  Phase,
  PhaseUpdate,
  Placement,
  PlacementCreate,
  PlacementUpdate,
  PhaseCreate,
  Plant,
  PlantPage,
  PlantCreate,
  SplitCreate,
  SplitResult,
} from '@fg2/shared-types/v1';
import {
  growCreate,
  growListItem,
  growPage,
  growSeries,
  growSeriesRange,
  growUpdate,
  harvestCreate,
  harvestResult,
  phase as phaseShape,
  phaseCreate,
  phaseUpdate,
  placement as placementShape,
  placementCreate,
  placementUpdate,
  plantCreate,
  plant as plantShape,
  plantPage,
  splitCreate,
  splitResult,
} from '@fg2/shared-types/v1-schemas';
import { AuthGuard, OptionalSessionGuard } from '@common/auth/auth.guard';
import { refuseApiToken } from '@common/auth/session-only.decorator';
import type { AuthContext } from '@common/auth/token.service';
import { CurrentUser } from '@common/auth/current-user.decorator';
import { AccessGuard, Caller, CurrentGrant, Requires } from '@common/v1/access.guard';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { V1Query, inOrder, instantQuery, pageQuery, repeated } from '@common/v1/validation';
import { V1Body } from '@common/zod-validation.pipe';
import { V1Answer } from '../answer-shape';
import { GrowSeriesService } from './grow-series.service';
import { GrowsService } from './grows.service';
import { SHARED_READ_OPERATION } from '../../../openapi';

/**
 * A grow, and what a person does to one.
 *
 * Everything a screen shows about a grow that is not stored - the day counter,
 * the phase and its "auto" tag, the week the feeding grid is read at, the groups
 * a split left behind, where each plant stands - is worked out in the serialiser
 * and rides on every answer here, so that no client counts days for itself.
 *
 * The needs are the checklist of what a membership widens: reading is `view`,
 * changing the grow or what is in it is `manage`, and deleting it or publishing
 * it is `own`. A plant is not among the things the record says an owner alone
 * may delete - a space, a grow and a camera are - so removing one is managing
 * the grow.
 */
const growListQuery = pageQuery.extend({
  spaceId: z.string().optional().describe('Only the grows standing in this space.'),
  including: z
    .literal('ended')
    .optional()
    .describe(
      'With `spaceId`, every grow that has ever stood there rather than only the ones standing there now. What a tent holds and what a tent has held are different questions, and the default answers the first; a screen laying a finished run over the current one asks the second.',
    ),
});

/**
 * What a grow's series is asked for. Which lines are wanted it names, one parameter
 * per kind, because a client draws what was ticked and a series asked for and
 * thrown away is a read of the store nobody looks at. The step is the range's
 * to decide unless somebody chose one, and one too fine for the range is
 * widened rather than refused.
 */
const growSeriesQuery = inOrder(
  z.object({
    range: growSeriesRange,
    measurements: repeated(z.string()).optional().describe("Keys of the grow's own `measurements[]`."),
    from: instantQuery().optional().describe('The start of a `custom` range.'),
    to: instantQuery().optional().describe('The end of a `custom` range, and the instant a rolling one counts back from.'),
  }),
  'from',
  'to',
);

@ApiTags('grows')
@Controller('v1/grows')
export class GrowsController {
  constructor(
    private readonly grows: GrowsService,
    private readonly series: GrowSeriesService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The grows this account can see' })
  @V1Answer(growPage)
  public async list(@Caller() ctx: AccessContext, @V1Query(growListQuery) query: z.infer<typeof growListQuery>): Promise<GrowPage> {
    if (query.spaceId) await this.access.require(ctx, subjectRef('space', query.spaceId), 'view');

    return this.grows.list(ctx, query, query.spaceId, query.including === 'ended');
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Start a grow' })
  @V1Answer(growListItem, { status: HttpStatus.CREATED })
  public create(@Caller() ctx: AccessContext, @CurrentUser() caller: AuthContext, @V1Body(growCreate) body: GrowCreate): Promise<GrowListItem> {
    refuseApiToken(caller, body.visibility === 'public', 'Publishing a grow');
    return this.grows.create(ctx, body);
  }

  @Get(':id')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({ summary: 'One grow' })
  @V1Answer(growListItem)
  public async read(@CurrentGrant() grant: Grant, @Param('id') id: string): Promise<GrowListItem> {
    return this.grows.read(id, await this.grows.redaction(grant));
  }

  /**
   * Everything about a grow that running it involves is `manage`, and
   * `visibility` is the one field here that is not: it is what puts the diary at
   * a public address, under the owner's handle and beside whatever else they
   * have published, and the record puts publishing with the share links and the
   * member list on the `own` line. A co-manager runs somebody's tent; deciding
   * that the tent is now the internet's to read is not running it, and it is
   * the one change on this route the owner could not take back by simply
   * changing it again - the address has been seen by then.
   */
  @Patch(':id')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Rename a grow, end it, or change what it is fed' })
  @V1Answer(growListItem)
  public async update(
    @Caller() ctx: AccessContext,
    @CurrentUser() caller: AuthContext,
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @V1Body(growUpdate) body: GrowUpdate,
  ): Promise<GrowListItem> {
    // Taking a grow back off the internet is anybody's; putting it there, or its cameras, is a session's.
    refuseApiToken(caller, body.visibility === 'public' || body.publicCameras === true, 'Publishing a grow or its cameras');
    if (body.visibility !== undefined) await this.access.require(ctx, subjectRef('grow', id), 'own');
    // Reopened, a grow stands again where it ended - in another account's place, seen by everybody in it.
    if (body.endedAt === null)
      refuseApiToken(caller, await this.grows.endedInAnotherAccountsPlace(id), "Reopening a grow in another account's place");

    await this.grows.keepStillsUnpublished(ctx, id, body);

    return this.grows.update(id, body, await this.grows.redaction(grant));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'grow')
  @ApiOperation({ summary: 'Delete a grow with its plants, diary, photos, links and followers' })
  @ApiNoContentResponse({ description: 'The grow is gone with everything of it; the place keeps its own lines.' })
  public remove(@Param('id') id: string): Promise<void> {
    return this.grows.remove(id);
  }

  /**
   * A grow's own measurements over one range. It takes a session if there is
   * one and nobody if there is not, like the grow's other reads: a link reaches
   * it clamped to its own window, and a public diary answers it for as long as
   * the grow ran.
   */
  @Get(':id/series')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({ summary: "The grow's own measurements over one range", ...SHARED_READ_OPERATION })
  @V1Answer(growSeries)
  public async seriesOf(
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @V1Query(growSeriesQuery) query: z.infer<typeof growSeriesQuery>,
  ): Promise<GrowSeries> {
    return this.series.read(grant, id, query, await this.grows.redaction(grant));
  }

  @Get(':id/plants')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'grow')
  @ApiOperation({ summary: 'The plants of a grow' })
  @V1Answer(plantPage)
  public async plants(@CurrentGrant() grant: Grant, @Param('id') id: string): Promise<PlantPage> {
    return this.grows.listPlants(id, await this.grows.redaction(grant));
  }

  /** One plant, which is what replaces a dead one; a whole row of the new-grow sheet is created with the grow. */
  @Post(':id/plants')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Add a plant to a grow' })
  @V1Answer(plantShape, { status: HttpStatus.CREATED })
  public async addPlant(@CurrentGrant() grant: Grant, @Param('id') id: string, @V1Body(plantCreate) body: PlantCreate): Promise<Plant> {
    return this.grows.addPlant(id, body, await this.grows.redaction(grant));
  }

  /**
   * The stage picker. It writes the same phase the plan writes, through the same
   * writer, so the day counter and the "auto" tag cannot come out differently
   * depending on who moved the grow on.
   */
  @Post(':id/phases')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Put a grow, or some of its plants, into a phase' })
  @V1Answer(phaseShape, { status: HttpStatus.CREATED })
  public async addPhase(
    @Caller() ctx: AccessContext,
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @V1Body(phaseCreate) body: PhaseCreate,
  ): Promise<Phase> {
    return this.grows.addPhase(id, body, ctx.userId, await this.grows.redaction(grant));
  }

  /** A phase entered with the wrong stage or on the wrong day. Who put the grow there is not corrected with it. */
  @Patch(':id/phases/:phaseId')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Correct a phase that was entered wrongly' })
  @V1Answer(phaseShape)
  public async updatePhase(
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @Param('phaseId') phaseId: string,
    @V1Body(phaseUpdate) body: PhaseUpdate,
  ): Promise<Phase> {
    return this.grows.updatePhase(id, phaseId, body, await this.grows.redaction(grant));
  }

  @Delete(':id/phases/:phaseId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Take back a phase the grow never entered' })
  @ApiNoContentResponse({ description: 'The phase is gone, and so is the line that announced it.' })
  public removePhase(@Param('id') id: string, @Param('phaseId') phaseId: string): Promise<void> {
    return this.grows.removePhase(id, phaseId);
  }

  @Post(':id/placements')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Move a grow, or some of its plants, somewhere else' })
  @V1Answer(placementShape, { status: HttpStatus.CREATED })
  public async addPlacement(
    @Caller() ctx: AccessContext,
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @V1Body(placementCreate) body: PlacementCreate,
  ): Promise<Placement> {
    return this.grows.addPlacement(ctx, id, body, ctx.userId, await this.grows.redaction(grant));
  }

  /** Repairing a move that was recorded wrongly, which is also how a placement left open is closed on the day the plants really left. */
  @Patch(':id/placements/:placementId')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Correct a placement, or close one that was left open' })
  @V1Answer(placementShape)
  public async updatePlacement(
    @Caller() ctx: AccessContext,
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @Param('placementId') placementId: string,
    @V1Body(placementUpdate) body: PlacementUpdate,
  ): Promise<Placement> {
    return this.grows.updatePlacement(ctx, id, placementId, body, await this.grows.redaction(grant));
  }

  @Delete(':id/placements/:placementId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Take back a move that never happened' })
  @ApiNoContentResponse({ description: 'The placement is gone, and so is the line that announced it.' })
  public removePlacement(@Caller() ctx: AccessContext, @Param('id') id: string, @Param('placementId') placementId: string): Promise<void> {
    return this.grows.removePlacement(ctx, id, placementId);
  }

  /**
   * Cutting plants down. Naming none takes every plant still standing; naming
   * some is the staggered harvest, and the grow ends when its last plant is off
   * the line.
   */
  @Post(':id/harvests')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: 'Harvest a grow, or some of its plants' })
  @V1Answer(harvestResult, { status: HttpStatus.CREATED })
  public async harvest(
    @Caller() ctx: AccessContext,
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @V1Body(harvestCreate) body: HarvestCreate,
  ): Promise<HarvestResult> {
    return this.grows.harvest(id, body, ctx.userId, await this.grows.redaction(grant));
  }

  /** Some plants go their own way - a mother, a clone run, four drying while four go on flowering - and the rest of the grow carries on. */
  @Post(':id/splits')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'grow')
  @ApiOperation({ summary: "Give some of a grow's plants a phase or a place of their own" })
  @V1Answer(splitResult, { status: HttpStatus.CREATED })
  public async split(
    @Caller() ctx: AccessContext,
    @CurrentGrant() grant: Grant,
    @Param('id') id: string,
    @V1Body(splitCreate) body: SplitCreate,
  ): Promise<SplitResult> {
    return this.grows.split(ctx, id, body, ctx.userId, await this.grows.redaction(grant));
  }
}
