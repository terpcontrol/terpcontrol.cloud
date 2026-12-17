import { queryOptions } from '@tanstack/react-query';
import type { FirmwareChanges, News } from '@fg2/shared-types/v1';
import { api } from './client';
import { FOLLOWED, useRead } from './read';

/**
 * What's new: the app's releases and the firmware updates the reader's devices
 * installed, each with its change notes. The shell's notice and Ich's row read
 * it as well as the page, so the three share one cache entry and agree.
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

/** What moving a device from the build it runs to `firmwareId` changes, as the notes of the builds between say it. */
export const useFirmwareChanges = (deviceId: string, firmwareId: string | null) =>
  useRead({
    queryKey: ['devices', deviceId, 'firmwares', firmwareId, 'changes'],
    queryFn: ({ signal }) => api.get<FirmwareChanges>(`/devices/${deviceId}/firmwares/${firmwareId}/changes`, undefined, signal),
    enabled: firmwareId !== null,
  });
