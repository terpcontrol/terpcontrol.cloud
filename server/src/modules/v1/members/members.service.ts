import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import type { Membership, MembershipCreate, MembershipPage, MembershipUpdate, Person } from '@fg2/shared-types/v1';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext, Grant } from '@common/v1/access.types';
import { endSightWith } from '@common/v1/grow-sight';
import { findPage, mapPage } from '@common/v1/pages';
import { peopleNamed } from '@common/v1/people';
import { conflict, notFound } from '@common/v1/problem';
import { PageQuery } from '@common/v1/validation';
import { isDuplicateKey } from '@database/duplicate-key';
import { MODEL_V1 } from '@database/models';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { InviteDocument } from '@database/schemas/v1/invites.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { namedLike, StoredUser } from '@database/schemas/v1/users.schema';
import { SpacesService } from '@modules/v1/space/spaces.service';
import { accountOf } from '../caller';

/**
 * The `memberships` collection: who, besides the owner, is in a space.
 *
 * The owner is `spaces.ownerId` and never a row here, so there is no `owner`
 * role and a space nobody has been let into holds no document at all. A
 * membership on a room covers every space grouped under it, which `access()`
 * already implements for reading; the list and the writes below agree with that
 * by answering the room's rows beside the space's own and by refusing to change
 * either from the wrong end - a row on the room reaches into every tent in it,
 * so ending it from inside one of them would take somebody out of all the
 * others as a side effect of a button that named this tent.
 */
@Injectable()
export class MembersService {
  constructor(
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    // Read here as well as in the invites service: a row remembers the code it
    // was written by, and taking the row out has to be able to take that code
    // with it. The other direction already exists - the invites service asks
    // this one to write the row a redemption makes - so the model is injected
    // rather than the service, which would be a circle.
    @InjectModel(MODEL_V1.invite) private readonly invites: Model<InviteDocument>,
    // The list says when each person was last here, which is a fact of the
    // timeline and of nothing this module stores.
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.reminder) private readonly reminders: Model<ReminderDocument>,
    private readonly access: AccessService,
    private readonly spacesService: SpacesService,
  ) {}

  /**
   * Everybody in a space: its own rows and those of the room it stands in,
   * oldest first, because a member list is read in the order people arrived.
   *
   * It is answered to whoever is actually in the tent and to nobody else. `view`
   * on a space is also what a share link grants, and who else holds a key to
   * somebody's tent is not part of what a link was handed out to show - so the
   * grant has to name one of the three who belong here rather than merely say
   * yes.
   */
  public async list(spaceId: string, grant: Grant, query: PageQuery): Promise<MembershipPage> {
    const space = await this.spacesService.require(spaceId);
    this.refuseAnOutsider(grant);

    const covering = space.roomId ? [spaceId, space.roomId] : [spaceId];
    const page = await findPage(this.memberships, [{ spaceId: { $in: covering } }], query, { order: 'asc' });
    const room = space.roomId ? await this.spaces.findOne({ id: space.roomId }, { id: 1, name: 1 }).lean<Pick<SpaceDocument, 'id' | 'name'>>() : null;

    return {
      ...mapPage(page, serialise),
      people: await this.peopleOf(page.items, space.ownerId),
      // Named rather than left as an id, because somebody who is in the tent
      // alone never meets the room in any other list and would have nothing to
      // draw "via Grow room" from.
      room: room ? { id: room.id, name: room.name } : null,
      activity: await this.activityOf(space, page.items),
    };
  }

  /**
   * When each of these people last wrote here, which is the one thing on a
   * member row that says whether letting somebody in came to anything.
   *
   * What counts as here is what the tent's own timeline shows: a line naming
   * this space, or naming a grow that has stood in it. The grow half matters
   * because almost everything a person logs is logged about the grow rather
   * than about the room it stands in, and a list that asked only for the space
   * would date every gardener as never.
   *
   * One aggregate for the whole page rather than a query per row: the list is
   * drawn as one screen, and a member list of twenty people is not twenty reads
   * of the busiest collection in the database. Somebody who has written nothing
   * is left out rather than carried with a null, because absent is the only
   * honest value for a date that does not exist - and the owner is asked about
   * beside the members, since the screen draws their row too.
   */
  private async activityOf(space: SpaceDocument, rows: readonly MembershipDocument[]): Promise<MembershipPage['activity']> {
    const people = [...new Set([...rows.map(row => row.userId), space.ownerId])];
    const grows = await this.grows.find({ placements: { $elemMatch: { spaceId: space.id } } }, { id: 1 }).lean<Pick<GrowDocument, 'id'>[]>();

    // Every placement and not only the open one: a grow that left this tent in
    // spring was written in this tent while it stood here, and the timeline
    // that shows those lines is the one this date is read off.
    const newest = await this.entries.aggregate<{ _id: string; lastEntryAt: Date }>([
      { $match: { authorId: { $in: people }, $or: [{ spaceId: space.id }, { growId: { $in: grows.map(grow => grow.id) } }] } },
      { $group: { _id: '$authorId', lastEntryAt: { $max: '$occurredAt' } } },
      { $sort: { lastEntryAt: -1 } },
    ]);

    return newest.map(row => ({ userId: row._id, lastEntryAt: row.lastEntryAt.toISOString() }));
  }

  /**
   * Adding somebody by the name the host types. There is no directory: the
   * handle has to belong to an account this one already grows with, and every
   * other handle - including one nobody holds - is the same not-found, so that
   * the field cannot be used to ask who has an account here.
   *
   * A stranger is reached with an invite code instead, which they redeem
   * themselves. That is the difference between the two halves of the sheet:
   * being put into a tent is something the people already in it do to each
   * other, and walking into one nobody there has heard of is the guest's own
   * act.
   */
  public async add(ctx: AccessContext, spaceId: string, body: MembershipCreate): Promise<Membership> {
    const space = await this.spacesService.requireStanding(spaceId);
    const person = await this.knownTo(ctx, body.handle);

    if (person.id === space.ownerId) throw conflict('owner_here', 'This account owns the space, which is more than any membership gives.');

    return this.join(spaceId, person.id, body.role, { invitedBy: accountOf(ctx), inviteId: null });
  }

  /**
   * Writing the row, which is also where a redeemed invite lands. The uniqueness
   * is per space and person exactly: somebody who is in the room may still be
   * given a role of their own in one tent inside it, and `access()` takes the
   * stronger of the two.
   */
  public async join(
    spaceId: string,
    userId: string,
    role: Membership['role'],
    by: { invitedBy: string | null; inviteId: string | null },
  ): Promise<Membership> {
    const here = conflict('already_a_member', 'This account is already in this space.');
    if (await this.memberships.exists({ spaceId, userId })) throw here;

    const row: MembershipDocument = { id: uuidv4(), spaceId, userId, role, invitedBy: by.invitedBy, inviteId: by.inviteId, createdAt: new Date() };
    try {
      await this.memberships.create(row);
    } catch (error) {
      // Two at once: the other one let them in.
      throw isDuplicateKey(error) ? here : error;
    }

    return serialise(row);
  }

  /** The role is the only thing about a membership that changes; who it names never does. */
  public async update(spaceId: string, userId: string, body: MembershipUpdate): Promise<Membership> {
    await this.requireOwnRow(spaceId, userId);

    const changed = await this.memberships
      .findOneAndUpdate({ spaceId, userId }, { $set: { role: body.role } }, { returnDocument: 'after' })
      .lean<MembershipDocument>();
    if (!changed) throw notFound('membership_not_found', 'Nobody by that id is a member of this space.');

    return serialise(changed);
  }

  /**
   * Letting somebody go, and leaving of one's own accord. They are the same row
   * and so they are the same route, but not the same decision: the route asks
   * the guard only for `view`, and anybody taking out a row that is not their
   * own is held to `own` here - because the point of the member list is that a
   * guest cannot quietly show a co-guest the door.
   *
   * Leaving needs nothing beyond being able to see the space. Somebody who was
   * let into a tent has to be able to walk back out of it without asking the
   * person who let them in - being *in* the space, though, and not merely
   * holding a key to what stands in it, which is why this is refused to an
   * outsider before the row is looked up. Looked up first, the refusals
   * themselves would answer the question the list refuses: a membership that
   * exists is a `403` and one that does not is a `404`, so a link holder could
   * read the guest list one account at a time.
   *
   * Being shown the door also closes the door. The row is deleted and, when it
   * was a code that wrote it, that code is revoked in the same breath: the link
   * is still in the chat it was pasted into, and a person who has just been
   * taken out of a tent is exactly the person holding it - so without this the
   * sheet's promise lasts until they open their own history and tap Join again.
   *
   * Either way a grow of theirs standing there stays where it is, for the host
   * to see, and tells them of the place no more than up to now (`endSight`).
   */
  public async remove(ctx: AccessContext, grant: Grant, spaceId: string, userId: string): Promise<void> {
    this.refuseAnOutsider(grant);

    const row = await this.requireOwnRow(spaceId, userId);
    const shownTheDoor = ctx.isDemo || userId !== ctx.userId;

    if (shownTheDoor) await this.access.require(ctx, subjectRef('space', spaceId), 'own');

    await endSightWith({ spaces: this.spaces, grows: this.grows }, [row]);
    await this.memberships.deleteOne({ spaceId, userId });
    if (shownTheDoor) await this.closeTheWayIn(row);
    await this.handBackReminders(userId);
  }

  /**
   * What was given to somebody who is no longer let in is everybody's again:
   * a reminder for a person who cannot open the place is work nobody is told
   * of. Asked of every reminder they were given rather than of this place's,
   * because a room lets into the places inside it and a place into its grows.
   */
  private async handBackReminders(userId: string): Promise<void> {
    const asThem = { userId, isAdmin: false, isDemo: false, demoOwnerId: null, shareToken: null };
    for (const reminder of await this.reminders.find({ assigneeId: userId }, { id: 1, subject: 1 }).lean<ReminderDocument[]>()) {
      if (await this.access.access(asThem, subjectRef(reminder.subject.type, reminder.subject.id), 'log')) continue;
      await this.reminders.updateOne({ id: reminder.id, assigneeId: userId }, { $set: { assigneeId: null } });
    }
  }

  /**
   * The code somebody came in through, stopped when the host takes them out.
   *
   * Only that one code, and only when it was the host who acted. A link is one
   * key that may have been sent to several people, so revoking it is a real
   * cost and is spent where the host has just said in as many words that this
   * person is not to be in here any more; every other invite the space has out
   * is untouched, and a new link is one tap away. Somebody who leaves of their
   * own accord takes nothing down with them - the key is the host's, and a
   * guest who could kill it by walking out would be revoking on their behalf.
   *
   * Revoked rather than deleted, as the host's own Revoke does, so the list
   * still shows that the key existed and when it stopped working.
   */
  private async closeTheWayIn(row: MembershipDocument): Promise<void> {
    if (row.inviteId === null) return;

    await this.invites.updateOne({ id: row.inviteId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  }

  /**
   * The row this space may change, which is its own and never the room's. The
   * refusal says which of the two it was, because somebody looking at a member
   * list that draws both would otherwise be told a person they can see is not
   * there.
   */
  private async requireOwnRow(spaceId: string, userId: string): Promise<MembershipDocument> {
    const row = await this.memberships.findOne({ spaceId, userId }).lean<MembershipDocument>();
    if (row) return row;

    const space = await this.spacesService.require(spaceId);
    const viaRoom = space.roomId ? await this.memberships.exists({ spaceId: space.roomId, userId }) : null;

    throw viaRoom
      ? conflict('member_of_the_room', 'This account is in the room this space belongs to, and that membership is the room’s to change.')
      : notFound('membership_not_found', 'Nobody by that id is a member of this space.');
  }

  /**
   * A handle the caller already grows with: somebody who shares a space with
   * them, whichever of the two owns it. Anything else is the same refusal, a
   * handle with a public profile included - publishing a profile is consent to
   * be read, not consent to be put into somebody's tent, and a field that
   * answered differently per handle would be a way of asking who is here.
   */
  private async knownTo(ctx: AccessContext, handle: string): Promise<StoredUser> {
    const userId = accountOf(ctx);
    const person = await this.users.findOne({ ...namedLike('handle', handle), isActive: true, deletionStartedAt: null }).lean<StoredUser>();
    const unknown = notFound('handle_not_found', 'Nobody you grow with goes by that name.');
    if (!person || person.id === userId) throw unknown;

    const [mine, theirs] = await Promise.all([this.spacesOf(userId), this.spacesOf(person.id)]);
    if (![...mine].some(id => theirs.has(id))) throw unknown;

    return person;
  }

  /** Every space an account stands in, owned or joined - what "already grow with" is measured on. */
  private async spacesOf(userId: string): Promise<Set<string>> {
    const [owned, joined] = await Promise.all([
      this.spaces.find({ ownerId: userId }, { id: 1 }).lean<Pick<SpaceDocument, 'id'>[]>(),
      this.memberships.find({ userId }, { spaceId: 1 }).lean<Pick<MembershipDocument, 'spaceId'>[]>(),
    ]);

    return new Set([...owned.map(space => space.id), ...joined.map(row => row.spaceId)]);
  }

  private peopleOf(rows: readonly MembershipDocument[], ownerId: string): Promise<Person[]> {
    // The owner holds no membership row, so a list built from the rows alone
    // leaves the one person who runs the tent as the only nameless face on it -
    // which is exactly backwards for a guest trying to work out whose diary
    // they are reading. A handle is the only name anybody ever gets anyway.
    return peopleNamed(this.users, [ownerId, ...rows.map(row => row.userId)]);
  }

  /** A grant that says the caller is really in this space, rather than holding a key to what stands in it. */
  private refuseAnOutsider(grant: Grant): void {
    if (grant.grantee !== 'owner' && grant.grantee !== 'member' && grant.grantee !== 'admin') {
      throw notFound('space_not_found', 'There is no space with that id.');
    }
  }
}

/** Field by field, because `_id` rides on a stored document and never leaves the server. */
const serialise = (row: MembershipDocument): Membership => ({
  id: row.id,
  spaceId: row.spaceId,
  userId: row.userId,
  role: row.role,
  invitedBy: row.invitedBy,
  inviteId: row.inviteId,
  createdAt: row.createdAt.toISOString(),
});
