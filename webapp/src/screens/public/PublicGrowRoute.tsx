import { useEffect } from 'react';
import { Navigate, useParams } from 'react-router';
import { publicAddress, useEarlierWeeks, usePublicGrow } from '@/api/public';
import { session } from '@/api/session';
import { FollowButton } from './FollowButton';
import { growTabOf } from '@/screens/grow/grow-tabs';
import { useNow } from '@/ui/useNow';
import { Diary } from './Diary';
import { PublicShell, PublicUnread } from './PublicShell';

/**
 * `/g/{slug}`, and each of its tabs a segment under it: the address somebody pastes into a message.
 *
 * It sits outside the session gate, so a stranger never meets the sign-in page
 * and never sees a frame of it either. One read answers the page and the weeks
 * a reader opens on; a diary that ran longer than one page holds says so with a
 * cursor, and the weeks before those are read when somebody asks for them.
 *
 * Sitting outside that gate is also why the session is restored here. Nothing
 * else on a public address does it, and a reader who is signed in has to be
 * offered Follow rather than be treated as a stranger on the one page the whole
 * app points them at to start following. `restore()` is idempotent, so saying it
 * here as well costs a signed-in reader nothing.
 */
export function PublicGrowRoute() {
  const { slug = '', tab: segment } = useParams();
  const tab = growTabOf(segment);
  const address = publicAddress(slug);
  const base = `/g/${encodeURIComponent(slug)}`;
  const now = useNow();
  const grow = usePublicGrow(slug);
  const earlier = useEarlierWeeks(address, grow.data?.weeksCursor ?? null);

  useEffect(() => {
    void session.restore();
  }, []);

  if (tab === null) return <Navigate to={base} replace />;
  if (!grow.data) return <PublicUnread read={grow} lines={4} titleKey="publicPage.noDiary.title" bodyKey="publicPage.noDiary.body" />;

  // Beside the author, which is where the Following screen and the empty home
  // both say it is. The id is null for a diary that has no public page of its
  // own, which is a diary nothing can be followed of.
  const follow = grow.data.growId === null ? null : <FollowButton growId={grow.data.growId} />;

  return (
    <PublicShell title={grow.data.name} wide>
      <Diary page={grow.data} address={address} base={base} tab={tab} now={now} aside={follow} earlier={earlier} />
    </PublicShell>
  );
}
