import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Res, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { Model } from 'mongoose';
import { z } from 'zod';
import {
  Camera,
  CameraCreate,
  CameraUpdate,
  MediaPage,
  StillDeletion,
  StillDeletionImpact,
  StreamTestCapture,
  StreamTestCreate,
  TestCapture,
  TimelapseAccepted,
  TimelapseCreate,
} from '@fg2/shared-types/v1';
import {
  camera,
  cameraCreate,
  cameraPage,
  cameraUpdate,
  mediaPage,
  stillDeletion,
  stillDeletionImpact,
  streamTestCapture,
  streamTestCreate,
  testCapture,
  timelapseAccepted,
  timelapseCreate,
} from '@fg2/shared-types/v1-schemas';
import { AuthGuard, OptionalSessionGuard } from '@common/auth/auth.guard';
import { refuseApiToken } from '@common/auth/session-only.decorator';
import { ReachService } from '@common/v1/reach.service';
import { RateLimitGuard, RateLimited } from '@common/rate-limit.guard';
import { V1Body } from '@common/zod-validation.pipe';
import { AccessGuard, Caller, CurrentGrant, Requires } from '@common/v1/access.guard';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant, Grantee } from '@common/v1/access.types';
import { badRequest, forbidden, notFound, unprocessable } from '@common/v1/problem';
import { clampRange } from '@common/v1/range';
import { refuseEndedId } from '@common/v1/rooms';
import { V1Query, inOrder, instantQuery, pageQuery } from '@common/v1/validation';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { CamerasService } from './cameras.service';
import { CameraPollerService } from './camera-poller.service';
import { TestCapturesService } from './test-captures.service';
import { MediaService } from './media.service';
import { StillDeletionService } from './still-deletion.service';
import { TimelapseService } from './timelapse.service';
import { keepsTheStoredPassword, carriesLoginElsewhere, changesTheStream, isStreamAddress } from './stream-url';
import { V1Answer } from '../answer-shape';
import { SHARED_READ_OPERATION } from '../../../openapi';
import { accountOf } from '../caller';

/**
 * The cameras of a tent, and the pictures and films of one camera.
 *
 * A read is open to whoever the decision lets in - the owner, a member, a share
 * link that includes pictures - so those routes take a session if there is one
 * and nobody if there is not. Everything that changes a camera needs a session.
 */

/**
 * A query string carries a flag as text, so it is read as the two words it can
 * be - the same way `archived`, `done` and `open` are read next door.
 *
 * `z.coerce.boolean()` is `Boolean(value)` and a query string is never anything
 * but a string, so it answered true to `false`, to `0` and to `yes` alike: a
 * client that read the published contract, saw a boolean and sent
 * `includeRemoved=false` to leave the tombstones out was handed them. The enum
 * reads `false` as false and refuses anything that is neither with a problem
 * document, which is what a contract-reading client can act on.
 */
const cameraListQuery = pageQuery.extend({
  spaceId: z.string().optional(),
  deviceId: z.string().optional(),
  includeRemoved: z.enum(['true', 'false']).optional().describe('`true` lists the cameras that have been removed as well as the ones in use.'),
});

/** A span a client asks for, narrowed by the one the decision allows. */
const spanQuery = inOrder(
  pageQuery.extend({
    startsAt: instantQuery().optional(),
    endsAt: instantQuery().optional(),
  }),
  'startsAt',
  'endsAt',
);

type SpanQuery = z.infer<typeof spanQuery>;

/** The pipeline asks a camera for a picture every 30 seconds at most, so a shorter interval is a promise it cannot keep. */
const MINIMUM_STILL_INTERVAL_SECONDS = 30;

/**
 * Tests of an address one client may start a minute. Each is a run of ffmpeg
 * at an address of the caller's choosing, and the runs share a few lanes with
 * every camera's stills; somebody trying addresses out presses a few times.
 */
const STREAM_TESTS_PER_MINUTE = 10;

@ApiTags('cameras')
@Controller('v1/cameras')
export class CamerasController {
  constructor(
    private readonly cameras: CamerasService,
    private readonly media: MediaService,
    private readonly poller: CameraPollerService,
    private readonly builder: TimelapseService,
    private readonly access: AccessService,
    private readonly tests: TestCapturesService,
    private readonly deletion: StillDeletionService,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    private readonly reach: ReachService,
  ) {}

  @Get()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The cameras this account can see' })
  @V1Answer(cameraPage)
  public async list(@Caller() ctx: AccessContext, @V1Query(cameraListQuery) query: z.infer<typeof cameraListQuery>) {
    if (query.spaceId) await this.access.require(ctx, subjectRef('space', query.spaceId), 'view');
    if (query.deviceId) await this.access.require(ctx, subjectRef('device', query.deviceId), 'view');

    return this.cameras.list(ctx, { spaceId: query.spaceId, deviceId: query.deviceId, includeRemoved: query.includeRemoved === 'true' }, query);
  }

  /**
   * Creating a camera is managing the place it stands in, so the space it is put
   * in - or, for one a controller answers for, that controller - is what the
   * decision is made about. An address that is no stream's is refused; whether
   * one answers is found out by the first capture and never here.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Add a camera' })
  @V1Answer(camera, { status: HttpStatus.CREATED })
  public async create(@Caller() ctx: AccessContext, @V1Body(cameraCreate) body: CameraCreate): Promise<Camera> {
    // A Terp Cam is reached over a relay its device opens to the cloud, and one
    // paired at no device has nobody to open it. The kind stays in the model, but
    // no camera is taken that the cloud would never read a picture from; the app
    // does not offer one.
    if (body.kind === 'terpcam_standalone') {
      throw badRequest('not_yet', 'Pairing a standalone Terp Cam is coming: a Terp Cam is reached through the device it is paired at.');
    }

    if (body.kind === 'rtsp') refuseNoStreamAddress(body.url);
    const deviceId = body.deviceId ?? null;
    if (deviceId) await this.access.require(ctx, subjectRef('device', deviceId), 'manage');
    if (body.kind === 'rtsp' && body.tunnel) {
      await this.requireATunnel(deviceId);
      refuseUdpThroughATunnel(body.transport);
    }
    if (body.spaceId) {
      await this.access.require(ctx, subjectRef('space', body.spaceId), 'manage');
      // A camera looking into a place that has ended would be on no screen.
      await refuseEndedId(this.spaces, body.spaceId);
    }
    if (!deviceId && !body.spaceId) {
      throw badRequest('nowhere_to_put_it', 'A camera belongs to a space or to the controller that answers for it; name one of them.');
    }

    const owner = accountOf(ctx, 'A camera belongs to somebody, and this session is nobody.');

    // A controller pairs exactly one Terp Cam and reports it over MQTT, so this
    // body adopts the row that pairing already made rather than making a second.
    const paired = body.kind === 'terpcam_controller' ? await this.cameras.controllerCameraOf(body.deviceId) : null;
    await this.keepToItsOwnersPlaces(ctx, paired?.ownerId ?? owner, body.spaceId ?? null, deviceId);
    await this.keepStillsUnpublished(ctx, paired?.spaceId ?? null, body.spaceId ?? (await this.placeOfDevice(deviceId)));
    const camera = paired ? await this.cameras.update(paired.id, settingsOf(body)) : await this.cameras.create(owner, body);
    if (!camera) throw notFound('camera_not_found', 'There is no camera with that id.');

    // Adopting a controller's paired camera answers a row this caller may not
    // own: a manager of somebody's tent may add a camera to it, and what comes
    // back is then still the host's.
    return this.cameras.serialise(camera, this.cameras.granteeOf(ctx, camera));
  }

  /**
   * A camera in another account's place shows its stills to everybody in it, for as long as it hangs there: a way in
   * that would outlive the API token that put it there, so a token keeps a camera to its owner's places and devices
   * (ADR 0008). A session may hang one in a tent it manages, as before.
   */
  private async keepToItsOwnersPlaces(ctx: AccessContext, ownerId: string, spaceId: string | null, deviceId: string | null): Promise<void> {
    if (!ctx.viaApiToken) return;
    const space = spaceId ? await this.spaces.findOne({ id: spaceId }, { ownerId: 1 }).lean<{ ownerId: string } | null>() : null;
    const device = deviceId ? await this.devices.findOne({ id: deviceId }, { ownerId: 1 }).lean<{ ownerId: string | null } | null>() : null;
    if ((space && space.ownerId !== ownerId) || (device && device.ownerId !== ownerId)) {
      throw forbidden('session_required', "Putting a camera in another account's place needs a signed-in session; an API token cannot do it.");
    }
  }

  /**
   * Public pages judge a still by where its camera hangs now, so hanging a camera in a place whose grow shows its
   * cameras, or that a share link with cameras reaches, publishes every still it took elsewhere and every one it will
   * take. A session decides that by looking; an API token is refused (ADR 0008).
   */
  private async keepStillsUnpublished(ctx: AccessContext, from: string | null, to: string | null | undefined): Promise<void> {
    if (!ctx.viaApiToken || !to || to === from) return;
    refuseApiToken(ctx, await this.reach.inPlace(to), 'Hanging a camera where strangers see its stills');
    // Nor where members or links it did not reach before see its stills - and a member who may manage it its login.
    refuseApiToken(ctx, await this.reach.widens([from], to), 'Hanging a camera where more people see it');
  }

  private async placeOfDevice(deviceId: string | null): Promise<string | null> {
    if (!deviceId) return null;
    return (await this.devices.findOne({ id: deviceId }, { spaceId: 1 }).lean<{ spaceId: string | null } | null>())?.spaceId ?? null;
  }

  /**
   * A stream's address tried before any camera is made of it, so that whoever
   * is adding one learns whether it answers without a camera - and the row that
   * outlives it - being made for the try. It is judged as adding that camera
   * is: the address is a stream's, a device it is pulled through is the
   * caller's to manage and carries a tunnel, and the place it would hang in is
   * the caller's to manage and has not ended. Then it is the read a camera's
   * test is, answered at once and asked after below, and nothing is written.
   */
  @Post('test-captures')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(RateLimitGuard, AuthGuard)
  @RateLimited({ limit: STREAM_TESTS_PER_MINUTE, message: 'Too many tests of a stream address, please try again in a minute.' })
  @ApiOperation({ summary: "Read one picture from a stream's address without making a camera of it" })
  @V1Answer(streamTestCapture, {
    status: HttpStatus.ACCEPTED,
    description: 'Running, and asked after through `GET /cameras/test-captures/{captureId}`.',
  })
  public async testStream(@Caller() ctx: AccessContext, @V1Body(streamTestCreate) body: StreamTestCreate): Promise<StreamTestCapture> {
    const account = accountOf(ctx, 'A test of an address is asked after by the account that started it, and this session is none.');
    refuseNoStreamAddress(body.url);
    if (body.deviceId) await this.access.require(ctx, subjectRef('device', body.deviceId), 'manage');
    if (body.tunnel) {
      await this.requireATunnel(body.deviceId);
      refuseUdpThroughATunnel(body.transport);
    }
    const { grantee } = await this.access.require(ctx, subjectRef('space', body.spaceId), 'manage');
    await refuseEndedId(this.spaces, body.spaceId);

    const draft = await this.cameras.draft(account, { kind: 'rtsp', name: '', ...body });
    return this.tests.startStream(account, grantee === 'owner' || grantee === 'admin', { ...draft, secret: null });
  }

  /** How a test of an address went, for the account that started it alone: nobody else knows the address. */
  @Get('test-captures/:captureId')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "How a test of a stream's address went: running, done with its picture, or failed and why" })
  @V1Answer(streamTestCapture)
  public streamTestState(@Caller() ctx: AccessContext, @Param('captureId') captureId: string): StreamTestCapture {
    const capture = this.tests.findStream(accountOf(ctx), captureId);
    if (!capture) throw notFound('test_capture_not_found', 'There is no test of an address of yours with that id, or it finished too long ago.');

    return capture;
  }

  /**
   * One camera, as far as the caller's own window reaches. A link carries a
   * window, and when the camera last fired is a fact about now: a reader whose
   * fortnight closed in March is not told that the lens was still working in
   * September, exactly as the tent page refuses to tell them.
   */
  @Get(':id')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'camera')
  @ApiOperation({ summary: 'One camera', ...SHARED_READ_OPERATION })
  @V1Answer(camera)
  public async read(@CurrentGrant() grant: Grant, @Param('id') id: string): Promise<Camera> {
    return this.cameras.serialise(await this.require(id), grant.grantee, new Date(), clampRange(grant));
  }

  /**
   * What the camera page edits: its name, what it is pointed at, which plants
   * it watches, how often it takes a picture, and the two switches that stop it
   * doing so. A stream is the one thing only an RTSP camera has, so naming one
   * on a Terp Cam is refused rather than stored where nothing would read it.
   *
   * A stream also carries the device it is pulled through, and that follows
   * the tent: a camera moved to a place another device stands in has to be
   * pulled through that one, so the screen that moves it sends both and this
   * route checks the pair is one the cloud could act on.
   *
   * A new address keeps the login the stream was opened with unless it brings
   * one of its own (`stream-url.ts`): the login is never answered, so nobody
   * correcting an address could send it back. The camera keeps its id, and with
   * it every picture, film and the Premium it carries.
   */
  @Patch(':id')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'camera')
  @ApiOperation({ summary: "Change a camera's settings" })
  @V1Answer(camera)
  public async update(@Caller() ctx: AccessContext, @Param('id') id: string, @V1Body(cameraUpdate) body: CameraUpdate): Promise<Camera> {
    const current = await this.require(id);

    // Moving a camera is managing two places, and the guard above has only
    // decided about the one it stands in. An ended place takes none - which is
    // asked of a move alone, so a camera still standing in a place that has
    // ended keeps its settings changeable.
    if (body.spaceId) {
      await this.access.require(ctx, subjectRef('space', body.spaceId), 'manage');
      if (body.spaceId !== current.spaceId) await refuseEndedId(this.spaces, body.spaceId);
    }
    if (current.kind !== 'rtsp' && (namesAStream(body) || body.deviceId !== undefined)) {
      throw unprocessable('not_a_stream', 'This camera is a Terp Cam, which the cloud reaches by its own id rather than at a stream address.');
    }
    if (body.url !== undefined) refuseNoStreamAddress(body.url);
    // Naming somebody else's device would pull a stream through hardware they
    // never offered, so moving a camera onto one is managing that one too.
    if (body.deviceId) await this.access.require(ctx, subjectRef('device', body.deviceId), 'manage');
    await this.keepToItsOwnersPlaces(ctx, current.ownerId, body.spaceId ?? null, body.deviceId ?? null);
    await this.keepStillsUnpublished(ctx, current.spaceId, body.spaceId);
    refuseApiToken(ctx, carriesLoginElsewhere(current.url, body), "Moving a camera's stored login to another address");
    // Through another device, or straight from the cloud instead of through one, the stored login is opened on another
    // network just the same - and a device relays the stream's bytes, login included.
    const rerouted =
      (body.deviceId !== undefined && body.deviceId !== current.deviceId) || (body.tunnel !== undefined && body.tunnel !== current.tunnel);
    refuseApiToken(ctx, rerouted && keepsTheStoredPassword(current.url, body), "Pulling a camera's stored login through another way");
    // Either half of the pair decides the other, so both are judged together,
    // and only when this request is what changes them: a camera stored before
    // the pair was checked is not made unrenameable by it.
    if ((body.deviceId !== undefined || body.tunnel !== undefined) && (body.tunnel ?? current.tunnel)) {
      await this.requireATunnel(body.deviceId !== undefined ? body.deviceId : current.deviceId);
    }
    if ((body.transport !== undefined || body.tunnel !== undefined) && (body.tunnel ?? current.tunnel)) {
      refuseUdpThroughATunnel(body.transport !== undefined ? body.transport : current.transport);
    }
    if (body.stillIntervalSeconds !== undefined && body.stillIntervalSeconds < MINIMUM_STILL_INTERVAL_SECONDS) {
      throw unprocessable(
        'still_interval_too_short',
        `The pipeline asks a camera for a picture every ${MINIMUM_STILL_INTERVAL_SECONDS} seconds at most, so a shorter interval would not be kept.`,
      );
    }

    const updated = await this.cameras.update(id, body, current.url);
    if (!updated) throw notFound('camera_not_found', 'There is no camera with that id.');

    // The settings may be the ones that were failing, so it is tried again at once.
    this.poller.settingsChanged(id);
    return this.cameras.serialise(updated, this.cameras.granteeOf(ctx, updated));
  }

  /**
   * Taking a camera away leaves its pictures where they are: the row stays as a
   * tombstone so every still and every film it delivered keeps its link, and is
   * no longer listed or read from.
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'camera')
  @ApiOperation({ summary: 'Take a camera away' })
  @ApiNoContentResponse({ description: 'The camera is no longer listed or read from; its pictures keep their link to it.' })
  public async remove(@Param('id') id: string): Promise<void> {
    await this.cameras.remove(id);
    this.poller.forget(id);
  }

  /**
   * One picture, now, so that whoever is setting a camera up learns whether it
   * answers at all. Answered at once: the read takes as long as the camera
   * does, and is asked after below. A read of this camera that is already
   * under way - the poller's, or a press before this one - is joined rather
   * than run a second time beside it.
   */
  @Post(':id/test-captures')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'camera')
  @ApiOperation({ summary: 'Read one picture from a camera to check its settings' })
  @V1Answer(testCapture, {
    status: HttpStatus.ACCEPTED,
    description: 'Running, and asked after through `GET /cameras/{id}/test-captures/{captureId}`.',
  })
  public async testCapture(@CurrentGrant() grant: Grant, @Param('id') id: string): Promise<TestCapture> {
    const camera = await this.cameras.withSecret(id);
    if (!camera) throw notFound('camera_not_found', 'There is no camera with that id.');

    return asReadBy(this.tests.start(camera), grant.grantee);
  }

  /**
   * How a test picture went. A camera that could not be read is a `failed`
   * capture rather than an error: a wrong address is an ordinary outcome of the
   * button, and the reason the camera gave is what the person needs to see. A
   * finished capture is kept for a few minutes, for whoever may start one.
   */
  @Get(':id/test-captures/:captureId')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'camera')
  @ApiOperation({ summary: 'How a test picture went: running, done with its still, or failed and why' })
  @V1Answer(testCapture)
  public testCaptureState(@CurrentGrant() grant: Grant, @Param('id') id: string, @Param('captureId') captureId: string): TestCapture {
    const capture = this.tests.find(id, captureId);
    if (!capture) throw notFound('test_capture_not_found', 'There is no test picture with that id for this camera, or it finished too long ago.');

    return asReadBy(capture, grant.grantee);
  }

  @Get(':id/frames')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'camera')
  @ApiOperation({ summary: 'The stills of one camera, newest first', ...SHARED_READ_OPERATION })
  @V1Answer(mediaPage)
  public frames(@Param('id') id: string, @V1Query(spanQuery) query: SpanQuery, @CurrentGrant() grant: Grant | undefined): Promise<MediaPage> {
    return this.media.page({ cameraId: id, kind: 'still', range: clampRange(grant, query) }, query);
  }

  @Get(':id/timelapses')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'camera')
  @ApiOperation({ summary: 'The films of one camera, newest first', ...SHARED_READ_OPERATION })
  @V1Answer(mediaPage)
  public timelapses(@Param('id') id: string, @V1Query(spanQuery) query: SpanQuery, @CurrentGrant() grant: Grant | undefined): Promise<MediaPage> {
    return this.media.page({ cameraId: id, kind: 'timelapse', range: clampRange(grant, query), granted: clampRange(grant) }, query);
  }

  /**
   * The composer. A span, one camera or two side by side, what is drawn over
   * the frames, whether the ones taken in the dark are in it, a shape and a
   * resolution - and a job, because a render is minutes of ffmpeg and does not
   * finish inside a request. The row comes back with `render.status: queued`
   * and is polled through `GET /media/{id}`.
   *
   * A camera keeps one film per span and window, so asking for the same film
   * twice answers the one that is there rather than making a second. Asking for
   * the same span composed differently is a different film of it and replaces
   * the composed one - a film is made again from frames that are still there,
   * and the alternative is refusing somebody the reel they just changed their
   * mind about. The rolling day, week and month the builder keeps by itself are
   * never replaced: a composed film of one of those spans is stored as the
   * range it covers.
   */
  @Post(':id/timelapses')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'camera')
  @ApiOperation({ summary: 'Ask for a film of a span' })
  @V1Answer(timelapseAccepted, { status: HttpStatus.ACCEPTED, description: 'Queued, and polled through `GET /media/{id}`.' })
  @V1Answer(timelapseAccepted, { status: HttpStatus.OK, description: 'The film already exists, and `queued` is false.' })
  public async requestTimelapse(
    @Caller() ctx: AccessContext,
    @Param('id') id: string,
    @V1Body(timelapseCreate) body: TimelapseCreate,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<TimelapseAccepted> {
    // A film of the whole grow becomes the grow's film, which its public page shows even where its cameras are hidden.
    refuseApiToken(ctx, body.window === 'grow', 'A film of a whole grow');
    const camera = await this.require(id);
    const { film, queued } = await this.builder.request(camera, body, () => this.besideId(ctx, camera, body.secondCameraId));

    void reply.status(queued ? HttpStatus.ACCEPTED : HttpStatus.OK);
    return { media: this.media.serialise(film), queued };
  }

  /**
   * What deleting stills would do - how many go, which a diary holds on to and
   * keeps, and which films are made again without them - deleting nothing. It
   * also answers the selection hour by hour, which is how a client lays a span
   * out before anything is picked.
   */
  @Post(':id/still-deletions/preview')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'camera')
  @ApiOperation({ summary: 'What deleting stills would do' })
  @V1Answer(stillDeletionImpact)
  public async previewStillDeletion(@Param('id') id: string, @V1Body(stillDeletion) body: StillDeletion): Promise<StillDeletionImpact> {
    return this.deletion.preview(await this.require(id), body);
  }

  /**
   * Deleting stills, for good and at once: a picture somebody must not keep is
   * gone with its bytes, and so is every film holding it, which is queued anew
   * from the stills that are left. What a diary line or a grow's cover holds
   * stays, and is answered in `kept`.
   */
  @Post(':id/still-deletions')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'camera')
  @ApiOperation({ summary: 'Delete stills, and make the films holding them again without them' })
  @V1Answer(stillDeletionImpact)
  public async deleteStills(@Param('id') id: string, @V1Body(stillDeletion) body: StillDeletion): Promise<StillDeletionImpact> {
    return this.deletion.delete(await this.require(id), body);
  }

  /**
   * The camera shown beside this one. It is looked at rather than written to,
   * so looking at it is what is asked of the caller - and it has to stand in
   * the same place, because "both, split" is the two cameras of one tent and
   * not a way to put somebody else's tent into this film.
   */
  private async besideId(ctx: AccessContext, camera: CameraDocument, secondCameraId: string | undefined): Promise<string | null> {
    if (!secondCameraId || secondCameraId === camera.id) return null;

    await this.access.require(ctx, subjectRef('camera', secondCameraId), 'view');
    const second = await this.cameras.byId(secondCameraId);
    if (!second || second.removedAt !== null) throw notFound('camera_not_found', 'There is no camera with that id.');
    if (second.spaceId !== camera.spaceId) {
      throw unprocessable('not_the_same_place', 'Two cameras are shown side by side when they stand in the same place.');
    }

    return second.id;
  }

  private async require(id: string) {
    const camera = await this.cameras.byId(id);
    if (!camera) throw notFound('camera_not_found', 'There is no camera with that id.');
    return camera;
  }

  /**
   * That a stream said to be pulled through a tunnel has one to be pulled
   * through. A camera may name a device without that: the device is then only
   * where it stands, and what pauses the camera in maintenance and at night.
   */
  private async requireATunnel(deviceId: string | null | undefined): Promise<void> {
    if (!deviceId) throw unprocessable('tunnel_without_device', 'A stream pulled through a tunnel needs the device whose tunnel it is.');
    if (!(await this.cameras.carriesATunnel(deviceId))) {
      throw notFound('device_not_found', 'There is no device with that id to pull a stream through.');
    }
  }
}

/**
 * What the camera said can name the address its owner reaches it at, so it is
 * held back from everybody else who may press the button, as it is in the
 * camera's own state: a member of the tent is told what kind of failure it was,
 * and not where the host's hardware lives.
 */
const asReadBy = (capture: TestCapture, grantee: Grantee): TestCapture =>
  grantee === 'owner' || grantee === 'admin' ? capture : { ...capture, error: null };

/**
 * A device's tunnel carries TCP and nothing else, and RTP over UDP would have
 * to reach the cloud on ports of its own - so a stream pulled through a tunnel
 * over UDP is a camera that never delivers a picture, and is refused rather
 * than stored.
 */
const refuseUdpThroughATunnel = (transport: CameraUpdate['transport']): void => {
  if (transport === 'udp') {
    throw unprocessable('udp_through_tunnel', 'A stream pulled through a device’s tunnel is read over TCP or HTTP; UDP does not pass through it.');
  }
};

/** What a create body says about a camera that is already there: its settings, never its identity. */
const settingsOf = (body: CameraCreate): CameraUpdate => ({
  spaceId: body.spaceId,
  name: body.name,
  looksAt: body.looksAt,
  plantIds: body.plantIds,
  stillIntervalSeconds: body.stillIntervalSeconds,
  orientation: body.orientation,
  nightOff: body.nightOff,
  maintenanceOff: body.maintenanceOff,
  logErrors: body.logErrors,
  staleWarning: body.staleWarning,
});

/** An address a stream cannot be opened at is refused before anything is written (`isStreamAddress`). */
const refuseNoStreamAddress = (url: string): void => {
  if (isStreamAddress(url)) return;
  throw unprocessable('not_a_stream_address', 'A stream is opened at an address that begins with rtsp:// or rtsps:// and names a host.', [
    { field: 'url', code: 'not_a_stream_address', detail: 'Write the address as rtsp://host/path or rtsps://host/path.' },
  ]);
};

/** The fields only an RTSP camera has; a Terp Cam is reached by its own id. */
const namesAStream = (body: CameraUpdate): boolean =>
  changesTheStream(body) || body.transport !== undefined || body.tunnel !== undefined || body.model !== undefined;
