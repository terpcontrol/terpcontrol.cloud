/**
 * How long a server somebody named - a push service, a webhook, a home automation - has to answer what is sent to it.
 *
 * The clients do not end this by themselves: `web-push` waits for ever for a host that takes the connection and says
 * nothing, `fetch` for five minutes, and either for as long as an answer keeps trickling in.
 */
export const ANSWER_WITHIN_MS = 10_000;

/** The work, or a failure once the limit is over, for a client that takes no signal. */
export const answeredWithin = <T>(work: Promise<T>, limitMs: number): Promise<T> => {
  const limit = AbortSignal.timeout(limitMs);

  return Promise.race([
    work,
    new Promise<never>((_, reject) => limit.addEventListener('abort', () => reject(limit.reason as Error), { once: true })),
  ]);
};
