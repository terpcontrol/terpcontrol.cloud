import type { Media } from '@fg2/shared-types/v1';
import { api } from './client';
import { useRead } from './read';

/**
 * A film's render and an export's zip are minutes of work that do not finish
 * inside a request, so they are polled rather than waited for, on this beat.
 */
export const MEDIA_POLL_MS = 5_000;

export const isWorking = (status: string | undefined): boolean => status === 'queued' || status === 'rendering';

/** Where a film has got to. A film with no render behind it is one the builder made, and those are only ever there once they are finished. */
export const filmStatus = (film: Media) => film.render?.status ?? 'ready';

/** One media row, polled while its render is still going and left alone once it is not. */
export const useMedia = (mediaId: string | null) =>
  useRead({
    queryKey: ['media', mediaId],
    queryFn: ({ signal }) => api.get<Media>(`/media/${mediaId}`, undefined, signal),
    enabled: mediaId !== null,
    refetchInterval: query => (isWorking(query.state.data?.render?.status) ? MEDIA_POLL_MS : false),
  });
