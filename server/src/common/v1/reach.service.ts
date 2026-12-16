import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { ShareLinkDocument } from '@database/schemas/v1/share-links.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';

/**
 * Who reaches what an API token moves, so that a token moves nothing where it reaches further than before (ADR 0008).
 * Two questions: whether somebody beside the owner - a member, or the holder of an open share link - is let in by the
 * new place; and whether strangers see the stills of the cameras in a place or around a grow, through a public grow
 * that shows its cameras or a share link that carries them. Public pages judge a still by where its camera hangs now
 * and where the grow stood when it was taken, so moving a camera into such a place, or rewriting where such a grow
 * stood, publishes stills that were never published.
 */
@Injectable()
export class ReachService {
  constructor(
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.shareLink) private readonly shareLinks: Model<ShareLinkDocument>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
  ) {}

  /**
   * Whether moving something from these places into that one lets in somebody who could not see it before: a member,
   * or the holder of an open share link, of the new place or the room it stands in. A member keeps what they were let
   * into after the token that let them in is revoked, and a member who may manage it may also send a camera's or a
   * socket's stored login wherever they like - so a token moves nothing anywhere that widens who reaches it.
   */
  public async widens(from: readonly (string | null)[], to: string): Promise<boolean> {
    const before = await this.reachOf(from.filter((id): id is string => id !== null));
    const after = await this.reachOf([to]);
    return [...after].some(who => !before.has(who));
  }

  /** Everybody a place lets in beside its owner: its members and its open links, and those of the room it stands in. */
  private async reachOf(spaceIds: string[]): Promise<Set<string>> {
    if (spaceIds.length === 0) return new Set();
    const ids = await this.withRooms(spaceIds);
    const now = new Date();
    const [members, links] = await Promise.all([
      this.memberships.find({ spaceId: { $in: ids } }, { userId: 1 }).lean<Pick<MembershipDocument, 'userId'>[]>(),
      this.shareLinks
        .find(
          { 'subject.type': 'space', 'subject.id': { $in: ids }, revokedAt: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
          { id: 1 },
        )
        .lean<Pick<ShareLinkDocument, 'id'>[]>(),
    ]);
    return new Set([...members.map(row => `member:${row.userId}`), ...links.map(link => `link:${link.id}`)]);
  }

  /**
   * Whether moving this device into the place shows strangers the stills of a camera it carries, which moves with it -
   * and of the camera it reports, whose row this account buried: the next report brings that row back where the device
   * stands, with every still it took (`HardwareReportService`).
   */
  public async deviceInPlace(deviceId: string, spaceId: string): Promise<boolean> {
    const device = await this.devices.findOne({ id: deviceId }, { ownerId: 1, 'state.hardware': 1 }).lean<StoredDevice | null>();
    const reported = (device?.state?.hardware?.webcam_did ?? '').trim();
    const carries = await this.cameras.exists({
      $or: [
        { deviceId, removedAt: null },
        ...(reported && reported !== 'none' && device?.ownerId
          ? [{ kind: 'terpcam_controller' as const, ownerId: device.ownerId, did: reported, removedAt: { $ne: null } }]
          : []),
      ],
    });
    return carries !== null && this.inPlace(spaceId);
  }

  /** Whether any camera, standing or removed, is filed under this place: a removed one's stills are still shown by it. */
  public async anyCameraIn(spaceId: string): Promise<boolean> {
    return (await this.cameras.exists({ spaceId })) !== null;
  }

  /** Whether an open share link with cameras is on this room, which reaches every place in it. */
  public async roomLinked(roomId: string): Promise<boolean> {
    return this.linked([{ 'subject.type': 'space', 'subject.id': roomId }]);
  }

  /** Whether a stranger is shown, now or later, the stills of a camera hanging in this place. */
  public async inPlace(spaceId: string): Promise<boolean> {
    const grows = await this.grows
      .find({ 'placements.spaceId': spaceId }, { id: 1, visibility: 1, publicCameras: 1 })
      .lean<Pick<GrowDocument, 'id' | 'visibility' | 'publicCameras'>[]>();
    if (grows.some(showsItsCameras)) return true;

    // A link on the room a place stands in reaches the place too (`AccessService`).
    return this.linked([
      { 'subject.type': 'space', 'subject.id': { $in: await this.withRooms([spaceId]) } },
      { 'subject.type': 'grow', 'subject.id': { $in: grows.map(grow => grow.id) } },
    ]);
  }

  /** Whether a stranger is shown the stills of the cameras where this grow stood. */
  public async ofGrow(grow: Pick<GrowDocument, 'id' | 'visibility' | 'publicCameras' | 'placements'>): Promise<boolean> {
    if (showsItsCameras(grow)) return true;
    const spaceIds = grow.placements.map(placement => placement.spaceId).filter((id): id is string => id !== null);

    return this.linked([
      { 'subject.type': 'grow', 'subject.id': grow.id },
      { 'subject.type': 'space', 'subject.id': { $in: await this.withRooms(spaceIds) } },
    ]);
  }

  /** These places and the rooms they stand in. */
  private async withRooms(spaceIds: string[]): Promise<string[]> {
    const rooms = await this.spaces.find({ id: { $in: spaceIds }, roomId: { $ne: null } }, { roomId: 1 }).lean<Pick<SpaceDocument, 'roomId'>[]>();
    return [...spaceIds, ...rooms.map(space => space.roomId).filter((id): id is string => id !== null)];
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
