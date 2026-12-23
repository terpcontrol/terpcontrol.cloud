import { afterEach, describe, expect, it, vi } from 'vitest';
import { followPushTaps } from '@/app/push-taps';
import { HAND_OVER_MS, handOver, tappedPath } from '@/screens/notifications/push-route';

/** A tapped push loaded the open app anew at its address, and what was being typed was gone. */

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('a tapped push', () => {
  it('leads the open page on by its own router', async () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    const navigate = vi.fn();
    followPushTaps(navigate);

    const page = {
      postMessage: (data: unknown, ports: Transferable[]) => void worker.dispatchEvent(Object.assign(new Event('message'), { data, ports })),
    };
    await expect(handOver(page, '/alerts')).resolves.toBe(true);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/alerts');
  });

  it('is loaded there where the page does not answer, as one from before this does not', async () => {
    vi.useFakeTimers();
    const handed = handOver({ postMessage: vi.fn() }, '/alerts');
    await vi.advanceTimersByTimeAsync(HAND_OVER_MS);
    await expect(handed).resolves.toBe(false);
  });

  it('takes no other message for one, and no address outside the app', () => {
    expect(tappedPath({ tapped: '/cameras/one?film=two' })).toBe('/cameras/one?film=two');
    for (const other of [null, 'CACHE_UPDATED', { type: 'x' }, { tapped: 3 }, { tapped: '//elsewhere.test' }, { tapped: 'https://elsewhere.test' }]) {
      expect(tappedPath(other)).toBeNull();
    }
  });
});
