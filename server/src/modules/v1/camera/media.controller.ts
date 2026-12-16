import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBody, ApiConsumes, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Model } from 'mongoose';
import { z } from 'zod';
import { AuthToken, Media, MediaUpload } from '@fg2/shared-types/v1';
import { authToken, media as mediaShape, mediaUpload, uploadMediaKind } from '@fg2/shared-types/v1-schemas';
import { AuthGuard, OptionalSessionGuard } from '@common/auth/auth.guard';
import { refuseApiToken } from '@common/auth/session-only.decorator';
import { AuthenticatedRequest, TokenService } from '@common/auth/token.service';
import { AccessGuard, AccessRequest, Caller, Requires } from '@common/v1/access.guard';
import { AccessService, needToEditEntry, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { badRequest, conflict, notFound, unprocessable } from '@common/v1/problem';
import { clampRange, pictureOutsideRange } from '@common/v1/range';
import { refuseEndedId } from '@common/v1/rooms';
import { V1Query } from '@common/v1/validation';
import { problemErrorsOf } from '@common/zod-validation.pipe';
import { MODEL_V1 } from '@database/models';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { MediaDeliveryService } from './media-delivery.service';
import { MediaPresentationService, pictureSizeQuery, renderSizeOf } from './media-presentation.service';
import { MediaService } from './media.service';
import { CamerasService } from './cameras.service';
import { StillDeletionService } from './still-deletion.service';
import { ApiPictureBytes, V1Answer } from '../answer-shape';
import { PICTURE_READ_OPERATION } from '../../../openapi';

/**
 * One picture or film: what is known about it, and its bytes.
 *
 * The bytes themselves go out through `MediaDeliveryService`, which is also
 * where Premium is enforced: a free camera's stills go over the wire smaller
 * while the stored bytes stay whole, so a camera that is extended serves its
 * whole history at full size again. What is decided here is who may look, which
 * is the one thing the public page's own picture route decides differently.
 */
@ApiTags('media')
@Controller('v1/media')
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly presentation: MediaPresentationService,
    private readonly delivery: MediaDeliveryService,
    private readonly access: AccessService,
    private readonly cameras: CamerasService,
    private readonly deletion: StillDeletionService,
    private readonly tokens: TokenService,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
  ) {}

  /**
   * A picture somebody took, against a grow or a space and never against a
   * device: a phone is not hardware this cloud knows, and the grow is what the
   * picture is of.
   *
   * It is uploaded on its own rather than inside the entry, because a photo
   * entry is written the instant the shutter closes and the bytes take as long
   * as the connection takes. The entry that carries it names it in `mediaIds`
   * afterwards; a picture that never reaches one is removed by the daily sweep.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'kind'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'The picture, in whatever format the phone took it.' },
        kind: { type: 'string', enum: [...uploadMediaKind.options] },
        growId: { type: 'string' },
        spaceId: { type: 'string' },
        capturedAt: { type: 'string', format: 'date-time', description: 'When it was taken. Defaults to now.' },
        rotate: { type: 'string', enum: ['0', '90', '180', '270'], description: 'Degrees to turn it clockwise after its EXIF orientation.' },
      },
    },
  })
  @ApiOperation({ summary: 'Upload a picture for the diary' })
  @V1Answer(mediaShape, { status: HttpStatus.CREATED })
  public async upload(@Caller() ctx: AccessContext, @Body() body: Record<string, unknown>): Promise<Media> {
    const bytes = fileOf(body);
    const upload = parseUpload(body);

    // A photo belongs to whatever it is of, and writing to that is logging. An
    // avatar belongs to the account that is uploading it and to nothing else.
    if (upload.kind === 'photo') {
      if (!upload.growId && !upload.spaceId) {
        throw badRequest('photo_about_nothing', 'A photo is of a grow or of a space.', [
          { field: 'growId', code: 'required', detail: 'Name a growId or a spaceId.' },
        ]);
      }
      if (upload.growId) await this.access.require(ctx, subjectRef('grow', upload.growId), 'log');
      if (upload.spaceId) {
        await this.access.require(ctx, subjectRef('space', upload.spaceId), 'log');
        // The line that would carry it is refused on an ended place, and so is the picture.
        await refuseEndedId(this.spaces, upload.spaceId);
      }
    }

    const stored = await this.presentation.asStoredJpeg(bytes, Number(upload.rotate ?? 0)).catch(() => {
      throw unprocessable('not_a_picture', 'That file could not be read as a picture.');
    });

    return this.media.serialise(
      await this.media.storeBytes(
        {
          kind: upload.kind,
          mime: 'image/jpeg',
          growId: upload.kind === 'photo' ? (upload.growId ?? null) : null,
          spaceId: upload.kind === 'photo' ? (upload.spaceId ?? null) : null,
          uploadedBy: ctx.userId,
          capturedAt: upload.capturedAt ? new Date(upload.capturedAt) : new Date(),
        },
        stored,
      ),
    );
  }

  /**
   * The grant decides how much of the row goes out as well as whether it goes
   * out at all: a reader the diary tells nothing about the tent or the author
   * must not be told either by the picture hanging off that same line.
   */
  @Get(':id')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'media')
  @ApiOperation({ summary: 'What is known about one picture or film', ...PICTURE_READ_OPERATION })
  @V1Answer(mediaShape)
  public async read(@Param('id') id: string, @Req() request: FastifyRequest): Promise<Media> {
    const row = await this.require(id, request);

    return this.media.serialise(row, (request as AccessRequest).grant?.redacted === true);
  }

  @Get(':id/content')
  @UseGuards(OptionalSessionGuard, AccessGuard)
  @Requires('view', 'media')
  @ApiOperation({ summary: 'The bytes of a picture or film', ...PICTURE_READ_OPERATION })
  @ApiPictureBytes()
  public async content(
    @Param('id') id: string,
    @V1Query(pictureSizeQuery) query: z.infer<typeof pictureSizeQuery>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const media = await this.require(id, request);
    const redacted = (request as AccessRequest).grant?.redacted === true;
    return this.delivery.deliver(request, reply, media, renderSizeOf(query), redacted);
  }

  /** The link an export is downloaded by: its content address with this token as `?token=`. */
  @Post(':id/downloads')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'media')
  @ApiOperation({ summary: 'A short-lived token to download one file with, as `token` in the query of its content' })
  @V1Answer(authToken, { status: HttpStatus.CREATED })
  public async download(@Param('id') id: string, @Req() request: AuthenticatedRequest): Promise<AuthToken> {
    refuseApiToken(request.auth!, isAccountExport(await this.media.byId(id)), 'Reading an account export');
    return this.tokens.downloadToken(request.auth!, id);
  }

  /**
   * Deleting one's own photo is logging; deleting somebody else's is managing -
   * the same rule the diary entry that carries it is edited by.
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Delete a picture' })
  @ApiNoContentResponse({ description: 'The picture is gone, and so are its bytes.' })
  public async remove(@Param('id') id: string, @Caller() ctx: AccessContext): Promise<void> {
    // Which grow or camera it belongs to is only known after the lookup, so the
    // decision cannot be a guard on this route.
    const media = await this.media.byId(id);
    if (!media) throw notFound('media_not_found', 'There is no picture with that id.');

    await this.access.require(ctx, subjectRef('media', id), needToEditEntry(ctx, media.uploadedBy));

    // A camera's still is deleted as the camera page deletes it: the films holding it are made again without it.
    const camera = media.kind === 'still' && media.cameraId ? await this.cameras.byId(media.cameraId) : null;
    if (!camera) return this.media.delete(id);

    const { kept } = await this.deletion.delete(camera, { ids: [id] });
    if (kept.length > 0) throw conflict('held_by_diary', 'A diary line or a grow´s cover holds this picture. Take it out there first.');
  }

  /**
   * The row, and whether this credential may have it at all.
   *
   * An export is a `media` row like any other and is served by this route on
   * purpose - that is the decision that let a zip need no collection and no
   * lifecycle of its own. What it is not is a picture. The query token this
   * route accepts exists because an `<img>` cannot set a header; it is minted
   * for thirty days and it lives in a URL, which lands in download history, in
   * the clipboard when somebody copies the link, and in every proxy log on the
   * way. That is a fair trade for a still of a tent and no trade at all for a
   * file holding the account's address, every diary line it ever wrote, the
   * handles of everybody it shares with, and every device's whole climate.
   *
   * So an export is handed over to a session, to an API token - which reads
   * all of that anyway -, and to the token either asks for to download this one
   * file within minutes (`downloads`). It is refused
   * as missing rather than as forbidden, in the same words an unknown id gets,
   * because a refusal that said "that one exists but not like this" would tell
   * a stranger holding a leaked URL that there is something there to go after.
   */
  private async require(id: string, request: FastifyRequest): Promise<MediaDocument> {
    const media = await this.media.byId(id);
    if (!media) throw notFound('media_not_found', 'There is no picture with that id.');

    const { authTokenType } = request as AuthenticatedRequest;
    if (media.kind === 'export' && authTokenType !== 'user' && authTokenType !== 'api' && authTokenType !== 'download') {
      throw notFound('media_not_found', 'There is no picture with that id.');
    }
    refuseApiToken((request as AuthenticatedRequest).auth ?? {}, isAccountExport(media), 'Reading an account export');

    if (await this.takenOutsideTheirWindow((request as AccessRequest).grant, media)) {
      throw notFound('media_not_found', 'There is no picture with that id.');
    }

    return media;
  }

  /**
   * Whether the shutter closed outside the window this reader was granted.
   *
   * A grant reaches the tent the camera hangs in and the grow the diary is of,
   * not each of the thousands of pictures hanging off either, and what let a
   * link reach one at all is a question about the grow's life and never about
   * the link's fortnight. So a link sent two weeks of a run served the whole run
   * by id, and narrowing a link afterwards, which is what `PATCH
   * /share-links/{id}` exists for, took back the listing and left every picture
   * the holder had already written down. The diary's own by-id route closed the
   * same hole for the same reason, and `pictureOutsideRange` is now the one
   * statement of which pictures a window reaches - a still, the film built from
   * stills, and the photo a dated diary line carries.
   *
   * What a window still does not narrow is the two pictures a grow is told
   * under. A cover picked in week twelve is what the diary looks like on every
   * page of it, the page a link sent week three opens on included, so it is
   * asked for by name rather than found by date.
   */
  private async takenOutsideTheirWindow(grant: Grant | undefined, media: MediaDocument): Promise<boolean> {
    if (!grant || !pictureOutsideRange(media, clampRange(grant))) return false;

    return !(await this.media.isAGrowsOwnPicture(media.id));
  }
}

/**
 * The bytes off the multipart body. Fastify attaches a file field as a buffer
 * and every other field as a string, so the picture is whichever field is one -
 * `file` by name, and `image` because that is what the old route called it.
 */
const fileOf = (body: Record<string, unknown>): Buffer => {
  const file = body?.file ?? body?.image;
  if (!Buffer.isBuffer(file) || file.length === 0) {
    throw badRequest('file_missing', 'The picture is sent as a file field named `file`.', [
      { field: 'file', code: 'required', detail: 'No file field arrived with the request.' },
    ]);
  }

  return file;
};

/** Everything beside the bytes, checked against the contract rather than read field by field. */
const parseUpload = (body: Record<string, unknown>): MediaUpload => {
  const { file: _file, image: _image, ...fields } = body ?? {};
  const parsed = mediaUpload.safeParse(fields);

  if (!parsed.success) {
    throw badRequest('validation_failed', 'The fields beside the picture do not match what this route accepts.', problemErrorsOf(parsed.error));
  }

  return parsed.data;
};

/**
 * The account export carries the account's settings, webhook targets and headers included, which outlive any token:
 * a session builds and reads it, an API token does not (ADR 0008). A grow's export carries none of them.
 */
const isAccountExport = (media: MediaDocument | null): boolean => media?.kind === 'export' && media.exportJob?.scope === 'account';
