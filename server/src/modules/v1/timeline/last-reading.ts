import { AccessRange } from '@common/v1/access.types';
import { arrivalOf, readsFromOf } from '@common/v1/device-placements';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { DataService } from '@modules/data/data.service';
import { PANEL_METRICS } from './timeline-series';

/**
 * When each device standing in a place last measured one of the panels' metrics
 * there, whenever that was - inside the window, or months before it.
 *
 * A screen with no curves has two sentences to choose between and no way of its
 * own to choose: a place where nothing measures, and a place that measures and
 * has been quiet across this window. The answer is empty in both cases, by
 * design - a metric every point of which is null has no panel - and the window
 * holds nothing that could tell them apart, because the fact that decides it
 * lies outside the window. So the store is asked, and asked only where there is
 * nothing to draw: a window with curves in it has already answered the question
 * by having them, and this costs a read per device that neither screen would
 * otherwise pay.
 *
 * The live read looks a month back, and a device silent for longer than that is
 * not one that has never measured: where it holds none of these metrics inside
 * what this reader is shown of the device's stay, the store is asked once more,
 * for them alone and back to where the device's readings here begin.
 * `state.lastSeenAt` could not answer it - a device that was seen need not have
 * measured, and one that was only seen does wait for its first values.
 *
 * A space holding only a plug, a light or a fan measures none of these metrics
 * in any window and answers nothing, which is what keeps "nothing measures
 * here" the right sentence for such a place rather than telling its owner the
 * hardware went quiet.
 *
 * It lives beside the arithmetic rather than inside either service because the
 * Timeline of a tent and the series of the grow standing in it are two
 * reads about one silence, and a grower moving between them must not be given
 * two different accounts of when the tent last spoke.
 */
export const lastReadingsOf = async (
  data: DataService,
  devices: readonly StoredDevice[],
  spaceId: string,
  /** What a link shows of the place: a reading outside it would point the page at a window it cannot open. */
  shown: AccessRange,
  now: Date,
): Promise<Map<string, string | null>> => {
  const live = await Promise.all(devices.map(device => data.live(device.id)));
  const read = await Promise.all(
    devices.map(async (device, index): Promise<[string, string | null]> => {
      // A device that came from another place speaks here from when it came: what it measured before is the other
      // place's, and a "last reading" from there would point the page at an instant in which this place shows nothing.
      // Nor is what somebody else measured with it before the present holder's to be dated by.
      const came = arrivalOf(device.placements, spaceId)?.at.getTime() ?? 0;
      const startsAt = new Date(Math.max(came, readsFromOf(device)?.getTime() ?? 0, shown.startsAt?.getTime() ?? 0));
      const endsAt = shown.endsAt ?? now;
      const measured = PANEL_METRICS.flatMap(metric => {
        const measuredAt = live[index].metrics[metric]?.measuredAt;
        return measuredAt && new Date(measuredAt) >= startsAt && new Date(measuredAt) < endsAt ? [measuredAt] : [];
      });
      return [
        device.id,
        newestOf(measured) ?? (startsAt < endsAt ? await data.lastMeasuredAt(device.id, PANEL_METRICS, { startsAt, endsAt }) : null),
      ];
    }),
  );
  return new Map(read);
};

/** The newest of these instants, or null where there is none. */
export const newestOf = (instants: readonly (string | null)[]): string | null =>
  instants.reduce<string | null>((newest, one) => (one !== null && (newest === null || Date.parse(one) > Date.parse(newest)) ? one : newest), null);
