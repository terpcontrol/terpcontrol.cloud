import type { Entry, GrowListItem } from '@fg2/shared-types/v1';
import { growDayAt, growOriginOf } from '@fg2/shared-types/v1-schemas/feeding.js';
import { useGrows } from '@/api/grows';
import { useSession } from '@/api/session';
import { enough, useMayWith } from '@/ui/session-access';
import { useLog, type LogTarget, type TileKind } from './log-context';
import { byTheGrower } from '@/ui/grower-entry';

/**
 * Correcting a line that is already written.
 *
 * A figure read off a tape wrongly is read wrongly on the row that carries it
 * and nowhere else, so every surface that draws a diary has to be a way back
 * into the line it is drawing. The toast's Undo is a slip caught in five
 * seconds; this is somebody deciding days later that the pH was 6.1, and the
 * server has always allowed it - the screens simply had no way in except from a
 * plant's page, which a grow migrated from the old app has none of.
 *
 * The decision lives here rather than in each surface so that the four of them
 * cannot start disagreeing about who may correct what.
 */

/**
 * The kinds the details sheet holds. Stepping in is among them although its
 * toast has no Undo: the quiet it started cannot be called off, but the line is
 * an ordinary diary line afterwards, and the sheet that asked for it promised
 * that the line can be taken back. A photo's line is among them as well: its
 * words and its moment are corrected, and the line taken back, like any other
 * - the pictures themselves are what was taken and stay as they are.
 */
const CORRECTABLE: TileKind[] = ['water', 'feed', 'photo', 'note', 'measurement', 'training', 'visit'];

/**
 * Which sheet this line would be corrected in, or null where it is not a
 * person's line to correct. A harvest is somebody's line, its weights the
 * part of it that is put right later, and a line entered at a device's display is the
 * grower's too - a knob turned one detent too far is put right here. What a device, the plan
 * or an alarm recorded by itself is not ours to rewrite.
 */
const correctableKind = (entry: Entry): TileKind | 'harvest' | null =>
  !byTheGrower(entry) ? null : entry.kind === 'harvest' ? 'harvest' : (CORRECTABLE.find(kind => kind === entry.kind) ?? null);

/**
 * What the correction is about, taken from the line rather than from the screen
 * it was opened on: a line corrected from a place's "Zuletzt" must not quietly move
 * onto that tent, and one corrected from a plant's page must not move onto that
 * plant. Its head says so too - the line's grow and the grow's day it falls on,
 * wherever it was opened: from Verlauf the same note read "Notiz · Nebelzelt",
 * the place, and from the grow "Notiz · Nebelprobe · Tag 31". Where the grow is
 * not among those read, the surface's words stand.
 */
const targetOf = (entry: Entry, on: LineOn, grow: GrowListItem | undefined): LogTarget => ({
  key: `entry:${entry.id}`,
  label: grow?.name ?? on.label,
  growId: entry.growId,
  spaceId: entry.spaceId,
  plantIds: entry.plantIds,
  dayNumber: grow ? growDayAt(growOriginOf(grow), new Date(entry.occurredAt), grow.summary.zone) : (on.dayNumber ?? null),
  standsIn: entry.spaceId,
});

/** What the surface knows about the line that the line itself does not say. */
interface LineOn {
  /** What the sheet and its toast call what the line is about - the grow's name, the tent's - where the line's grow is not read. */
  label: string;
  /** The grow's day the line falls on, where the surface counts in them, for the same case. */
  dayNumber?: number | null;
  /** Who owns the thing being drawn, where the surface is of one thing; a place's "Zuletzt" draws many and has none. */
  ownerId?: string | null;
  /** The place that decides what may be done here, which is the place the server decides by. */
  spaceId: string | null;
}

/**
 * The handler a diary row is given to open one of its lines, or nothing where
 * this session may not correct that one.
 *
 * Whose line it is decides who may open it: one's own needs `log` and anybody
 * else's needs `manage`, which is the rule the server writes down in one place
 * and these rows have to agree with - otherwise a member taps somebody else's
 * reading, fills the sheet in and is refused on save.
 *
 * It is a hook returning a function because a list is drawn in a loop and a
 * hook is not called in one.
 */
export const useCorrecting = (): ((entry: Entry, on: LineOn) => (() => void) | undefined) => {
  const { user } = useSession();
  const { openDetails, openWeights } = useLog();
  const mayWith = useMayWith();
  const grows = useGrows().data?.items;

  return (entry, on) => {
    const kind = correctableKind(entry);
    if (kind === null) return undefined;

    const mine = user !== null && !user.isDemo && entry.authorId === user.id;
    if (!enough(mayWith({ ownerId: on.ownerId ?? null, spaceId: on.spaceId }), mine ? 'log' : 'manage')) return undefined;

    // A harvest's line is corrected in its weights, which its own sheet holds: the dry weight comes days later.
    if (kind === 'harvest') return () => openWeights(entry);
    const grow = grows?.find(one => one.id === entry.growId);
    return () => openDetails(kind, targetOf(entry, on, grow), entry);
  };
};
