import { useIsMutating, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRead, useReadPages } from './read';
import type {
  AccountDeletion,
  DemoOffer,
  EmailChange,
  Me,
  MeUpdate,
  NotificationCategory,
  NotificationSettings,
  PasswordChange,
  PasswordResetCreate,
  PasswordResetRedemption,
  PushSubscription,
  PushSubscriptionCreate,
  SessionPage,
  SignupUser,
  TelegramLink,
  TermsAcceptanceCreate,
  UserActivation,
  UserCreate,
} from '@fg2/shared-types/v1';
import { api } from './client';
import { session, useSession } from './session';
import { invalidate, useWrite } from './write';

/** The shortest new password the server takes; it says so itself, the forms only say it before they are sent. */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * The account as its owner sees it, and the one way it is changed.
 *
 * The session holds only what every request needs of the person - the id, the
 * handle, whether it is the demo - so the screens that show the rest of the
 * account read `/me` for it. A change answers the whole account, which is put
 * straight into the cache: nothing here is worth a second round trip.
 */

export const meKey = ['me'];

/**
 * The two writes that happen before there is a session to make them with.
 *
 * Signing up answers the account without its activation code, and says with
 * `isActive` whether this install lets it sign in at once or wants the code
 * from its mail first; the screen reads that answer rather than assuming
 * either. Activation is addressed by the code alone and answers nothing, so
 * that an open route never says which address an account belongs to.
 */
export const useSignUp = () => useMutation({ mutationFn: (body: UserCreate) => api.post<SignupUser>('/users', body) });

export const useActivateAccount = () => useMutation({ mutationFn: (body: UserActivation) => api.post<void>('/users/activations', body) });

/**
 * Whether this install has a demo to look at. False until the server says so, and where it does not: an administrator
 * picks the account that is the demo and may end it at any time, so it is asked and not built in.
 */
export const useDemoOffered = (): boolean =>
  useRead({ queryKey: ['demo-offer'], queryFn: ({ signal }) => api.get<DemoOffer>('/sessions/demo', undefined, signal), retry: false }).data
    ?.available === true;

/**
 * The way back in after a forgotten password, in its two halves: asking for the
 * mail, which answers the same whether or not the address has an account here,
 * and spending what it carried - a link's token or the same code typed - on a
 * new password. Neither opens a session; the new password is signed in with.
 */
export const useRequestReset = () => useMutation({ mutationFn: (body: PasswordResetCreate) => api.post<void>('/password-resets', body) });

/** Whether a code from a recovery mail can still set a password; it spends nothing (`reset_unknown` where it cannot). */
const checkReset = (token: string) => api.get<void>(`/password-resets/${encodeURIComponent(token)}`);

export const useCheckReset = () => useMutation({ mutationFn: checkReset });

/** The same asked of a link as it opens, so a spent one is said before a new password is chosen for it. */
export const useResetValid = (token: string, enabled: boolean) =>
  useRead({ queryKey: ['password-reset', token], queryFn: () => checkReset(token).then(() => true), enabled, retry: false });

export const useRedeemReset = () =>
  useMutation({
    mutationFn: ({ token, ...body }: PasswordResetRedemption & { token: string }) =>
      api.post<void>(`/password-resets/${encodeURIComponent(token)}/redemptions`, body),
  });

/**
 * A screen that is waiting for the account to change behind its back - a
 * Telegram chat is linked from the other app - asks to be read again every so
 * often. The query takes the shortest interval of everyone reading it, so a
 * card can ask for its own beat without the screen around it knowing. A screen
 * that knows the answer will be refused - the demo has no account of its own -
 * says so rather than asking and drawing the refusal.
 */
export const useMe = (refetchEveryMs: number | false = false, enabled = true) =>
  useRead({
    queryKey: meKey,
    queryFn: ({ signal }) => api.get<Me>('/me', undefined, signal),
    refetchInterval: refetchEveryMs,
    enabled,
  });

/**
 * The account's own `/me`, which the demo has none of: a demo session is not
 * asked for it rather than asked and refused.
 */
export const useAccountMe = () => {
  const { user } = useSession();

  return useMe(false, user !== null && user.isDemo !== true);
};

export const useUpdateMe = () => {
  const client = useQueryClient();

  return useMutation({
    mutationKey: meKey,
    mutationFn: (body: MeUpdate) => api.patch<Me>('/me', body),
    onSuccess: me => client.setQueryData(meKey, me),
  });
};

/**
 * The install's terms of use accepted, by the address `Me.termsToAccept` named.
 * The answer is the account with nothing left to accept, which is what lets the
 * gate in front of the shell open.
 */
export const useAcceptTerms = () => {
  const client = useQueryClient();

  return useMutation({
    mutationKey: meKey,
    mutationFn: (body: TermsAcceptanceCreate) => api.post<Me>('/me/terms-acceptances', body),
    onSuccess: me => client.setQueryData(meKey, me),
  });
};

/**
 * Critical alarms by mail to the address the account signs in with, in the one
 * tap that asks for exactly that - or the rows named, which is what can call on
 * an account without a device. Nothing is sent but the rows: the server names
 * the address itself, keeps one the person already typed, and writes only the
 * address and those rows, so a change made elsewhere a moment ago stands.
 */
export const useMailAlarms = () => {
  const client = useQueryClient();

  return useMutation({
    mutationKey: meKey,
    mutationFn: (rows?: NotificationCategory[]) => (rows ? api.post<Me>('/me/email-alarms', { categories: rows }) : api.post<Me>('/me/email-alarms')),
    onSuccess: me => client.setQueryData(meKey, me),
  });
};

/** Whether any change to the account is on its way, so that a screen full of switches holds still while one lands. */
export const useUpdatingMe = (): boolean => useIsMutating({ mutationKey: meKey }) > 0;

/**
 * The notification settings travel whole: `PATCH /me` replaces the object
 * rather than merging into it, so a screen that changes one switch sends the
 * rest back as it read them. The Telegram link is the one part a client never
 * invents - it is written back exactly as it came, or as null to unlink.
 */
export const notificationsWith = (current: NotificationSettings, change: Partial<NotificationSettings>): NotificationSettings => ({
  ...current,
  ...change,
});

/**
 * The two channels the account cannot switch on by itself. A browser is pushed
 * to once it has handed over the subscription its push service gave it, and a
 * chat is linked by opening a link the bot recognises. Neither changes the
 * account document, so neither touches the cache: what the browser holds is
 * read from the browser, and a linked chat shows up on the next read of the
 * account.
 */
export const useSubscribePush = () =>
  useMutation({ mutationFn: (body: PushSubscriptionCreate) => api.post<PushSubscription>('/me/push-subscriptions', body) });

export const useUnsubscribePush = () => useMutation({ mutationFn: (id: string) => api.delete(`/me/push-subscriptions/${id}`) });

export const useTelegramLink = () => useMutation({ mutationFn: () => api.post<TelegramLink>('/me/telegram-link') });

/**
 * Leaving for good. The route answers when the deletion has finished rather
 * than when it started, so what comes back is a server that has already
 * forgotten this account and its sessions - which is why the session is only
 * forgotten, here rather than on the screen, and the server is not asked to
 * end what it no longer knows. Forgetting it empties the cache too: every
 * query still held is a question nobody will answer.
 */
export const useDeleteAccount = () =>
  useMutation({ mutationFn: (body: AccountDeletion) => api.delete('/me', body), onSuccess: () => session.logOut(true) });

/**
 * A new password. The current one travels with it, because a stolen session
 * must not be able to keep itself by locking the owner out - which is also why
 * a wrong current password comes back as a refusal of this one request rather
 * than as the end of the session: the client retries a 401 once behind a fresh
 * token, finds the same answer, and hands the problem to the form.
 */
export const useChangePassword = () => useMutation({ mutationFn: (body: PasswordChange) => api.put<void>('/me/password', body) });

/**
 * A new login address, asked for with the current password for the same reason
 * a new password is. The answer is the account: where the install confirms
 * addresses its `pendingEmail` is the new one and `email` still the old one,
 * otherwise `email` already is the new one - the row reads which, rather than
 * knowing how the install is set up.
 */
export const useChangeEmail = () => {
  const client = useQueryClient();

  return useMutation({
    mutationKey: meKey,
    mutationFn: (body: EmailChange) => api.put<Me>('/me/email', body),
    onSuccess: me => client.setQueryData(meKey, me),
  });
};

/** A new address still waiting for its code, given up: the old one simply stays. */
export const useDiscardEmailChange = () => {
  const client = useQueryClient();

  return useMutation({
    mutationKey: meKey,
    mutationFn: () => api.delete('/me/email-change'),
    onSuccess: () => client.setQueryData<Me>(meKey, me => (me ? { ...me, pendingEmail: null } : me)),
  });
};

/**
 * The code mailed to a new address, redeemed. Addressed by the code alone and
 * answered with nothing, like activation, so it works on a device nobody is
 * signed in on and says nothing about whose address it was.
 */
export const useConfirmEmail = () => {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (code: string) => api.post<void>(`/email-changes/${encodeURIComponent(code)}/redemptions`),
    onSuccess: () => client.invalidateQueries({ queryKey: meKey }),
  });
};

/**
 * Every browser and script this account is signed in with. Paged, because the
 * server pages it, and read a page at a time: a person who has signed in from
 * a phone, a laptop and a tab or two has a handful, and the one who has a
 * hundred is the one who most wants to see the end of the list.
 */
const sessionsKey = ['sessions'];

export const useSessions = (enabled = true) =>
  useReadPages({
    queryKey: sessionsKey,
    queryFn: ({ pageParam, signal }) => api.get<SessionPage>('/sessions', { cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor,
    enabled,
  });

const sessionsChanged = (client: QueryClient) => invalidate(client, sessionsKey);

/**
 * Ending one session from another. This session's own end is `session.logOut`,
 * which forgets the tokens first; a session ended here is somebody else's
 * browser, and the list is read again so that it is seen to be gone.
 */
export const useRevokeSession = () => useWrite((id: string) => api.delete(`/sessions/${id}`), sessionsChanged);

/**
 * Ending every other session at once, which is what somebody reaches for when a
 * laptop has gone missing rather than when a tab is stale. The server spares
 * the session asking, so this browser stays signed in and the list is read
 * again to show what is left of the others.
 */
export const useRevokeOtherSessions = () => useWrite(() => api.delete('/sessions'), sessionsChanged);
