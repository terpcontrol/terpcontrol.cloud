import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { followReleases, RELEASE_WAIT_MS, useLookingForRelease } from '@/app/update';
import { releaseWaits, sayReleaseWaits, useHoldsRelease } from '@/ui/release-hold';

/**
 * A new release: the page reloads once its worker has taken over, but not on
 * the first visit, and looks for a new release whenever it comes to the front.
 */

const fakeWorker = (controller: object | null) => {
  const worker = Object.assign(new EventTarget(), {
    controller,
    getRegistration: vi.fn(() => Promise.resolve({ update: vi.fn(() => Promise.resolve()) })),
  });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
  const reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  return { worker, reload };
};

const original = { location: window.location };

afterEach(() => {
  sayReleaseWaits(false);
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  Object.defineProperty(window, 'location', { configurable: true, value: original.location });
});

describe('followReleases', () => {
  it('reloads once when a new worker takes over the page', () => {
    const { worker, reload } = fakeWorker({});
    followReleases();
    worker.dispatchEvent(new Event('controllerchange'));
    worker.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload when the first worker claims a page that had none', () => {
    const { worker, reload } = fakeWorker(null);
    followReleases();
    worker.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads for the release after the first worker claimed the page', () => {
    const { worker, reload } = fakeWorker(null);
    followReleases();
    worker.dispatchEvent(new Event('controllerchange'));
    worker.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  /** The app looks for a release as it comes back to the front, just when a form waits half typed: the reload threw it away. */
  it('waits while a form is open, and reloads once it is gone', () => {
    vi.useFakeTimers();
    const { worker, reload } = fakeWorker({});
    const form = renderHook(() => useHoldsRelease());
    followReleases();
    worker.dispatchEvent(new Event('controllerchange'));
    // A form saved in a moment needs no word; one left open does.
    vi.advanceTimersByTime(5_000);
    expect(releaseWaits()).toBe(false);
    vi.advanceTimersByTime(600_000);
    expect(reload).not.toHaveBeenCalled();
    expect(releaseWaits()).toBe(true);

    form.unmount();
    vi.advanceTimersByTime(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for a field something was typed into, whatever page it stands on, and for no other', () => {
    vi.useFakeTimers();
    const { worker, reload } = fakeWorker({});
    document.body.innerHTML = '<input id="name" value="Tent" /><input id="find" type="search" /><p data-no-draft><input id="limit" value="80" /></p>';
    const type = (id: string, value: string) => {
      const field = document.getElementById(id) as HTMLInputElement;
      field.focus();
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return field;
    };
    type('find', 'blue');
    type('limit', '85');
    const name = type('name', 'Tent by the');
    followReleases();
    worker.dispatchEvent(new Event('controllerchange'));
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();

    name.value = 'Tent';
    vi.advanceTimersByTime(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '';
  });

  it('looks for a new release when the app comes back to the front', () => {
    const { worker } = fakeWorker({});
    followReleases();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(worker.getRegistration).toHaveBeenCalled();
  });
});

describe('useLookingForRelease', () => {
  /** `/connect` came with a newer release than the one a browser had cached, and met "page not found" until a reload. */
  const registrationWith = (installing: EventTarget | null) => {
    const registration = { update: vi.fn(() => Promise.resolve()), installing, waiting: null };
    const { worker } = fakeWorker({});
    worker.getRegistration.mockReturnValue(Promise.resolve(registration) as never);
    return registration;
  };

  it('answers at once when no worker runs the page', () => {
    const { result } = renderHook(() => useLookingForRelease());
    expect(result.current).toBe(false);
  });

  it('looks, and stops when there is no newer release', async () => {
    const registration = registrationWith(null);
    const { result } = renderHook(() => useLookingForRelease());
    expect(result.current).toBe(true);
    await waitFor(() => expect(result.current).toBe(false));
    expect(registration.update).toHaveBeenCalled();
  });

  it('keeps looking while a newer release installs, and stops if it fails', async () => {
    const incoming = Object.assign(new EventTarget(), { state: 'installing' });
    registrationWith(incoming);
    const { result } = renderHook(() => useLookingForRelease());
    await act(() => Promise.resolve());
    expect(result.current).toBe(true);

    incoming.state = 'redundant';
    act(() => void incoming.dispatchEvent(new Event('statechange')));
    expect(result.current).toBe(false);
  });

  it('gives up after a while, so the page still says the address is nothing', async () => {
    vi.useFakeTimers();
    registrationWith(Object.assign(new EventTarget(), { state: 'installing' }));
    const { result } = renderHook(() => useLookingForRelease());
    await act(async () => void (await vi.advanceTimersByTimeAsync(RELEASE_WAIT_MS)));
    expect(result.current).toBe(false);
    vi.useRealTimers();
  });
});
