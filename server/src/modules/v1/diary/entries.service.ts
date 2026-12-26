import { Injectable } from '@nestjs/common';
import { byTheGrower } from '@common/v1/entries';
import { InjectModel } from '@nestjs/mongoose';
import { QueryFilter, Model } from 'mongoose';
import type { Entry, EntryKind, EntryPage } from '@fg2/shared-types/v1';
import { entryKind } from '@fg2/shared-types/v1-schemas';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant, SubjectRef, SubjectType, isOutsider } from '@common/v1/access.types';
import { linesHeldOf } from '@common/v1/device-placements';
import { findPage, mapPage } from '@common/v1/pages';
import { badRequest, notFound } from '@common/v1/problem';
import { clampRange, outsideRange, withinRange } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowsService } from '../grow/grows.service';
import { linesNaming, serialiseDiaryEntry, writtenFor } from './diary-entries';

/**
 * The timeline, read.
 *
 * One list, whatever it is about: a grow's diary, a tent's, one device's log and
 * one plant's history are the same rows asked for by a different scope, so the
 * screens that show them are one read with one shape.
 *
 * A scope is required rather than defaulted. "Every entry this account can see"
 * is not a screen anybody drew, and answering it would mean deciding access per
 * row instead of once - which is how a list starts handing out what a second
 * page may not see.
 */

/** What a timeline can be about. In the order a refusal names them. */
const SCOPES: readonly SubjectType[] = ['grow', 'space', 'device', 'plant'];

interface EntryListQuery {
  growId?: string;
  spaceId?: string;
  deviceId?: string;
  plantId?: string;
  startsAt?: string;
  endsAt?: string;
  kinds?: string;
  message?: string;
  limit?: number;
  cursor?: string;
}

@Injectable()
export class EntriesService {
  constructor(
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    private readonly access: AccessService,
    private readonly grows: GrowsService,
  ) {}

  public async list(ctx: AccessContext, query: EntryListQuery): Promise<EntryPage> {
    const scope = scopeOf(query);
    const grant = await this.access.require(ctx, scope, 'view');
    const hide = await this.grows.redaction(grant);

    const range = clampRange(grant, { startsAt: instantOf(query.startsAt), endsAt: instantOf(query.endsAt) });
    const conditions = [
      await this.about(scope, grant),
      withinRange('occurredAt', range),
      kindsOf(query.kinds),
      query.message ? { 'message.key': query.message } : {},
      writtenFor(grant),
    ];
    const page = await findPage(this.entries, conditions, query, { field: 'occurredAt' });

    const items = await this.access.seenLines(page.items, grant);

    return mapPage({ ...page, items }, row => serialiseDiaryEntry(row, hide, grant));
  }

  /**
   * One line, read through the same decision, the same window and the same
   * redaction as the list it would have come out of. The guard has already
   * granted it, and the grant is what says how much of it is serialised.
   *
   * The window matters as much here as in the list. A grant reaches the grow,
   * not each of its lines, so a link that was sent one fortnight of a diary
   * would otherwise hand out every other line of it one id at a time - and an
   * id is guessable enough to try. A line outside the window is not there, the
   * same answer a line of somebody else's grow gets.
   */
  public async read(ctx: AccessContext, id: string): Promise<Entry> {
    const grant = await this.access.require(ctx, subjectRef('entry', id), 'view');
    const entry = await this.entries.findOne({ id }).lean<EntryDocument>();
    // Nor is a line no page would have shown this reader: what a device or an alarm wrote is not a stranger's by its id either.
    // And the same goes for what a place's hardware wrote after a guest lost sight of the place.
    const shown = !entry?.growId || (await this.entries.exists({ $and: [{ id }, linesNaming(await this.grows.requireFor(entry.growId, grant))] }));
    if (!entry || !shown || outsideRange(entry.occurredAt, clampRange(grant)) || (isOutsider(grant) && !byTheGrower(entry))) {
      throw notFound('entry_not_found', 'There is no entry with that id.');
    }

    const [seen] = await this.access.seenLines([entry], grant);
    return serialiseDiaryEntry(seen, await this.grows.redaction(grant), grant);
  }

  /**
   * Which rows the scope names. A space takes in the lines of the devices
   * standing in it as well as its own, because a tent's timeline is what
   * happened in the tent and a controller's boot message happened in the tent.
   */
  private async about(scope: SubjectRef, grant: Grant): Promise<QueryFilter<EntryDocument>> {
    switch (scope.type) {
      case 'grow':
        return linesNaming(await this.grows.requireFor(scope.id, grant));
      case 'device':
        return { $or: await this.linesOfDevices({ id: scope.id }) };
      case 'plant':
        return { plantIds: scope.id };
      default:
        return { $or: [{ spaceId: scope.id }, ...(await this.linesOfDevices({ spaceId: scope.id }))] };
    }
  }

  private async linesOfDevices(which: QueryFilter<StoredDevice>): Promise<QueryFilter<EntryDocument>[]> {
    return linesHeldOf(await this.devices.find(which, { id: 1, 'state.claimedAt': 1, 'state.readsFrom': 1, placements: 1 }).lean<StoredDevice[]>());
  }
}

/** Exactly one, so that the decision is made once about one thing rather than per row. */
const scopeOf = (query: EntryListQuery): SubjectRef => {
  const named = SCOPES.flatMap(type => {
    const id = query[`${type}Id` as 'growId' | 'spaceId' | 'deviceId' | 'plantId'];
    return id ? [subjectRef(type, id)] : [];
  });

  if (named.length !== 1) {
    throw badRequest('one_scope_required', 'A timeline is about exactly one grow, space, device or plant.', [
      { field: 'growId', code: named.length === 0 ? 'required' : 'exclusive', detail: 'Name one of growId, spaceId, deviceId or plantId.' },
    ]);
  }

  return named[0];
};

const kindsOf = (kinds: string | undefined): QueryFilter<EntryDocument> => {
  if (!kinds) return {};

  const named = kinds
    .split(',')
    .map(kind => kind.trim())
    .filter(Boolean);
  const strangers = named.filter(kind => !(entryKind.options as readonly string[]).includes(kind));

  if (named.length === 0 || strangers.length > 0) {
    throw badRequest('unknown_entry_kind', 'A timeline is filtered by the kinds an entry can be.', [
      { field: 'kinds', code: 'unknown', detail: strangers.join(', ') || 'Name at least one kind.' },
    ]);
  }

  return { kind: { $in: named as EntryKind[] } };
};

/** The query schema has already said it is an instant; this is only the boundary where the wire's string becomes one. */
const instantOf = (value: string | undefined): Date | undefined => (value ? new Date(value) : undefined);
