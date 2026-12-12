import { AccessContext } from '@common/v1/access.types';

/** Who is asking, as the guards read it off a request. */
const caller = (over: Partial<AccessContext>): AccessContext => ({
  userId: null,
  isAdmin: false,
  isDemo: false,
  demoOwnerId: null,
  shareToken: null,
  ...over,
});

export const anonymous = caller({});
export const session = (userId: string): AccessContext => caller({ userId });
export const visitor = (shareToken: string): AccessContext => caller({ shareToken });
export const admin = (userId = 'user-admin'): AccessContext => caller({ userId, isAdmin: true });
/** A visitor of the demo, where that account is the demo account - or, unnamed, where the install has none. */
export const demo = (demoOwnerId: string | null = null): AccessContext => caller({ userId: 'demo', isDemo: true, demoOwnerId });
