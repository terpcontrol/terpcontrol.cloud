import { useMutation, useQuery } from '@tanstack/react-query';
import type { AuthToken, ExportAccepted } from '@fg2/shared-types/v1';
import { openDownload } from '@/ui/download';
import { api } from './client';
import { v1 } from './config';
import { readStored, writeStored } from '@/ui/stored';
import { session } from './session';
import { useWrite } from './write';

/**
 * Taking a copy of a whole grow away.
 *
 * A zip of a season with its pictures in it does not finish inside a request,
 * so the route answers the media row the file will become and the row is
 * polled: `exportJob.status` walks queued to rendering to ready, and the bytes
 * then come from `GET /media/{id}/content` like any other file in the bucket.
 * Asking twice is one export - the route answers the build already in flight,
 * or a finished one still fresh - so the button never needs to guard itself.
 */

export const useAskExport = (growId: string) =>
  useWrite(
    () => api.get<ExportAccepted>(`/grows/${growId}/export`),
    // The answer is the row itself, so the poll starts from what is already
    // known rather than asking again for what was just handed over.
    (client, accepted) => client.setQueryData(['media', accepted.media.id], accepted.media),
  );

/**
 * Which export of the whole account is going, or has gone. The id lives in
 * the cache rather than in the row that asked, because the job outlives the
 * screen, and in this browser by account, because the server lists no exports
 * and the route that would find a standing one is the one that starts one: so
 * a walk away and back, or a reload, finds the file instead of a button
 * offering to build what is built. Nothing fetches the key - the ask below
 * writes it.
 */
const ASKED_KEY = ['export', 'asked'];
const askedStore = () => `terp.export.${session.snapshot().user?.id}`;

/** How long the route answers a standing export unchanged; a file older than this is one a new one may be asked beside. */
export const EXPORT_FRESH_MS = 60 * 60 * 1000;

export const useAskedExport = (): string | null =>
  useQuery<string | null>({
    queryKey: ASKED_KEY,
    queryFn: () => null,
    enabled: false,
    initialData: () => readStored(askedStore()),
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;

/**
 * The same job for everything the account has - every grow, every photo, and
 * the climate as the mean of each minute, which the row's help and the zip's
 * README say. It answers the same row and is polled the same way; only the
 * route differs, and with it who may ask: a demo session owns nothing and is
 * refused.
 */
export const useAskAccountExport = () =>
  useWrite(
    () => api.get<ExportAccepted>('/me/export'),
    (client, accepted) => {
      client.setQueryData(['media', accepted.media.id], accepted.media);
      client.setQueryData(ASKED_KEY, accepted.media.id);
      writeStored(askedStore(), accepted.media.id);
    },
  );

/**
 * Handing the finished zip over, to the browser's own download: a grow's zip
 * runs to gigabytes with its camera pictures, more than a page can fetch and
 * hold. The address carries a token that opens this one file for a few minutes
 * rather than the long-lived one a picture's does.
 */
export const useDownloadExport = () =>
  useMutation({
    mutationFn: async (mediaId: string) => {
      const { token } = await api.post<AuthToken>(`/media/${mediaId}/downloads`);
      openDownload(`${v1(`/media/${mediaId}/content`)}?${new URLSearchParams({ token }).toString()}`);
    },
  });
