import type { AccessNeed, Placement, Space } from '@fg2/shared-types/v1';
import { useSession } from '@/api/session';
import { DEMO_SHOWN, useSpaces } from '@/api/spaces';

/**
 * What a session may do, and where.
 *
 * Two questions live here and they are not the same one. The demo is a tour of
 * somebody else's grow: in its places it is shown every form somebody who
 * manages them sees, so a visitor learns what there is to set, and saving is
 * what it may not do - the API client refuses its writes before they are sent
 * (`api/client.ts`), as the server would. What is the owner's alone - claiming,
 * releasing, publishing, who else is here - and the account's own screens stay
 * closed to it, because they are about an account the demo does not have.
 * Everything else is a fact about a *place*: the same account owns
 * one tent, manages a second for a club and may only write entries in a third,
 * and a screen that draws the same controls in all three is drawing a button
 * the server is about to refuse.
 *
 * The place's answer comes from the server, as `Space.youMay`, and is never
 * worked out here from an owner id and a membership list - the server decides
 * access and this only decides what to draw, so the two must not be able to
 * disagree.
 *
 * Which of the four needs a control wants is the same table the routes declare
 * with `@Requires`: `own` for claiming, unclaiming, unpairing, publishing and
 * everything about who else is here; `manage` for configuration, the plan, the
 * alarm rules, the sockets, a camera's settings and other people's entries;
 * `log` for writing a line, a photo or a tick of one's own. A screen that asks
 * for more than the route does hides a control somebody is allowed to use,
 * which is the same kind of lie in the other direction.
 */

/** The four needs as the ladder they are: `own` implies the rest, `manage` implies `log` and `view`. */
const LADDER: Record<AccessNeed, number> = { view: 0, log: 1, manage: 2, own: 3 };

/** Whether what somebody may do reaches what a control needs. */
export const enough = (youMay: AccessNeed | undefined, needed: AccessNeed): boolean => youMay !== undefined && LADDER[youMay] >= LADDER[needed];

/**
 * What somebody may do in a space known only by its id, read from the list the
 * shell already holds. A space that is not in the list is one this account
 * cannot see at all, so the answer is `undefined` rather than `view` - "not
 * yet" and "not yours" are different things and only one of them is worth
 * waiting for. Without a space nothing is read at all.
 */
const useMayInSpace = (spaceId: string | null): AccessNeed | undefined => {
  const { user } = useSession();
  const spaces = useSpaces(spaceId !== null);
  if (spaceId === null) return undefined;
  if (user?.isDemo === true) return DEMO_SHOWN;

  return spaces.data?.items.find(space => space.id === spaceId)?.youMay;
};

/** Something that stands somewhere: a device, a camera, a grow. Both fields are what the access decision is made of. */
export interface Standing {
  ownerId: string | null;
  spaceId: string | null;
}

/**
 * What this session may do with a thing that stands in a place.
 *
 * Whoever owns it may do everything with it wherever it is, which is the answer
 * for a device that has been claimed and not yet put anywhere and for a grow
 * with no fixed place; for everybody else the place it stands in decides,
 * exactly as `access()` decides it. A thing standing nowhere that is not yours
 * is one you could not have been shown at all, so it answers `undefined`.
 */
export const mayWithOf =
  (user: ReturnType<typeof useSession>['user'], spaces: readonly Space[] | undefined) =>
  (thing: Standing): AccessNeed | undefined => {
    if (user === null) return undefined;
    if (user.isDemo) return DEMO_SHOWN;
    if (thing.ownerId !== null && thing.ownerId === user.id) return 'own';

    const youMay = thing.spaceId === null ? undefined : spaces?.find(space => space.id === thing.spaceId)?.youMay;
    // Owning the place runs what somebody else has in it and owns none of it: a guest's grow is theirs to delete and share.
    return thing.ownerId !== null && youMay === 'own' ? 'manage' : youMay;
  };

/** The same answer for a screen, read from the session and the list of places the shell already holds. */
export const useMayWith = (): ((thing: Standing) => AccessNeed | undefined) => {
  const { user } = useSession();
  const spaces = useSpaces();

  return mayWithOf(user, spaces.data?.items);
};

/**
 * Where a grow stands now, which is the place that decides what may be done to
 * it. A grow is read through every place it has ever stood in and written to
 * only through the one it stands in today, so the open placement is the one
 * that answers; a grow with no fixed place is its owner's alone.
 */
export const standsIn = (grow: { placements: Placement[] }): string | null =>
  grow.placements.find(placement => placement.endedAt === null)?.spaceId ?? null;

/** What decides what may be done to a grow: whose it is, and where it stands now. */
export const growStanding = (grow: { ownerId: string | null; placements: Placement[] }): Standing => ({
  ownerId: grow.ownerId,
  spaceId: standsIn(grow),
});

/**
 * Whether a grow is a guest's in a place of one's own. Its host runs it, and takes neither a plant out of it nor a line
 * somebody else wrote.
 */
export const useHosts = (): ((grow: { ownerId: string; placements: Placement[] }) => boolean) => {
  const { user } = useSession();
  const spaces = useSpaces();
  const own = new Set(spaces.data?.items.flatMap(space => (space.ownerId === user?.id ? [space.id] : [])));

  return grow => user !== null && grow.ownerId !== user.id && grow.placements.some(stay => stay.spaceId !== null && own.has(stay.spaceId));
};

/**
 * Whether this session reaches a given need in a given place.
 *
 * Called without a place it answers only the session's half - the demo has
 * no account - which is what the screens that stand above any one space need:
 * the account's own settings, a chart view, the mute on the inbox. In a place
 * the demo is answered what it is shown there (`DEMO_SHOWN`).
 */
export const useMayIn = (spaceId: string | null, needed: AccessNeed): boolean => {
  const { user } = useSession();
  const may = useMayInSpace(spaceId);

  if (user === null) return false;
  if (spaceId === null) return !user.isDemo;

  return enough(may, needed);
};

/**
 * Whether a form that is not about any one place - a line, a new grow, a
 * reminder - is offered. The places it could write to decide that for an
 * account; the demo is shown it as it is shown every form of its places, and
 * its save is refused like every other (`DEMO_SHOWN`). The account's own
 * screens - settings, links, notifications, adding hardware - ask `useMayIn`
 * without a place, which the demo is not answered yes to.
 */
export const useOffersForm = (needed: AccessNeed): boolean => {
  const { user } = useSession();
  const may = useMayIn(null, needed);

  return user?.isDemo === true ? enough(DEMO_SHOWN, needed) : may;
};

/**
 * Whether this session may change hardware in a given place: a socket's
 * override, a camera's settings, a film it is asked to render, the plan.
 */
export const useMayManage = (spaceId: string | null = null): boolean => useMayIn(spaceId, 'manage');

/** Whether this session may write a line of its own in a given place. */
export const useMayLogIn = (spaceId: string | null = null): boolean => useMayIn(spaceId, 'log');

/**
 * Whether this is support reading a customer's place: an administrator may
 * read any place, and one that is not among their own is somebody else's. The
 * screens then say so and offer nothing that would write - an invitation, a
 * saved view, the account's own offers - because what they would write to is
 * the administrator's account, or the customer's place, and neither is what
 * support came for. False until the account's own places have been read.
 */
export const isVisiting = (user: { isAdmin: boolean } | null, spaceId: string | null, ownIds: string[] | undefined): boolean =>
  user?.isAdmin === true && spaceId !== null && ownIds !== undefined && !ownIds.includes(spaceId);

/** `isVisiting` for a place known by its id, against the account's spaces. */
export const useVisiting = (spaceId: string | null): boolean => {
  const { user } = useSession();
  const spaces = useSpaces(user?.isAdmin === true && spaceId !== null);

  return isVisiting(
    user,
    spaceId,
    spaces.data?.items.map(space => space.id),
  );
};
