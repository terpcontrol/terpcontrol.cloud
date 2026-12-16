import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { ShareLinkDocument } from '@database/schemas/v1/share-links.schema';

/**
 * Whether strangers see the stills of the cameras in a place or around a grow: a public grow that shows its
 * cameras, or a share link that carries them. Public pages judge a still by where its camera hangs now and where
 * the grow stood when it was taken, so moving a camera into such a place, or rewriting where such a grow stood,
 * publishes stills that were never published - for an API token that is refused (ADR 0008).
 */
@Injectable()
export class CameraPublicationService {
  constructor(
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.shareLink) private readonly shareLinks: Model<ShareLinkDocument>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
  ) {}

  /** Whether moving this device into the place shows strangers the stills of a camera it carries, which moves with it. */
  public async deviceInPlace(deviceId: string, spaceId: string): Promise<boolean> {
    if ((await this.cameras.exists({ deviceId, removedAt: null })) === null) return false;
    return this.inPlace(spaceId);
  }

  /** Whether a stranger is shown, now or later, the stills of a camera hanging in this place. */
  public async inPlace(spaceId: string): Promise<boolean> {
    const grows = await this.grows
      .find({ 'placements.spaceId': spaceId }, { id: 1, visibility: 1, publicCameras: 1 })
      .lean<Pick<GrowDocument, 'id' | 'visibility' | 'publicCameras'>[]>();
    if (grows.some(showsItsCameras)) return true;

    return this.linked([
      { 'subject.type': 'space', 'subject.id': spaceId },
      { 'subject.type': 'grow', 'subject.id': { $in: grows.map(grow => grow.id) } },
    ]);
  }

  /** Whether a stranger is shown the stills of the cameras where this grow stood. */
  public async ofGrow(grow: Pick<GrowDocument, 'id' | 'visibility' | 'publicCameras' | 'placements'>): Promise<boolean> {
    if (showsItsCameras(grow)) return true;
    const spaceIds = grow.placements.map(placement => placement.spaceId).filter((id): id is string => id !== null);

    return this.linked([
      { 'subject.type': 'grow', 'subject.id': grow.id },
      { 'subject.type': 'space', 'subject.id': { $in: spaceIds } },
    ]);
  }

  /** A link that still opens and carries cameras, on any of these subjects. */
  private async linked(subjects: Record<string, unknown>[]): Promise<boolean> {
    const now = new Date();
    const found = await this.shareLinks.exists({
      includeCameras: true,
      revokedAt: null,
      $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }, { $or: subjects }],
    });
    return found !== null;
  }
}

const showsItsCameras = (grow: Pick<GrowDocument, 'visibility' | 'publicCameras'>): boolean =>
  grow.visibility === 'public' && grow.publicCameras !== false;
