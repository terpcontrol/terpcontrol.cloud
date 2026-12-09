/**
 * The kinds of data the app keeps, each a line of the page. Usage statistics only where the build counts with an
 * Umami (`app/analytics.ts`): the page says what the software does on this install, not what it could.
 */
export const keptKinds = (counted: boolean) =>
  ['account', 'devices', 'diary', 'notifications', ...(counted ? (['statistics'] as const) : []), 'sharing', 'deleting'] as const;
