import { queryOptions } from '@tanstack/react-query';
import { useRead, useReadPages } from './read';
import type {
  EntryPage,
  GrowCreate,
  GrowChapters,
  GrowDiaryPage,
  GrowListItem,
  GrowPage,
  GrowPicturesPage,
  GrowReport,
  GrowSeries,
  GrowSeriesRange,
  GrowUpdate,
  MyGrowCard,
  Plant,
  PlantCreate,
  PlantPage,
  PlantUpdate,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { ApiError } from './problem';
import { growChanged } from './lifecycle';
import { readEvery } from './pages';
import { invalidate, useWrite } from './write';

/** A plant's own page shows its lines rather than pages them: a plant of its own has few. */
const PLANT_ENTRIES = 50;

/**
 * The grow page's reads. The grow itself carries its summary - the day
 * counter, the phase, the "auto" tag - worked out by the server, so nothing
 * here counts days. The diary is paged, newest first, because every week of it
 * costs the server a read of its time series; the page asks for the weeks
 * before only when somebody asks to see them.
 *
 * The first two are the Log sheet's as well, where there may be no grow at all:
 * a sheet pointed at a tent asks for nothing rather than for a grow called null.
 */

export const useGrow = (growId: string | null) =>
  useRead({
    queryKey: ['grow', growId],
    queryFn: ({ signal }) => api.get<GrowListItem>(`/grows/${growId}`, undefined, signal),
    enabled: growId !== null,
  });

/** A grow's plants: read by the pages, and asked again where a line was refused for a plant deleted meanwhile. */
export const growPlantsQuery = (growId: string | null) =>
  queryOptions({
    queryKey: ['grow', growId, 'plants'],
    queryFn: ({ signal }) => api.get<PlantPage>(`/grows/${growId}/plants`, undefined, signal),
  });

export const useGrowPlants = (growId: string | null) => useRead({ ...growPlantsQuery(growId), enabled: growId !== null });

/** How many weeks "Frühere Wochen" asks for: two months, which is what somebody looking back wants in one step. */
export const EARLIER_WEEKS = 8;

/** The days of the grow a read is narrowed to - a phase of it; none is the whole grow. */
export interface DayRange {
  dayFrom?: number;
  dayTo?: number;
}

const isNarrowed = (days: DayRange): boolean => days.dayFrom !== undefined || days.dayTo !== undefined;

export const rangeKey = (days: DayRange): unknown[] => (isNarrowed(days) ? [days] : []);

/** What a page of weeks is asked with: a whole grow opens on its newest few, a phase on all of it that one step answers. */
export const weeksAsked = (cursor: string | null, days: DayRange) => ({
  ...days,
  cursor,
  limit: cursor !== null || isNarrowed(days) ? EARLIER_WEEKS : undefined,
});

/**
 * The diary, a card per day, a few weeks at a time. A line written, moved or taken back reads it again with
 * everything under the grow's key. Not read while no grow is named: a page that learns of the grow a moment
 * later stays the page it was.
 */
export const useGrowDiary = (growId: string | null, days: DayRange = {}) =>
  useReadPages({
    queryKey: ['grow', growId, 'diary', ...rangeKey(days)],
    enabled: growId !== null,
    queryFn: ({ pageParam, signal }) => api.get<GrowDiaryPage>(`/grows/${growId}/diary`, weeksAsked(pageParam, days), signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

/**
 * The pictures of the diary, the same weeks without their climate: what the pictures tab shows, and so the read it
 * makes. The diary's weeks each cost a read of the time series, which a screen of pictures has no use for.
 */
export const useGrowPictures = (growId: string | null, days: DayRange = {}) =>
  useReadPages({
    queryKey: ['grow', growId, 'pictures', ...rangeKey(days)],
    enabled: growId !== null,
    queryFn: ({ pageParam, signal }) => api.get<GrowPicturesPage>(`/grows/${growId}/pictures`, weeksAsked(pageParam, days), signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

/** The phases of the grow with a picture and the films of each: the way into its diary and its pictures. */
export const useGrowChapters = (growId: string) =>
  useRead({
    queryKey: ['grow', growId, 'chapters'],
    queryFn: ({ signal }) => api.get<GrowChapters>(`/grows/${growId}/chapters`, undefined, signal),
  });

export const useGrowReport = (growId: string) =>
  useRead({
    queryKey: ['grow', growId, 'report'],
    queryFn: ({ signal }) => api.get<GrowReport>(`/grows/${growId}/report`, undefined, signal),
  });

/**
 * Changing the grow itself: its name, its end, what it shares and how it is
 * fed. The answer is the grow, so it is put in place rather than read again; the
 * list of grows, the home cards and the place it stands in draw its name, its
 * picture and its day, so those are read again with it.
 */
export const useUpdateGrow = (growId: string) =>
  useWrite(
    (body: GrowUpdate) => api.patch<GrowListItem>(`/grows/${growId}`, body),
    (client, grow, body) => {
      client.setQueryData(['grow', growId], grow);
      void invalidate(client, ['home'], ['space'], ['grows']);
      // An end or a reopen moves the grow's last day and its reminders: its diary and report are read again - a diary
      // read before a reopen ended on the day the grow had ended -, with the lists that tell a running grow from an
      // ended one and the tasks its reminders come back to.
      if (body.endedAt !== undefined) void invalidate(client, ['grow', growId], ['tasks'], ['reminders']);
    },
  );

/**
 * Every grow this account can see, for the sheets that ask which one: moving a
 * grow into the tent you are standing in, and answering the server's question
 * about a tent a preset was applied to with no grow in it. One page is every
 * grow anybody has, so there is no cursor to follow.
 */
export const useGrows = (enabled = true) =>
  useRead({
    queryKey: ['grows', 'all'],
    queryFn: ({ signal }) => api.get<GrowPage>('/grows', { limit: 100 }, signal),
    enabled,
  });

/**
 * A grow an address names, looked up among the account's grows before it is asked by itself: one deleted since is
 * absent from the list, and asking for it by id was a request answered 404. `gone` once nothing holds it - the whole
 * list read without it, or a 404 -, and `unread` where it could not be asked at all: a failing read is no deletion.
 */
export const useNamedGrow = (growId: string | null): { grow: GrowListItem | undefined; pending: boolean; gone: boolean; unread: boolean } => {
  const listed = useGrows(growId !== null);
  const found = listed.data?.items.find(one => one.id === growId);
  // Beyond the list's one page, or where the list could not be read, a grow is asked by itself.
  const beyond = growId !== null && found === undefined && (listed.isError || (listed.data !== undefined && listed.data.nextCursor !== null));
  const asked = useGrow(beyond ? growId : null);
  const missing = asked.error instanceof ApiError && asked.error.status === 404;
  return {
    grow: found ?? asked.data,
    pending: growId !== null && (listed.isPending || (beyond && asked.isPending)),
    gone: growId !== null && found === undefined && ((listed.data !== undefined && !beyond) || missing),
    unread: beyond && asked.isError && !missing,
  };
};

/**
 * Every grow, to the last page of them, for the screens that look a name up
 * rather than list what they were given. A hundred is a generous screenful and
 * the wrong thing to decide an absence by: a share link onto the grow that
 * happens to sort past it is a live key, and calling it gone is the one label
 * that stops somebody taking it back. The answer says whether the cursor ran
 * out, so a caller can tell "not there" from "not read".
 */
export const useEveryGrow = () =>
  useRead({
    queryKey: ['grows', 'every'],
    queryFn: ({ signal }) => readEvery<GrowListItem>('/grows', signal),
  });

/**
 * "My grows": every grow the account can see, each with what its card draws -
 * its picture, the place's name, the strains, the harvest - read to the end
 * like the other lists a screen shows whole. It is kept under the home's key
 * because whatever changes Start changes it too: a grow started, moved,
 * harvested or renamed, a photo written into a diary.
 */
export const useMyGrows = (enabled = true) =>
  useRead({
    queryKey: ['home', 'grows'],
    queryFn: ({ signal }) => readEvery<MyGrowCard>('/home/grows', signal),
    enabled,
  });

/**
 * The grows standing in one space, which is how a camera's page learns where
 * the phase it would film began: a phase and a whole grow are stretches only
 * the client can name both ends of.
 */
export const useSpaceGrows = (spaceId: string | null) =>
  useRead({
    queryKey: ['grows', 'space', spaceId],
    queryFn: ({ signal }) => api.get<GrowPage>('/grows', { spaceId }, signal),
    enabled: spaceId !== null,
  });

/**
 * Every grow that has ever stood in one tent, newest first, which is a
 * different question from what stands there now.
 *
 * Grow asks it where nothing grows in the chosen place: the run that finished
 * there is what it then leads to, and the list of what is growing there this
 * minute does not hold it.
 */
export const useGrowsEverIn = (spaceId: string | null) =>
  useRead({
    queryKey: ['grows', 'space', spaceId, 'ever'],
    queryFn: ({ signal }) => api.get<GrowPage>('/grows', { spaceId, including: 'ended' }, signal),
    enabled: spaceId !== null,
  });

/**
 * Starting a grow. The stage it starts in is a second call (`useAddPhase`),
 * because they are two facts: a grow exists from the moment it is sown, and the
 * day counter runs from the phase. The sheet that makes one sends them in that
 * order and reports honestly if the second is refused - a grow with no phase
 * yet is a grow that stands, not a grow that failed.
 *
 * Everything that draws a grow is read again afterwards: a new grow appears on
 * the home, in the lists the sheets pick from and in the place it was put.
 */
export const useCreateGrow = () =>
  useWrite(
    (body: GrowCreate) => api.post<GrowListItem>('/grows', body),
    // The answer is not kept as the grow: it has no phase yet, and a page opened the moment the phase is written
    // would draw "no phase yet" from it before reading the grow that has one.
    growChanged,
  );

/**
 * The grow's own measurements over one range, and no climate. The same read
 * answers a harder question the measurements screen has to ask before it offers
 * to delete a definition: whether anything has ever been written under its key.
 *
 * Which keys are wanted is said in the request, because a series asked for and
 * thrown away is a read of the store nobody looks at. Verlauf draws the charted
 * ones beside its curves and reads the climate elsewhere.
 */
export const useMeasurementSeries = (growId: string | null, range: GrowSeriesRange, measurements: string[]) => {
  const keys = [...measurements].sort();

  return useRead({
    queryKey: ['grow', growId, 'measurement-series', range, keys],
    queryFn: ({ signal }) => api.get<GrowSeries>(`/grows/${growId}/series`, { range, measurements: keys }, signal),
    enabled: growId !== null && keys.length > 0,
  });
};

/**
 * Everything written about one plant alone. A plant's page shows these apart
 * from the grow's own lines, because a line about the whole grow applies to
 * this plant as well and a list that mixed the two would say the plant was
 * watered by itself. `enabled` once the plant is known to be the grow's: a deleted one's address asked and was
 * answered 404.
 */
export const usePlantEntries = (plantId: string, enabled = true) =>
  useRead({
    queryKey: ['entries', 'plant', plantId],
    queryFn: ({ signal }) => api.get<EntryPage>('/entries', { plantId, limit: PLANT_ENTRIES }, signal),
    enabled,
  });

/**
 * What a plant is called and which strain it is. It is the plant page's one
 * write: a label typed in a hurry while the pots were being filled is corrected
 * weeks later, when the tag on the pot has been read again.
 */
export const useUpdatePlant = (growId: string) =>
  useWrite(
    ({ plantId, body }: { plantId: string; body: PlantUpdate }) => api.patch<Plant>(`/plants/${plantId}`, body),
    client => void invalidate(client, ['grow', growId, 'plants'], ['home']),
  );

/**
 * A plant put in after the start - what replaces a dead one, a cutting that came later - and a plant taken out
 * again, which the server also takes out of every phase and placement that named it. Either changes what the
 * grow's summary counts, so everything that draws the grow is read again. A grow goes with its plants and its
 * share links.
 */
export const useAddPlant = (growId: string) => useWrite((body: PlantCreate) => api.post<Plant>(`/grows/${growId}/plants`, body), growChanged);

export const useRemovePlant = () => useWrite((plantId: string) => api.delete(`/plants/${plantId}`), growChanged);

export const useRemoveGrow = () => useWrite((growId: string) => api.delete(`/grows/${growId}`), growChanged);
