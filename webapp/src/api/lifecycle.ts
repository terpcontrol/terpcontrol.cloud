import type { QueryClient } from '@tanstack/react-query';
import type {
  Entry,
  EntryPage,
  HarvestCreate,
  HarvestEntryValues,
  HarvestResult,
  Phase,
  PhaseCreate,
  PhaseUpdate,
  Placement,
  PlacementCreate,
  PlacementUpdate,
  Plant,
  PresetApplication,
  PresetApplicationCreate,
  SplitCreate,
  SplitResult,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { correctEntry, startPhase, takeEntryBack } from './entries';
import { useRead } from './read';
import { invalidate, useWrite, useWriteSettled } from './write';

/**
 * A grow's life: the stage it is in, where it stands, what came down and what
 * went its own way - and the climate preset a tent is put on, which is the same
 * story told from the other end.
 *
 * None of these answer the grow itself. A phase, a placement, a harvest and a
 * split each hand back the row they appended, and what that means for the day
 * counter, the headline stage and where the plants are is worked out in the
 * grow serialiser - so every one of them ends by reading the grow again rather
 * than patching a summary into the cache that the server would have worked out
 * differently.
 *
 * They wait for the server. The Log sheet's queue acknowledges a line before it
 * is sent because a line can be taken back afterwards; a harvest cannot, and a
 * grow that had not really moved on would be a lie on every screen at once.
 */

/**
 * One move touches the grow, the plants, both tents it is between, the diary
 * and the home card that draws all of it, so the answer is "read it again"
 * rather than a list of what each caller changed. A phase or a preset also
 * writes the devices there - their targets, their work mode, the alarms the
 * stage binds and a plan it pauses - and a sheet opened right after reads
 * those, so the devices are read again with the rest.
 */
export const growChanged = (client: QueryClient): void =>
  void invalidate(client, ['grow'], ['grows'], ['home'], ['space'], ['spaces'], ['entries'], ['tasks'], ['devices']);

/**
 * The stage picker, and the stage a new grow starts in: the grow moves on, and
 * the diary says so. The grow's id travels with the call because a new grow's
 * id is known only once the grow answers.
 */
export const useAddPhase = () => useWrite(({ growId, body }: { growId: string; body: PhaseCreate }) => startPhase(growId, body), growChanged);

/** A phase entered with the wrong stage or on the wrong day. Who put the grow there is not corrected with it. */
export const useCorrectPhase = (growId: string) =>
  useWrite(({ phaseId, body }: { phaseId: string; body: PhaseUpdate }) => api.patch<Phase>(`/grows/${growId}/phases/${phaseId}`, body), growChanged);

/** A phase the grow never entered. The line that announced it goes with it. */
export const useWithdrawPhase = (growId: string) => useWrite((phaseId: string) => api.delete(`/grows/${growId}/phases/${phaseId}`), growChanged);

/**
 * A move: the open placement of these plants is closed and a new one opened. One refused because the grow was moved
 * meanwhile reads it again as well, so the sheet says where it stands now.
 */
export const useMovePlants = (growId: string) =>
  useWriteSettled((body: PlacementCreate) => api.post<Placement>(`/grows/${growId}/placements`, body), growChanged);

/**
 * The same move, asked from the tent's side, where the place is given and the
 * grow is the question. It is the grow's route either way - a placement belongs
 * to the grow that made it - so only which half is known beforehand differs.
 */
export const useMoveGrowHere = (spaceId: string) =>
  useWriteSettled(
    ({ growId, startedAt }: { growId: string; startedAt: string }) => api.post<Placement>(`/grows/${growId}/placements`, { spaceId, startedAt }),
    growChanged,
  );

/** A move recorded wrongly - which is also how a placement left open is closed on the day the plants really left. */
export const useCorrectPlacement = (growId: string) =>
  useWrite(
    ({ placementId, body }: { placementId: string; body: PlacementUpdate }) =>
      api.patch<Placement>(`/grows/${growId}/placements/${placementId}`, body),
    growChanged,
  );

/**
 * A move that never happened. The server refuses to leave a grow standing
 * nowhere, so this is the one call here whose failure is something a person
 * acts on rather than reads.
 */
export const useWithdrawPlacement = (growId: string) =>
  useWrite((placementId: string) => api.delete(`/grows/${growId}/placements/${placementId}`), growChanged);

/** Cutting plants down. The weights are totals; the server shares them out over the plants named. */
export const useHarvest = (growId: string) =>
  useWrite((body: HarvestCreate) => api.post<HarvestResult>(`/grows/${growId}/harvests`, body), growChanged);

/** More harvests than any grow has: every plant cut on its own day. */
const HARVEST_LINES = 200;

/**
 * What came down so far, as the diary says it: each harvest with the plants it names and the amounts typed in -
 * the yield every page states, never the plants' shares added up.
 */
export const useHarvests = (growId: string, enabled = true) =>
  useRead({
    queryKey: ['entries', 'harvests', growId],
    queryFn: ({ signal }) => api.get<EntryPage>('/entries', { growId, kinds: 'harvest', limit: HARVEST_LINES }, signal),
    enabled,
  });

/** What a harvest's weights are corrected on: its line, or the plant no line names - a harvest from before the lines. */
export type Weighed = { line: Entry } | { plant: Plant };

/**
 * A harvest's weights added or corrected later - the dry weight comes days after the cut: on its line, the yield every
 * page states, whose plants the server gives their shares of it; on the plant itself where no line names it.
 */
export const useWeighAgain = () =>
  useWrite(
    ({ about, weights }: { about: Weighed; weights: Pick<HarvestEntryValues, 'wetWeightG' | 'dryWeightG'> }): Promise<unknown> =>
      'line' in about
        ? correctEntry(about.line.id, { values: { kind: 'harvest', ...weights } })
        : api.patch<Plant>(`/plants/${about.plant.id}`, {
            harvest: { harvestedAt: about.plant.harvest?.harvestedAt ?? about.plant.createdAt, ...weights },
          }),
    growChanged,
  );

/**
 * A harvest that did not end the grow, taken back: its plants stand again and its line goes. The one that ended the
 * grow is not - an end is taken back by reopening the grow. The line goes last: it says whose harvest it was, which the
 * server asks before the plants stand again.
 */
export const useTakeHarvestBack = () =>
  useWrite(async ({ plants, entryId }: HarvestResult) => {
    await Promise.all(plants.map(plant => api.patch(`/plants/${plant.id}`, { status: 'active', harvest: null })));
    await takeEntryBack(entryId);
  }, growChanged);

/** Some plants go their own way: their own phase, their own place, or both, while the rest of the grow carries on. */
export const useSplit = (growId: string) =>
  useWriteSettled((body: SplitCreate) => api.post<SplitResult>(`/grows/${growId}/splits`, body), growChanged);

/**
 * Putting a tent on a climate preset, and with it the grow standing in it.
 *
 * The answer is not a resource - nothing of the application is stored - so it
 * is kept by the sheet that asked for it and reported there: which controllers
 * were written, which grow entered the stage, what a plan running here had to
 * do about it, and whether the server is waiting to be told what to do with a
 * tent that has no grow in it.
 */
export const useApplyPreset = (spaceId: string) =>
  useWrite((body: PresetApplicationCreate) => api.post<PresetApplication>(`/spaces/${spaceId}/preset-applications`, body), growChanged);
