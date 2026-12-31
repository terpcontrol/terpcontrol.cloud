import { queryOptions, useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { FOLLOWED, hasFailed, isFirstLoad, LIVE_BEAT_MS, useRead } from './read';
import type {
  Co2FanCoupling,
  Device,
  DeviceCommand,
  DeviceCommandResult,
  DeviceConfiguration,
  AppliedClimate,
  DeviceConfigurationEnvelope,
  DeviceConfigurationPatch,
  DeviceLive,
  DevicePage,
  DeviceSeries,
  DeviceUpdate,
  DeviceFirmwarePage,
  GerminationChoices,
  Metric,
  MetricValue,
  SeriesQuery,
  SocketOverrideUpdate,
  SocketPage,
  SocketUpdate,
  ValueState,
} from '@fg2/shared-types/v1';
import { STEERED } from '@fg2/shared-types/v1-schemas/steering.js';
import { heardAt } from '@fg2/shared-types/v1-schemas/value-age.js';
import { LIVENESS_RANK } from '@/ui/age';
import { api } from './client';
import { serverNow } from './clock';
import { invalidate, placeChanged, useWrite, useWriteSettled } from './write';

/**
 * The pattern for every read: a key, a route, and a type that comes from the
 * contract. The device list and the socket tables are refreshed on the live
 * beat, because a socket row is the device's own report: nothing changes when
 * a switch is tapped, only when the device next says what it is doing.
 */
export const devicesQuery = queryOptions({
  queryKey: ['devices'],
  queryFn: ({ signal }) => api.get<DevicePage>('/devices', undefined, signal),
});

export const deviceQuery = (deviceId: string) =>
  queryOptions({
    queryKey: ['devices', deviceId],
    queryFn: ({ signal }) => api.get<Device>(`/devices/${deviceId}`, undefined, signal),
  });

const deviceLiveQuery = (deviceId: string) =>
  queryOptions({
    queryKey: ['devices', deviceId, 'live'],
    queryFn: ({ signal }) => api.get<DeviceLive>(`/devices/${deviceId}/live`, undefined, signal),
  });

/** Every device this account can see; `enabled` for a reader that wants the list only under a condition. */
export const useDevices = (enabled = true) => useRead({ ...devicesQuery, refetchInterval: LIVE_BEAT_MS, enabled });

/** The same list, followed rather than polled: how many devices there are, for the navigation. */
export const useDevicesShape = (enabled = true) => useQuery({ ...devicesQuery, ...FOLLOWED, enabled });

/**
 * Devices read one at a time, for a reader they do not belong to: support
 * reading a customer's place has none of them in its own list, and the charts
 * still need each one's leaf offsets to draw the VPD band the customer sees.
 */
export const useDevicesById = (deviceIds: readonly string[], enabled = true) =>
  useQueries({
    queries: deviceIds.map(deviceId => ({ ...deviceQuery(deviceId), enabled })),
  });

/** The keys a device's socket table and its live values are read under, for whoever reads one again by hand. */
export const socketsKey = (deviceId: string) => ['devices', deviceId, 'sockets'];
export const liveKey = (deviceId: string) => deviceLiveQuery(deviceId).queryKey;

/**
 * The socket tables of several devices at once. One read per device: a table is
 * a view of that device's own hardware report, so there is nothing to ask for
 * across devices, and each answer is one document.
 */
export const useSocketTables = (deviceIds: string[]) =>
  useQueries({
    queries: deviceIds.map(deviceId => ({
      queryKey: socketsKey(deviceId),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.get<SocketPage>(`/devices/${deviceId}/sockets`, undefined, signal),
      refetchInterval: LIVE_BEAT_MS,
    })),
    combine: results => ({
      tables: new Map(deviceIds.map((deviceId, index) => [deviceId, results[index]?.data])),
      isPending: results.some(isFirstLoad),
      isError: results.some(hasFailed),
      // As a page holds a read that failed (`Read`): the first failure, and every table asked again.
      error: results.find(result => result.error)?.error ?? null,
      isFetching: results.some(result => result.isFetching),
      refetch: () => results.forEach(result => void result.refetch()),
    }),
  });

/**
 * What a device's light output is running at, which is a reading and not a
 * setting: the controller dims its own lamp, so the level is the one thing
 * that says whether the tent is dark, lit, or lit at two fifths. It is read
 * from the device's live answer, which has no window to pick: a lamp quiet
 * for four days comes back dimmed and dated rather than not at all.
 */
export interface OutputLevel {
  percent: number;
  measuredAt: string;
  /** The server's verdict on that instant: live, stale or long offline. */
  state: ValueState;
  /** The device reported its lamp and no temperature with it: its sensor delivers nothing. */
  unmeasured?: true;
}

/**
 * What each of these devices is reading and driving right now. One read per
 * device, and two things are taken from it: the lamp's level, the only word a
 * controller gives on its own light output, and the newest instant anywhere
 * in the answer, which with `lastSeenAt` says when the device was heard.
 */
export const useLiveReads = (deviceIds: string[]) =>
  useQueries({
    queries: deviceIds.map(deviceId => ({ ...deviceLiveQuery(deviceId), refetchInterval: LIVE_BEAT_MS })),
    combine: results => ({
      levels: new Map(deviceIds.map((deviceId, index) => [deviceId, lightLevel(results[index]?.data)])),
      measuredAt: new Map(deviceIds.map((deviceId, index) => [deviceId, newestInstant(results[index]?.data)])),
      isPending: results.some(isFirstLoad),
    }),
  });

/** When one device was last heard, as the server counts it: the later of its last message and its newest reading. */
export const useHeardAt = (device: { id: string; state: { lastSeenAt: string | null } }): string | null => {
  const reads = useLiveReads([device.id]);
  return heardAt(device.state.lastSeenAt, reads.measuredAt.get(device.id) ?? null);
};

/** One device's newest values, outputs and the half of the cycle it says it is in, under the key `useLiveReads` shares. */
export const useDeviceLive = (deviceId: string | null) =>
  useRead({ ...deviceLiveQuery(deviceId!), enabled: deviceId !== null, refetchInterval: LIVE_BEAT_MS });

/** Five minutes a point: windows the server aligns to the clock, small enough that the hour is not cut short by one. */
const HOUR_STEP_SECONDS = 300;

/** The readings an hour's mean is said of: the steered ones, and VPD, which the same series works out. */
const MEANT: Metric[] = [...STEERED, 'vpd'];

/**
 * The mean of each reading over the last hour, beside the live value: a
 * dehumidifier cycling puts the humidity in and out of its band minute by
 * minute, and an alarm that waits out a duration speaks of that stretch rather
 * than of the newest sample. Empty windows are left out of the mean, and a
 * reading with none in the hour has no mean at all.
 */
export const useHourMeans = (deviceId: string | null, enabled = true) =>
  useRead({
    queryKey: ['devices', deviceId, 'hour-means'],
    queryFn: async ({ signal }) => {
      const endsAt = serverNow().toUTC().startOf('minute');
      const query = {
        metrics: MEANT,
        startsAt: endsAt.minus({ hours: 1 }).toISO()!,
        endsAt: endsAt.toISO()!,
        stepSeconds: HOUR_STEP_SECONDS,
      } satisfies SeriesQuery;
      const series = await api.get<DeviceSeries>(`/devices/${deviceId}/series`, query, signal);
      return Object.fromEntries(
        series.metrics.flatMap(({ metric, points }) => {
          const values = points.flatMap(point => (point.value === null ? [] : [point.value]));
          return values.length > 0 ? [[metric, values.reduce((sum, value) => sum + value, 0) / values.length]] : [];
        }),
      ) as Partial<Record<Metric, number>>;
    },
    enabled: enabled && deviceId !== null,
    refetchInterval: 60_000,
  });

/**
 * Whether a device goes on reporting an output while the air it measured has aged past it: every sample carries both,
 * so its sensor delivers nothing. One that has fallen silent as a whole ages both alike.
 */
export const outlivesAir = (live: DeviceLive | undefined, output: MetricValue, air: readonly Metric[]): boolean =>
  output.state !== 'offline' && air.every(metric => LIVENESS_RANK[live?.metrics?.[metric]?.state ?? 'offline'] > LIVENESS_RANK[output.state]);

/** A device that has never driven a light output answers none, which is not the same as one at nothing. */
export const lightLevel = (live: DeviceLive | undefined): OutputLevel | null => {
  const light = live?.outputs?.light;
  const airless = light !== undefined && outlivesAir(live, light, ['temperature']);

  return light && light.value !== null && light.measuredAt !== null
    ? { percent: light.value, measuredAt: light.measuredAt, state: light.state, ...(airless ? { unmeasured: true as const } : {}) }
    : null;
};

/** The newest thing the device said, over every metric and every output it answers. */
const newestInstant = (live: DeviceLive | undefined): string | null =>
  [...Object.values(live?.metrics ?? {}), ...Object.values(live?.outputs ?? {})].reduce<string | null>(
    (newest, value) => (value.measuredAt && (!newest || value.measuredAt > newest) ? value.measuredAt : newest),
    null,
  );

/**
 * The device's own configuration document, written back whole.
 *
 * It is the only way to set a level: the firmware takes no command that carries
 * one, and the brightness a controller runs its lamp at is a key of the document
 * it parses at every connect. What comes back is what was stored and sent, never
 * what the device is now running - it sends no acknowledgement at all.
 */
/** A device's document as the server holds it this moment, for a write that must not put back what the page read earlier. */
export const readConfiguration = async (deviceId: string): Promise<DeviceConfiguration | null> =>
  (await api.get<Device>(`/devices/${deviceId}`)).configuration;

export const useSaveConfiguration = () =>
  useWriteSettled(
    ({
      deviceId,
      configuration,
      drying,
      germination,
      germinationChoices,
      preset,
      bands,
    }: {
      deviceId: string;
      configuration: DeviceConfiguration;
      drying?: boolean;
      germination?: boolean;
      /** What germination does about the humidity, where the page shows it; left out it stands as it was. */
      germinationChoices?: Partial<GerminationChoices>;
      /**
       * The climate preset the targets are, where one was applied with them: what Steuerung names it by afterwards -
       * null for none, where a save is taken back to targets no preset named.
       */
      preset?: AppliedClimate | null;
      /** The climate the place's alarm thresholds go back to, or none: a save that moved them (`bandsBefore`) taken back. */
      bands?: AppliedClimate | null;
    }) =>
      api.put<DeviceConfigurationEnvelope>(`/devices/${deviceId}/configuration`, {
        configuration,
        drying,
        germination,
        germinationChoices,
        preset,
        bands,
      }),
    placeChanged,
  );

/**
 * Settings beyond the targets, by the names `CONFIGURATION_FIELDS` gives them
 * for the device's type. The answer is the device as the server stored it,
 * which is not always what was asked: the work mode is decided from it (a
 * drying device keeps drying, one that is off stays off), so the list is
 * given the answer rather than the request, and the place reads that judge
 * the tent are read again.
 */
export const useConfigure = (deviceId: string) =>
  useWrite(
    (set: DeviceConfigurationPatch['set']) => api.patch<Device>(`/devices/${deviceId}/configuration`, { set }),
    (client, device) => {
      client.setQueryData<DevicePage>(['devices'], page =>
        page ? { ...page, items: page.items.map(one => (one.id === device.id ? device : one)) } : page,
      );
      client.setQueryData(['devices', device.id], device);
      void placeChanged(client);
      // Switching regulation off, or a choice about germination, lets open alerts go quiet with the save.
      void invalidate(client, ['alerts']);
    },
  );

const deviceMoved = (client: QueryClient): void => void placeChanged(client);

/**
 * What a person decides about a device: what it is called, and where it stands.
 *
 * A move is why the reads below are thrown away rather than patched: the
 * device leaves one place and appears in another, the home cards of both
 * change, and the camera the controller answers for is moved with it by the
 * server, which no answer here mentions. The device itself is written into
 * its own key as well, because the claim flow reads one device by id.
 */
export const useUpdateDevice = (deviceId: string) =>
  useWrite(
    (body: DeviceUpdate) => api.patch<Device>(`/devices/${deviceId}`, body),
    (client, device) => {
      // Into the list as well, which is what the device's own page is drawn from: a new name stands there at once.
      client.setQueryData<DevicePage>(['devices'], page =>
        page ? { ...page, items: page.items.map(one => (one.id === device.id ? device : one)) } : page,
      );
      client.setQueryData(['devices', device.id], device);
      deviceMoved(client);
    },
  );

/**
 * Giving a device up: it leaves this account and can be claimed by whoever
 * stands in front of it next. Nothing is read again here - that would take
 * the panel the question was asked in away before the answer is on it;
 * whoever asked lets go of it with `forget` once the answer has been read.
 */
export const useReleaseDevice = (deviceId: string) => {
  const queryClient = useQueryClient();

  const release = useMutation({ mutationFn: () => api.delete(`/devices/${deviceId}/claim`) });

  return { release, forget: () => deviceMoved(queryClient) };
};

/**
 * The AIR fan a stand-alone smart socket slows down while it doses CO2, or
 * none. Two documents change, so both devices are read again.
 */
export const useCo2Fan = (plugId: string) =>
  useWrite(
    (coupling: Co2FanCoupling) => api.put<Device>(`/devices/${plugId}/co2-fan`, coupling),
    client => void invalidate(client, ['devices']),
  );

const tableChanged = (client: QueryClient, { deviceId }: { deviceId: string }) => invalidate(client, socketsKey(deviceId));

/**
 * Pairing a socket by its address, changing one's address, role or timer, and
 * removing one. Each answers a receipt - the device sends the table that shows
 * what it did within half a minute - and the table is read again.
 *
 * `slot` null pairs a socket the table does not hold yet.
 */
export const useSetSocket = () =>
  useWriteSettled(
    ({ deviceId, slot, socket }: { deviceId: string; slot: number | null; socket: SocketUpdate }) =>
      api.put<DeviceCommandResult>(`/devices/${deviceId}/sockets/${slot ?? 'new'}`, socket),
    tableChanged,
  );

export const useRemoveSocket = () =>
  useWriteSettled(
    ({ deviceId, slot }: { deviceId: string; slot: number }) => api.delete<DeviceCommandResult>(`/devices/${deviceId}/sockets/${slot}`),
    tableChanged,
  );

/**
 * The builds this device can be put on, which is how the id it reports gets a
 * name: the server always counts the build it runs and the one it is told to
 * run among them.
 */
export const deviceFirmwaresQuery = (deviceId: string) =>
  queryOptions({
    queryKey: ['devices', deviceId, 'firmwares'],
    queryFn: ({ signal }) => api.get<DeviceFirmwarePage>(`/devices/${deviceId}/firmwares`, undefined, signal),
  });

export const useDeviceFirmwares = (deviceId: string, enabled: boolean) => useRead({ ...deviceFirmwaresQuery(deviceId), enabled });

/**
 * Forcing a socket, and handing it back to its role.
 *
 * What comes back says when the command went out and whether the device was
 * listening - never that it did what it was told - so the caller keeps the
 * answer and the row goes on showing what the device last reported until it
 * reports again. The table is asked for again all the same: the device re-sends
 * a row within half a minute of it changing.
 */
export interface OverrideRequest extends SocketOverrideUpdate {
  deviceId: string;
  /**
   * The slot of a socket, or the controller's own light output, which is
   * addressed by name rather than by a slot it has none of.
   */
  target: { kind: 'socket'; slot: number } | { kind: 'output'; output: 'light' };
}

export const useSetOverride = () =>
  useWriteSettled(({ deviceId, target, state, forSeconds }: OverrideRequest): Promise<DeviceCommandResult> => {
    if (target.kind === 'output') {
      const command: DeviceCommand = { kind: 'socket_override', subject: { type: 'output', id: target.output }, state, forSeconds };
      return api.post<DeviceCommandResult>(`/devices/${deviceId}/commands`, command);
    }

    const route = `/devices/${deviceId}/sockets/${target.slot}/override`;
    // Handing a socket back is the override's deletion, and answers the same
    // receipt every other command does.
    return state === 'auto' ? api.delete<DeviceCommandResult>(route) : api.put<DeviceCommandResult>(route, { state, forSeconds });
  }, tableChanged);

/** Switching a socket on for a moment, which is how a person finds out which plug in the tent it is. */
export const useTestSocket = () =>
  useMutation({
    mutationFn: ({ deviceId, slot, forSeconds }: { deviceId: string; slot: number; forSeconds: number }) =>
      api.post<DeviceCommandResult>(`/devices/${deviceId}/sockets/${slot}/tests`, { forSeconds }),
  });
