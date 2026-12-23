import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { QueryFilter, Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import type {
  GerminationChoices,
  GrowCreate,
  GrowListItem,
  GrowthStage,
  GrowUpdate,
  HarvestCreate,
  HarvestResult,
  MeasurementDefinition,
  Phase,
  PhaseCreate,
  PhaseTargets,
  PhaseUpdate,
  Placement,
  PlacementCreate,
  PlacementUpdate,
  Plant,
  PlantCreate,
  PlantUpdate,
  SplitCreate,
  SplitResult,
} from '@fg2/shared-types/v1';
import { flipWeekOf, growOriginOf, nameKey, refusedMeasurement } from '@fg2/shared-types/v1-schemas';
import { AccessService, refuseTheHost, subjectRef, writtenByAnother } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { PlacedCamera, placeAt } from '@common/v1/camera-placements';
import { EVERYWHERE, Eyes, eyesIn, eyesOf, isHidden, shotDuring } from '@common/v1/grow-sight';
import { LineReader } from '@common/v1/line-sight';
import { tourRows } from '@common/v1/owned-rows';
import { CLOCK_SKEW_MS, heldToNow } from '@common/v1/client-clock';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { CursorPage, findPage, mapPage } from '@common/v1/pages';
import { ownersNamed } from '@common/v1/people';
import { badRequest, conflict, notFound, unprocessable } from '@common/v1/problem';
import { refuseEndedId } from '@common/v1/rooms';
import { PageQuery } from '@common/v1/validation';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { ChartViewDocument } from '@database/schemas/v1/chart-views.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { FollowDocument } from '@database/schemas/v1/follows.schema';
import { GrowDocument, PhaseDocument, PlacementDocument } from '@database/schemas/v1/grows.schema';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { ShareLinkDocument } from '@database/schemas/v1/share-links.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { aimedAt } from '../device/held-targets';
import { PhaseWriterService } from '../phase/phase-writer.service';
import { CLIMATE_PRESETS, ClimatePresets } from './climate-presets.port';
import { zoneOfOwner, zonesOfOwners } from '@common/v1/owner-zone';
import { removeGrowRemains } from './grow-remains';
import { NOTHING_HIDDEN, Redaction, serialiseGrow, serialisePhase, serialisePlacement, serialisePlant } from './grow-serialiser';
import { round, shareOut } from './harvest-shares';
import { grantRedaction, ownerRedactions } from './redactions';
import { growsVisibleTo } from './visible-grows';
import { accountOf } from '../caller';

/**
 * The `grows` collection and the `plants` beside it: what is growing, where it
 * stands and what phase it is in.
 *
 * A grow is not a device and does not need one - it is the story of a set of
 * plants, and the tent is only where they happen to be. So nothing here reaches
 * for hardware except in one place: entering a phase on a preset puts the
 * controllers of that space on the climate the preset asks for.
 */

/** What a move says: where the plants go, when, and which of them. */
interface Move {
  spaceId: string | null;
  startedAt: Date;
  plantIds: string[] | null;
}

@Injectable()
export class GrowsService {
  constructor(
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.plant) private readonly plants: Model<PlantDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.shareLink) private readonly shareLinks: Model<ShareLinkDocument>,
    // A move and a harvest each leave a line behind, and correcting one moves
    // the line with it: the rows are read here as well as written through the
    // writer below.
    @InjectModel(MODEL_V1.entry) private readonly entryRows: Model<EntryDocument>,
    @InjectModel(MODEL_V1.reminder) private readonly reminders: Model<ReminderDocument>,
    @InjectModel(MODEL_V1.media) private readonly media: Model<MediaDocument>,
    @InjectModel(MODEL_V1.follow) private readonly follows: Model<FollowDocument>,
    @InjectModel(MODEL_V1.chartView) private readonly chartViews: Model<ChartViewDocument>,
    @InjectModel(MODEL_V1.plan) private readonly plans: Model<StoredPlan>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    private readonly access: AccessService,
    private readonly phases: PhaseWriterService,
    private readonly entries: EntryWriterService,
    @Optional() @Inject(CLIMATE_PRESETS) private readonly presets: ClimatePresets | null = null,
  ) {}

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  public async require(id: string): Promise<GrowDocument> {
    const grow = await this.grows.findOne({ id }).lean<GrowDocument>();
    if (!grow) throw notFound('grow_not_found', 'There is no grow with that id.');

    return grow;
  }

  /**
   * A grow as a reader of its days is shown it: to the demo without its time in
   * places that are not the demo account's, so that neither a neighbour's tent
   * the account grew in nor the one a guest's grow came from goes public with it.
   * To anybody else a place the grow's owner lost their access to is told up to
   * that moment, unless it is open to the reader themselves (`grow-sight.ts`).
   */
  public async requireFor(id: string, grant: Grant): Promise<GrowDocument> {
    const seen = async (grow: GrowDocument): Promise<GrowDocument> => (await this.access.seen([grow], eyesOf(grant)))[0];
    const grow = await this.require(id);
    if (grant.tourOf === undefined) return seen(grow);

    const shown = new Set<string | null>(
      (await this.spaces.find({ ownerId: grant.tourOf }, { id: 1 }).lean<Pick<SpaceDocument, 'id'>[]>()).map(space => space.id),
    ).add(null);
    return seen({ ...grow, placements: grow.placements.filter(placement => shown.has(placement.spaceId)) });
  }

  /** Several grows as this caller reads them in a list of their own: the places in them as far as they may see. */
  public seenBy(ctx: AccessContext, grows: readonly GrowDocument[]): Promise<GrowDocument[]> {
    return this.access.seen(grows, eyesIn(ctx));
  }

  /** The lines of a grow as the reader of this grant may read them. */
  public linesFor(lines: readonly EntryDocument[], grant: LineReader): Promise<EntryDocument[]> {
    return this.access.seenLines(lines, grant);
  }

  /**
   * The grows as they are answered themselves: whole to their owner, who knows where they stood, and to anybody else
   * without the stays in places that are not open to them.
   */
  public async shownTo(eyes: Eyes, grows: readonly GrowDocument[]): Promise<GrowDocument[]> {
    const seen = await this.access.seen(grows, eyes);
    return grows.map((grow, index) =>
      grow.ownerId === eyes ? grow : { ...seen[index], placements: seen[index].placements.filter(stay => !isHidden(stay)) },
    );
  }

  /**
   * A grow by the address its public page is read at. The slug is unique, so
   * there is at most one - and it is answered whatever the grow's visibility is,
   * because whether a stranger may see it is `access()`'s decision and not a
   * lookup's.
   */
  public bySlug(slug: string): Promise<GrowDocument | null> {
    return this.grows.findOne({ slug }).lean<GrowDocument>();
  }

  /** Oldest first, and the plants of one batch share an instant, so the order they were written in decides between them. */
  public plantsOf(growId: string): Promise<PlantDocument[]> {
    return this.plants.find({ growId }).sort({ createdAt: 1, _id: 1 }).lean<PlantDocument[]>();
  }

  /** The grow with its plants, which the summary is worked out from. */
  public async read(ctx: AccessContext, id: string, hide: Redaction, eyes: Eyes = eyesIn(ctx)): Promise<GrowListItem> {
    return this.told(ctx, await this.require(id), hide, eyes);
  }

  private async told(ctx: AccessContext, stored: GrowDocument, hide: Redaction, eyes: Eyes): Promise<GrowListItem> {
    const [grow] = await this.shownTo(eyes, [stored]);
    const owners = await ownersNamed(this.users, ctx, hide.authors ? [] : [grow.ownerId]);
    return serialiseGrow(grow, await this.plantsOf(grow.id), hide, await this.zoneOf(grow), owners.get(grow.ownerId));
  }

  /** The zone a grow's days are dates of: its owner's. */
  public zoneOf(grow: Pick<GrowDocument, 'ownerId'>): Promise<string | null> {
    return zoneOfOwner(this.users, grow.ownerId);
  }

  /**
   * A page of grows, optionally only those in one space.
   *
   * By default that means standing there now, which is what every screen asking
   * "what is in this tent" wants. `everStood` widens it to every grow that has
   * ever stood there, for the one question the narrow answer cannot serve:
   * laying a finished run of a tent over the one growing in it now. It leaks
   * nothing, because `visibleTo` already grants a member of a space every grow
   * that has ever stood in it.
   */
  public async list(ctx: AccessContext, query: PageQuery, spaceId?: string, everStood = false): Promise<CursorPage<GrowListItem>> {
    const place = spaceId ? { placements: { $elemMatch: everStood ? { spaceId } : { spaceId, endedAt: null } } } : {};
    const page = await findPage(this.grows, [await this.visibleTo(ctx), place], query, { field: 'startedAt' });
    const plants = await this.plants.find({ growId: { $in: page.items.map(grow => grow.id) } }).lean<PlantDocument[]>();

    // A list only ever holds what the caller owns or shares, so the one reader
    // whose view is narrowed here is the demo tour.
    const hide = await ownerRedactions(
      this.users,
      ctx.isDemo,
      page.items.map(grow => grow.ownerId),
    );

    const zone = await zonesOfOwners(
      this.users,
      page.items.map(grow => grow.ownerId),
    );

    const owners = await ownersNamed(
      this.users,
      ctx,
      page.items.map(grow => grow.ownerId),
    );

    const shown = new Map((await this.shownTo(eyesIn(ctx), page.items)).map(grow => [grow.id, grow]));

    return mapPage(page, grow =>
      serialiseGrow(
        shown.get(grow.id)!,
        plants.filter(plant => plant.growId === grow.id),
        hide(grow.ownerId),
        zone(grow.ownerId),
        owners.get(grow.ownerId),
      ),
    );
  }

  /**
   * The grows a caller may see at all, as one filter rather than a decision per
   * row: their own, and those standing in a space they are a member of. A demo
   * session sees the demo account's, and one running in its places now - which
   * is what `access()` opens to it, so the list names every grow the tour can
   * open and no other.
   *
   * An administrator is not widened here: every screen this filter feeds - the
   * grow list, the diary's subjects - is the person's own, and an install-wide
   * answer would put strangers' grows in them. The office still opens a named
   * grow through `access()`.
   */
  public async visibleTo(ctx: AccessContext): Promise<QueryFilter<GrowDocument>> {
    if (ctx.isDemo || ctx.userId === null) {
      const places = await this.spaces.find({ ...tourRows(ctx), archivedAt: null }, { id: 1 }).lean<Pick<SpaceDocument, 'id'>[]>();
      return {
        $or: [tourRows(ctx), { endedAt: null, placements: { $elemMatch: { spaceId: { $in: places.map(place => place.id) }, endedAt: null } } }],
      };
    }

    return growsVisibleTo(ctx.userId, this.memberships, this.spaces);
  }

  public redaction(grant: Grant): Promise<Redaction> {
    return grantRedaction(this.users, grant);
  }

  /**
   * The plants of a grow. How many there are is the count the owner may have
   * chosen to hide, and a list of them states it however it is served, so a
   * reader it is hidden from is answered an empty page rather than a shorter
   * lie.
   */
  public async listPlants(growId: string, hide: Redaction): Promise<CursorPage<Plant>> {
    if (hide.counts) return { items: [], nextCursor: null };

    // One page, always: a grow holds a tent's worth of plants.
    return { items: (await this.plantsOf(growId)).map(plant => serialisePlant(plant, hide)), nextCursor: null };
  }

  // -------------------------------------------------------------------------
  // The grow itself
  // -------------------------------------------------------------------------

  /**
   * The new-grow sheet: a name, the plants as strain and count, where it is and
   * what it is fed. The phase it starts in is appended by `POST
   * /grows/{id}/phases`, which is also what the stage picker and the plan write
   * through, so a grow enters its first phase exactly as it enters its fifth.
   */
  public async create(ctx: AccessContext, body: GrowCreate): Promise<GrowListItem> {
    const ownerId = accountOf(ctx, 'A grow belongs to somebody, and this session is nobody.');

    await this.requireSpaceFor(ctx, body.spaceId);
    requireDistinctKeys(body.measurements ?? []);
    requireClearMeasurements(body.measurements ?? [], []);

    const startedAt = body.startedAt ? notInTheFuture(new Date(body.startedAt), 'startedAt') : new Date();
    const id = uuidv4();

    const grow = await this.grows.create({
      id,
      ownerId,
      name: body.name,
      description: body.description ?? null,
      type: body.type,
      phases: [],
      // Always one, so that a grow always answers where it is - and "no fixed
      // place" is a placement of its own rather than the absence of one.
      placements: [{ id: uuidv4(), spaceId: body.spaceId ?? null, startedAt, endedAt: null, plantIds: null }],
      scheme: body.scheme ?? null,
      measurements: body.measurements ?? [],
      visibility: body.visibility ?? 'private',
      slug: await this.slugFor(body.name),
      coverMediaId: null,
      filmMediaId: null,
      startedAt,
      endedAt: null,
    });

    const plants = await this.sow(id, body.name, body.plants);
    return serialiseGrow(grow.toObject<GrowDocument>(), plants, NOTHING_HIDDEN, await this.zoneOf(grow));
  }

  /**
   * "Amnesia × 8" is eight plants labelled "Amnesia 1" to "Amnesia 8". A batch nobody named a strain for keeps none
   * and is numbered under the grow's name: a placeholder strain stored the sheet's "Ohne Namen" as a fact about the
   * plants, in one language.
   */
  private async sow(growId: string, growName: string, batches: GrowCreate['plants']): Promise<PlantDocument[]> {
    const createdAt = new Date();
    const counted = new Map<string, number>();

    const plants = batches.flatMap(batch =>
      Array.from({ length: batch.count }, () => {
        const stem = batch.strain.trim() || growName.trim();
        const number = (counted.get(stem) ?? 0) + 1;
        counted.set(stem, number);

        return {
          id: uuidv4(),
          growId,
          strain: batch.strain.trim(),
          label: `${stem} ${number}`,
          status: 'active' as const,
          harvest: null,
          createdAt,
        };
      }),
    );

    if (plants.length > 0) await this.plants.insertMany(plants);
    return plants;
  }

  public async update(ctx: AccessContext, id: string, body: GrowUpdate, hide: Redaction): Promise<GrowListItem> {
    if (body.measurements !== undefined) await this.checkMeasurements(id, body.measurements);
    if (body.coverMediaId) await this.requireCover(await this.require(id), body.coverMediaId);
    const span = body.startedAt !== undefined || body.endedAt !== undefined ? requireSpan(await this.require(id), body) : null;

    const changes: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(body)) {
      if (value !== undefined && field !== 'startedAt' && field !== 'endedAt') changes[field] = value;
    }
    if (body.type === 'photoperiod' && body.scheme === undefined) Object.assign(changes, flipRegained(await this.require(id)));
    if (span && body.startedAt !== undefined) Object.assign(changes, await this.moveStart(span.grow, span.startedAt));
    if (span && body.endedAt !== undefined) changes.endedAt = span.endedAt;
    if (span && span.endedAt === null && span.grow.endedAt !== null) {
      const placements = (changes.placements as PlacementDocument[] | undefined) ?? span.grow.placements;
      Object.assign(changes, { placements: await this.reopenedPlacements(placements, span.grow.endedAt) });
    }

    const changed = await this.grows.findOneAndUpdate({ id }, { $set: changes }, { returnDocument: 'after' }).lean<GrowDocument>();
    if (!changed) throw notFound('grow_not_found', 'There is no grow with that id.');
    if (body.endedAt !== undefined) await this.restReminders(id, changed.endedAt);

    return this.told(ctx, changed, hide, ctx.isAdmin ? EVERYWHERE : eyesIn(ctx));
  }

  /**
   * A grow reopened (Chris, 2026-11-14) runs on where it stood when it ended - unless that place has been removed
   * since, as "Ort entfernen" with "Grow beenden" does: an ended grow keeps the placement it ended in open as the
   * record of where it stood last, and reopened there it would run in a place nobody can open. Such a placement is
   * closed at the grow's end, and the plants it held stand at no fixed place from then on.
   */
  private async reopenedPlacements(placements: PlacementDocument[], endedAt: Date): Promise<PlacementDocument[]> {
    const open = placements.filter(placement => placement.endedAt === null && placement.spaceId !== null);
    const gone = new Set(
      (
        await this.spaces
          .find({ id: { $in: open.map(placement => placement.spaceId) }, archivedAt: { $ne: null } }, { id: 1 })
          .lean<SpaceDocument[]>()
      ).map(space => space.id),
    );
    const left = open.filter(placement => gone.has(placement.spaceId!));
    if (left.length === 0) return placements;

    const plantIds = left.some(placement => placement.plantIds === null) ? null : [...new Set(left.flatMap(placement => placement.plantIds!))];
    return [
      ...placements.map(placement => (left.includes(placement) ? { ...placement, endedAt } : placement)),
      { id: uuidv4(), spaceId: null, startedAt: endedAt, endedAt: null, plantIds },
    ];
  }

  /**
   * A grow's start moved, and what stood on it moved with it: the first phase
   * and the placement a grow is made with begin at the instant the grow does,
   * and a start put a week earlier would otherwise leave a week with no stage
   * and no place - a diary whose days count from the new start under a report
   * whose first chapter begins at the old one. The phase goes through its own
   * correction, which takes its diary line along. A phase or a placement that
   * began later than the grow is a fact of its own and stays.
   */
  private async moveStart(grow: GrowDocument, startedAt: Date): Promise<{ startedAt: Date; placements?: PlacementDocument[] }> {
    const stood = (at: Date): boolean => at.getTime() === grow.startedAt.getTime();
    if (stood(startedAt)) return { startedAt };

    for (const phase of grow.phases.filter(one => stood(one.startedAt))) await this.phases.correctPhase(grow.id, phase.id, { startedAt });

    const fits = (placement: PlacementDocument): boolean =>
      stood(placement.startedAt) && (placement.endedAt === null || placement.endedAt > startedAt);
    return grow.placements.some(fits)
      ? { startedAt, placements: grow.placements.map(placement => (fits(placement) ? { ...placement, startedAt } : placement)) }
      : { startedAt };
  }

  /**
   * What this grow measures, written again as a whole list.
   *
   * A reading carries a key and a number and nothing else - what it is called,
   * what unit it is in and whether it belongs to a plant or to the grow all live
   * here - so these definitions are not a settings list that can be rewritten
   * freely. Taking out a key entries already carry would leave numbers in the
   * diary that nothing can name, and turning one from per grow to per plant
   * would make readings already written say something they never said. Both are
   * refused while any reading uses the key, and the refusal says how many there
   * are, in the same spirit as a space that is not deleted while somebody is
   * still a member of it: what has to happen first is something a person does to
   * their own diary deliberately, line by line, and not something an edit of a
   * list does for them in passing.
   *
   * Everything else about a definition - its name, its unit, its target, whether
   * it is drawn - is free to change at any time, because none of it is what a
   * reading was keyed by.
   */
  private async checkMeasurements(growId: string, wanted: MeasurementDefinition[]): Promise<void> {
    requireDistinctKeys(wanted);

    const grow = await this.require(growId);
    requireClearMeasurements(wanted, grow.measurements);
    const kept = new Map(wanted.map(definition => [definition.key, definition]));
    const gone = grow.measurements.filter(was => !kept.has(was.key)).map(was => was.key);
    const rescoped = grow.measurements.filter(was => kept.get(was.key)?.perPlant === !was.perPlant).map(was => was.key);

    const used = await this.keysWithReadings(growId, [...gone, ...rescoped]);
    if (used.size === 0) return;

    const removed = gone.filter(key => used.has(key));
    if (removed.length > 0) {
      throw unprocessable('measurement_has_readings', 'This grow has readings under that measurement, which would be left without a name.', [
        { field: 'measurements', code: 'in_use', detail: `${removed.join(', ')}; turn it off the chart instead, or delete the entries first.` },
      ]);
    }

    throw unprocessable('measurement_scope_fixed', 'Per plant or per grow is chosen once, and readings have been taken under this one.', [
      { field: 'measurements', code: 'immutable', detail: rescoped.filter(key => used.has(key)).join(', ') },
    ]);
  }

  /** Which of these keys the grow's diary already holds a reading under. */
  private async keysWithReadings(growId: string, keys: string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set();

    const wanted = new Set(keys);
    const used = await this.entryRows.distinct('values.readings.key', { growId, 'values.readings.key': { $in: keys } });

    return new Set(used.filter((key): key is string => typeof key === 'string' && wanted.has(key)));
  }

  /**
   * A grow really is deleted - it is not a place history keeps naming, the way a
   * space and a camera are - and nothing of it may stay in sight: not its plants,
   * its diary and the photos in it, its links, reminders and followers, nor a
   * saved chart of it. What the place and its devices recorded while it stood
   * there stays with the place (`removeGrowRemains` draws that line).
   *
   * The grow's own row goes first, in the one write that decides whether it was
   * deleted. The rest follows it; a delete that stops in between is finished by
   * the daily sweep.
   */
  public async remove(id: string): Promise<void> {
    const removed = await this.grows.findOneAndDelete({ id }).lean<GrowDocument>();
    if (!removed) throw notFound('grow_not_found', 'There is no grow with that id.');

    await removeGrowRemains(
      {
        entries: this.entryRows,
        media: this.media,
        follows: this.follows,
        chartViews: this.chartViews,
        plans: this.plans,
        plants: this.plants,
        shareLinks: this.shareLinks,
        reminders: this.reminders,
      },
      [id],
    );
  }

  /**
   * A grow's reminders rest while it is ended (Chris, 2026-11-14): a rhythm kept for plants that are no longer there
   * would come due on no screen, and Rhythmen listed it with nothing left to change it by - so it leaves Aufgaben and
   * fires nothing (`restingSince`). Reopened, the grow has them back, each rhythm counted on from that day
   * (`resumedAt`) rather than overdue for the whole of the rest. A grow deleted takes them along.
   */
  private async restReminders(growId: string, endedAt: Date | null): Promise<void> {
    const about = { 'subject.type': 'grow' as const, 'subject.id': growId };
    if (endedAt !== null) await this.reminders.updateMany({ ...about, restingSince: null }, { $set: { restingSince: endedAt } });
    else await this.reminders.updateMany({ ...about, restingSince: { $ne: null } }, { $set: { restingSince: null, resumedAt: new Date() } });
  }

  /**
   * Unique and stable, assigned at creation, so that making a grow public never
   * changes its address. The name is tried as it reads and only falls back to a
   * suffix where that is taken, because the address is the one part of a public
   * page a person reads aloud.
   */
  private async slugFor(name: string): Promise<string> {
    const stem = slugify(name) || 'grow';

    for (const candidate of [stem, ...Array.from({ length: 5 }, () => `${stem}-${uuidv4().slice(0, 6)}`)]) {
      if (!(await this.grows.exists({ slug: candidate }))) return candidate;
    }

    return `${stem}-${uuidv4()}`;
  }

  // -------------------------------------------------------------------------
  // Plants
  // -------------------------------------------------------------------------

  /** One plant, which is what replaces a dead one; a whole row of the sheet is created with the grow. */
  public async addPlant(growId: string, body: PlantCreate, hide: Redaction): Promise<Plant> {
    const standing = await this.plantsOf(growId);

    const plant: PlantDocument = {
      id: uuidv4(),
      growId,
      strain: body.strain,
      label: body.label ?? nextLabel(body.strain, standing),
      status: 'active',
      harvest: null,
      createdAt: new Date(),
    };

    await this.plants.create(plant);
    return serialisePlant(plant, hide);
  }

  public async updatePlant(id: string, body: PlantUpdate, hide: Redaction): Promise<Plant> {
    const changes: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(body)) {
      if (value !== undefined) changes[field] = field === 'harvest' ? storedHarvestOf(body.harvest) : value;
    }

    const before = await this.plants.findOneAndUpdate({ id }, { $set: changes }).lean<PlantDocument>();
    if (!before) throw notFound('plant_not_found', 'There is no plant with that id.');
    const changed: PlantDocument = { ...before, ...changes };
    if (before.harvest && changed.harvest) await this.reweigh(before, changed.harvest);

    return serialisePlant(changed, hide);
  }

  /**
   * A plant's weight corrected on the plant moves the harvest line that names it by as much: every page's yield is
   * read from the lines (`harvestOf`), which keep what was typed for the plants a weight was shared over. A line that
   * was typed without a weight takes the plant's.
   */
  private async reweigh(plant: PlantDocument, after: NonNullable<PlantDocument['harvest']>): Promise<void> {
    const line = await this.entryRows.findOne({ growId: plant.growId, kind: 'harvest', plantIds: plant.id }).lean<EntryDocument>();
    if (line?.values.kind !== 'harvest') return;

    const moved = (typed: number | null, was: number | null, now: number | null): number | null =>
      was === now ? typed : typed === null ? now : round(typed - (was ?? 0) + (now ?? 0));
    await this.entryRows.updateOne(
      { id: line.id },
      {
        $set: {
          'values.wetWeightG': moved(line.values.wetWeightG, plant.harvest!.wetWeightG, after.wetWeightG),
          'values.dryWeightG': moved(line.values.dryWeightG, plant.harvest!.dryWeightG, after.dryWeightG),
        },
      },
    );
  }

  public async removePlant(id: string): Promise<void> {
    const removed = await this.plants.findOneAndDelete({ id }).lean<PlantDocument>();
    if (!removed) throw notFound('plant_not_found', 'There is no plant with that id.');

    await this.forgetPlant(removed.growId, id);
    await this.forgetHarvest(removed);
  }

  /**
   * A plant that is gone takes its harvest out of the diary with it: a harvest
   * of that plant alone goes, one of several keeps the others - and its typed
   * amounts as they were, which is what the scale said (Chris, 2026-11-14).
   * Left standing, the line said "Geerntet" of nobody, and nothing could
   * correct it.
   */
  private async forgetHarvest(plant: PlantDocument): Promise<void> {
    const where = { growId: plant.growId, kind: 'harvest' as const, plantIds: plant.id };
    await this.entryRows.deleteMany({ ...where, plantIds: [plant.id] });
    await this.entryRows.updateMany(where, { $pull: { plantIds: plant.id } });
  }

  /**
   * A plant that is gone leaves the grow's two lists as well.
   *
   * A phase and a placement each state a set of plants, and an id in one of them
   * that names no plant any more is a plant the grow still claims to have: the
   * summary puts it somewhere and the count includes it. A row whose whole scope
   * was that one plant goes with it, because a phase of nobody and a placement
   * of nobody say nothing about the rest of the grow.
   */
  private async forgetPlant(growId: string, plantId: string): Promise<void> {
    const grow = await this.grows.findOne({ id: growId }).lean<GrowDocument>();
    if (!grow) return;

    const without = <T extends { plantIds: string[] | null }>(rows: T[]): T[] =>
      rows.flatMap(row => {
        if (row.plantIds === null || !row.plantIds.includes(plantId)) return [row];

        const kept = row.plantIds.filter(id => id !== plantId);
        return kept.length > 0 ? [{ ...row, plantIds: kept }] : [];
      });

    await this.grows.updateOne({ id: growId }, { $set: { phases: without(grow.phases), placements: without(grow.placements) } });
  }

  // -------------------------------------------------------------------------
  // Phases and placements
  // -------------------------------------------------------------------------

  /**
   * Entering a phase. Where the plants stand in a space with a controller and a
   * preset was asked for, the controller is put on it first: the phase then
   * carries what it runs, which is the only way a phase that is over can still
   * draw its target band.
   *
   * `climate` asks for the same without a preset: the stage's own climate. A
   * grower moving into flower wants the light on twelve hours, and the stage
   * on its own - the plain "Flower" every climate list offers - was the one
   * climate the phase picker could not put the tent on.
   *
   * Asked for neither, the phase is a record and no device is written,
   * whatever the stage: drying entered as a record once put the tent into
   * drying and its light off under a chip that said the climate stays.
   *
   * The phase is the person's who asked for it, with a climate or without: the
   * "auto" tag is for what a plan or a preset applied to the place did.
   */
  public async addPhase(growId: string, body: PhaseCreate, setBy: string | null, hide: Redaction): Promise<Phase> {
    const grow = await this.require(growId);
    const asked = body.startedAt ? heldToNow(new Date(body.startedAt)) : new Date();
    // The form that starts a grow writes the grow and then its first phase, both as "now", and each is held to this
    // clock's now as it arrives: a moment apart. They are one instant - the start and the first phase move with each
    // other by standing on it (`moveStart`, `startCarriedBy`) - so a first phase that follows its grow by no more
    // than a clock may differ begins with the grow.
    const startedAt =
      grow.phases.length === 0 && asked >= grow.startedAt && asked.getTime() - grow.startedAt.getTime() <= CLOCK_SKEW_MS ? grow.startedAt : asked;
    requireStillRunning(grow, startedAt, 'startedAt');
    const plantIds = await this.scopeOf(grow, body.plantIds ?? null);

    const phase = await this.enterPhase(
      growId,
      {
        stage: body.stage,
        preset: body.preset ?? null,
        climate: body.climate === true,
        plantIds: body.plantIds ?? null,
        startedAt,
        germinationChoices: body.germinationChoices,
      },
      spaceOf(grow, plantIds),
      setBy,
    );

    return serialisePhase(phase, hide);
  }

  /**
   * A climate asked for with a phase is written to the devices of the place, which is managing it - and a grow can
   * stand in a place its keeper has lost their access to. The phase alone is the grow's and needs no more than that.
   */
  public async requireClimateFor(ctx: AccessContext, growId: string, body: Pick<PhaseCreate, 'preset' | 'climate' | 'plantIds'>): Promise<void> {
    if (!writesClimate(body)) return;

    const grow = await this.require(growId);
    const spaceId = spaceOf(grow, await this.scopeOf(grow, body.plantIds ?? null));
    if (spaceId !== null) await this.access.require(ctx, subjectRef('space', spaceId), 'manage');
  }

  /**
   * The phase itself, whether it was the stage picker or a split that asked for
   * it. `spaceId` is where the plants it is about stand, which the caller works
   * out - a split knows it, because it has just put them there.
   */
  private async enterPhase(
    growId: string,
    request: {
      stage: GrowthStage;
      preset: string | null;
      climate?: boolean;
      plantIds: string[] | null;
      startedAt?: Date;
      /** What germination does about the humidity where its climate is written. */
      germinationChoices?: Partial<GerminationChoices>;
    },
    spaceId: string | null,
    setBy: string | null,
  ): Promise<PhaseDocument> {
    const asksClimate = writesClimate(request);
    // The climate of the phase the grow already stands in begins no phase, so no line would say it was written: it is
    // written down as Steuerung's save of the same figures is.
    const stays = asksClimate && (await this.phases.standsInPhase(growId, request.stage, request.preset, request.plantIds));
    const applied =
      asksClimate && spaceId !== null
        ? ((await this.presets?.applyToSpace(spaceId, request.stage, request.preset, request.germinationChoices, stays ? setBy : undefined)) ?? [])
        : [];
    const controller = applied.length > 0 ? applied[0] : await this.controllerIn(spaceId);

    const phase = await this.phases.setPhase({
      growId,
      stage: request.stage,
      preset: request.preset,
      source: 'human',
      setBy,
      plantIds: request.plantIds,
      deviceId: controller?.deviceId ?? null,
      spaceId,
      targets: controller?.targets ?? null,
      startedAt: request.startedAt,
      // Asked for a place, a climate is written - now, or to a device as its first settings arrive - and the place's
      // alarms follow it; a stage merely recorded leaves them as they are.
      climateWritten: asksClimate && spaceId !== null,
    });

    // Putting a grow into the phase it already stands in changes nothing and is
    // not a failure; the phase it stands in comes back.
    const standing = phase ?? (await this.phases.standingPhase(growId, request.stage, request.preset));
    if (!standing) throw conflict('phase_not_written', 'The grow could not be put into that phase.');
    return standing;
  }

  /**
   * A phase entered with the wrong stage or on the wrong day. The writer owns
   * both halves of the correction - the phase and the line that announced it -
   * so this is the scope check and nothing else.
   */
  public async updatePhase(growId: string, phaseId: string, body: PhaseUpdate, hide: Redaction): Promise<Phase> {
    if (body.plantIds !== undefined && body.plantIds !== null) await this.scopeOf(await this.require(growId), body.plantIds);

    const corrected = await this.phases.correctPhase(growId, phaseId, {
      stage: body.stage,
      preset: body.preset,
      startedAt: body.startedAt ? new Date(body.startedAt) : undefined,
      plantIds: body.plantIds,
    });

    return serialisePhase(corrected, hide);
  }

  /**
   * A phase or a move taken back takes its line with it, so the owner of the place takes back their own and what no
   * person wrote, and none of a guest's: a wrong one they correct.
   */
  public async refuseTakingBack(ctx: AccessContext, grant: Grant, line: QueryFilter<EntryDocument>): Promise<void> {
    if (!grant.asHost) return;

    const written = await this.entryRows
      .findOne(line, { authorId: 1, source: 1 })
      .sort({ createdAt: -1 })
      .lean<Pick<EntryDocument, 'authorId' | 'source'>>();
    if (!written || writtenByAnother(ctx, written)) refuseTheHost(grant);
  }

  /** The same on the plant itself, where its harvest or its end can be taken back as well, or a weight emptied. */
  public async refuseTakingHarvestBack(ctx: AccessContext, grant: Grant, plantId: string, body: PlantUpdate): Promise<void> {
    if (!grant.asHost) return;

    const plant = await this.plants.findOne({ id: plantId }).lean<PlantDocument>();
    if (plant && takesHarvestBack(plant, body)) await this.refuseTakingBack(ctx, grant, { growId: plant.growId, kind: 'harvest', plantIds: plantId });
  }

  public removePhase(growId: string, phaseId: string): Promise<void> {
    return this.phases.removePhase(growId, phaseId);
  }

  /**
   * A move: the open placement of these plants is closed and a new one opened.
   * Where it covered plants that are not moving, they keep the place they are
   * in under a row of their own - a placement states a set of plants, and a set
   * cannot shrink.
   */
  public async addPlacement(ctx: AccessContext, growId: string, body: PlacementCreate, authorId: string | null, hide: Redaction): Promise<Placement> {
    const grow = await this.require(growId);
    const startedAt = body.startedAt ? heldToNow(new Date(body.startedAt)) : new Date();
    requireStillRunning(grow, startedAt, 'startedAt');
    await this.scopeOf(grow, body.plantIds ?? null);
    await this.requireSpaceFor(ctx, body.spaceId);
    if (standsThereAlready(grow, body.spaceId, body.plantIds ?? null)) {
      throw conflict('grow_already_there', 'The plants already stand in that place, and a move to where they stand moves nothing.');
    }

    const placement = await this.movePlants(grow, { spaceId: body.spaceId, startedAt, plantIds: body.plantIds ?? null }, authorId);

    return serialisePlacement(placement, hide);
  }

  /** The move itself, which a split makes as well: the open placement of these plants is closed and a new one opened. */
  private async movePlants(grow: GrowDocument, move: Move, authorId: string | null): Promise<PlacementDocument> {
    const everything = await this.scopeOf(grow, null);
    const moving = new Set(move.plantIds ?? everything);
    // A move that names no plants is the whole grow moving, and a grow with no
    // plants of its own - a migrated one has none - moves as much as any other.
    // Asked as "is this every plant" rather than by matching ids, which an empty
    // set never does, and which would leave the grow open in two places at once.
    const takesEverything = move.plantIds === null;
    // A move written into the record of a grow that has ended is a repair of
    // where it stood, and it stood there until the grow ended - not until now,
    // which an open row would say, putting a finished grow back in a tent.
    const placement: PlacementDocument = {
      id: uuidv4(),
      spaceId: move.spaceId,
      startedAt: move.startedAt,
      endedAt: grow.endedAt,
      plantIds: move.plantIds,
    };

    const left = new Set<string | null>();
    const placements = grow.placements.flatMap<PlacementDocument>(existing => {
      const covered = existing.plantIds ?? everything;
      if (existing.endedAt !== null || !(takesEverything || covered.some(plantId => moving.has(plantId)))) return [existing];
      if (move.startedAt < existing.startedAt) {
        throw unprocessable(
          'moved_before_it_stood_there',
          'Plants cannot leave a place before they arrived in it. Date the move later, or correct the stay it ends.',
          [{ field: 'startedAt', code: 'before_start', detail: existing.startedAt.toISOString() }],
        );
      }
      left.add(existing.spaceId);

      const stayed = covered.filter(plantId => !moving.has(plantId));
      return [
        { ...existing, endedAt: move.startedAt },
        ...(stayed.length > 0
          ? [
              {
                id: uuidv4(),
                spaceId: existing.spaceId,
                startedAt: move.startedAt,
                endedAt: null,
                plantIds: stayed,
                seenUntil: existing.seenUntil ?? null,
              },
            ]
          : []),
      ];
    });

    await this.writePlacements(grow, [...placements, placement]);

    // The line says from where to where, by the names the places have now: the
    // one left may be removed a moment later - a removal moves the grow first -
    // and a removed place is in no list a reader could look its name up in.
    // Plants gathered from two places, and a split that stays where it is, have
    // no one place they came from.
    const [origin] = left.size === 1 && !left.has(move.spaceId) ? [...left] : [];
    const names = await this.namesOf([move.spaceId, ...left]);

    await this.entries.write({
      source: 'human',
      authorId,
      growId: grow.id,
      spaceId: move.spaceId,
      plantIds: move.plantIds ?? [],
      occurredAt: move.startedAt,
      values: {
        kind: 'move',
        placementId: placement.id,
        spaceId: move.spaceId,
        to: names(move.spaceId),
        ...(origin === undefined ? {} : { from: names(origin) }),
      },
    });

    return placement;
  }

  /**
   * The list is worked out from the grow as it was read and written whole, so it is written only over that list: of two
   * moves made at once the second would otherwise take the first one's stay away and leave its line in the diary.
   */
  private async writePlacements(grow: GrowDocument, placements: PlacementDocument[]): Promise<void> {
    const asRead = grow.placements.map(({ id, spaceId, startedAt, endedAt, plantIds, seenUntil }) => ({
      placements: { $elemMatch: { id, spaceId, startedAt, endedAt, plantIds, seenUntil: seenUntil ?? null } },
    }));
    const { matchedCount } = await this.grows.updateOne(
      { id: grow.id, $and: [{ placements: { $size: grow.placements.length } }, ...asRead] },
      { $set: { placements } },
    );
    if (matchedCount === 0) {
      throw conflict('grow_moved_meanwhile', 'Where this grow stands was changed at the same moment. Look at it again before you move it.');
    }
  }

  /** What each of these places is called, a removed one included; null for "no fixed place" and for a place that is not there. */
  private async namesOf(spaceIds: (string | null)[]): Promise<(spaceId: string | null) => string | null> {
    const ids = spaceIds.filter(spaceId => spaceId !== null);
    const rows = ids.length > 0 ? await this.spaces.find({ id: { $in: ids } }, { id: 1, name: 1 }).lean<Pick<SpaceDocument, 'id' | 'name'>[]>() : [];

    return spaceId => rows.find(row => row.id === spaceId)?.name ?? null;
  }

  /**
   * A placement recorded wrongly, `endedAt` included - which is also how a
   * placement somebody forgot to close is closed on the day the plants really
   * left. Moving them is `POST /grows/{id}/placements` and appends a row; this
   * repairs the row that is already there, and the line that announced it with
   * it, because the timeline says where the plants went and would otherwise go
   * on saying the wrong thing.
   */
  public async updatePlacement(ctx: AccessContext, growId: string, placementId: string, body: PlacementUpdate, hide: Redaction): Promise<Placement> {
    const grow = await this.require(growId);
    const standing = grow.placements.find(placement => placement.id === placementId);
    if (!standing) throw notFound('placement_not_found', 'There is no placement of that grow with that id.');

    if (body.plantIds !== undefined && body.plantIds !== null) await this.scopeOf(grow, body.plantIds);
    if (body.spaceId !== undefined) await this.requireSpaceFor(ctx, body.spaceId);

    const corrected: PlacementDocument = {
      ...standing,
      spaceId: body.spaceId === undefined ? standing.spaceId : body.spaceId,
      startedAt: body.startedAt ? new Date(body.startedAt) : standing.startedAt,
      endedAt: body.endedAt === undefined ? standing.endedAt : body.endedAt === null ? null : new Date(body.endedAt),
      plantIds: body.plantIds === undefined ? standing.plantIds : body.plantIds,
      // When its owner's access ended was said of the place it stood in, not of the one it is corrected to.
      seenUntil: body.spaceId === undefined || body.spaceId === standing.spaceId ? (standing.seenUntil ?? null) : null,
    };

    // Asked of a start that is being moved: a stay left before the grow's own start by a later correction of that stays correctable.
    if (corrected.startedAt.getTime() !== standing.startedAt.getTime()) requireBegun(grow, corrected.startedAt, 'startedAt');
    if (corrected.endedAt !== null && corrected.endedAt < corrected.startedAt) {
      throw unprocessable('placement_ends_before_it_starts', 'Plants cannot leave a place before they arrived in it.', [
        { field: 'endedAt', code: 'before_start', detail: 'The end of a placement is not earlier than its start.' },
      ]);
    }

    const placements = [...grow.placements.filter(placement => placement.id !== placementId), corrected].sort(
      (one, other) => one.startedAt.getTime() - other.startedAt.getTime(),
    );
    await this.writePlacements(grow, placements);

    await this.entryRows.updateOne(
      { growId, kind: 'move', 'values.placementId': placementId },
      {
        $set: {
          occurredAt: corrected.startedAt,
          spaceId: corrected.spaceId,
          plantIds: corrected.plantIds ?? [],
          'values.spaceId': corrected.spaceId,
          // And the place's name with it, where the place is what was corrected.
          ...(body.spaceId === undefined ? {} : { 'values.to': (await this.namesOf([corrected.spaceId]))(corrected.spaceId) }),
        },
      },
    );

    return serialisePlacement(corrected, hide);
  }

  /**
   * A move that never happened. The line that announced it goes with it, because
   * a diary entry naming a placement that is gone points at nothing - and the stay
   * the move closed goes on as if it had not been made (`undoneMove`): the plants
   * stand where they stood, for as long as the stay taken back lasted.
   *
   * A grow always answers where it is - the overview, the diary's days and
   * `access()` all read the open placements to say which spaces a grow is in -
   * so the last open one is not removed where no stay before it takes over: the
   * grow's first. Saying "nowhere" is a move to a `spaceId` of null, which is a
   * place a grow can be in rather than the absence of one.
   */
  public async removePlacement(growId: string, placementId: string): Promise<void> {
    const grow = await this.require(growId);
    const gone = grow.placements.find(placement => placement.id === placementId);
    if (!gone) throw notFound('placement_not_found', 'There is no placement of that grow with that id.');

    // A running grow has to answer where it is now; one that has ended answers
    // where it last stood, which any row left behind can say.
    const kept = undoneMove(grow.placements, gone, await this.scopeOf(grow, null));
    if (grow.endedAt === null ? !kept.some(placement => placement.endedAt === null) : kept.length === 0) {
      throw conflict(
        'grow_stands_nowhere',
        'This is where the grow first stood, and no stay before it can take over. Move the grow instead of removing it.',
      );
    }

    await this.writePlacements(grow, kept);
    await this.entryRows.deleteMany({ growId, kind: 'move', 'values.placementId': placementId });
  }

  /**
   * A cover is shown wherever the grow is, its public page included, so it is one of this grow's pictures - its own,
   * one a line of its diary shows, or a still of a camera standing where the grow stood when it was taken, the rule a
   * public page serves stills by - and never another account's picture, an avatar or an export, which a public page
   * would otherwise serve to anybody by being named here.
   */
  private async requireCover(stored: GrowDocument, mediaId: string): Promise<void> {
    const [grow] = await this.access.seen([stored], null);
    const picture = await this.media
      .findOne({ id: mediaId }, { id: 1, growId: 1, cameraId: 1, kind: 1, capturedAt: 1, uploadedBy: 1 })
      .lean<MediaDocument | null>();
    if (picture && picture.kind !== 'export' && picture.kind !== 'avatar' && (await this.showsTheGrow(grow, picture))) return;
    throw unprocessable('cover_not_of_grow', 'A cover is one of the pictures of this grow.', [
      { field: 'coverMediaId', code: 'not_allowed', detail: 'A picture of this grow, or a still of a camera where it stood.' },
    ]);
  }

  private async showsTheGrow(grow: GrowDocument, picture: MediaDocument): Promise<boolean> {
    if (picture.growId === grow.id) return true;
    if (picture.cameraId !== null && picture.kind === 'still') {
      const camera = await this.cameras.findOne({ id: picture.cameraId }, { spaceId: 1, placements: 1 }).lean<PlacedCamera | null>();
      const place = camera ? placeAt(camera, new Date(picture.capturedAt)) : null;
      if (place && shotDuring(grow.placements, place, picture)) return true;
    }
    // One a line shows counts where the line's writer uploaded it.
    if (picture.cameraId !== null || picture.uploadedBy === null) return false;
    return (await this.entryRows.exists({ growId: grow.id, mediaIds: picture.id, authorId: picture.uploadedBy })) !== null;
  }

  /**
   * Putting plants into a space that exists is managing that space, which the guard on the route has not decided
   * about - and a place that has ended takes no plants: a grow started in it or moved there would stand on no screen.
   */
  private async requireSpaceFor(ctx: AccessContext, spaceId: string | null | undefined): Promise<void> {
    if (!spaceId) return;
    await this.access.require(ctx, subjectRef('space', spaceId), 'manage');
    await refuseEndedId(this.spaces, spaceId);
  }

  // -------------------------------------------------------------------------
  // Harvests and splits
  // -------------------------------------------------------------------------

  /**
   * Cutting plants down. Naming none takes every plant that is still standing,
   * which is the ordinary harvest; naming some is the staggered one, and the
   * rest of the grow carries on above them.
   *
   * A grow ends when its last plant comes down, because there is nothing left
   * for it to be a story of. It ends on the day of the harvest rather than the
   * day it was typed in, so the day counter stops where the grow really did.
   */
  public async harvest(growId: string, body: HarvestCreate, authorId: string | null, hide: Redaction): Promise<HarvestResult> {
    const grow = await this.require(growId);
    const standing = await this.plantsOf(growId);

    const named = body.plantIds ?? null;
    if (named !== null) await this.scopeOf(grow, named);

    const cut = named === null ? standing.filter(plant => plant.status === 'active') : standing.filter(plant => named.includes(plant.id));
    const again = cut.filter(plant => plant.harvest !== null);
    if (again.length > 0) {
      throw conflict('plants_already_harvested', 'Some of the plants named have already come down. Correct what one weighed on the plant itself.', [
        { field: 'plantIds', code: 'already_harvested', detail: again.map(plant => plant.label).join(', ') },
      ]);
    }
    if (cut.length === 0) throw conflict('nothing_to_harvest', 'Every plant of this grow has already come down.');

    const harvestedAt = body.harvestedAt ? heldToNow(new Date(body.harvestedAt)) : new Date();
    requireStillRunning(grow, harvestedAt, 'harvestedAt');
    requireBegun(grow, harvestedAt, 'harvestedAt');
    const wet = shareOut(body.wetWeightG ?? null, cut.length);
    const dry = shareOut(body.dryWeightG ?? null, cut.length);

    const harvested = cut.map((plant, index) => ({
      ...plant,
      status: 'harvested' as const,
      harvest: { harvestedAt, wetWeightG: wet[index], dryWeightG: dry[index] },
    }));

    await this.plants.bulkWrite(
      harvested.map(plant => ({ updateOne: { filter: { id: plant.id }, update: { $set: { status: plant.status, harvest: plant.harvest } } } })),
    );

    const plantIds = harvested.map(plant => plant.id);
    const entry = await this.entries.write({
      source: 'human',
      authorId,
      growId,
      spaceId: spaceOf(grow, plantIds),
      plantIds,
      occurredAt: harvestedAt,
      // The totals as they were typed in, not a plant's share of them: the
      // timeline states the harvest, and the shares are the plants' own.
      values: { kind: 'harvest', wetWeightG: body.wetWeightG ?? null, dryWeightG: body.dryWeightG ?? null },
    });

    if (standing.every(plant => plantIds.includes(plant.id) || plant.status !== 'active') && grow.endedAt === null) {
      await this.grows.updateOne({ id: growId }, { $set: { endedAt: harvestedAt } });
      await this.restReminders(growId, harvestedAt);
    }

    return { plants: harvested.map(plant => serialisePlant(plant, hide)), entryId: entry.id };
  }

  /**
   * A harvest line dated anew. The line and the harvest of its plants are one fact, so the plants come down on the new
   * day too - those cut on the line's old one, a plant corrected on its own keeps its date. A grow that ended with its
   * last harvest ends with the last one still, and its reminders rest from then.
   */
  public async redateHarvest(line: Pick<EntryDocument, 'growId' | 'plantIds' | 'occurredAt'>, harvestedAt: Date): Promise<void> {
    const grow = line.growId === null ? null : await this.grows.findOne({ id: line.growId }).lean<GrowDocument>();
    if (!grow) return;
    requireBegun(grow, harvestedAt, 'occurredAt');

    const cut = (await this.plantsOf(grow.id)).filter(plant => plant.harvest !== null);
    const moved = cut.filter(plant => line.plantIds.includes(plant.id) && plant.harvest!.harvestedAt.getTime() === line.occurredAt.getTime());
    const lastOf = (dates: Date[]): Date => new Date(Math.max(...dates.map(date => date.getTime())));
    const endedByHarvest = moved.length > 0 && grow.endedAt?.getTime() === lastOf(cut.map(plant => plant.harvest!.harvestedAt)).getTime();
    if (!endedByHarvest) requireStillRunning(grow, harvestedAt, 'occurredAt');

    await this.plants.updateMany({ id: { $in: moved.map(plant => plant.id) } }, { $set: { 'harvest.harvestedAt': harvestedAt } });
    if (!endedByHarvest) return;

    const endedAt = lastOf(cut.map(plant => (moved.includes(plant) ? harvestedAt : plant.harvest!.harvestedAt)));
    await this.grows.updateOne({ id: grow.id }, { $set: { endedAt } });
    await this.reminders.updateMany(
      { 'subject.type': 'grow', 'subject.id': grow.id, restingSince: grow.endedAt },
      { $set: { restingSince: endedAt } },
    );
  }

  /**
   * A harvest whose line is taken back: the plants cut with it stand again, and a grow that ended with it runs on, as
   * one reopened does. A plant corrected on its own since keeps its harvest.
   */
  public async takeHarvestBack(ctx: AccessContext, line: Pick<EntryDocument, 'growId' | 'plantIds' | 'occurredAt'>): Promise<void> {
    const stood = await this.plants.updateMany(
      { growId: line.growId, id: { $in: line.plantIds }, 'harvest.harvestedAt': line.occurredAt },
      { $set: { status: 'active', harvest: null } },
    );
    if (stood.matchedCount === 0) return;

    const ended = await this.grows.exists({ id: line.growId, endedAt: line.occurredAt });
    if (ended) await this.update(ctx, line.growId!, { endedAt: null }, NOTHING_HIDDEN);
  }

  /**
   * Some plants go their own way while the rest of the grow carries on: a mother
   * kept back, a clone run started beside its parents, four drying in the fridge
   * while four go on flowering.
   *
   * It is one action rather than a phase and a move made in turn, because those
   * two would each leave the grow half split, and because the phase has to be
   * read from where the plants have gone: the split is placed first, so a stage
   * with a preset puts the fridge on it and snapshots what the fridge runs.
   */
  public async split(ctx: AccessContext, growId: string, body: SplitCreate, authorId: string | null, hide: Redaction): Promise<SplitResult> {
    const grow = await this.require(growId);
    await this.scopeOf(grow, body.plantIds);

    if (body.stage === undefined && body.spaceId === undefined) {
      throw unprocessable('split_does_nothing', 'A split gives the plants a phase of their own, a place of their own, or both.', [
        { field: 'stage', code: 'nothing_to_do', detail: 'Name a stage, a space, or both.' },
      ]);
    }

    const startedAt = body.startedAt ? heldToNow(new Date(body.startedAt)) : new Date();
    requireStillRunning(grow, startedAt, 'startedAt');
    await this.requireSpaceFor(ctx, body.spaceId);
    if (body.spaceId === undefined && body.stage !== undefined) await this.requireClimateFor(ctx, growId, body);

    const placement =
      body.spaceId === undefined ? null : await this.movePlants(grow, { spaceId: body.spaceId, startedAt, plantIds: body.plantIds }, authorId);

    const phase =
      body.stage === undefined
        ? null
        : await this.enterPhase(
            growId,
            { stage: body.stage, preset: body.preset ?? null, plantIds: body.plantIds, startedAt },
            placement ? placement.spaceId : spaceOf(grow, body.plantIds),
            authorId,
          );

    return {
      plantIds: body.plantIds,
      phase: phase && serialisePhase(phase, hide),
      placement: placement && serialisePlacement(placement, hide),
    };
  }

  /** The plants a request is about: the ones it names, checked against the grow, or all of them. */
  private async scopeOf(grow: GrowDocument, plantIds: string[] | null): Promise<string[]> {
    const standing = (await this.plantsOf(grow.id)).map(plant => plant.id);
    if (plantIds === null) return standing;

    const strangers = plantIds.filter(plantId => !standing.includes(plantId));
    if (strangers.length > 0) {
      throw unprocessable('plants_not_in_grow', 'Some of the plants named are not in this grow.', [
        { field: 'plantIds', code: 'unknown', detail: strangers.join(', ') },
      ]);
    }

    return plantIds;
  }

  /** The controller whose climate the phase snapshots: the first device in the space that states targets at all. */
  private async controllerIn(spaceId: string | null): Promise<{ deviceId: string; targets: PhaseTargets } | null> {
    if (spaceId === null) return null;

    const devices = await this.devices.find({ spaceId }, { id: 1, type: 1, configuration: 1 }).lean<StoredDevice[]>();

    for (const device of devices) {
      const targets = aimedAt(device.type, device.configuration);
      if (targets) return { deviceId: device.id, targets };
    }

    return null;
  }
}

/** Whether a phase is asked for with a climate - a preset's, or the stage's own. */
const writesClimate = (asked: { preset?: string | null; climate?: boolean }): boolean => (asked.preset ?? null) !== null || asked.climate === true;

const slugify = (name: string): string =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/**
 * Nothing can happen to a grow after it ended. A phase, a move, a split or a
 * harvest dated later than its end would be a story that goes on past its own
 * last page: the report cuts every chapter at the end and drops what began
 * after it, while the diary goes on carrying the line that announced it - and
 * a move opens a placement, which puts a finished grow back in a tent.
 *
 * What is dated up to the end is still allowed, because that is a repair of the
 * record rather than something new happening to it: a stage somebody forgot to
 * enter, a move logged late. A grow that has not really ended is reopened first,
 * which is `PATCH /grows/{id}` with `endedAt: null`.
 */
const requireStillRunning = (grow: GrowDocument, at: Date, field: string): void => {
  if (grow.endedAt === null || at.getTime() <= grow.endedAt.getTime()) return;

  throw conflict(
    'grow_ended',
    'This grow has ended. Nothing can happen to it after the day it ended; start a new grow, or reopen this one if it has not really ended.',
    [{ field, code: 'after_the_end', detail: grow.endedAt.toISOString() }],
  );
};

/**
 * And nothing happened to it before it began. A harvest from before the start would end the grow on no day of its own
 * and leave its diary without a single one. A phase is the exception, and is not asked: the days are counted from it.
 */
const requireBegun = (grow: GrowDocument, at: Date, field: string): void => {
  const origin = growOriginOf(grow);
  if (at >= origin) return;

  throw unprocessable('before_the_grow_began', 'That is before the grow began. Date it later, or correct when the grow started.', [
    { field, code: 'before_start', detail: origin.toISOString() },
  ]);
};

const notInTheFuture = (at: Date, field: 'startedAt' | 'endedAt'): Date => {
  if (at.getTime() <= Date.now() + CLOCK_SKEW_MS) return heldToNow(at);

  throw badRequest(
    field === 'startedAt' ? 'started_in_the_future' : 'ended_in_the_future',
    'A grow records what has happened; its start and its end can be backdated but not postdated.',
    [{ field, code: 'in_the_future', detail: at.toISOString() }],
  );
};

/**
 * The span a correction leaves the grow with. The day counter, the diary's days
 * and the report all count from the start to the end, and an end before the
 * start is a grow of minus ten days - the placements and the share links
 * already refuse a span that runs backwards, and so does the grow they belong to.
 */
const requireSpan = (grow: GrowDocument, body: GrowUpdate): { grow: GrowDocument; startedAt: Date; endedAt: Date | null } => {
  const startedAt = body.startedAt ? notInTheFuture(new Date(body.startedAt), 'startedAt') : grow.startedAt;
  const endedAt = body.endedAt === undefined ? grow.endedAt : body.endedAt === null ? null : notInTheFuture(new Date(body.endedAt), 'endedAt');

  if (endedAt !== null && endedAt.getTime() < startedAt.getTime()) {
    throw unprocessable('grow_ends_before_it_starts', 'A grow cannot end before it started.', [
      { field: body.endedAt === undefined ? 'startedAt' : 'endedAt', code: 'before_start', detail: endedAt.toISOString() },
    ]);
  }

  return { grow, startedAt, endedAt };
};

/**
 * A key is what a reading is filed under, so two definitions sharing one would
 * make every reading of either ambiguous. Refused where the list is written
 * rather than sorted out where it is read.
 */
const requireDistinctKeys = (definitions: MeasurementDefinition[]): void => {
  const keys = definitions.map(definition => definition.key);
  const twice = keys.find((key, at) => keys.indexOf(key) !== at);
  if (!twice) return;

  throw unprocessable('measurement_key_twice', 'Two measurements of a grow cannot share a key.', [
    { field: 'measurements', code: 'duplicate', detail: twice },
  ]);
};

/**
 * A grow that turns out to be photoperiodic takes the flip of its grid: it had none only as an autoflower, and without
 * one its scheme would not follow it into flower. One that was photoperiodic already keeps what its grower set.
 */
const flipRegained = (grow: GrowDocument): Record<string, unknown> =>
  grow.type === 'autoflower' && grow.scheme && grow.scheme.flipWeek === null ? { 'scheme.flipWeek': flipWeekOf(grow.scheme.grid) } : {};

/**
 * Refuses a target that runs downwards and a name another measurement has, as the app does before it sends them: only
 * where this write brings it.
 */
const requireClearMeasurements = (wanted: readonly MeasurementDefinition[], stored: readonly MeasurementDefinition[]): void => {
  const refused = refusedMeasurement(wanted, stored);
  if (!refused) return;
  const { code, measurement } = refused;
  const inverted = code === 'measurement_target_inverted';
  throw unprocessable(code, inverted ? 'A target runs from the lower value to the higher.' : 'Two measurements of a grow cannot share a name.', [
    { field: 'measurements', code: inverted ? 'inverted' : 'duplicate', detail: measurement.name },
  ]);
};

const storedHarvestOf = (harvest: PlantUpdate['harvest']): PlantDocument['harvest'] =>
  harvest ? { ...harvest, harvestedAt: new Date(harvest.harvestedAt) } : null;

/** Whether a plant is left with less of its end than it had: none, another one, or one without a weight it had. A corrected figure or day is no less. */
const takesHarvestBack = ({ status, harvest }: PlantDocument, now: PlantUpdate): boolean =>
  (now.status !== undefined && status !== 'active' && now.status !== status) ||
  (now.harvest !== undefined &&
    harvest !== null &&
    (now.harvest === null ||
      (harvest.wetWeightG !== null && now.harvest.wetWeightG === null) ||
      (harvest.dryWeightG !== null && now.harvest.dryWeightG === null)));

/**
 * What a plant added without a name is called: its strain with the number after the highest one in use. Counting
 * the strain's plants put a new one into a name still taken once one before it was deleted - two "OG Kush 3" in the
 * harvest sheet and the diary. A name somebody gave by hand to another plant is passed over as well.
 */
const nextLabel = (strain: string, plants: readonly Pick<PlantDocument, 'label'>[]): string => {
  const taken = new Set(plants.map(plant => nameKey(plant.label)));
  const stem = nameKey(strain);
  const used = plants.flatMap(plant => {
    const counted = /^(.*\S)\s+(\d{1,6})$/u.exec(nameKey(plant.label));
    return counted && counted[1] === stem ? [Number(counted[2])] : [];
  });
  let number = Math.max(0, ...used) + 1;
  while (taken.has(nameKey(`${strain} ${number}`))) number += 1;
  return `${strain} ${number}`;
};

/** Where the plants a request is about stand: the open placement that still covers them. */
const spaceOf = (grow: GrowDocument, plantIds: string[]): string | null => {
  const open = grow.placements
    .filter(placement => placement.endedAt === null)
    .sort((one, other) => other.startedAt.getTime() - one.startedAt.getTime());

  const covering = open.find(placement => placement.plantIds === null || placement.plantIds.some(plantId => plantIds.includes(plantId)));
  return covering?.spaceId ?? null;
};

/**
 * Whether every plant a move names already stands where it is to go: each open stay covering one of them is there.
 * Such a move ended the stay and began it again in the same place, and the diary said the grow had been put where it
 * stood. A grow that has ended has no open stay, and a move written into its record is a repair.
 */
const standsThereAlready = (grow: GrowDocument, spaceId: string | null, plantIds: string[] | null): boolean => {
  const covering = grow.placements.filter(
    placement =>
      placement.endedAt === null && (plantIds === null || placement.plantIds === null || placement.plantIds.some(id => plantIds.includes(id))),
  );
  return covering.length > 0 && covering.every(placement => placement.spaceId === spaceId);
};

/**
 * The placements once a move is taken back. Each stay it closed - ended the instant it began, holding its plants -
 * runs on to where the stay taken back ended, so the plants stand where they stood; where only some plants had
 * moved, the row the move opened for those that stayed is folded back into it. A stay closed by hand at another
 * instant, or one whose stayed plants have moved on since, is left as it is.
 */
const undoneMove = (placements: readonly PlacementDocument[], gone: PlacementDocument, everything: readonly string[]): PlacementDocument[] => {
  const plantsOf = (one: PlacementDocument): string[] => one.plantIds ?? [...everything];
  const moved = new Set(plantsOf(gone));
  const rest = placements.filter(one => one.id !== gone.id);
  const closed = rest.filter(
    one => one.endedAt?.getTime() === gone.startedAt.getTime() && (gone.plantIds === null || plantsOf(one).some(id => moved.has(id))),
  );
  const reopened = closed.flatMap((before): { before: PlacementDocument; behind: PlacementDocument | null }[] => {
    const stayed = plantsOf(before).filter(id => !moved.has(id));
    if (stayed.length === 0) return [{ before, behind: null }];
    // The plants that did not go stood on in a row of their own, which has to be standing still to be folded back.
    const behind = rest.find(
      one =>
        one.endedAt === null &&
        gone.endedAt === null &&
        one.spaceId === before.spaceId &&
        one.startedAt.getTime() === gone.startedAt.getTime() &&
        one.plantIds !== null &&
        one.plantIds.length === stayed.length &&
        stayed.every(id => one.plantIds!.includes(id)),
    );
    return behind ? [{ before, behind }] : [];
  });

  return rest
    .filter(one => !reopened.some(({ behind }) => behind === one))
    .map(one => (reopened.some(({ before }) => before === one) ? { ...one, endedAt: gone.endedAt } : one));
};
