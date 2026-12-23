import type { GrowListItem, Space } from '@fg2/shared-types/v1';
import type { Translate } from '@/i18n/i18n';

/** A place by its name, looked up among every place so that an archived one still reads; none is "no fixed place". */
export const placeName = (t: Translate, spaces: Space[], spaceId: string | null): string =>
  spaceId === null ? t('grow.noFixedPlace') : (spaces.find(space => space.id === spaceId)?.name ?? '…');

/**
 * When these plants - none named is every one - came to where they stand: the day before which they cannot have left
 * it again. Of several places it is the one reached last, as a move out of them ends each stay. Null where they
 * stand in none.
 */
export const standsSince = (grow: GrowListItem, plantIds: readonly string[] | null): Date | null => {
  const stays = grow.placements.filter(
    one => one.endedAt === null && (plantIds === null || one.plantIds === null || one.plantIds.some(id => plantIds.includes(id))),
  );
  return stays.length === 0 ? null : new Date(Math.max(...stays.map(one => Date.parse(one.startedAt))));
};

/**
 * The last place a grow stood, for a grow that stands nowhere any more.
 *
 * The newest placement by the day it was closed, which for an ended grow is the
 * tent it came down in. It is a label and nothing else: where a grow may be
 * logged or managed is still its *open* placements, which is what the serialiser
 * answers and what the access decision reads.
 *
 * The header and the Move sheet share it because both say where a grow is, and
 * the two must not disagree: `summary.locations` is empty once the last
 * placement is closed, and read as a present fact it says "no fixed place" of a
 * grow that spent seven months in a fridge.
 */
export const lastPlaceOf = (grow: GrowListItem): { spaceId: string | null } | null =>
  grow.placements.reduce<GrowListItem['placements'][number] | null>(
    (latest, placement) => (latest && (latest.endedAt ?? '') >= (placement.endedAt ?? '') ? latest : placement),
    null,
  );
