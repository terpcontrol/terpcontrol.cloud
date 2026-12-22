import type { PushPayload as ContractPushPayload } from '@fg2/shared-types/v1';

/**
 * What a push says and where a tap on it lands.
 *
 * The service worker is the one part of the app no test can render, so the two
 * decisions it makes about a push - what the body actually contained, and which
 * screen the person wanted when they tapped it - are made here instead, where
 * they can be checked without a browser.
 */

/** What the server encodes into a push, in the contract's shape; a push with a body that is not one still shows something. */
type PushPayload = Partial<ContractPushPayload>;

/** A push whose body is missing or is not the contract's JSON is still a push worth showing, so it reads as an empty one. */
export const payloadOf = (data: { json: () => unknown } | null | undefined): PushPayload => {
  try {
    return (data?.json() as PushPayload | null) ?? {};
  } catch {
    return {};
  }
};

/**
 * Where a tap on the notification lands, by what it is about: the inbox for an
 * alarm, and the Tasks tab both for a task and for a plan standing still, which
 * is a task on that tab and nothing the person can answer anywhere else.
 *
 * A week's film is watched on the page of the camera that shot it, so the push
 * names that camera; one that does not - a push an older server sent - lands on
 * Start, which is where anything unrecognised goes.
 */
export const pathOf = ({ subject, cameraId }: PushPayload): string => {
  if (subject?.type === 'alert') return '/alerts';
  if (subject?.type === 'task' || subject?.type === 'plan') return '/tasks';
  if (subject?.type === 'media' && cameraId) return `/cameras/${cameraId}?film=${subject.id}`;
  return '/';
};

/**
 * How long a page that is open is given to say that it takes a tap itself. Long, since a slow phone waking the page up
 * would lose what is typed in it; only a page from before this was asked never answers and waits it out.
 */
export const HAND_OVER_MS = 5_000;

/** The worker's half of a tap: whether the open page goes to `path` itself (`app/push-taps.ts`). Else it has to be loaded there. */
export const handOver = (page: { postMessage: (message: unknown, transfer: Transferable[]) => void }, path: string): Promise<boolean> =>
  new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const answer = (taken: boolean) => {
      clearTimeout(late);
      port1.close();
      resolve(taken);
    };
    const late = setTimeout(() => answer(false), HAND_OVER_MS);
    port1.onmessage = () => answer(true);
    page.postMessage({ tapped: path }, [port2]);
  });

/** The path a worker's message asks the page to go to; null for any other message. */
export const tappedPath = (message: unknown): string | null => {
  const tapped = (message as { tapped?: unknown } | null)?.tapped;
  return typeof tapped === 'string' && /^\/(?!\/)/.test(tapped) ? tapped : null;
};
