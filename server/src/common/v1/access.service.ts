import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MemberRole } from '@fg2/shared-types/v1';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ShareLinkDocument } from '@database/schemas/v1/share-links.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { AccessContext, AccessRange, Grant, Grantee, Need, ResolvedSubject, SubjectRef, SubjectType } from './access.types';
import { PlacedCamera, placesShownBy, shotsOf, staysOf } from './camera-placements';
import { readsFromOf } from './device-placements';
import { Eyes, livedStays, seenGrows, showsGrow } from './grow-sight';
import { LineModels, LineReader, seenLines, withoutHidden } from './line-sight';
import { forbidden, notFound } from './problem';
import { overlapsRange, stillValid } from './range';

/**
 * One function decides every request: `access(ctx, subject, need)`.
 *
 * Whatever the request is about is resolved to the same handful of facts - who
 * owns it, which spaces it is in, whether it belongs to a public grow - and the
 * decision is then the same for all of them.
 * Routes declare the need; nothing else about a caller is consulted anywhere.
 *
 * The answer is not a yes but a `Grant`: what a reader is allowed to see is as
 * much part of the decision as whether they may look at all, so the window every
 * read clamps to, whose privacy settings apply and whether camera pictures are
 * part of the answer ride back with it.
 */

const OPEN: AccessRange = { startsAt: null, endsAt: null };

/** What a refusal says was wanted, in words rather than in the name of the need. */
const REFUSED: Readonly<Record<Need, string>> = { own: 'owned', manage: 'managed', log: 'written to', view: 'read' };

/** What editing an entry needs: one's own is `log`, anybody else's is `manage`. */
export const needToEditEntry = (ctx: AccessContext, authorId: string | null): Need =>
  !ctx.isDemo && ctx.userId !== null && ctx.userId === authorId ? 'log' : 'manage';

/** Whether somebody else wrote it; one whose writer has left has no author any more and is still theirs. A machine's line is nobody's. */
export const writtenByAnother = (ctx: AccessContext, entry: Pick<EntryDocument, 'authorId' | 'source'>): boolean =>
  entry.authorId !== ctx.userId && (entry.authorId !== null || entry.source === 'human');

/** The owner of a place runs a guest's grow in it and deletes nothing of it that somebody else put there (Chris, 2026-12-22). */
export const refuseTheHost = (grant: Pick<Grant, 'asHost'>): void => {
  if (grant.asHost)
    throw forbidden('not_yours_to_delete', 'It belongs to a grow somebody else runs in your place: change it, but only they may delete it.');
};

/** What a read asks for beyond the ordinary: `throughGrow` is a place's read that can tell one grow's part of it, so that a link on the grow may reach it. */
export interface Reach {
  throughGrow?: boolean;
}

@Injectable()
export class AccessService {
  constructor(
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.plant) private readonly plants: Model<PlantDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
    @InjectModel(MODEL_V1.shareLink) private readonly shareLinks: Model<ShareLinkDocument>,
  ) {}

  /** The decision itself. `null` is a refusal, and so is a subject that does not exist. */
  public async access(ctx: AccessContext, ref: SubjectRef, need: Need, { throughGrow = false }: Reach = {}): Promise<Grant | null> {
    const subject = await this.resolve(ref, need);
    return subject ? this.decide(ctx, subject, need, throughGrow) : null;
  }

  /**
   * The same decision as a demand. A caller who may not even look at the thing
   * is told it is not there, so that a refusal never reports whether something
   * exists to somebody who is not allowed to know.
   */
  public async require(ctx: AccessContext, ref: SubjectRef, need: Need, reach: Reach = {}): Promise<Grant> {
    const grant = await this.access(ctx, ref, need, reach);
    if (grant) return grant;

    const visible = need === 'view' ? null : await this.access(ctx, ref, 'view');
    throw visible
      ? forbidden('insufficient_access', `This ${ref.type} may be read but not ${REFUSED[need]} by you.`)
      : notFound(`${ref.type}_not_found`, `There is no ${ref.type} with that id.`);
  }

  /**
   * The grows with their stays narrowed to what these eyes may see of the places (`grow-sight.ts`): the other half of
   * the decision for a grow, which says which grow is read and not how much of somebody else's place comes with it.
   */
  public async seen<T extends Pick<GrowDocument, 'ownerId' | 'placements'> & Partial<GrowDocument>>(grows: readonly T[], eyes: Eyes): Promise<T[]> {
    const seen = await seenGrows(this.sight, grows, eyes);
    return typeof eyes === 'string' ? withoutHidden(this.sight, seen, eyes) : seen;
  }

  /** The lines of grows as the reader of this grant may read them (`line-sight.ts`): what `seen` is for the grows. */
  public seenLines(lines: readonly EntryDocument[], grant: LineReader): Promise<EntryDocument[]> {
    return seenLines(this.sight, lines, grant);
  }

  private get sight(): LineModels {
    return { spaces: this.spaces, memberships: this.memberships, grows: this.grows, devices: this.devices, cameras: this.cameras, media: this.media };
  }

  // -------------------------------------------------------------------------
  // The decision
  // -------------------------------------------------------------------------

  private async decide(ctx: AccessContext, subject: ResolvedSubject, need: Need, throughGrow: boolean): Promise<Grant | null> {
    if (ctx.isAdmin) return this.grant(subject, need, 'admin');

    if (ctx.isDemo) {
      if (need === 'view' && (await this.inTheDemo(ctx, subject)))
        return { ...this.grant(subject, need, 'demo'), tourOf: ctx.demoOwnerId!, seesAs: ctx.demoOwnerId };
      // A demo session is a tour and not an account, so it is nobody's owner and
      // nobody's member - but it may still open a public page or a link.
    }

    const userId = ctx.isDemo ? null : ctx.userId;

    if (userId !== null && subject.ownerId === userId) return { ...this.grant(subject, need, 'owner'), seesAs: userId };

    if (userId !== null && subject.spaceIds.length > 0) {
      const asked = [...subject.spaceIds, ...(subject.stood ?? []).flatMap(one => one.spaceIds)];
      const [roles, theirs] = await Promise.all([this.rolesIn(userId, asked), this.ownedAmong(userId, asked)]);
      // Whose place it stands in is no membership row, and runs what a guest has there as a managing member runs what the
      // owner has.
      for (const spaceId of theirs) roles.set(spaceId, 'can_manage');
      const asHost = subject.spaceIds.some(spaceId => theirs.includes(spaceId));
      const role = roleOver(roles, placesShown(subject));
      // A member logs and reads; managing takes the second role, and owning is
      // never a membership.
      if (role !== null) {
        return allows(role, need)
          ? {
              ...this.grant(subject, need, 'member', spaceId => allows(roles.get(spaceId), need)),
              seesAs: userId,
              ...(asHost ? { asHost } : {}),
            }
          : null;
      }
    }

    if (need !== 'view') return null;

    // Somebody whose access to the place ended keeps the pictures of what their grow saw there until then.
    if (userId !== null && subject.witnesses.includes(userId)) return { ...this.grant(subject, need, 'member'), seesAs: userId };

    if (subject.isPublic) return this.grant(subject, need, 'public');

    const covered = await this.coveringLink(ctx, subject, throughGrow);
    if (!covered) return null;

    const { link, range } = covered;
    return { ...this.grant(subject, need, 'share', spaceId => spaceId === link.subject.id, link, range), ...(await this.reachOf(link, subject)) };
  }

  /**
   * Whether the demo shows it: what the demo account owns, and a running grow
   * standing in one of its places, whoever grows it - the place's Start shows that
   * grow, and its page and curves have to open as well (Chris, 2026-10-17). An
   * export is the account's whole record in one file and no part of any tour.
   */
  private async inTheDemo(ctx: AccessContext, subject: ResolvedSubject): Promise<boolean> {
    if (ctx.demoOwnerId === null || subject.personal) return false;
    if (subject.ownerId === ctx.demoOwnerId) return true;

    return (
      subject.standsIn.length > 0 &&
      (await this.spaces.exists({ id: { $in: subject.standsIn }, ownerId: ctx.demoOwnerId, archivedAt: null })) !== null
    );
  }

  /** `holds` says which places a member or a link holds, which is what a camera's pictures are narrowed to. */
  private grant(
    subject: ResolvedSubject,
    need: Need,
    grantee: Grantee,
    holds?: (spaceId: string) => boolean,
    link?: ShareLinkDocument,
    range?: AccessRange,
  ): Grant {
    const full = grantee === 'admin' || grantee === 'owner' || grantee === 'member';

    return {
      need,
      subject: subject.ref,
      grantee,
      range: link ? (range ?? { startsAt: link.range.startsAt, endsAt: link.range.endsAt }) : (this.rangeOf(subject, grantee) ?? OPEN),
      privacyOwnerId: subject.ownerId,
      redacted: !full,
      includeCameras: link ? link.includeCameras : grantee === 'public' ? subject.publicCameras : true,
      ...(link ? { linkOn: link.subject.type } : {}),
      ...(holds && subject.stood ? { stays: subject.stood.filter(one => one.spaceIds.some(holds)).map(one => one.stay) } : {}),
      ...(link?.subject.type === 'space' ? { linkTo: link.subject.id } : {}),
    };
  }

  /**
   * What a link reaches besides its window. One on a grow is the grow's owner's, and a place it reaches is told as
   * that grow's alone; one on a place is the place's owner's, who sees every grow standing there.
   */
  private async reachOf(link: ShareLinkDocument, subject: ResolvedSubject): Promise<Pick<Grant, 'onlyGrow' | 'seesAs'>> {
    if (link.subject.type === 'grow') return subject.ref.type === 'space' ? { onlyGrow: link.subject.id } : {};
    if (subject.growIds.length === 0) return {};

    const place = await this.spaces.findOne({ id: link.subject.id }, { ownerId: 1 }).lean<Pick<SpaceDocument, 'ownerId'>>();
    return { seesAs: place?.ownerId ?? null };
  }

  /** A public grow is readable for as long as it ran, and no further. */
  private rangeOf(subject: ResolvedSubject, grantee: Grantee): AccessRange | null {
    return grantee === 'public' ? subject.publicRange : null;
  }

  /** Which of these places are somebody's own. */
  private async ownedAmong(userId: string, spaceIds: string[]): Promise<string[]> {
    const rows = await this.spaces.find({ id: { $in: [...new Set(spaceIds)] }, ownerId: userId }, { id: 1 }).lean<Pick<SpaceDocument, 'id'>[]>();
    return rows.map(row => row.id);
  }

  private async rolesIn(userId: string, spaceIds: string[]): Promise<Map<string, MemberRole>> {
    const rows = await this.memberships.find({ userId, spaceId: { $in: [...new Set(spaceIds)] } }, { spaceId: 1, role: 1 }).lean();
    return new Map(rows.map(row => [row.spaceId, row.role]));
  }

  /**
   * The link the request came in on, when it is still valid and reaches this
   * subject, with the window it reaches it over. A link on a grow covers the
   * grow and everything that names it, and never the place around it (Chris,
   * 2026-12-22) - only the read that asks for it, a place's Verlauf, is answered
   * for a stretch of days the grow stood there (`stayInside`), and tells that
   * grow's part alone (`onlyGrow`); a link on a space covers whatever stands in
   * that space.
   */
  private async coveringLink(
    ctx: AccessContext,
    subject: ResolvedSubject,
    throughGrow: boolean,
  ): Promise<{ link: ShareLinkDocument; range: AccessRange } | null> {
    if (!ctx.shareToken) return null;

    const link = await this.shareLinks.findOne({ token: ctx.shareToken }).lean();
    if (!link || !stillValid(link)) return null;

    if (link.subject.type === 'grow' && subject.ref.type === 'space') {
      if (!throughGrow || link.kind !== 'view') return null;
      const grow = await this.grows.findOne({ id: link.subject.id }, { ownerId: 1, placements: 1, endedAt: 1 }).lean<StayedGrow>();
      const [seen] = grow ? await this.seen([grow], null) : [];
      const stay = seen ? stayInside(livedStays(seen), subject.ref.id, link.range) : null;
      return stay ? { link, range: stay } : null;
    }

    const covers =
      link.subject.type === 'grow' ? subject.growIds.includes(link.subject.id) : placesShown(subject).every(ids => ids.includes(link.subject.id));
    if (!covers) return null;

    // A grow that stood in the tent only before or after the link's window is
    // not what the link shows: a reader whose fortnight closed in March is not
    // told which grow moved in afterwards.
    if (link.subject.type === 'space' && subject.stays && !subject.stays.some(stay => this.stayedInside(stay, link.subject.id, link.range))) {
      return null;
    }

    // A public-page link is the public address in a form that can be sent, and
    // is permanent only for as long as the page is: making a grow private is
    // the act that takes it back, and a token that still answered afterwards
    // would leave every link ever sent out standing. The other kind is a
    // read-only view, which never claimed to be the public page and stands on
    // its own window and expiry.
    if (link.kind === 'public_page' && !subject.isPublic) return null;

    // Pictures are the one thing a link does not carry unless it was made to.
    return subject.ofACamera && !link.includeCameras ? null : { link, range: { startsAt: link.range.startsAt, endsAt: link.range.endsAt } };
  }

  private stayedInside(stay: NonNullable<ResolvedSubject['stays']>[number], spaceId: string, range: AccessRange): boolean {
    return stay.spaceIds.includes(spaceId) && overlapsRange(range, stay.startedAt, stay.endedAt ?? new Date());
  }

  // -------------------------------------------------------------------------
  // Resolution: every subject down to the same facts
  // -------------------------------------------------------------------------

  private async resolve(ref: SubjectRef, need: Need): Promise<ResolvedSubject | null> {
    switch (ref.type) {
      case 'space':
        return this.ofSpace(ref, ref.id);
      case 'grow':
        return this.ofGrow(ref, ref.id, need);
      case 'plant': {
        const plant = await this.plants.findOne({ id: ref.id }, { growId: 1 }).lean();
        return plant ? this.ofGrow(ref, plant.growId, need) : null;
      }
      case 'device':
        return this.ofDevice(ref, ref.id);
      case 'camera':
        return this.ofCamera(ref, ref.id);
      case 'entry': {
        const entry = await this.entries.findOne({ id: ref.id }).lean();
        if (!entry) return null;

        const subject = await this.ofAttachment(ref, need, entry.growId, entry.spaceId, entry.deviceId, null, entry.occurredAt);
        return { ...subject, authorId: entry.authorId };
      }
      case 'media': {
        const picture = await this.media.findOne({ id: ref.id }).lean();
        if (!picture) return null;

        // An export is the one file that belongs to a person rather than to
        // something people share: it is everything the account can see, in one
        // zip, so it hangs off nobody's grow and nobody's space. Whoever asked
        // for it owns it, and to everybody else - a member, a link, a public
        // reader - it is not there at all.
        if (picture.kind === 'export') return { ...this.blank(ref), ownerId: picture.uploadedBy, personal: true };
        // An avatar hangs on nothing either; where it is shown beside a handle, the public page decides that for itself.
        if (picture.kind === 'avatar') return { ...this.blank(ref), ownerId: picture.uploadedBy };

        const subject = await this.ofAttachment(ref, need, picture.growId, picture.spaceId, null, picture);
        return { ...subject, ofACamera: picture.cameraId !== null };
      }
    }
  }

  /**
   * An entry and a picture belong to whatever they name, in this order: the grow
   * they are about, else the space they happened in, else the device or the
   * camera that recorded them. Each is an owner and a set of spaces, and a grow
   * is also what makes them public.
   */
  private async ofAttachment(
    ref: SubjectRef,
    need: Need,
    growId: string | null,
    spaceId: string | null,
    deviceId: string | null,
    picture: MediaDocument | null = null,
    happenedAt: Date | null = null,
  ): Promise<ResolvedSubject> {
    if (growId !== null) {
      const grow = await this.ofGrow(ref, growId, need);
      if (grow) return { ...grow, stays: null, spaceIds: [...new Set([...grow.spaceIds, ...(await this.widen([spaceId]))])] };
    }

    if (spaceId !== null) {
      const space = await this.ofSpace(ref, spaceId);
      if (space) return space;
    }

    if (deviceId !== null) {
      const device = await this.ofDevice(ref, deviceId, happenedAt);
      if (device) return device;
    }

    if (picture?.cameraId) {
      const taken = await this.ofCameraPicture(ref, picture.cameraId, picture);
      if (taken) return taken;
    }

    // Attached to nothing that still exists: nobody's but an admin's.
    return this.blank(ref);
  }

  /** A device, or - with the instant it happened - a line about it, which is not its holder's from before they held it. */
  private async ofDevice(ref: SubjectRef, id: string, happenedAt: Date | null = null): Promise<ResolvedSubject | null> {
    const device = await this.devices.findOne({ id }, { ownerId: 1, spaceId: 1, 'state.claimedAt': 1, 'state.readsFrom': 1, placements: 1 }).lean();
    const from = device && happenedAt ? readsFromOf(device) : null;
    if (from && happenedAt! < from) return null;

    return device ? { ...(await this.inSpaces(ref, device.spaceId)), ownerId: device.ownerId } : null;
  }

  /** A camera belongs to the place it stands in now; how long it stood where says what of its pictures a reader has. */
  private async ofCamera(ref: SubjectRef, id: string): Promise<ResolvedSubject | null> {
    const camera = await this.cameras.findOne({ id }, { ownerId: 1, spaceId: 1, placements: 1 }).lean();
    if (!camera) return null;

    const stays = staysOf(camera);
    const rooms = await this.roomsOf([camera.spaceId, ...stays.map(stay => stay.spaceId)].filter(spaceId => spaceId !== null));
    const around = (spaceId: string | null): string[] => (spaceId === null ? [] : (rooms.get(spaceId) ?? [spaceId]));

    return {
      ...this.blank(ref),
      spaceIds: around(camera.spaceId),
      ownerId: camera.ownerId,
      ofACamera: true,
      stood: stays.map(stay => ({ spaceIds: around(stay.spaceId), stay })),
    };
  }

  /**
   * A picture belongs to the place its camera stood in when the shutter closed, wherever the camera went since; a film
   * to every place it shows.
   */
  private async ofCameraPicture(ref: SubjectRef, cameraId: string, picture: Taken): Promise<ResolvedSubject | null> {
    const camera = await this.cameras.findOne({ id: cameraId }, { ownerId: 1, spaceId: 1, placements: 1 }).lean();
    if (!camera) return null;

    const places = placesShownBy(camera, picture);
    const [shows, shown] = await Promise.all([Promise.all(places.map(spaceId => this.widen([spaceId]))), this.growsShown(camera, picture)]);

    return {
      ...this.blank(ref),
      spaceIds: [...new Set(shows.flat())],
      shows,
      ownerId: camera.ownerId,
      ofACamera: true,
      // A still names no grow: it belongs to the camera that took it. What
      // it is a picture of is whatever stood in front of that camera when
      // the shutter closed - which is what a link onto that grow was made
      // to show, and without it a link that includes cameras reaches none
      // of the pictures its own diary point at. It makes no picture
      // public: a grow read through its own address is granted `view` by
      // being public, and a camera never is, so a still is still refused to
      // anybody who does not hold a link that carries cameras.
      growIds: shown.map(grow => grow.id),
      witnesses: shown.map(grow => grow.ownerId),
    };
  }

  private async ofSpace(ref: SubjectRef, id: string): Promise<ResolvedSubject | null> {
    const space = await this.spaces.findOne({ id }, { ownerId: 1, roomId: 1 }).lean();
    if (!space) return null;

    return {
      ...this.blank(ref),
      ownerId: space.ownerId,
      // Its own membership, and the one on the room it stands in.
      spaceIds: space.roomId ? [id, space.roomId] : [id],
    };
  }

  /**
   * A grow's spaces are all its placements for `view` and only the open ones for
   * `log` and `manage`: somebody who may log in a tent may log in the grow that
   * stands there now, and may still read the one that stood there in spring.
   */
  private async ofGrow(ref: SubjectRef, id: string, need: Need): Promise<ResolvedSubject | null> {
    const grow = await this.grows
      .findOne({ id }, { id: 1, ownerId: 1, visibility: 1, publicCameras: 1, placements: 1, startedAt: 1, endedAt: 1 })
      .lean();
    if (!grow) return null;

    const placements = (need === 'view' ? grow.placements : grow.placements.filter(placement => placement.endedAt === null)).flatMap(placement =>
      placement.spaceId === null ? [] : [{ ...placement, spaceId: placement.spaceId }],
    );
    const isPublic = grow.visibility === 'public';
    const rooms = await this.roomsOf(placements.map(placement => placement.spaceId));

    return {
      ...this.blank(ref),
      ownerId: grow.ownerId,
      isPublic,
      spaceIds: [...new Set(placements.flatMap(placement => rooms.get(placement.spaceId) ?? [placement.spaceId]))],
      growIds: [grow.id],
      // An ended grow keeps its last placement open, as the record of where it stood.
      standsIn: grow.endedAt === null ? placements.flatMap(placement => (placement.endedAt === null ? [placement.spaceId] : [])) : [],
      stays: livedStays({ endedAt: grow.endedAt, placements }).map(placement => ({
        spaceIds: rooms.get(placement.spaceId) ?? [placement.spaceId],
        startedAt: placement.startedAt,
        endedAt: placement.endedAt,
      })),
      publicRange: isPublic ? { startsAt: grow.startedAt, endsAt: grow.endedAt ?? new Date() } : null,
      publicCameras: grow.publicCameras !== false,
    };
  }

  /**
   * The grows that stood in a space at one instant. A tent holds one most of the
   * time and two while a grow is being handed over, and a picture taken then is
   * a picture of both. A film is of the grows that stood where its camera did for
   * the whole of it - and of the one whose own film it is, wherever that grow
   * stood later -, and nothing is of a grow that had ended, or whose owner no
   * longer saw the place.
   */
  private async growsShown(camera: PlacedCamera, picture: Taken): Promise<Pick<GrowDocument, 'id' | 'ownerId'>[]> {
    const shots = shotsOf(camera, picture);
    if (shots.length === 0 || shots.some(shot => shot.spaceId === null)) return [];

    const rows = await this.grows
      .find(
        { 'placements.spaceId': { $all: [...new Set(shots.map(shot => shot.spaceId))] } },
        { id: 1, ownerId: 1, placements: 1, endedAt: 1, filmMediaId: 1 },
      )
      .lean<(StayedGrow & Pick<GrowDocument, 'id' | 'filmMediaId'>)[]>();

    return (await this.seen(rows, null)).filter(grow =>
      showsGrow(livedStays(grow), grow.filmMediaId === picture.id ? [{ ...shots[0], endsAt: null }] : shots),
    );
  }

  /** Each space with the room it stands in, where it stands in one. */
  private async roomsOf(spaceIds: string[]): Promise<Map<string, string[]>> {
    if (spaceIds.length === 0) return new Map();

    const spaces = await this.spaces.find({ id: { $in: [...new Set(spaceIds)] } }, { id: 1, roomId: 1 }).lean();
    return new Map(spaces.map(space => [space.id, space.roomId ? [space.id, space.roomId] : [space.id]]));
  }

  private async inSpaces(ref: SubjectRef, spaceId: string | null): Promise<ResolvedSubject> {
    return { ...this.blank(ref), spaceIds: await this.widen([spaceId]) };
  }

  /** The spaces themselves and the rooms they stand in, because a membership on a room covers its spaces. */
  private async widen(spaceIds: (string | null)[]): Promise<string[]> {
    const named = spaceIds.filter((id): id is string => id !== null);
    const rooms = await this.roomsOf(named);

    return [...new Set(named.flatMap(id => rooms.get(id) ?? [id]))];
  }

  private blank(ref: SubjectRef): ResolvedSubject {
    return {
      ref,
      ownerId: null,
      isPublic: false,
      spaceIds: [],
      shows: null,
      stood: null,
      growIds: [],
      publicRange: null,
      publicCameras: true,
      stays: null,
      standsIn: [],
      ofACamera: false,
      witnesses: [],
      personal: false,
      authorId: null,
    };
  }
}

/** What has to be covered for a subject to be: any of its places, or - of a film - each place it shows. */
const placesShown = (subject: ResolvedSubject): string[][] => subject.shows ?? [subject.spaceIds];

/** Whether a role is enough; owning is never a membership. */
const allows = (role: MemberRole | null | undefined, need: Need): boolean => !!role && need !== 'own' && (need !== 'manage' || role === 'can_manage');

/**
 * What somebody may do across several places, each with the room around it: a membership on the room and one on the
 * space inside it are both real, and the stronger of the two is what the person has there. Nothing where one of the
 * places is not theirs.
 */
const roleOver = (roles: ReadonlyMap<string, MemberRole>, places: readonly string[][]): MemberRole | null => {
  const held = places.map(ids => ids.flatMap(id => roles.get(id) ?? []));
  if (held.some(of => of.length === 0)) return null;

  return held.every(of => of.includes('can_manage')) ? 'can_manage' : 'can_log';
};

/** A camera's picture as far as it is decided whose it is: when its shutter closed, and of a film its last frame and its places. */
type Taken = Pick<MediaDocument, 'id' | 'kind' | 'capturedAt' | 'endsAt' | 'filmedIn'>;

/** A grow as far as its stays are decided by. */
type StayedGrow = Pick<GrowDocument, 'ownerId' | 'placements' | 'endedAt'>;

/**
 * Where a link onto a grow reaches a place the grow stood in: over the stretch it
 * stood there inside the link's window, and only where that window ends - a
 * stretch of days somebody chose, from Verlauf or with both dates, whose curves
 * the link shows as a link onto a place shows its own. A link onto a running grow
 * is its diary and reaches no place, and none reaches a place before the grow
 * came or after it left.
 */
export const stayInside = (
  placements: readonly { spaceId: string | null; startedAt: Date; endedAt: Date | null }[],
  spaceId: string,
  window: AccessRange,
): AccessRange | null => {
  const end = window.endsAt;
  if (end === null) return null;

  const stays = placements.filter(stay => stay.spaceId === spaceId && overlapsRange(window, stay.startedAt, stay.endedAt ?? end));
  if (stays.length === 0) return null;

  const came = Math.min(...stays.map(stay => stay.startedAt.getTime()));
  const left = Math.max(...stays.map(stay => (stay.endedAt ?? end).getTime()));
  return {
    startsAt: new Date(Math.max(came, window.startsAt?.getTime() ?? came)),
    endsAt: new Date(Math.min(left, end.getTime())),
  };
};

/** For the routes and the guard: a subject named in one place rather than spelled out at each call. */
export const subjectRef = (type: SubjectType, id: string): SubjectRef => ({ type, id });
