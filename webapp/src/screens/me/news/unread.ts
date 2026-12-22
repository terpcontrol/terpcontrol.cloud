import { useAccountMe } from '@/api/account';
import { useNewsFollowed } from '@/api/news';
import { useSession } from '@/api/session';
import { unreadOf } from './news-rules';

/** How many items of What's new this account has not opened yet; nothing for the demo, which has no account to keep it. */
export const useUnreadNews = (): number => {
  const { user } = useSession();
  const account = user !== null && !user.isDemo;
  const me = useAccountMe();
  const news = useNewsFollowed(account);

  if (!account || !me.data || !news.data) return 0;
  return unreadOf(news.data.items, me.data.preferences.newsSeenAt, me.data.createdAt);
};
