import type { Entry, GrowthStage } from '@fg2/shared-types/v1';
import type { LogTarget, TileKind } from './log-context';

/**
 * A line half written, as the open sheet holds it. A line the server refuses because a plant of it was deleted
 * meanwhile opens its sheet again on what was typed into it.
 */
export interface Draft {
  kind: TileKind;
  target: LogTarget;
  /** The line being corrected; null for a new one. */
  entry: Entry | null;
  /** When the line was dated to; null is now. */
  at: string | null;
  taskId: string | null;
  litres: number | null;
  readings: Record<string, string>;
  shown: string[];
  text: string;
  plantIds: string[];
  stage: GrowthStage | null;
}

let reader: (() => Draft | null) | null = null;

/** The open sheet says how its draft is read, and takes that back as it closes. */
export const holdDraft = (read: () => Draft | null): (() => void) => {
  reader = read;
  return () => {
    if (reader === read) reader = null;
  };
};

/** What the open sheet holds typed now, for a line that may come back refused and is opened on it again. */
export const openDraft = (): Draft | null => reader?.() ?? null;
