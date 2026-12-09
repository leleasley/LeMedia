import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BellRing, BellOff } from 'lucide-react';
import api from '@/lib/api';
import { showToast, toastApiError } from '@/utils/toast';

/** "Notify me" — follow a title without requesting it. Availability and digital-date pushes
 *  include followers, and the state is per user. */
export function FollowButton({ tmdbId }: Readonly<{ tmdbId: number }>) {
  const { t } = useTranslation();
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.get<{ following: boolean }>(`/media/${tmdbId}/follow`)
      .then(({ data }) => { if (live) setFollowing(!!data.following); })
      .catch(() => { if (live) setFollowing(false); });
    return () => { live = false; };
  }, [tmdbId]);

  if (following === null) return null;

  const toggle = async () => {
    setBusy(true);
    try {
      if (following) await api.delete(`/media/${tmdbId}/follow`);
      else await api.post(`/media/${tmdbId}/follow`);
      setFollowing(!following);
      showToast(following ? t('media.follow_off', 'Notifications off for this title') : t('media.follow_on', 'You will be notified about this title'), 'success');
    } catch (err) {
      toastApiError(err, t('media.follow_failed', 'Could not change notifications'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      className="btn-secondary flex items-center gap-2 !px-4 disabled:opacity-50"
      aria-pressed={following}
    >
      {following ? <BellOff className="w-4 h-4" /> : <BellRing className="w-4 h-4" />}
      {following ? t('media.following', 'Following') : t('media.follow', 'Notify me')}
    </button>
  );
}
