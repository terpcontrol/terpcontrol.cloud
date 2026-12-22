import { queryOptions } from '@tanstack/react-query';
import type { FirmwareChanges, News } from '@fg2/shared-types/v1';
import { api } from './client';
import { FOLLOWED, useRead } from './read';

/**
 * What's new: the app's releases, each with its change notes. The shell's
 * notice and Ich's row read it as well as the page, so the three share one
 * cache entry and agree.
 */
export const newsQuery = () =>
  queryOptions({
    queryKey: ['news'],
    queryFn: ({ signal }) => api.get<News>('/news', undefined, signal),
  });

/** The page's read: fresh whenever it is opened. */
export const useNews = (enabled = true) => useRead({ ...newsQuery(), enabled });

/** The shell's read, followed rather than beaten like its other shape reads: a release comes once a few days. */
export const useNewsFollowed = (enabled = true) => useRead({ ...newsQuery(), ...FOLLOWED, enabled });

/** What the changes that lead to a build are counted from; see `FirmwareChangesQuery`. */
export interface ChangesSince {
  since: 'running' | 'stable' | 'own';
  /** With `stable`: the build the device ran before, for a class that had no stable build yet. */
  previous?: string | null;
}

/**
 * The change notes that lead to the build `firmwareId`: against the build the
 * device runs, since its class's last stable build, or the build's own. Against
 * the running build, that build is part of the question: once the device runs
 * another, an answer about the one it ran before is not reused.
 */
export const useFirmwareChanges = (
  deviceId: string,
  firmwareId: string | null,
  { since, previous }: ChangesSince = { since: 'running' },
  runningId: string | null = null,
) =>
  useRead({
    queryKey: ['devices', deviceId, 'firmwares', firmwareId, 'changes', since, previous ?? null, since === 'running' ? runningId : null],
    queryFn: ({ signal }) =>
      api.get<FirmwareChanges>(
        `/devices/${deviceId}/firmwares/${firmwareId}/changes`,
        since === 'running' ? undefined : { since, ...(since === 'stable' && previous ? { previous } : {}) },
        signal,
      ),
    enabled: firmwareId !== null,
  });
