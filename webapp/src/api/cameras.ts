import { useEffect, useRef } from 'react';
import { queryOptions, useMutation, useQueries, useQuery, type QueryClient } from '@tanstack/react-query';
import { CAPTURE_BUDGET_SECONDS } from '@fg2/shared-types/v1-schemas/capture.js';
import { FOLLOWED, useRead, useReadPages } from './read';
import type {
  Camera,
  CameraCreate,
  CameraPage,
  CameraUpdate,
  Media,
  MediaPage,
  StillDeletion,
  StillDeletionImpact,
  StreamTestCapture,
  StreamTestCreate,
  TestCapture,
  TimelapseAccepted,
  TimelapseCreate,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { ApiError } from './problem';
import { invalidate, placeChanged, useWrite } from './write';

/**
 * The cameras of an account, one camera's page, and the films it is asked for.
 *
 * A camera answers when it last delivered rather than a liveness, because how
 * old a picture may be is the camera's own `stillIntervalSeconds` and not the
 * two minutes a sensor reading is judged by.
 */
const CAMERAS_REFRESH_MS = 30_000;

/**
 * How long a test picture is waited for: the read the server makes of a camera
 * ends within its budget, the poller's and the button's alike, and a Terp Cam's
 * keyframe is then decoded and either picture stored - a moment, given half a
 * minute here so that this side never gives up on a read that is about to end.
 */
export const CAPTURE_WAIT_MS = CAPTURE_BUDGET_SECONDS * 1000 + 30_000;

/** How often a running test picture is asked after. */
export const CAPTURE_POLL_MS = 2_000;

/** A test picture this side stopped asking after, which is not the camera having failed. */
export class NoAnswerInTime extends Error {
  constructor() {
    super(`No test picture after ${CAPTURE_WAIT_MS / 1000} s`);
    this.name = 'NoAnswerInTime';
  }
}

/** Whether a call was given up on by this side rather than answered by the other. */
export const gaveUp = (error: unknown): boolean => error instanceof NoAnswerInTime;

export const camerasQuery = (spaceId?: string) =>
  queryOptions({
    queryKey: ['cameras', spaceId ?? null],
    queryFn: ({ signal }) => api.get<CameraPage>('/cameras', spaceId ? { spaceId } : undefined, signal),
  });

export const useCameras = (spaceId?: string) => useRead({ ...camerasQuery(spaceId), refetchInterval: CAMERAS_REFRESH_MS });

/** Every camera, followed rather than polled: how many there are and what they are called, for the navigation and a camera's name. */
export const useCamerasShape = (enabled = true) => useQuery({ ...camerasQuery(), ...FOLLOWED, enabled });

/** The cameras whose page this account can open. A picture stays with the place it was taken in, so a reader may see one of a camera that is gone for them. */
export const useCamerasToOpen = (enabled = true): readonly string[] => (useCamerasShape(enabled).data?.items ?? []).map(camera => camera.id);

/**
 * The cameras this account had at the moment this was first read, and never
 * again: a screen watching for a camera to be paired has to know which ones
 * were already there, and a list that refreshed itself would keep moving that
 * line until nothing was ever new.
 *
 * Its key deliberately stands outside the `cameras` family, so that creating or
 * changing a camera does not invalidate the very answer that says what was
 * there before; it is thrown away as soon as nobody is reading it, so opening
 * the screen again asks afresh. That makes the reader's lifetime the line's
 * lifetime, so it is read by the screen that watches rather than by a tab of
 * it, and not at all where there is no hardware that could pair anything.
 */
export const useCamerasAsOpened = (enabled = true) =>
  useRead({
    queryKey: ['cameras-as-opened'],
    queryFn: ({ signal }) => api.get<CameraPage>('/cameras', undefined, signal),
    staleTime: Infinity,
    gcTime: 0,
    enabled,
  });

export const useCamera = (cameraId: string) =>
  useRead({
    queryKey: ['camera', cameraId],
    queryFn: ({ signal }) => api.get<Camera>(`/cameras/${cameraId}`, undefined, signal),
    refetchInterval: CAMERAS_REFRESH_MS,
  });

/** A screenful of films, which is also the largest page the composer's own list needs. */
const TIMELAPSES_PER_PAGE = 20;

/**
 * The films of one camera, newest first and continued by the cursor the route
 * hands out. A camera that has been filming for a season has hundreds of them,
 * and a list that read one page and drew three of it was a season of somebody's
 * own timelapses with no route to them at all.
 */
export const useTimelapses = (cameraId: string) =>
  useReadPages({
    queryKey: ['camera', cameraId, 'timelapses'],
    queryFn: ({ pageParam, signal }) =>
      api.get<MediaPage>(`/cameras/${cameraId}/timelapses`, { limit: TIMELAPSES_PER_PAGE, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

/**
 * The films of the phase and of the whole grow begun at two instants. They stand in the list where they begin and so
 * weeks of day films further back than the page of it a screen has read. One the server keeps of a phase may begin
 * later in it, where the grow or the camera came to the place.
 */
export const useFilmsBegun = (cameraId: string, begun: { phase: string; grow: string } | null): Media[] =>
  useQueries({
    queries: (begun ? (['phase', 'grow'] as const) : []).map(window => ({
      queryKey: ['camera', cameraId, 'timelapses', window, begun![window]],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get<MediaPage>(`/cameras/${cameraId}/timelapses`, { window, startsAt: begun![window], limit: TIMELAPSES_PER_PAGE }, signal),
    })),
  }).flatMap(read => read.data?.items ?? []);

const cameraSaved = (client: QueryClient, camera: Camera) => {
  client.setQueryData(['camera', camera.id], camera);
  void placeChanged(client);
};

/**
 * Adding a camera: the Terp Cam a controller has paired, which this adopts
 * rather than doubling, or a stream at an address. What comes back is the whole
 * camera, so the screen that made it can go straight to its page.
 */
export const useCreateCamera = () => useWrite((body: CameraCreate) => api.post<Camera>('/cameras', body), cameraSaved);

/**
 * Changing a camera, and taking one away. The camera is named in the call
 * rather than in the hook, because a screen may learn which camera it is about
 * only while it is running: the camera being set up is made by the tap that
 * tests it, so the id cannot be named when the hook is called.
 */
export const useUpdateCamera = () =>
  useWrite(({ cameraId, body }: { cameraId: string; body: CameraUpdate }) => api.patch<Camera>(`/cameras/${cameraId}`, body), cameraSaved);

export const useRemoveCamera = () => useWrite((cameraId: string) => api.delete(`/cameras/${cameraId}`), placeChanged);

/**
 * Waits `ms`, or rejects as soon as the screen that is waiting goes away. A
 * wait that runs out takes its listener off the signal again: one signal
 * outlives a hundred of these over a single press.
 */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => (clearTimeout(timer), reject(signal.reason));
    const timer = setTimeout(() => (signal.removeEventListener('abort', stop), resolve()), ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/**
 * A test picture from start to finish. The press is answered at once and the
 * capture asked after at `at(id)` every couple of seconds until it is over: a
 * read can take minutes, and a request held open for that long is one every
 * proxy on the way would have to be told to allow.
 *
 * A poll that did not get through is simply asked again; only a refusal - the
 * capture forgotten by a restarted server, the camera gone - ends the wait
 * early, and a capture still running once the wait is over ends it as
 * `NoAnswerInTime`.
 */
const followCapture = async <T extends { id: string; state: TestCapture['state'] }>(
  start: () => Promise<T>,
  at: (id: string) => string,
  signal: AbortSignal,
): Promise<T> => {
  // A stopwatch, so it is read off the monotonic clock rather than either side's hour.
  const until = performance.now() + CAPTURE_WAIT_MS;
  let capture = await start();
  while (capture.state === 'running') {
    if (performance.now() >= until) throw new NoAnswerInTime();
    await pause(CAPTURE_POLL_MS, signal);
    try {
      capture = await api.get<T>(at(capture.id), undefined, signal);
    } catch (error) {
      if (error instanceof ApiError || signal.aborted) throw error;
    }
  }
  return capture;
};

const takeTestPicture = (cameraId: string, signal: AbortSignal): Promise<TestCapture> =>
  followCapture(
    () => api.post<TestCapture>(`/cameras/${cameraId}/test-captures`),
    id => `/cameras/${cameraId}/test-captures/${id}`,
    signal,
  );

/** A signal for each wait, aborted with the screen that started it, so nothing is asked after for a page nobody has open. */
const useWaitSignal = () => {
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  return () => {
    current.current = new AbortController();
    return current.current.signal;
  };
};

/**
 * One picture now. A camera that could not be read is a `failed` capture with
 * the reason it gave rather than an error, because a wrong address is an
 * ordinary outcome of this button and the reason is what the person needs to
 * see.
 *
 * Either answer leaves the camera in a state this app is behind on: a press
 * that worked stored a still that belongs on the frame, and one that failed is
 * the reason the page prints above the picture. So the camera's row and its
 * newest still are asked again - a press that stored a picture and changed
 * nothing on the screen was indistinguishable from a press that did nothing
 * at all. The films are left alone: no capture makes one, and that read is a
 * walk of every page somebody has opened.
 */
export const useTestCapture = (cameraId: string) => {
  const signal = useWaitSignal();

  return useWrite(
    () => takeTestPicture(cameraId, signal()),
    client =>
      void client.invalidateQueries({
        predicate: query => {
          const [what, id, part] = query.queryKey as [string, string | undefined, string | undefined];
          return what === 'camera' && id === cameraId && part !== 'timelapses';
        },
      }),
  );
};

/**
 * A stream's address tried before any camera is made of it, waited for as a
 * camera's test picture is. It writes nothing, so nothing is asked again after
 * it; the picture comes back in the answer.
 */
export const useStreamTest = () => {
  const signal = useWaitSignal();

  return useMutation({
    mutationFn: (body: StreamTestCreate) =>
      followCapture(
        () => api.post<StreamTestCapture>('/cameras/test-captures', body),
        id => `/cameras/test-captures/${id}`,
        signal(),
      ),
  });
};

/**
 * The composer, and the four one-tap buttons above it. The answer is the media
 * row of the film: queued when this request made it, and the one that was
 * already there when it did not.
 */
export const useRequestTimelapse = (cameraId: string) =>
  useWrite(
    (body: TimelapseCreate) => api.post<TimelapseAccepted>(`/cameras/${cameraId}/timelapses`, body),
    (client, accepted) => {
      client.setQueryData(['media', accepted.media.id], accepted.media);
      void invalidate(client, ['camera', cameraId, 'timelapses']);
    },
  );

/**
 * The newest picture of each of several cameras, which is the thumbnail on a
 * camera's row. One read per camera, of one row each: a camera's frames are its
 * own and there is nothing to ask for across them.
 */
const latestStillQuery = (cameraId: string) => ({
  queryKey: ['camera', cameraId, 'latest-still'],
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<MediaPage>(`/cameras/${cameraId}/frames`, { limit: 1 }, signal),
  refetchInterval: CAMERAS_REFRESH_MS,
});

export const useLatestStills = (cameraIds: string[]) =>
  useQueries({
    queries: cameraIds.map(latestStillQuery),
    combine: results => new Map(cameraIds.map((cameraId, index) => [cameraId, results[index]?.data?.items[0]?.id ?? null])),
  });

/**
 * One camera's newest picture whole, under the same read: what the orientation
 * preview turns, which needs to know how that picture was stored.
 */
export const useLatestStill = (cameraId: string, enabled = true) =>
  useQuery({ ...latestStillQuery(cameraId), enabled, select: page => page.items[0] ?? null });

/**
 * When each camera's newest picture was taken, under the same reads: a picture is dated by its own capture, as the
 * place's picture is, never by when the server stored it - one picture read "13:28" on Start and "13:29" on Steuerung.
 */
export const useLatestStillTimes = (cameraIds: string[]) =>
  useQueries({
    queries: cameraIds.map(latestStillQuery),
    combine: results => new Map(cameraIds.map((cameraId, index) => [cameraId, results[index]?.data?.items[0]?.capturedAt ?? null])),
  });

/** How many stills of an hour one read answers: an hour of a camera read every 30 s. */
const STILLS_PER_PAGE = 120;

/** The stills of a span, newest first, continued by the cursor; `enabled` holds the read until its row is in view. */
export const useStillsOf = (cameraId: string, span: { startsAt: string; endsAt: string }, enabled: boolean) =>
  useReadPages({
    queryKey: ['camera', cameraId, 'stills', span.startsAt, span.endsAt],
    queryFn: ({ pageParam, signal }) =>
      api.get<MediaPage>(`/cameras/${cameraId}/frames`, { ...span, limit: STILLS_PER_PAGE, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
    enabled,
  });

/** What deleting a selection of stills would do: how many go, which a diary keeps, the hours, the films made again. */
export const useStillDeletionPreview = (cameraId: string, selection: StillDeletion | null) =>
  useRead({
    queryKey: ['camera', cameraId, 'still-deletion', selection],
    queryFn: () => api.post<StillDeletionImpact>(`/cameras/${cameraId}/still-deletions/preview`, selection),
    enabled: selection !== null,
  });

/**
 * Deleting stills, for good. Every read that may show one of them is taken
 * again: the camera's own, the place's picture, the diary's day.
 */
export const useDeleteStills = (cameraId: string) =>
  useWrite(
    (selection: StillDeletion) => api.post<StillDeletionImpact>(`/cameras/${cameraId}/still-deletions`, selection),
    client => invalidate(client, ['camera', cameraId], ['cameras'], ['space'], ['home'], ['grow'], ['entries']),
  );
