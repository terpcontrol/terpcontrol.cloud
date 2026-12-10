import { useMutation, type QueryClient } from '@tanstack/react-query';
import type { AuthToken, ExportState } from '@fg2/shared-types/v1';
import { openDownload } from '@/ui/download';
import { api } from './client';
import { v1 } from './config';
import { isWorking, MEDIA_POLL_MS } from './media';
import { useRead } from './read';
import { useWrite } from './write';

/**
 * Taking a copy of a whole grow away, or of everything the account has.
 *
 * A zip of a season with its pictures in it does not finish inside a request,
 * so it is asked for, polled and, if it takes too long, given up. The server
 * keeps one, finished or being built, so it is found again on any visit and in
 * any browser, and a new one takes its place. Asking while one is built
 * answers that one, so the button never needs to guard itself.
 */

/**
 * Handing the finished zip over, to the browser's own download: a grow's zip
 * runs to gigabytes with its camera pictures, more than a page can fetch and
 * hold. The address carries a token that opens this one file for a few minutes
 * rather than the long-lived one a picture's does.
 */
const useDownloadExport = () =>
  useMutation({
    mutationFn: async (mediaId: string) => {
      const { token } = await api.post<AuthToken>(`/media/${mediaId}/downloads`);
      openDownload(`${v1(`/media/${mediaId}/content`)}?${new URLSearchParams({ token }).toString()}`);
    },
  });

/** The export of a grow, or of the account where `growId` is null. */
export const useExport = (growId: string | null, enabled = true) => {
  const path = growId === null ? '/me/export' : `/grows/${growId}/export`;
  const queryKey = ['export', growId ?? 'account'];

  const state = useRead({
    queryKey,
    queryFn: ({ signal }) => api.get<ExportState>(path, undefined, signal),
    enabled,
    staleTime: 0,
    refetchInterval: query => (isWorking(query.state.data?.media?.exportJob?.status) ? MEDIA_POLL_MS : false),
  });

  const answered = async (client: QueryClient, now: ExportState) => {
    // A poll still on its way was asked before this answer, and would undo it.
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, now);
  };

  return {
    state,
    building: isWorking(state.data?.media?.exportJob?.status),
    start: useWrite(() => api.post<ExportState>(path), answered),
    cancel: useWrite(() => api.delete<ExportState>(path), answered),
    download: useDownloadExport(),
  };
};

export type Export = ReturnType<typeof useExport>;
