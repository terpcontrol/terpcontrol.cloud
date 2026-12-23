import type { AccessNeed } from '@fg2/shared-types/v1';
import type { CameraStay } from './camera-placements';

/**
 * What every request of `/v1` is decided by. The decision itself is
 * `AccessService.access`; these are the three things it is asked about and the
 * one thing it answers.
 */

/**
 * What a route wants to do, from the widest to the narrowest. They are not a
 * ladder the code walks - each is named by the routes that need it - but `own`
 * implies the rest, `manage` implies `log` and `view`, and `log` implies `view`.
 *
 * - `own`: claim and unclaim, delete a space, grow or camera, members, invites,
 *   share links, entitlement.
 * - `manage`: configuration, alarm rules, plan, commands, sockets, camera
 *   settings, other people's entries.
 * - `log`: write entries, upload photos, complete tasks, start a visit, edit
 *   one's own entries.
 * - `view`: every read.
 */
export type Need = AccessNeed;

/** Everything a request can be about. Each resolves to the same handful of facts. */
export type SubjectType = 'device' | 'space' | 'grow' | 'plant' | 'camera' | 'entry' | 'media';

export interface SubjectRef {
  type: SubjectType;
  id: string;
}

/**
 * Who is asking. A request carries at most one identity: a session, or a share
 * token, or neither - a public page is read by nobody in particular.
 */
export interface AccessContext {
  userId: string | null;
  isAdmin: boolean;
  isDemo: boolean;
  /** Whose things a demo session is shown: the demo account's, or nobody's. Null for everybody else. */
  demoOwnerId: string | null;
  /** The secret of a share link the request came in on, never an id. */
  shareToken: string | null;
}

/** A window a read is clamped to. A null end is open. */
export interface AccessRange {
  startsAt: Date | null;
  endsAt: Date | null;
}

/** Why the request is allowed, which is also how much of the answer is serialised. */
export type Grantee = 'admin' | 'owner' | 'member' | 'demo' | 'public' | 'share';

/**
 * A yes, with everything the answer has to be built by: the window every read
 * clamps to, whose privacy settings a serialiser applies, and whether pictures
 * of a camera may be part of the answer at all.
 */
export interface Grant {
  need: Need;
  subject: SubjectRef;
  grantee: Grantee;
  range: AccessRange;
  /**
   * Whose privacy settings decide what is stripped - the owner of the thing
   * being read, never the reader.
   */
  privacyOwnerId: string | null;
  /**
   * Whether harvest weights, and plant counts when that setting is on, have to
   * go. False for the owner and the people they share the space with, who are
   * looking at their own grow.
   */
  redacted: boolean;
  /** Camera pictures are only ever part of an answer through a link that includes them. */
  includeCameras: boolean;
  /**
   * What the share link of a `share` grant is on: a place's link is shown the grows that stood in the place, which a
   * link on one grow is not. Absent for every other grant.
   */
  linkOn?: SubjectType;
  /** The place such a link is on, where it is on a place. Absent for every other grant. */
  linkTo?: string;
  /**
   * Of a camera, how long it stood in the places a member or a link holds: what it took and filmed elsewhere is the
   * people's of that place. Absent where everything it ever took may be read, and for every subject that is no camera.
   */
  stays?: CameraStay[];
  /**
   * The one grow a link is on, where it reaches a place through it: the place is then told as that grow's, and no other
   * grow standing there is part of the answer. Absent for every other grant.
   */
  onlyGrow?: string;
  /**
   * Whose access the places of a grow are read with: the caller's own, the demo account's for its tour, the place's
   * owner's for a link on a place. Null where the reader has none of their own and sees what the grow's owner does
   * (`grow-sight.ts`).
   */
  seesAs?: string | null;
  /**
   * The caller is let in because the place is theirs, not the thing: a guest's grow in it, which they run and may not
   * take anything out of that somebody else put there. Absent for every other grant.
   */
  asHost?: true;
  /** The account a `demo` grant shows: of a grow, only its time in that account's places. Absent for every other grant. */
  tourOf?: string;
}

/**
 * Whether the reader came in from outside the account - through a link or a
 * public page - and is told the tent rather than the hardware in it, how the
 * places are arranged, or the work of keeping it.
 *
 * The demo tour is redacted, because it reads a stranger's grow and the
 * owner's privacy applies, but it is no outsider: it is shown an account as
 * its keeper sees it, which is the tour's whole purpose. Hiding its devices
 * left Start without the hardware the place holds.
 */
export const isOutsider = (grant: Pick<Grant, 'grantee'>): boolean => grant.grantee === 'public' || grant.grantee === 'share';

/**
 * The facts a subject is decided by, whatever it is. Resolving each type down to
 * this is what lets one function decide every request.
 */
export interface ResolvedSubject {
  ref: SubjectRef;
  /** Null for a device nobody has claimed, which is then nobody's but an admin's. */
  ownerId: string | null;
  isPublic: boolean;
  /** Every space a membership could cover it through, rooms included. */
  spaceIds: string[];
  /**
   * Of a film, each place it shows with the room around it: a membership or a link has to cover every one of them, and
   * a stretch in no place is covered by none. Null for everything else, which any of `spaceIds` covers.
   */
  shows: string[][] | null;
  /** Of a camera, everywhere it ever stood, each stay with its place and the room around it; null for everything else. */
  stood: { spaceIds: string[]; stay: CameraStay }[] | null;
  /**
   * The grows it belongs to, which is what a share link on a grow covers.
   *
   * Usually one or none. A still names no grow at all - it belongs to the
   * camera that took it - so what it is a picture of is whatever stood in front
   * of that camera when the shutter closed, and two grows can share a tent.
   */
  growIds: string[];
  /** The life of the public grow it belongs to: what a public read is clamped to. */
  publicRange: AccessRange | null;
  /** Whether a public read of it carries the camera's pictures, as its grow's owner chose. */
  publicCameras: boolean;
  /**
   * When a grow stood where, for a grow or a plant read by itself: a link on a
   * space covers the grows that stood there inside its window, not every grow
   * that ever did. Each stay lists its space and the room around it. Null for
   * everything else, whose rows are held to the window one by one.
   */
  stays: { spaceIds: string[]; startedAt: Date; endedAt: Date | null }[] | null;
  /** The spaces a running grow stands in now, for a grow and what belongs to one: empty for everything else. */
  standsIn: string[];
  /** A camera, or a picture one took. */
  ofACamera: boolean;
  /**
   * Whose grows a picture of a camera shows, with the moment inside what they saw of the place: they may look at it
   * after their access to the place has ended, because their diary points at it. Empty for everything else.
   */
  witnesses: string[];
  /** A file that is one person's alone, whatever else they let anybody see: an export of the account. */
  personal: boolean;
  /** An entry's author, who may edit their own with `log` where anyone else needs `manage`. */
  authorId: string | null;
}
