import type { QueryClient } from '@tanstack/react-query';
import { useRead, useReadPages } from './read';
import type {
  Entry,
  EntryCreate,
  EntryPage,
  EntryUpdate,
  HumanEntryKind,
  Media,
  Phase,
  PhaseCreate,
  TaskCompletionCreate,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { invalidate } from './write';

/**
 * The writing half of the diary, and the reads of its lines: what the Log
 * sheet reads back, the window under a chart and a device's own lines.
 *
 * Writing is a plain function rather than a mutation hook: the sheet
 * acknowledges before the request is answered and keeps the line itself until
 * it is, so the queue in `@/log` owns the attempt and React Query only hears
 * about what came of it.
 */

/** How many of a device's own lines support reads, newest first: enough for "since yesterday", few enough to read. */
const DEVICE_LINES = 60;

/** A device's own lines, newest first. */
export const useDeviceEntries = (deviceId: string) =>
  useRead({
    queryKey: ['entries', 'device', deviceId],
    queryFn: ({ signal }) => api.get<EntryPage>('/entries', { deviceId, limit: DEVICE_LINES }, signal),
  });

/** How many installs are read at once: a glance at the last few, the rest a tap away. */
const INSTALLS = 10;

/**
 * The lines of the updates a device finished, newest first. The build it runs is part of the question: once it reports
 * another, that update's line is there to read.
 */
export const useFirmwareInstalls = (deviceId: string, runningId: string | null) =>
  useReadPages({
    queryKey: ['entries', 'device', deviceId, 'installs', runningId],
    queryFn: ({ pageParam, signal }) =>
      api.get<EntryPage>(
        '/entries',
        { deviceId, kinds: 'system', message: 'message-firmware-update-complete-with-ids', limit: INSTALLS, cursor: pageParam },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
  });

/** The kinds a tile prefills from, asked for in one read. */
const RECENT_KINDS: HumanEntryKind[] = ['water', 'feed', 'measurement', 'training', 'visit', 'photo', 'note'];

/** Enough rows that the newest of every one of those kinds is among them, even for somebody who writes a lot. */
const RECENT_LIMIT = 40;

/** What was logged before, which is where a tile's defaults come from. Empty for a target that is neither. */
export const useRecentEntries = (growId: string | null, spaceId: string | null) =>
  useRead({
    queryKey: ['entries', 'recent', growId ?? spaceId ?? 'none'],
    queryFn: ({ signal }) =>
      api.get<EntryPage>(
        '/entries',
        { growId: growId ?? undefined, spaceId: growId ? undefined : (spaceId ?? undefined), kinds: RECENT_KINDS.join(','), limit: RECENT_LIMIT },
        signal,
      ),
    enabled: Boolean(growId ?? spaceId),
  });

/**
 * The sender of one new line: an id made once goes with every attempt, so a line sent again because no answer came is
 * the one the server already has. Made anew per line, never per attempt - and never by what the line says: two cans of
 * the same size in the same minute are two. (`randomUUID` is missing where the app is served over plain HTTP.)
 */
export const lineSender = () => {
  const sendId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  return (body: EntryCreate): Promise<Entry> => writeEntry({ ...body, sendId });
};

export const writeEntry = (body: EntryCreate): Promise<Entry> => api.post<Entry>('/entries', body);

export const correctEntry = (id: string, body: EntryUpdate): Promise<Entry> => api.patch<Entry>(`/entries/${id}`, body);

/** The Undo the sheet offers, and nothing else: after the window it is refused unless the caller manages the place. */
export const takeEntryBack = (id: string): Promise<void> => api.delete(`/entries/${id}`);

export const completeTask = (taskId: string, body: TaskCompletionCreate = {}): Promise<Entry> =>
  api.post<Entry>(`/tasks/${encodeURIComponent(taskId)}/completions`, body);

export const startPhase = (growId: string, body: PhaseCreate): Promise<Phase> => api.post<Phase>(`/grows/${growId}/phases`, body);

/**
 * A picture, uploaded before the entry that will name it. It is two requests
 * because the bytes take as long as the connection takes and the entry does
 * not: a picture no entry ever names is swept up by the server.
 */
export const uploadPhoto = (file: File, about: { growId: string | null; spaceId: string | null }, rotate = 0): Promise<Media> => {
  const form = new FormData();
  form.set('file', file);
  form.set('kind', 'photo');
  if (rotate % 360) form.set('rotate', String(rotate % 360));
  if (about.growId) form.set('growId', about.growId);
  else if (about.spaceId) form.set('spaceId', about.spaceId);

  return api.post<Media>('/media', form);
};

/**
 * One line changes the home, the tent, the grow, every timeline and the task
 * list at once - a tick is a line, and so is taking it back - so a write says
 * so rather than each screen polling for it.
 */
export const diaryChanged = (client: QueryClient): void => void invalidate(client, ['home'], ['space'], ['grow'], ['entries'], ['tasks']);
