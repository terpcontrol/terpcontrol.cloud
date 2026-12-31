import { QueryClientProvider, type UseMutationResult } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRemoveCamera, useUpdateCamera } from '@/api/cameras';
import { useClaimDevice } from '@/api/claims';
import { api } from '@/api/client';
import { useConfigure, useSaveConfiguration, useUpdateDevice } from '@/api/devices';
import { useUpdateGrow } from '@/api/grows';
import { testClient } from './harness';

/**
 * A place's Start showed the old targets, the removed camera and the grow's old name until its next beat, up to a minute
 * after they were changed: the writes left its reads alone.
 */

const DRAWN_BY = { start: ['space', 'tent', 'overview'], live: ['space', 'tent', 'live'], home: ['home'], places: ['spaces'] };

/** Runs the write against reads that all are fresh, and says which are taken again. */
const readAgain = async <V,>(write: () => UseMutationResult<unknown, Error, V>, variables: V, keys: Record<string, string[]>) => {
  const answer = { id: 'one', device: { id: 'one' } };
  for (const method of ['patch', 'put', 'post', 'delete'] as const) vi.spyOn(api, method).mockResolvedValue(answer);
  const client = testClient();
  for (const key of Object.values(keys)) client.setQueryData(key, { items: [] });
  const { result } = renderHook(write, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await act(async () => void (await result.current.mutateAsync(variables)));
  return Object.keys(keys).filter(name => client.getQueryState(keys[name])?.isInvalidated);
};

afterEach(() => vi.restoreAllMocks());

describe('a place´s own reads', () => {
  const writes: [string, () => UseMutationResult<any, Error, any>, unknown][] = [
    ['its targets are saved', () => useSaveConfiguration(), { deviceId: 'one', configuration: {} }],
    ['a setting is changed', () => useConfigure('one'), { control: false }],
    ['a device is renamed or moved', () => useUpdateDevice('one'), { name: 'Tent' }],
    ['a device is claimed into it', () => useClaimDevice(), {}],
    ['a camera is changed', () => useUpdateCamera(), { cameraId: 'one', body: {} }],
    ['a camera is removed', () => useRemoveCamera(), 'one'],
  ];

  it.each(writes)('are taken again once %s', async (_, write, variables) => {
    const keys = { ...DRAWN_BY, devices: ['devices'], cameras: ['cameras'] };
    expect(await readAgain(write, variables, keys)).toEqual(Object.keys(keys));
  });

  /** Regulation switched off lets open alerts go quiet with the save, and the bell went on counting them for half a minute. */
  it('are taken again with the open alerts once a setting is changed', async () => {
    expect(await readAgain(() => useConfigure('one'), { control: false }, { alerts: ['alerts', 'open'] })).toEqual(['alerts']);
  });

  it.each([{ name: 'Second round' }, { coverMediaId: 'media' }])('are taken again once its grow is changed: %o', async body => {
    const { places: _, ...keys } = { ...DRAWN_BY, grows: ['grows'] };
    expect(await readAgain(() => useUpdateGrow('grow'), body, keys)).toEqual(Object.keys(keys));
  });
});
