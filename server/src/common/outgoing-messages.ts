import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { errorText } from '@utils/error-text';
import { logger } from '@utils/logger';
import { answeredWithin } from './answer-limit';

/** Well inside the container's `stop_grace_period`, which the broker, the database and the web server need the rest of. */
const LEAVE_WITHIN_MS = 25_000;

const goingOut = new Map<Promise<void>, string>();

/**
 * For a message its sender does not wait for, as whoever judges or walks plans does not wait for a receiver. What it
 * says has already been written down as said, so nothing sends it again: a stop waits for it.
 */
export const sendOut = (name: string, message: Promise<unknown>): void => {
  const sent = message.then(
    () => undefined,
    error => void logger.error(`${name} failed: ${errorText(error)}`),
  );

  goingOut.set(sent, name);
  void sent.then(() => goingOut.delete(sent));
};

/** Lets the messages on their way go out before the server stops, while the tunnels and the database are still there. */
@Injectable()
export class OutgoingMessagesService implements OnModuleDestroy {
  public async onModuleDestroy(): Promise<void> {
    if (goingOut.size === 0) return;

    logger.info(`Waiting for ${goingOut.size} message(s) to go out`);
    await answeredWithin(this.allSent(), LEAVE_WITHIN_MS).catch(() => undefined);
    if (goingOut.size > 0) logger.warn(`Stopping with ${goingOut.size} message(s) not gone out: ${[...goingOut.values()].join(', ')}`);
  }

  /** Until none is left: what is still judged meanwhile sends more. */
  private async allSent(): Promise<void> {
    while (goingOut.size > 0) await Promise.all(goingOut.keys());
  }
}
