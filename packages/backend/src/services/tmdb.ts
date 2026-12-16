import axios from 'axios';
import { attachAxiosRetry } from '../utils/fetchWithRetry.js';
import { getCachedEntry, setCache } from '../utils/cache.js';
import { classifyTmdbToken } from '../utils/tmdbAuth.js';

const TMDB_BASE = 'https://api.themoviedb.org/3';
// Public read-only TMDB v4 token (scopes: api_read) — not a secret. Shipped as a fallback so
// `docker run` works zero-config, but every install sharing this same token risks IP-level
// throttling or revocation by TMDB. Admins should set TMDB_API_TOKEN to use their own.
// NOSONAR + codeql/jwt-token alerts on the built artefact are dismissed in the UI.
const TMDB_DEFAULT_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJkODg0ZWJlNzE0NTU4NWI0ZDZkYTAzNDVlM2NjMDcyMiIsIm5iZiI6MTU0NzI5NzAxOS41MjgsInN1YiI6IjVjMzllMGZiYzNhMzY4MDg0ZjQ2YTE1YyIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.0HM5S5_3ufPtWrzU_zt7ZNEFKinftqAq1n9Nk3y0eOw';
const TMDB_CREDENTIAL = classifyTmdbToken(process.env.TMDB_API_TOKEN, TMDB_DEFAULT_TOKEN);
if (!process.env.TMDB_API_TOKEN?.trim()) {
  // eslint-disable-next-line no-console
  console.warn('[TMDB] No TMDB_API_TOKEN set, falling back to the bundled public token. ' +
    'Get your own at https://www.themoviedb.org/settings/api to avoid shared rate limits.');
}

import { getAppSettings, parseInstanceLanguages } from '../utils/appSettings.js';

const DEFAULT_LANG = 'en';

/** Get instance languages from AppSettings, cached for 5 min */
let _cachedLangs: string[] | null = null;
let _cachedAt = 0;

/** Invalidate the in-memory language cache (call after language settings change) */
export function invalidateLanguageCache(): void {
  _cachedLangs = null;
  _cachedAt = 0;
}

export async function getInstanceLanguages(): Promise<string[]> {
  if (_cachedLangs && Date.now() - _cachedAt < 300_000) return _cachedLangs;
  const settings = await getAppSettings();
  const parsed = parseInstanceLanguages(settings?.instanceLanguages);
  _cachedLangs = parsed.includes('en') ? parsed : [...parsed, 'en'];
  _cachedAt = Date.now();
  return _cachedLangs;
}

function normalizeLang(lang?: string): string {
  const supported = _cachedLangs || ['en'];
  if (!lang) return supported[0] || DEFAULT_LANG;
  const short = lang.split('-')[0].toLowerCase();
  return supported.includes(short) ? short : supported[0] || DEFAULT_LANG;
}

const LANG_TO_LOCALE: Record<string, string> = {
  en: 'en-US', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', it: 'it-IT',
  pt: 'pt-BR', ru: 'ru-RU', ja: 'ja-JP', ko: 'ko-KR', zh: 'zh-CN',
  nl: 'nl-NL', sv: 'sv-SE', da: 'da-DK', no: 'nb-NO', fi: 'fi-FI',
  pl: 'pl-PL', tr: 'tr-TR', ar: 'ar-SA', hi: 'hi-IN', th: 'th-TH',
};

const LANG_TO_COUNTRY: Record<string, string> = {
  en: 'US', fr: 'FR', de: 'DE', es: 'ES', it: 'IT', pt: 'BR',
  ru: 'RU', ja: 'JP', ko: 'KR', zh: 'CN', nl: 'NL', sv: 'SE',
  da: 'DK', no: 'NO', fi: 'FI', pl: 'PL', tr: 'TR', ar: 'SA',
  hi: 'IN', th: 'TH',
};

function toTmdbLocale(lang: string): string {
  return LANG_TO_LOCALE[lang] || 'en-US';
}

export function getTmdbApi(lang = DEFAULT_LANG) {
  const v3 = TMDB_CREDENTIAL.mode === 'v3_api_key';
  const instance = axios.create({
    baseURL: TMDB_BASE,
    timeout: 10000,
    headers: v3 ? {} : { Authorization: `Bearer ${TMDB_CREDENTIAL.token}` },
    params: {
      language: toTmdbLocale(lang),
      ...(v3 ? { api_key: TMDB_CREDENTIAL.token } : {}),
    },
  });
  if (v3) {
    // A request-level `params` object can replace the instance defaults, which would silently
    // drop api_key. Re-attach it on every request (and keep language when a caller replaced it).
    instance.interceptors.request.use((config) => {
      config.params = { language: toTmdbLocale(lang), ...(config.params ?? {}), api_key: TMDB_CREDENTIAL.token };
      return config;
    });
  }
  // Transient-error retry: a 503 or cloudflare hiccup doesn't kill the waiting row.
  return attachAxiosRetry(instance, 'TMDB');
}

// Type contracts moved to @lemedia/shared (TmdbCollection, TmdbMovie, TmdbTv, TmdbSeason,
// TmdbCast, TmdbCrew, TmdbVideo, TmdbPerson, TmdbMediaResult, TmdbCollectionRef, TmdbMedia).
// This file re-exports them so legacy `import { TmdbMovie } from 'services/tmdb.js'` paths
// keep working; direct @lemedia/shared imports are encouraged in new code.
export type {
  TmdbCollection, TmdbCollectionRef, TmdbMovie, TmdbTv, TmdbSeason, TmdbCast, TmdbCrew,
  TmdbVideo, TmdbMedia, TmdbMediaResult, TmdbPerson,
} from '@lemedia/shared';
import type { TmdbMovie, TmdbTv, TmdbMediaResult, TmdbPerson, TmdbCollection, TmdbSeasonDetails } from '@lemedia/shared';

/** Extract keywords array from movie or TV details (different TMDB response shapes) */
export function extractKeywords(details: TmdbMovie | TmdbTv): { id: number; name: string }[] {
  const movie = details as TmdbMovie;
  const tv = details as TmdbTv;
  return movie.keywords?.keywords ?? tv.keywords?.results ?? [];
}

/** Ratings considered explicitly adult/NSFW (not just age-restricted) */
const MATURE_RATINGS = new Set([
  'NC-17', 'X', 'XXX',         // US explicit
  'VM18',                       // IT explicit
]);

/** Non-informative ratings to skip when extracting */
const SKIP_RATINGS = new Set(['NR', 'Not Rated', '']);

/** Build country priority list: instance languages first, then fallback */
function getRatingCountries(): string[] {
  const langs = _cachedLangs || ['en'];
  const instanceCountries = langs.map(l => LANG_TO_COUNTRY[l]).filter(Boolean);
  const fallback = ['US', 'FR', 'DE', 'BR', 'RU', 'IT'];
  // Instance countries first, then remaining fallbacks (deduplicated)
  return [...new Set([...instanceCountries, ...fallback])];
}

/** Extract the most relevant content rating from movie or TV details */
export async function extractContentRating(details: TmdbMovie | TmdbTv): Promise<string | null> {
  // Ensure instance languages are loaded before determining country priority
  await getInstanceLanguages();
  const movie = details as TmdbMovie;
  const tv = details as TmdbTv;

  // TV: content_ratings
  const ratingCountries = getRatingCountries();
  if (tv.content_ratings?.results?.length) {
    for (const country of ratingCountries) {
      const match = tv.content_ratings.results.find((r) => r.iso_3166_1 === country);
      if (match?.rating && !SKIP_RATINGS.has(match.rating)) return match.rating;
    }
    // Fallback to first non-skipped rating
    const fallback = tv.content_ratings.results.find((r) => r.rating && !SKIP_RATINGS.has(r.rating));
    return fallback?.rating ?? null;
  }

  // Movie: release_dates (certifications)
  if (movie.release_dates?.results?.length) {
    for (const country of ratingCountries) {
      const countryData = movie.release_dates.results.find((r) => r.iso_3166_1 === country);
      if (countryData) {
        const cert = countryData.release_dates.find((rd) => rd.certification && !SKIP_RATINGS.has(rd.certification))?.certification;
        if (cert) return cert;
      }
    }
  }

  return null;
}

/** TMDB release types — see https://developer.themoviedb.org/docs/release-types */
const DIGITAL_RELEASE_TYPE = 4;
const PHYSICAL_RELEASE_TYPE = 5;

export interface DigitalReleaseInfo {
  /** YYYY-MM-DD. */
  date: string;
  /** TMDB type 4 for a real digital date, type 5 when it is the physical fallback. */
  kind: 'digital' | 'physical';
  /** Country the date came from — the UI shows it when it is not the instance region. */
  region: string;
}

/** Digital release date from movie details' release_dates, honouring the instance region first.
 *  Falls back to the physical release date and says so (`kind`), instead of silently presenting
 *  a Blu-ray date as a digital one. Region is returned so the UI can label a US fallback. */
export async function extractDigitalRelease(details: TmdbMovie): Promise<DigitalReleaseInfo | null> {
  await getInstanceLanguages();
  const results = details.release_dates?.results;
  if (!results?.length) return null;
  // Release dates are regional: the viewer's region (RELEASE_REGION, default GB for this
  // instance) wins over the language-derived country list (en → US), which would otherwise
  // report US dates to a UK audience.
  const countries = [...new Set([await getReleaseRegion(), ...getRatingCountries()])];
  const pick = (type: number): { date: string; region: string } | null => {
    for (const country of countries) {
      const earliest = results
        .find((r) => r.iso_3166_1 === country)?.release_dates
        ?.filter((rd) => rd.type === type && rd.release_date)
        .sort((a, b) => a.release_date.localeCompare(b.release_date))[0];
      if (earliest) return { date: earliest.release_date.slice(0, 10), region: country };
    }
    return null;
  };
  const digital = pick(DIGITAL_RELEASE_TYPE);
  if (digital) return { ...digital, kind: 'digital' };
  const physical = pick(PHYSICAL_RELEASE_TYPE);
  if (physical) return { ...physical, kind: 'physical' };
  return null;
}

/** Region used for release dates and "where to watch" (ISO 3166-1, e.g. GB).
 *  Admin → Features can override it; RELEASE_REGION stays as the env fallback. Cached 5 min. */
let _regionCache: { value: string; at: number } | null = null;
export async function getReleaseRegion(): Promise<string> {
  if (_regionCache && Date.now() - _regionCache.at < 300_000) return _regionCache.value;
  const settings = await getAppSettings().catch(() => null);
  const raw = (settings?.releaseRegion || process.env.RELEASE_REGION || 'GB').trim().toUpperCase();
  const value = /^[A-Z]{2}$/.test(raw) ? raw : 'GB';
  _regionCache = { value, at: Date.now() };
  return value;
}
/** Call after the region setting changes. */
export function invalidateReleaseRegion(): void {
  _regionCache = null;
}

export interface MovieWatchOptions {
  stream: string[];
  rent: string[];
  buy: string[];
}

/** Where a movie can be watched in a region (TMDB / JustWatch data), provider names only. */
export async function getMovieWatchOptions(tmdbId: number, region?: string): Promise<MovieWatchOptions | null> {
  const cc = region ?? await getReleaseRegion();
  return cachedRequest(`movie-watch:v1:${tmdbId}:${cc}`, async () => {
    const { data } = await getTmdbApi().get(`/movie/${tmdbId}/watch/providers`);
    const entry = (data?.results ?? {})[cc] as Record<string, { provider_name: string; display_priority?: number }[]> | undefined;
    if (!entry) return null;
    const names = (list?: { provider_name: string; display_priority?: number }[]) =>
      [...(list ?? [])].sort((a, b) => (a.display_priority ?? 99) - (b.display_priority ?? 99)).map((p) => p.provider_name);
    return { stream: names(entry.flatrate), rent: names(entry.rent), buy: names(entry.buy) };
  }, 12);
}

/** Check if a content rating is considered mature/NSFW */
export function isMatureRating(rating: string | null): boolean {
  if (!rating) return false;
  return MATURE_RATINGS.has(rating);
}

// TmdbSeason, TmdbCast, TmdbCrew, TmdbVideo, TmdbReleaseDate, TmdbMediaResult: moved to @lemedia/shared
// (re-exported at the top of this file for legacy callers).

/** In-flight TMDB fetches by cache key — concurrent identical requests (several rows, users
 *  or keystrokes asking for the same thing) share one upstream call. */
const inflight = new Map<string, Promise<unknown>>();

async function cachedRequest<T>(cacheKey: string, fetcher: () => Promise<T>, ttlHours = 24): Promise<T> {
  // A cache read failure must never take the endpoint down — fall through to TMDB.
  const entry = await getCachedEntry<T>(cacheKey).catch(() => null);
  if (entry && !entry.stale) return entry.data;

  const refresh = (): Promise<T> => {
    let pending = inflight.get(cacheKey) as Promise<T> | undefined;
    if (!pending) {
      pending = fetcher()
        .then(async (data) => {
          await setCache(cacheKey, data, ttlHours).catch(() => {});
          return data;
        })
        .finally(() => inflight.delete(cacheKey));
      inflight.set(cacheKey, pending);
    }
    return pending;
  };

  // Stale-while-revalidate: answer instantly from the expired copy, refresh in the background.
  if (entry) {
    refresh().catch(() => {});
    return entry.data;
  }
  return refresh();
}

export async function getTrending(page = 1, lang?: string): Promise<{ results: TmdbMediaResult[]; total_pages: number; total_results: number }> {
  const l = normalizeLang(lang);
  return cachedRequest(`trending:all:week:${page}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get('/trending/all/week', { params: { page } });
    return data;
  }, 6);
}

export async function getPopularMovies(page = 1, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`popular:movies:${page}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get('/movie/popular', { params: { page } });
    return data;
  }, 6);
}

export async function getPopularTv(page = 1, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`popular:tv:${page}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get('/tv/popular', { params: { page } });
    return data;
  }, 6);
}

const ANIME_KEYWORD_ID = 210024; // TMDB keyword "anime"

export async function getTrendingAnime(page = 1, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`trending:anime:${page}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get('/discover/tv', {
      params: {
        with_keywords: ANIME_KEYWORD_ID,
        sort_by: 'popularity.desc',
        page,
      },
    });
    return data;
  }, 6);
}

export async function getUpcomingMovies(page = 1, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`upcoming:movies:${page}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get('/movie/upcoming', { params: { page } });
    return data;
  }, 6);
}

export async function searchMulti(query: string, page = 1, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`search:${query}:${page}:${l}`, async () => {
    const q = query.trim();
    // Search is interactive: a stalled page should fail fast so the caller's budget can return
    // partial results, and a retry would only add another long wait behind the user's keystroke.
    const options = { params: { query: q, page }, timeout: 4000, __noRetry: true };
    const { data } = await getTmdbApi(l).get('/search/multi', options);
    // Fallback: short queries (< 3 chars) get 0 results from TMDB. Append wildcard for prefix match.
    if ((data.results || []).length === 0 && q.length < 3 && !q.endsWith('*')) {
      const retryOptions = { params: { query: q + '*', page }, timeout: 4000, __noRetry: true };
      const { data: retry } = await getTmdbApi(l).get('/search/multi', retryOptions);
      return retry;
    }
    return data;
  }, 1);
}

// TmdbPerson: moved to @lemedia/shared. The shared definition uses the loose `TmdbMedia`
// shape in combined_credits.{cast,crew} instead of `TmdbMovie & TmdbTv & …` — more honest
// about the fact that those entries carry mixed movie+tv rows with partial data.

export async function getPersonDetails(personId: number, lang?: string): Promise<TmdbPerson> {
  const l = normalizeLang(lang);
  return cachedRequest(`person:${personId}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/person/${personId}`, {
      params: { append_to_response: 'combined_credits' },
    });
    return data;
  }, 24);
}

export async function getMovieDetails(movieId: number, lang?: string): Promise<TmdbMovie> {
  const l = normalizeLang(lang);
  return cachedRequest(`movie:${movieId}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/movie/${movieId}`, {
      params: { append_to_response: 'credits,external_ids,videos,keywords,release_dates' },
    });
    return data;
  }, 24);
}

export async function getTvDetails(tvId: number, lang?: string): Promise<TmdbTv> {
  const l = normalizeLang(lang);
  return cachedRequest(`tv:${tvId}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/tv/${tvId}`, {
      params: { append_to_response: 'credits,external_ids,videos,keywords,content_ratings' },
    });
    return data;
  }, 24);
}

export async function getTvSeasonDetails(tvId: number, seasonNumber: number, lang?: string): Promise<TmdbSeasonDetails> {
  const safeTvId = Number(tvId);
  const safeSeason = Number(seasonNumber);
  if (typeof tvId !== 'number' || !Number.isInteger(safeTvId) || safeTvId < 1 || safeTvId > 2147483647) {
    throw new Error('Invalid TMDB series ID');
  }
  if (typeof seasonNumber !== 'number' || !Number.isInteger(safeSeason) || safeSeason < 0 || safeSeason > 2147483647) {
    throw new Error('Invalid TMDB season number');
  }
  const l = normalizeLang(lang);
  return cachedRequest(`tv:${safeTvId}:season:${safeSeason}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/tv/${safeTvId}/season/${safeSeason}`);
    return data;
  }, 24);
}

export async function getMovieRecommendations(movieId: number, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`movie:${movieId}:reco:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/movie/${movieId}/recommendations`);
    return data;
  }, 24);
}

export async function getTvRecommendations(tvId: number, lang?: string) {
  const l = normalizeLang(lang);
  return cachedRequest(`tv:${tvId}:reco:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/tv/${tvId}/recommendations`);
    return data;
  }, 24);
}

export interface TmdbWatchProvider {
  provider_id: number;
  provider_name: string;
  logo_path: string | null;
}

export async function getWatchProviders(mediaType: 'movie' | 'tv', region = 'GB'): Promise<TmdbWatchProvider[]> {
  const path = mediaType === 'movie' ? '/watch/providers/movie' : '/watch/providers/tv';
  return cachedRequest(`watch-providers:v3:${mediaType}:${region}`, async () => {
    const { data } = await getTmdbApi().get(path, { params: { watch_region: region } });
    const results = (data.results ?? []) as TmdbWatchProvider[];
    // Flatrate-only, with logos, most relevant first. Priority must come from the REGION's own
    // `display_priorities[region]` — the top-level `display_priority` is TMDB's global default
    // (US-weighted), so e.g. Shudder sits at GB priority 24 but global 53 and was sliced off
    // before the row was built. Apple TV Store (id 2) is the transactional rental shop, not the
    // subscription service — listing both next to Apple TV just confuses the row.
    const STORE_ONLY_IDS = new Set([2]);
    const priorityOf = (p: TmdbWatchProvider): number => {
      const regionPriority = (p as { display_priorities?: Record<string, number> }).display_priorities?.[region];
      return regionPriority ?? (p as { display_priority?: number }).display_priority ?? 99;
    };
    return results
      .filter((p) => p.logo_path && !STORE_ONLY_IDS.has(p.provider_id))
      .sort((a, b) => priorityOf(a) - priorityOf(b))
      // Wide enough to cover a full regional catalogue (GB lists ~140) so the row's curated
      // frontend subset and the admin provider picker both see every option.
      .slice(0, 100)
      .map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name, logo_path: p.logo_path }));
  }, 168);
}

/** The franchise a movie belongs to (Marvel, Star Wars…), or null.
 *
 *  TMDB's search endpoints do not return `belongs_to_collection` at all, so the search grid
 *  has to ask for it separately. The bare /movie/{id} payload (no append_to_response) is small,
 *  and the answer rarely changes, so it is cached for a week — a repeat search costs nothing. */
export async function getMovieCollection(tmdbId: number, lang?: string): Promise<{ id: number; name: string; poster_path: string | null } | null> {
  const l = normalizeLang(lang);
  return cachedRequest(`movie-collection:${tmdbId}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/movie/${tmdbId}`);
    return data.belongs_to_collection ?? null;
  }, 168);
}

export async function getCollection(collectionId: number, lang?: string): Promise<TmdbCollection> {
  // Self-validate before hitting TMDB — the type says `number` but the value is user-controlled
  // at the edge (route param / body). Coercing to a safe integer here keeps the URL template
  // obviously scanner-safe and protects future callers that might forget to validate upstream.
  const safeId = Math.floor(Number(collectionId));
  if (!Number.isFinite(safeId) || safeId < 1) {
    throw new Error(`Invalid TMDB collectionId: ${collectionId}`);
  }
  const l = normalizeLang(lang);
  return cachedRequest(`collection:${safeId}:${l}`, async () => {
    const { data } = await getTmdbApi(l).get(`/collection/${safeId}`);
    return data;
  }, 48);
}

export interface DiscoverFilters {
  sortBy?: string;
  voteAverageGte?: number;
  releaseDateGte?: string;
  releaseDateLte?: string;
  originCountry?: string;
  keyword?: number;
}

const ALLOWED_SORT = new Set([
  'popularity.desc', 'popularity.asc',
  'vote_average.desc', 'vote_average.asc',
  'primary_release_date.desc', 'primary_release_date.asc',
  'first_air_date.desc', 'first_air_date.asc',
]);

export async function discoverByGenre(
  mediaType: 'movie' | 'tv', genreId: number, page = 1, lang?: string, filters?: DiscoverFilters,
) {
  const l = normalizeLang(lang);
  const sortBy = filters?.sortBy && ALLOWED_SORT.has(filters.sortBy) ? filters.sortBy : 'popularity.desc';
  const cacheKey = `discover:${mediaType}:genre:${genreId}:${page}:${l}:${sortBy}:${filters?.voteAverageGte || 0}:${filters?.releaseDateGte || ''}:${filters?.releaseDateLte || ''}:${filters?.originCountry || ''}:${filters?.keyword || ''}`;

  return cachedRequest(cacheKey, async () => {
    const dateGte = mediaType === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte';
    const dateLte = mediaType === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte';
    const params: Record<string, unknown> = {
      sort_by: sortBy,
      page,
    };
    if (genreId > 0) params.with_genres = genreId;
    if (filters?.voteAverageGte) params['vote_average.gte'] = filters.voteAverageGte;
    if (filters?.releaseDateGte) params[dateGte] = filters.releaseDateGte;
    if (filters?.releaseDateLte) params[dateLte] = filters.releaseDateLte;
    if (filters?.originCountry) params.with_origin_country = filters.originCountry;
    if (filters?.keyword) params.with_keywords = filters.keyword;
    // Require minimum votes when sorting by rating to avoid obscure titles
    if (sortBy.startsWith('vote_average')) params['vote_count.gte'] = 50;

    // Static path selection — mediaType is narrowed to 'movie' | 'tv' at the type level, but
    // the template literal was flagged by CodeQL taint analysis as SSRF-reachable. Picking from
    // literal strings via equality makes the allowlist obvious to both humans and scanners.
    const discoverPath = mediaType === 'movie' ? '/discover/movie' : '/discover/tv';
    const { data } = await getTmdbApi(l).get(discoverPath, { params });
    return data;
  }, 12);
}

/** Discover both movie + tv, merge by popularity, return a single page */
export async function discoverMixed(page = 1, lang?: string, filters?: DiscoverFilters) {
  const l = normalizeLang(lang);
  const sortBy = filters?.sortBy && ALLOWED_SORT.has(filters.sortBy) ? filters.sortBy : 'popularity.desc';
  const cacheKey = `discover:mixed:${page}:${l}:${sortBy}:${filters?.voteAverageGte || 0}:${filters?.releaseDateGte || ''}:${filters?.releaseDateLte || ''}:${filters?.originCountry || ''}:${filters?.keyword || ''}`;

  return cachedRequest(cacheKey, async () => {
    const [movies, tv] = await Promise.all([
      discoverByGenre('movie', 0, page, l, filters),
      discoverByGenre('tv', 0, page, l, filters),
    ]);
    const merged = [
      ...(movies.results || []).map((r: TmdbMediaResult) => ({ ...r, media_type: 'movie' })),
      ...(tv.results || []).map((r: TmdbMediaResult) => ({ ...r, media_type: 'tv' })),
    ];
    const desc = sortBy.endsWith('.desc');
    merged.sort((a, b) => {
      const ra = a as Record<string, unknown>;
      const rb = b as Record<string, unknown>;
      let va: number | string, vb: number | string;
      if (sortBy.startsWith('vote_average')) {
        va = (ra.vote_average as number) ?? 0;
        vb = (rb.vote_average as number) ?? 0;
      } else if (sortBy.startsWith('primary_release_date') || sortBy.startsWith('first_air_date')) {
        va = (ra.release_date || ra.first_air_date || '') as string;
        vb = (rb.release_date || rb.first_air_date || '') as string;
        return desc ? String(vb).localeCompare(String(va)) : String(va).localeCompare(String(vb));
      } else {
        va = (ra.popularity as number) ?? 0;
        vb = (rb.popularity as number) ?? 0;
      }
      return desc ? vb - va : va - vb;
    });
    merged.splice(20);

    return {
      results: merged,
      total_pages: Math.min(movies.total_pages || 1, tv.total_pages || 1),
      total_results: (movies.total_results || 0) + (tv.total_results || 0),
    };
  }, 1);
}

const GENRE_IDS = [28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 53, 10752, 37];

export async function getGenreBackdrops(): Promise<Record<number, string | null>> {
  return cachedRequest('genre-backdrops', async () => {
    const map: Record<number, string | null> = {};
    const used = new Set<string>();
    for (const id of GENRE_IDS) {
      try {
        const { data } = await getTmdbApi().get('/discover/movie', {
          params: { with_genres: id, sort_by: 'popularity.desc', page: 1 },
        });
        const hit = data.results?.find((m: { backdrop_path: string | null }) => m.backdrop_path && !used.has(m.backdrop_path));
        map[id] = hit?.backdrop_path ?? null;
        if (hit?.backdrop_path) used.add(hit.backdrop_path);
      } catch {
        map[id] = null;
      }
    }
    return map;
  }, 24);
}
