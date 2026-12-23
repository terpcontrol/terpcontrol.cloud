/** Mongo says 11000 when a unique index refuses a write; the driver types it as an unknown error. */
export const isDuplicateKey = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;

/** The field whose unique index refused the write; null where the refusal does not say. */
export const duplicateField = (error: unknown): string | null =>
  isDuplicateKey(error) ? (Object.keys((error as { keyPattern?: Record<string, unknown> }).keyPattern ?? {})[0] ?? null) : null;
