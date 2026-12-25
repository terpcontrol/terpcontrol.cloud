import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type {
  FollowedGrowCard,
  GrowDiaryWeek,
  GrowPicturesPage,
  GrowReport,
  LinkCard,
  PublicAuthor,
  PublicGrowPage,
  PublicUserPage,
  SharedCurves,
  SharedResolution,
} from '@fg2/shared-types/v1';
import { growWeekOfDay, schemePlaceOf } from '@fg2/shared-types/v1-schemas';
import { AccessService, stayInside, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { isAvatarOf } from '@common/v1/avatar';
import { PlacedCamera, shotsOf } from '@common/v1/camera-placements';
import { eyesOf, livedStays, showsGrow } from '@common/v1/grow-sight';
import { CursorPage } from '@common/v1/pages';
import { clampRange, isoRange, pictureOutsideRange, storyEndsAt } from '@common/v1/range';
import { notFound } from '@common/v1/problem';
import { appConfig } from '@config/configuration';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ShareLinkDocument } from '@database/schemas/v1/share-links.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { namedLike, StoredUser } from '@database/schemas/v1/users.schema';
import { MediaService } from '../camera/media.service';
import { readingNamesOf } from '../diary/diary-entries';
import { GrowReportService } from '../diary/report.service';
import { GrowChaptersService } from '../diary/grow-chapters.service';
import { DiaryQuery, GrowDiaryService } from '../diary/grow-diary.service';
import { coveredBy, growsMoved } from '../grow/grow-moved';
import {
  NOTHING_HIDDEN,
  growUpTo,
  harvestLinesOf,
  harvestOf,
  labelOf,
  plantsUpTo,
  redactionOf,
  serialisePublicCard,
  standingOf,
  summaryOf,
} from '../grow/grow-serialiser';
import { GrowsService } from '../grow/grows.service';
import { OverviewService } from '../overview/overview.service';
import { CardCache, baseUrlOf, cardWords, growSentence, renderCard } from './link-card';
import { ShareLinksService } from './share-links.service';

/**
 * A diary read by somebody who is not in it: through the grow's own public
 * address, or through a link that was sent to them.
 *
 * The two are the same page by two keys, which is why they are built here
 * together. What differs is only the grant: a public grow is readable for as
 * long as it ran, a link for the window it carries, and a link that was not made
 * to carry pictures shows none. Everything below is built from that grant and
 * never from the caller, so a route cannot forget to clamp.
 *
 * **What a page costs.** The grow and its plants, its owner, the totals as one
 * aggregate, a few indexed reads of the pictures per phase (`GrowChaptersService`),
 * and then the newest weeks of the diary - which is where the real
 * cost is: one time-series read per week per controller. The page carries the
 * weeks the owner's own first page does, and says with a cursor that there are
 * more; the weeks before those are a page of their own, so a diary that ran a
 * year costs a reader who stops after a screenful no more than one that ran a
 * month.
 */

@Injectable()
export class PublicPagesService {
  constructor(
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.grow) private readonly growRows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.plant) private readonly plants: Model<PlantDocument>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    private readonly grows: GrowsService,
    private readonly files: MediaService,
    private readonly diary: GrowDiaryService,
    private readonly report: GrowReportService,
    private readonly chapters: GrowChaptersService,
    private readonly overview: OverviewService,
    private readonly links: ShareLinksService,
    private readonly access: AccessService,
    private readonly cards: CardCache,
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
  ) {}

  // -------------------------------------------------------------------------
  // A grow at its own address
  // -------------------------------------------------------------------------

  /**
   * The grow behind a public address, with the grant a stranger reads it
   * through. A grow that is not public is not there: a refusal would say that
   * the address is taken, which is one bit more than a stranger is owed.
   */
  public async publicGrow(ctx: AccessContext, slug: string): Promise<{ grow: GrowDocument; grant: Grant }> {
    const grow = await this.grows.bySlug(slug);
    if (!grow || grow.visibility !== 'public') throw notFound('grow_not_found', 'There is no public grow at that address.');

    return { grow, grant: await this.access.require(ctx, subjectRef('grow', grow.id), 'view') };
  }

  /**
   * The page itself. `range` is answered back because it is what everything
   * below has already been clamped to, and a reader who asks why a week is
   * missing has the window in front of them.
   */
  public async growPage(grow: GrowDocument, grant: Grant, now: Date = new Date()): Promise<PublicGrowPage> {
    const range = clampRange(grant);
    // Where the story stops for this reader. Everything the page states about
    // the grow as a whole - the day it is on, the stage it is in, whether it is
    // over - is worked out against that instant rather than now, which is what
    // `storyEndsAt` is and why the report is built the same way.
    const until = storyEndsAt(range, now);
    const seen = growUpTo(grow, until);

    const [hide, plants, harvests, owner, page, totals, zone, chapters, toldUnder] = await Promise.all([
      this.grows.redaction(grant),
      this.grows.plantsOf(grow.id),
      harvestLinesOf(this.entries, [grow.id]),
      this.ownerOf(grow.ownerId),
      this.diary.page(grow.id, grant, {}, now),
      this.report.totalsOf(grow.id, grant),
      this.grows.zoneOf(grow),
      this.chapters.read(grow.id, grant, now),
      this.chapters.toldUnder(grow, grant),
    ]);

    const stood = plantsUpTo(plants, until);
    const summary = summaryOf(seen, stood, hide, zone, until);
    const { allCut, stageGroups } = standingOf(summary, stood, hide);

    return {
      slug: grow.slug,
      // What a reader follows is the grow, and only a diary with a public page
      // of its own can be followed at all - so a link onto a private diary
      // hands over no id, exactly as it hands over no handle to look one up by.
      growId: grow.visibility === 'public' ? grow.id : null,
      name: grow.name,
      description: grow.description,
      type: grow.type,
      author: authorOf(owner),
      startedAt: grow.startedAt.toISOString(),
      endedAt: seen.endedAt?.toISOString() ?? null,
      dayNumber: summary.dayNumber,
      stage: summary.stage,
      preset: summary.preset,
      // The week of the stage rather than of the grow, because the line the
      // page draws it on names the stage: a reader told "Curing · week 32"
      // takes that for thirty-two weeks of curing. It is the same figure the
      // owner's own header states and the newest week of the diary carries,
      // worked out against the reader's window like everything else here.
      stageWeek: summary.stageWeek,
      allCut,
      stageGroups,
      plantCount: hide.counts ? null : plants.length,
      strains: [...new Set(plants.map(plant => plant.strain))],
      ...toldUnder,
      range: isoRange(range),
      includeCameras: grant.includeCameras,
      readingNames: readingNamesOf([grow])[0].readings,
      // By name whatever the counts switch says: it hides how many there are, and a line about some of them says which.
      plants: plants.map(labelOf),
      plantList: hide.counts
        ? null
        : stood.map(plant => ({
            id: plant.id,
            label: plant.label,
            strain: plant.strain,
            status: plant.status,
            stage: summary.groups.find(group => group.plantIds.includes(plant.id))?.stage ?? summary.stage,
          })),
      scheme: grow.scheme,
      // Worked out here, because it is read from the phases and which plants went through them, which no page is told -
      // and from the plants themselves, whose ids the summary above leaves out where the owner hides their number.
      schemeWeek:
        grow.scheme && seen.endedAt === null && summary.dayNumber !== null
          ? growWeekOfDay(schemePlaceOf(seen, summary.dayNumber, zone, summaryOf(seen, stood, NOTHING_HIDDEN, zone, until).headPlantIds).day)
          : null,
      chapters: chapters.items,
      films: chapters.films,
      weeks: page.items,
      weeksCursor: page.nextCursor,
      harvest: harvestOf(plants, harvests, hide, range),
      totals,
    };
  }

  /**
   * The weeks before the ones a page carried, and the weeks before those.
   *
   * It is the same read the page itself makes, by the same grant, so a week
   * reached through it is clamped exactly as a week on the page was and a long
   * diary cannot be walked into a window its reader was never given. What the
   * owner's own diary answers beside the weeks - the people its lines name,
   * the lines dated to before the grow began - is dropped here, because a
   * public diary is by one author and names nobody else.
   */
  public async weeksPage(grow: GrowDocument, grant: Grant, query: DiaryQuery, now: Date = new Date()): Promise<CursorPage<GrowDiaryWeek>> {
    const page = await this.diary.page(grow.id, grant, query, now);

    return { items: page.items, nextCursor: page.nextCursor };
  }

  /** The Bilder tab of the page, by the same grant and through the same read as the owner's. */
  public picturesPage(grow: GrowDocument, grant: Grant, query: DiaryQuery, now: Date = new Date()): Promise<GrowPicturesPage> {
    return this.diary.pictures(grow.id, grant, query, now);
  }

  /** The Bericht tab of the page, by the same grant and through the same read as the owner's. */
  public reportPage(grow: GrowDocument, grant: Grant, now: Date = new Date()): Promise<GrowReport> {
    return this.report.read(grow.id, grant, now);
  }

  // -------------------------------------------------------------------------
  // A person at their own address
  // -------------------------------------------------------------------------

  /**
   * Somebody's public diaries. The profile exists only where its owner turned it
   * on, so a handle whose owner did not is not there rather than an empty page -
   * an empty page would still confirm that the handle is taken.
   */
  public async publicUser(handle: string): Promise<{ author: StoredUser; grows: GrowDocument[] }> {
    const author = await this.users
      .findOne({ ...namedLike('handle', handle), publicProfile: true, isActive: true, deletionStartedAt: null })
      .lean<StoredUser>();
    if (!author) throw notFound('user_not_found', 'There is no public profile at that address.');

    // Newest first: a profile opens on what its author is growing now.
    const grows = await this.growRows.find({ ownerId: author.id, visibility: 'public' }).sort({ updatedAt: -1, id: -1 }).lean<GrowDocument[]>();

    return { author, grows };
  }

  public async userPage(author: StoredUser, grows: GrowDocument[], now: Date = new Date()): Promise<PublicUserPage> {
    return { author: authorOf(author), grows: await this.cardsOf(author, grows, now) };
  }

  /**
   * The same card the home screen draws for a grow somebody follows: a public
   * grow reads one way wherever it is listed.
   *
   * The cards are ordered by the same figure they are dated with, rather than by
   * the order the grows were read in: a profile opens on the diary with the
   * newest line in it, and a page whose top card is dated older than the one
   * below it would be a list sorted by something it does not show.
   */
  private async cardsOf(author: StoredUser, grows: GrowDocument[], now: Date): Promise<FollowedGrowCard[]> {
    if (grows.length === 0) return [];

    const [plants, moved] = await Promise.all([
      this.plants.find({ growId: { $in: grows.map(grow => grow.id) } }).lean<PlantDocument[]>(),
      this.access
        .seen(grows, null)
        .then(seen => growsMoved(seen, { entries: this.entries, cameras: this.cameras, devices: this.devices, media: this.media })),
    ]);
    const hide = redactionOf(true, author.privacy);

    return grows
      .map(grow =>
        serialisePublicCard(
          coveredBy(grow, moved.get(grow.id)!),
          plants.filter(plant => plant.growId === grow.id),
          author.handle,
          hide,
          moved.get(grow.id)!,
          author.preferences?.timezone || null,
          now,
        ),
      )
      .sort((one, other) => other.updatedAt.localeCompare(one.updatedAt));
  }

  // -------------------------------------------------------------------------
  // A link
  // -------------------------------------------------------------------------

  /**
   * What a token leads to. Never the link itself: the token is the reader's only
   * proof, and the link's counters, its owner and the rest of its settings are
   * none of their business.
   *
   * The decision is `access()`'s, asked as the reader who holds nothing but the
   * token - so a session that happens to own the grow reads it here exactly as
   * the person it was sent to does. The grant that comes back is then narrowed
   * by the link again, because a link onto a grow that is public anyway would
   * otherwise be granted the grow's whole life rather than its own window.
   */
  public async resolve(token: string, now: Date = new Date()): Promise<SharedResolution> {
    const { link, grant } = await this.keyOf(token, now);
    const range = clampRange(grant);

    return {
      kind: link.kind,
      range: isoRange(range),
      includeCameras: grant.includeCameras,
      expiresAt: link.expiresAt?.toISOString() ?? null,
      subject: await this.subjectOf(link, grant, now),
    };
  }

  /**
   * What a token opens, as the link it is and the grant it carries. Every route
   * a link has goes through this, so the narrowing below is stated once and a
   * further route onto the same diary cannot be given a wider window than the
   * page the reader came from.
   */
  private async keyOf(token: string, now: Date): Promise<{ link: ShareLinkDocument; grant: Grant }> {
    const link = await this.links.open(token, now);
    const reader: AccessContext = { userId: null, isAdmin: false, isDemo: false, demoOwnerId: null, shareToken: link.token };

    const granted = await this.access.access(reader, subjectRef(link.subject.type, link.subject.id), 'view');
    // The subject is gone, or the link no longer reaches it. Either way the
    // reader learns nothing beyond "this address leads nowhere".
    if (!granted) throw notFound('share_link_not_found', 'That link leads nowhere.');

    return {
      link,
      grant: {
        ...granted,
        range: clampRange(granted, { startsAt: link.range.startsAt, endsAt: link.range.endsAt }),
        includeCameras: granted.includeCameras && link.includeCameras,
      },
    };
  }

  /** The weeks of the diary a link leads to, its pictures and its report: the reads of a public grow, under the link's grant. */
  public async sharedWeeks(token: string, query: DiaryQuery, now: Date = new Date()): Promise<CursorPage<GrowDiaryWeek>> {
    const { grow, grant } = await this.sharedGrow(token, now);
    return this.weeksPage(grow, grant, query, now);
  }

  public async sharedPictures(token: string, query: DiaryQuery, now: Date = new Date()): Promise<GrowPicturesPage> {
    const { grow, grant } = await this.sharedGrow(token, now);
    return this.picturesPage(grow, grant, query, now);
  }

  public async sharedReport(token: string, now: Date = new Date()): Promise<GrowReport> {
    const { grow, grant } = await this.sharedGrow(token, now);
    return this.reportPage(grow, grant, now);
  }

  /**
   * The grow a link leads to, with the grant the link carries. A link onto a
   * tent has no diary, and says so rather than answering an empty page, which
   * would read as a diary with nothing in it.
   */
  private async sharedGrow(token: string, now: Date): Promise<{ grow: GrowDocument; grant: Grant }> {
    const { link, grant } = await this.keyOf(token, now);
    if (link.subject.type !== 'grow') throw notFound('grow_not_found', 'That link does not lead to a grow diary.');

    return { grow: await this.grows.require(link.subject.id), grant };
  }

  private async subjectOf(link: ShareLinkDocument, grant: Grant, now: Date): Promise<SharedResolution['subject']> {
    if (link.subject.type === 'space') return { type: 'space', space: await this.overview.read(grant, link.subject.id, now) };

    const grow = await this.grows.require(link.subject.id);
    const [page, curves] = await Promise.all([this.growPage(grow, grant, now), link.kind === 'view' ? this.curvesOf(grow, link) : []]);
    return { type: 'grow', grow: page, curves };
  }

  /**
   * The places a link onto a grow shows the curves of - where the grow stood
   * inside a window that ends - each over its stay, which is also what that
   * place's Verlauf is clamped to when it is read through the link.
   */
  private async curvesOf(grow: GrowDocument, link: ShareLinkDocument): Promise<SharedCurves[]> {
    const window = { startsAt: link.range.startsAt, endsAt: link.range.endsAt };
    const [seen] = await this.access.seen([grow], null);
    const stays = livedStays(seen);
    const stood = [...new Set(stays.flatMap(stay => (stay.spaceId === null ? [] : [stay.spaceId])))].flatMap(spaceId => {
      const range = stayInside(stays, spaceId, window);
      return range ? [{ spaceId, range }] : [];
    });
    if (stood.length === 0) return [];

    const names = new Map(
      (await this.spaces.find({ id: { $in: stood.map(one => one.spaceId) } }, { id: 1, name: 1 }).lean<Pick<SpaceDocument, 'id' | 'name'>[]>()).map(
        space => [space.id, space.name],
      ),
    );

    return stood
      .filter(one => names.has(one.spaceId))
      .sort((one, other) => one.range.startsAt!.getTime() - other.range.startsAt!.getTime())
      .map(one => ({ spaceId: one.spaceId, name: names.get(one.spaceId)!, range: isoRange(one.range) }));
  }

  // -------------------------------------------------------------------------
  // Pictures
  // -------------------------------------------------------------------------

  /** One picture of a public grow, and of no other; `belongsToGrow` below is what decides. */
  public async pictureOf(grow: GrowDocument, grant: Grant, mediaId: string): Promise<MediaDocument> {
    const picture = await this.media.findOne({ id: mediaId }).lean<MediaDocument>();
    if (!picture) throw notFound('media_not_found', 'There is no picture of that grow with that id.');

    // Two lookups the decision needs and cannot make for itself: whose face is
    // beside the handle, and where the camera that took this was pointing.
    const [[seen], owner, camera] = await Promise.all([
      this.access.seen([grow], eyesOf(grant)),
      this.ownerOf(grow.ownerId),
      picture.cameraId === null
        ? Promise.resolve(null)
        : this.cameras.findOne({ id: picture.cameraId }, { spaceId: 1, placements: 1 }).lean<Pick<CameraDocument, 'spaceId' | 'placements'>>(),
    ]);

    const face = isAvatarOf(picture, grow.ownerId) ? (owner?.avatarMediaId ?? null) : null;

    if (!belongsToGrow({ ...seen, placements: livedStays(seen) }, grant, picture, face, camera)) {
      throw notFound('media_not_found', 'There is no picture of that grow with that id.');
    }

    return picture;
  }

  // -------------------------------------------------------------------------
  // The card the two shells are drawn from
  // -------------------------------------------------------------------------

  /** What a chat window says about a grow, and what `card.png` draws. One shape, so the two agree. */
  public async growCard(grow: GrowDocument): Promise<LinkCard> {
    const [plants, owner] = await Promise.all([this.grows.plantsOf(grow.id), this.ownerOf(grow.ownerId)]);
    const hide = redactionOf(true, owner?.privacy);
    const summary = summaryOf(grow, plants, hide, await this.grows.zoneOf(grow), new Date());
    const handle = owner?.handle ?? null;
    const baseUrl = baseUrlOf(this.app.apiUrlExternal);
    const language = owner?.preferences?.locale || 'en';

    return {
      title: grow.name,
      description: grow.description ?? growSentence(language, handle, summary.dayNumber, summary.stage),
      pageUrl: `${baseUrl}/g/${encodeURIComponent(grow.slug)}`,
      imageUrl: `${baseUrl}/v1/public/grows/${encodeURIComponent(grow.slug)}/card.png`,
      handle,
      dayNumber: summary.dayNumber,
      stage: summary.stage,
      language,
    };
  }

  /** The same for a person: their handle, their line of text, and how much there is to read. */
  public userCard(author: StoredUser, grows: GrowDocument[]): LinkCard {
    const baseUrl = baseUrlOf(this.app.apiUrlExternal);
    const language = author.preferences?.locale || 'en';

    return {
      title: `@${author.handle}`,
      description: author.bio ?? cardWords(language).diaries(grows.length),
      pageUrl: `${baseUrl}/@${encodeURIComponent(author.handle)}`,
      imageUrl: `${baseUrl}/v1/public/users/${encodeURIComponent(author.handle)}/card.png`,
      handle: author.handle,
      dayNumber: null,
      stage: null,
      language,
    };
  }

  /** The grow's card as `card.png` draws it, over the grow's cover. */
  public growCardPng(grow: GrowDocument): Promise<Buffer> {
    return this.cards.of(`grow:${grow.id}`, async () => renderCard(await this.growCard(grow), await this.bytesOf(grow.coverMediaId)));
  }

  /**
   * A profile's card as `card.png` draws it. Somebody's newest cover stands for
   * their profile; a person with no picture anywhere gets the panel the app is
   * drawn on.
   */
  public userCardPng(author: StoredUser, grows: GrowDocument[]): Promise<Buffer> {
    return this.cards.of(`user:${author.id}`, async () => renderCard(this.userCard(author, grows), await this.bytesOf(this.coverOf(grows))));
  }

  /** The picture a card is drawn over: a grow's cover, or the newest cover among somebody's diaries. */
  private coverOf(grows: GrowDocument[]): string | null {
    return grows.map(grow => grow.coverMediaId).find((id): id is string => id !== null) ?? null;
  }

  /**
   * The bytes of a cover, for the card to be drawn over. A cover that has been
   * deleted, or that is a film rather than a picture, costs the card its
   * backdrop and nothing else - a share card always renders.
   */
  private async bytesOf(mediaId: string | null): Promise<Buffer | null> {
    if (mediaId === null) return null;

    const picture = await this.media.findOne({ id: mediaId }, { id: 1, mime: 1 }).lean<Pick<MediaDocument, 'id' | 'mime'>>();
    if (!picture || !picture.mime.startsWith('image/')) return null;

    return this.files.download(picture.id).catch(() => null);
  }

  private ownerOf(ownerId: string | null): Promise<StoredUser | null> {
    return ownerId ? this.users.findOne({ id: ownerId }).lean<StoredUser>() : Promise.resolve(null);
  }
}

/**
 * Whether a picture is part of this grow's public page, which is the whole of
 * what makes it readable by a stranger.
 *
 * What the page draws is what it may fetch: a photo logged against the grow, its
 * cover, its film, the author's avatar, and a still of a camera that looked into
 * a space the plants stood in while they stood there. Anything else - a picture
 * of the same owner's other tent, a picture taken after a link's window closed, a
 * still at all through a link that carries no cameras - is not there, even
 * though the same bytes sit in the same bucket.
 *
 * The order is the argument. The two pictures the grow is told under and the
 * face beside its byline are named rather than dated, and a page a reader is
 * holding is drawn with them whatever fortnight they were sent. Everything else
 * is asked the window first, by the one rule that decides it everywhere, so that
 * a photo cannot walk through a door a still is refused at: they hang off the
 * same diary, the diary's own lines are clamped, and a photo is the picture a
 * diary is mostly made of.
 */
export const belongsToGrow = (
  grow: GrowDocument,
  grant: Grant,
  picture: MediaDocument,
  avatarMediaId: string | null,
  camera: PlacedCamera | null,
): boolean => {
  // An account's export is a zip of everything it has; no public page ever serves one, whatever names it.
  if (picture.kind === 'export') return false;
  if (picture.id === grow.coverMediaId || picture.id === grow.filmMediaId) return true;
  // The author's own picture, which the page draws beside their handle. It
  // belongs to no grow and to no camera, so nothing else would ever let it out.
  if (avatarMediaId !== null && picture.id === avatarMediaId) return true;

  if (pictureOutsideRange(picture, clampRange(grant))) return false;

  if (picture.growId === grow.id) return true;
  if (picture.cameraId === null || !grant.includeCameras || camera === null) return false;

  // A camera that has since been removed keeps its pictures, so its tombstone
  // counts here exactly as a camera still hanging in the tent does.
  return showsGrow(grow.placements, shotsOf(camera, picture));
};

/**
 * Who a page is by. A handle, and the profile only where its owner turned one
 * on: the handle is the only name anybody ever has here, and the line of text
 * and the picture beside it are the profile, which is a thing somebody decides
 * to publish.
 */
const authorOf = (owner: StoredUser | null): PublicAuthor => {
  if (!owner) return { handle: 'unknown', bio: null, avatarMediaId: null };

  return {
    handle: owner.handle,
    bio: owner.publicProfile ? owner.bio : null,
    avatarMediaId: owner.publicProfile ? owner.avatarMediaId : null,
  };
};
