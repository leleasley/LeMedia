import { useNavigate } from 'react-router-dom';
import MediaLink from './MediaLink';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Star, CheckCircle, Film, Tv, Plus, Loader2, EyeOff, Globe, Cloud, CalendarDays } from 'lucide-react';
import { PosterRequestButton } from './PosterRequestButton';
import api, { posterUrl } from '@/lib/api';
import { type MediaStateCategory, type RequestStatus } from '@lemedia/shared';
import type { TmdbMedia } from '@/types';
import { clsx } from 'clsx';
import { useNsfwFilter } from '@/hooks/useNsfwFilter';
import { MediaStateBadge } from '@/utils/mediaStateDisplay';
import { toastApiError, showToast } from '@/utils/toast';
import { languageCode, isForeignLanguage, languageName } from '@/utils/languageName';
import { useFeatures } from '@/context/FeaturesContext';
import { cardRequestAction } from '@/utils/cardRequestAction';
import { invalidateMediaStatus } from '@/hooks/useMediaStatus';

interface MediaCardProps {
  media: TmdbMedia;
  className?: string;
  availability?: {
    statusCategory: MediaStateCategory;
    requestStatus?: RequestStatus;
    /** Set by the batch endpoint: an option nobody has taken is still on offer for this title. */
    hasFreeQualityOption?: boolean;
  } | null;
  /** Short caption meta (runtime, missing episodes…). Replaces the movie/series label. */
  meta?: string;
  index?: number;
}

export default function MediaCard({ media, className, availability, meta, index = 0 }: Readonly<MediaCardProps>) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { features, loading: featuresLoading } = useFeatures();
  const submitting = useRef(false);
  const { isNsfw } = useNsfwFilter();
  const [loaded, setLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [requested, setRequested] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const nsfw = isNsfw(media.id) && !revealed;
  const delay = Math.min(index * 50, 400); // 50ms stagger, max 400ms
  const title = media.title || media.name || 'Sans titre';
  const year = (media.release_date || media.first_air_date || '').slice(0, 4);
  const type = media.media_type || (media.title ? 'movie' : 'tv');
  const link = `/${type}/${media.id}`;

  const requestAction = cardRequestAction(availability, !featuresLoading && features.requestsEnabled);
  const showRequest = requestAction !== 'none';

  // Foreign-titled films get a small language badge on the poster, so a foreign title is
  // recognisable while scrolling rather than only after opening it. Native titles stay
  // unmarked — a badge on every card would be noise.
  const lang = media.original_language;
  const foreignBadge = isForeignLanguage(lang) ? languageCode(lang) : '';
  const langTitle = foreignBadge ? `${t('media.original_language')}: ${languageName(lang)}` : undefined;

  const handleRequest = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (submitting.current || requested || !showRequest) return;
    // An upgrade of an available title still needs its quality picked on the page.
    if (requestAction === 'details') { navigate(link); return; }
    submitting.current = true;
    setRequesting(true);
    try {
      await api.post('/requests', { tmdbId: media.id, mediaType: type });
      setRequested(true);
      // Toast, not a modal: the card already flips to a check, and a toast lets the user keep
      // scrolling and requesting without dismissing anything. Replaces any previous toast.
      showToast(t('status.request_sent'), 'success');
      invalidateMediaStatus(media.id, type);
    } catch (err) {
      toastApiError(err, t('status.request_send_failed'));
    }
    finally { submitting.current = false; setRequesting(false); }
  };

  return (
    // The card is a <div> wrapper so the quick-request <button> can live as a sibling of the
    // <Link> rather than inside it. <button> nested inside <a> is invalid HTML — even with
    // e.preventDefault() + e.stopPropagation() in the click handler, some browsers still
    // navigate to the anchor's href because the click event bubbles natively on the DOM
    // element, not just through React's synthetic event tree. Sibling positioning sidesteps
    // the whole problem.
    <div
      className={clsx(
        'group relative flex-shrink-0',
        className
      )}
    >
      <MediaLink to={link} className="block">
      <div className="poster-frame will-change-transform group-hover:scale-[1.04] group-active:scale-[0.97]">
      {/* Poster */}
      <div className="aspect-[2/3] relative">
        {media.poster_path && !imageFailed ? (
          <img
            src={posterUrl(media.poster_path, 'w342')}
            alt={title}
            className={clsx(
              'w-full h-full object-cover transition-opacity duration-500 ease-out',
              loaded ? 'opacity-100' : 'opacity-0',
              nsfw && 'blur-xl scale-110',
            )}
            style={{ transitionDelay: loaded ? '0ms' : `${delay}ms` }}
            loading="lazy"
            onLoad={() => setLoaded(true)}
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-3 text-center text-ndp-text-dim">
            {type === 'movie' ? <Film className="w-8 h-8" /> : <Tv className="w-8 h-8" />}
            <span className="text-xs font-medium text-ndp-text-muted line-clamp-3">{title}</span>
          </div>
        )}
        {nsfw && (
          <button
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setRevealed(true); }}
            className="absolute inset-0 flex items-center justify-center cursor-pointer group/nsfw"
          >
            <div className="p-2 rounded-full bg-black/50 shadow-lg shadow-black/30 group-hover/nsfw:bg-black/70 transition-colors">
              <EyeOff className="w-5 h-5 text-white/80 group-hover/nsfw:text-white transition-colors" />
            </div>
          </button>
        )}
      </div>

      {/* Overlay on hover */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex flex-col justify-end p-3">
        <h3 className="text-sm font-semibold text-white line-clamp-2 leading-tight">{title}</h3>
        <div className="flex items-center gap-2 mt-1">
          {year && <span className="text-xs text-ndp-text-muted">{year}</span>}
          {media.vote_average > 0 && (
            <span className="flex items-center gap-0.5 text-xs text-ndp-gold">
              <Star className="w-3 h-3 fill-ndp-gold" />
              {media.vote_average.toFixed(1)}
            </span>
          )}
        </div>
        <span className="text-[10px] uppercase tracking-wider text-ndp-accent font-semibold mt-1">
          {type === 'movie' ? t('common.movie') : t('common.series')}
        </span>
        {media.via_person ? (
          <span className="text-[10px] text-white/70 truncate mt-0.5">
            {t('search.via_person', { name: media.via_person })}
          </span>
        ) : null}
      </div>

      {/* Top-left: media type badge + original-language badge (hidden on hover) */}
      <div className="absolute top-2 left-2 flex items-center gap-1 transition-opacity duration-300 group-hover:opacity-0">
        <div className="bg-black/70 rounded-full p-1">
          {type === 'movie' ? (
            <Film className="w-3 h-3 text-white/80" />
          ) : (
            <Tv className="w-3 h-3 text-white/80" />
          )}
        </div>
        {foreignBadge && (
          <span
            title={langTitle}
            className="flex items-center gap-0.5 bg-black/70 rounded-full px-1.5 py-1 text-[10px] font-semibold text-white/90 leading-none"
          >
            <Globe className="w-2.5 h-2.5" />
            {foreignBadge}
          </span>
        )}
        {media.digitalReleaseDate && media.digitalReleaseDate >= new Date().toISOString().slice(0, 10) && (
          <span
            title={t('media.digital_release_on', 'Digital release {{date}}', { date: media.digitalReleaseDate })}
            className="flex items-center gap-0.5 bg-sky-500/80 rounded-full px-1.5 py-1 text-[10px] font-semibold text-white leading-none"
          >
            <CalendarDays className="w-2.5 h-2.5" />
            {new Date(`${media.digitalReleaseDate}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
          </span>
        )}
        {media.source === 'zurg' && (
          <span
            title={t('media.zurg_source', 'Found in Zurg — not in Radarr or Sonarr')}
            className="flex items-center gap-0.5 bg-sky-500/80 rounded-full px-1.5 py-1 text-[10px] font-semibold text-white leading-none"
          >
            <Cloud className="w-2.5 h-2.5" />
            Zurg
          </span>
        )}
      </div>

      {/* Top-right: rating (hidden on hover) */}
      {media.vote_average > 0 && (
        <div className={clsx('absolute top-2 flex items-center gap-1 bg-black/70 px-1.5 py-0.5 rounded-full transition-opacity duration-300 group-hover:opacity-0', showRequest ? 'right-10' : 'right-2')}>
          <Star className="w-3 h-3 fill-ndp-gold text-ndp-gold" />
          <span className="text-xs font-medium text-white">{media.vote_average.toFixed(1)}</span>
        </div>
      )}

      {/* Bottom-left: latest episode badge for TV */}
      {media.lastEpisodeInfo && type === 'tv' && (media.lastEpisodeInfo.season != null) && (media.lastEpisodeInfo.episode != null) && (
        <div className="absolute bottom-2 left-2 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-black/70 text-white transition-opacity duration-300 group-hover:opacity-0">
          S{String(media.lastEpisodeInfo.season).padStart(2, '0')}E{String(media.lastEpisodeInfo.episode).padStart(2, '0')}
        </div>
      )}

      {/* Bottom-right: availability status (hidden on hover) */}
      <MediaStateBadge
        availability={availability}
        mediaType={type}
        className="absolute bottom-2 right-2 transition-opacity duration-300 group-hover:opacity-0"
      />
      </div>

      {/* Caption, always visible, since touch screens never see the hover overlay. */}
      <div className="mt-2 px-0.5">
        <p className="text-[13px] font-medium text-ndp-text leading-snug truncate">{title}</p>
        <p className="text-xs text-ndp-text-dim mt-0.5">
          {[year, meta ?? (type === 'movie' ? t('common.movie') : t('common.series'))].filter(Boolean).join(' · ')}
        </p>
      </div>
      </MediaLink>

      {/* Quick request, rendered OUTSIDE the Link so the click never bubbles to the
       *  anchor. Visible only on hover (matches the rest of the overlay), positioned
       *  absolute so it overlays the top-right of the card. */}
      {showRequest && !requested && (
        <PosterRequestButton onClick={handleRequest} loading={requesting} label={t('media.request')} />
      )}
      {requested && (
        <div className="absolute top-2 right-2 p-1.5 bg-ndp-success rounded-full shadow-lg z-10 pointer-events-none">
          <CheckCircle className="w-4 h-4 text-white" />
        </div>
      )}
    </div>
  );
}

export function MediaCardSkeleton({ className }: Readonly<{ className?: string }>) {
  return (
    <div className={clsx('flex-shrink-0', className || 'w-[140px] sm:w-[160px] lg:w-[180px]')}>
      <div className="aspect-[2/3] skeleton rounded-lg" />
      <div className="mt-2 space-y-1.5">
        <div className="skeleton h-3 w-3/4 rounded" />
        <div className="skeleton h-2.5 w-1/2 rounded" />
      </div>
    </div>
  );
}
