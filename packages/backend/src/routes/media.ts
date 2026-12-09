import { selectedDmmService } from '../services/dmm.js';
import { getAppSettings } from '../utils/appSettings.js';
import { logEvent } from '../utils/logEvent.js';
import { sendToService } from '../services/requestService.js';
import { deleteFromZurg, ZurgDeleteError } from '../services/zurg/delete.js';
import { zurgTvInventory } from '../services/zurg/library.js';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { getArrClientForMedia, getServiceTypeForMedia } from '../providers/index.js';
import { parseId, parsePage, VALID_MEDIA_TYPES } from '../utils/params.js';
import { isMatureRating } from '../services/tmdb.js';
import { normalizeLanguages } from '../utils/languages.js';
import { performLiveCheckWithTimeout, cacheLanguageData, refreshMediaCategory, canSkipLiveCheck } from '../services/mediaService.js';
import { COMPLETABLE_REQUEST_STATUSES } from '@lemedia/shared';
import type { Availability } from '@lemedia/shared';
import { buildAvailability, loadBlacklistedKeys, loadLibraryGate, loadFreeQualityMediaIds, loadSatisfiedQualityOptions, gateCategory, recentLibraryFilter } from '../services/availability.js';
import { mediaKey } from '../utils/mediaKey.js';
import { seriesCatalogRoutes } from './seriesCatalog.js';
import { getMissing, invalidateMissingCache, MISSING_SORTS, type MissingSort } from '../services/missing.js';
import { findExclusion } from '../services/arrExclusions.js';
import { isInMediaServerLibrary } from '../services/mediaServerLibrary.js';
import { maybeUnwant } from '../services/dmmWantedList.js';



/** Normalize lastEpisodeInfo — handles both old (raw Sonarr) and new (normalized) formats */
function parseEpisodeInfo(raw: string): { season: number; episode: number; title: string } | null {
  try {
    const info = JSON.parse(raw);
    const season = info.season ?? info.seasonNumber;
    const episode = info.episode ?? info.episodeNumber;
    if (season == null || episode == null) return null;
    return { season: Number(season), episode: Number(episode), title: String(info.title || '') };
  } catch { return null; }
}

export async function mediaRoutes(app: FastifyInstance) {
  // DELETE /media/:tmdbId — delete media from Radarr/Sonarr and/or LeMedia
  app.delete<{ Params: { tmdbId: string }; Querystring: { deleteFromService?: string; deleteFiles?: string; deleteFromZurg?: string } }>(
    '/:tmdbId',
    {
      schema: {
        params: { type: 'object', required: ['tmdbId'], properties: { tmdbId: { type: 'string' } } },
        querystring: {
          type: 'object',
          properties: {
            deleteFromService: { type: 'string', enum: ['true', 'false'], default: 'true' },
            deleteFiles: { type: 'string', enum: ['true', 'false'], default: 'true' },
            deleteFromZurg: { type: 'string', enum: ['true', 'false'], default: 'false' },
          },
        },
      },
    },
    async (request, reply) => {
      const tmdbId = Number(request.params.tmdbId);
      if (!Number.isFinite(tmdbId) || tmdbId <= 0) return reply.status(400).send({ error: 'Invalid TMDB ID' });

      const media = await prisma.media.findFirst({ where: { tmdbId } });
      if (!media) return reply.status(404).send({ error: 'Media not found' });

      const doDeleteFromService = request.query.deleteFromService !== 'false';
      const doDeleteFiles = request.query.deleteFiles !== 'false';

      // Delete from Radarr/Sonarr if requested and *arr ID exists
      if (doDeleteFromService) {
        const serviceMediaId = media.mediaType === 'movie' ? media.radarrId : media.sonarrId;
        if (serviceMediaId) {
          try {
            // Resolve radarr/sonarr from the media type and await the client — passing the media
            // type and skipping the await meant this always threw and nothing was removed.
            const client = await getArrClientForMedia(getServiceTypeForMedia(media.mediaType), media.serviceId);
            await client.deleteMedia(serviceMediaId, doDeleteFiles);
            // The Missing page reads the *arr live; drop its cached copy so the title is gone the
            // moment the user lands back on the list.
            invalidateMissingCache();
          } catch (err) {
            const { logEvent } = await import('../utils/logEvent.js');
            logEvent('warn', 'Media', `Failed to delete from ${media.mediaType === 'movie' ? 'Radarr' : 'Sonarr'}: ${err}`);
          }
        }
      }

      // Zurg owns the debrid-side release for titles it found; deleting through the mount is
      // what removes the file, not an *arr (which may have no row for it at all).
      if (request.query.deleteFromZurg === 'true') {
        try {
          await deleteFromZurg(media);
        } catch (err) {
          logEvent('warn', 'Media', `Failed to delete "${media.title}" from Zurg: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Delete from LeMedia
      await prisma.season.deleteMany({ where: { mediaId: media.id } });
      await prisma.mediaRequest.deleteMany({ where: { mediaId: media.id } });
      await prisma.media.delete({ where: { id: media.id } });

      // The title is gone from LeMedia, so it should stop being wanted in DMM — unless another
      // row (a sibling TMDB entry) still has active requests for the same series.
      void maybeUnwant(media);

      const arrId = media.mediaType === 'movie' ? media.radarrId : media.sonarrId;
      const removedFromZurg = request.query.deleteFromZurg === 'true';
      const scopes = [
        doDeleteFromService && !!arrId ? 'arr' : null,
        removedFromZurg ? 'zurg' : null,
      ].filter((x): x is string => !!x);
      void prisma.deletionAudit.create({
        data: {
          actorId: request.user.id,
          actorName: request.user.email,
          title: media.title,
          mediaType: media.mediaType,
          tmdbId,
          scope: scopes.length > 1 ? 'both' : scopes[0] ?? 'local',
          detail: [doDeleteFiles && !!arrId ? 'files deleted' : null, removedFromZurg ? 'zurg release removed' : null].filter(Boolean).join(', ') || null,
        },
      }).catch(() => {});

      return { ok: true };
    },
  );


  /** What Zurg holds for this series, season by season. Cached for six hours on the row. */
  app.get<{ Params: { tmdbId: string } }>('/:tmdbId/zurg-inventory', async (request, reply) => {
    const tmdbId = Number(request.params.tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) return reply.status(400).send({ error: 'Invalid TMDB ID' });
    const media = await prisma.media.findFirst({ where: { tmdbId, mediaType: 'tv' } });
    if (!media) return reply.status(404).send({ error: 'Media not found' });

    const fresh = (request.query as { fresh?: string }).fresh === '1';
    if (!fresh && media.zurgSeasons && media.zurgInventoryAt
      && Date.now() - media.zurgInventoryAt.getTime() < 6 * 3600_000) {
      return { seasons: JSON.parse(media.zurgSeasons), path: media.zurgPath, fetchedAt: media.zurgInventoryAt };
    }

    const inventory = await zurgTvInventory(media);
    if (!inventory) return { seasons: [], path: null, fetchedAt: null };

    await prisma.media.update({
      where: { id: media.id },
      data: {
        zurgSeasons: JSON.stringify(inventory.seasons),
        zurgInventoryAt: new Date(),
        zurgPath: media.zurgPath ?? inventory.path,
        source: media.source ?? 'zurg',
      },
    });
    return { seasons: inventory.seasons, path: inventory.path, fetchedAt: new Date().toISOString() };
  });

  /** Remove one season from Sonarr: unmonitor it and delete its episode files. Offered by the
   *  Zurg inventory when a season exists in the *arr but is not wanted there. */
  app.post<{ Params: { tmdbId: string } }>('/:tmdbId/remove-season', {
    schema: { body: { type: 'object', required: ['season'], properties: { season: { type: 'integer', minimum: 1, maximum: 100 } } } },
  }, async (request, reply) => {
    if (request.user?.role !== 'admin') return reply.status(403).send({ error: 'FORBIDDEN' });
    const tmdbId = Number(request.params.tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) return reply.status(400).send({ error: 'Invalid TMDB ID' });
    const season = (request.body as { season: number }).season;

    const media = await prisma.media.findFirst({ where: { tmdbId, mediaType: 'tv' } });
    if (!media) return reply.status(404).send({ error: 'Media not found' });
    if (!media.sonarrId) return reply.status(400).send({ error: 'This title is not in Sonarr' });

    const client = await getArrClientForMedia('sonarr', media.serviceId).catch(() => null) as
      | { deleteSeason?: (id: number, season: number) => Promise<{ files: number }> }
      | null;
    if (!client?.deleteSeason) return reply.status(400).send({ error: 'Sonarr does not support season removal here' });

    try {
      const result = await client.deleteSeason(media.sonarrId, season);
      logEvent('info', 'Media', `Removed season ${season} of "${media.title}" from Sonarr (${result.files} file(s) deleted)`);
      return { ok: true, files: result.files };
    } catch (err) {
      logEvent('warn', 'Media', `Failed to remove season ${season} of "${media.title}" from Sonarr: ${String(err)}`);
      return reply.status(502).send({ error: 'Sonarr refused to remove that season' });
    }
  });

  // "Found in Zurg, not in Radarr/Sonarr — add it?" — admin action from the title page. Uses the
  // normal dispatch path so the *arr row is stamped exactly like a request.
  app.post<{ Params: { tmdbId: string } }>('/:tmdbId/add-to-arr', async (request, reply) => {
    if (request.user?.role !== 'admin') return reply.status(403).send({ error: 'FORBIDDEN' });
    const tmdbId = Number(request.params.tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) return reply.status(400).send({ error: 'Invalid TMDB ID' });
    const media = await prisma.media.findFirst({ where: { tmdbId } });
    if (!media) return reply.status(404).send({ error: 'Media not found' });
    const outcome = await sendToService(media, media.mediaType, request.user.email || 'admin', request.user.id);
    if (outcome !== 'sent') return reply.status(502).send({ error: outcome === 'conflict' ? 'CONFLICT' : 'Could not add it to Radarr/Sonarr' });
    return { ok: true };
  });

  await app.register(seriesCatalogRoutes);
  app.get('/', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'string', description: 'Page number for pagination' },
          mediaType: { type: 'string', description: 'Filter by media type (movie or tv)' },
          status: { type: 'string', description: 'Filter by media status' },
        },
      },
    },

  }, async (request) => {
    const { page, mediaType, status } = request.query as {
      page?: string;
      mediaType?: string;
      status?: string;
    };
    const pageNum = parsePage(page);
    const take = 20;
    const skip = (pageNum - 1) * take;

    const where: Record<string, unknown> = {};
    if (mediaType && VALID_MEDIA_TYPES.includes(mediaType)) where.mediaType = mediaType;
    if (status) where.statusCategory = status;

    const [media, total] = await Promise.all([
      prisma.media.findMany({
        where,
        include: {
          requests: {
            include: {
              user: { select: { id: true, displayName: true, avatar: true } },
            },
            orderBy: { createdAt: 'desc' },
          },
          seasons: { orderBy: { seasonNumber: 'asc' } },
        },
        orderBy: { updatedAt: 'desc' },
        take,
        skip,
      }),
      prisma.media.count({ where }),
    ]);

    return {
      results: media,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / take),
    };
  });

  app.get('/:id', {
    schema: {
      params: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Media ID' },
        },
      },
    },

  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const mediaId = parseId(id);
    if (!mediaId) return reply.status(400).send({ error: 'Invalid ID' });

    const media = await prisma.media.findUnique({
      where: { id: mediaId },
      include: {
        requests: {
          include: {
            user: { select: { id: true, displayName: true, avatar: true } },
            approvedBy: { select: { id: true, displayName: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        seasons: { orderBy: { seasonNumber: 'asc' } },
      },
    });

    if (!media) return reply.status(404).send({ error: 'Media not found' });
    return media;
  });

  app.get('/tmdb/:tmdbId/:mediaType', {
    schema: {
      params: {
        type: 'object',
        required: ['tmdbId', 'mediaType'],
        properties: {
          tmdbId: { type: 'string', description: 'TMDB ID of the media' },
          mediaType: { type: 'string', description: 'Type of media (movie or tv)' },
        },
      },
    },

  }, async (request, reply) => {
    const { tmdbId, mediaType } = request.params as { tmdbId: string; mediaType: string };
    const tmdbIdNum = parseId(tmdbId);
    if (!tmdbIdNum) return reply.status(400).send({ error: 'Invalid tmdbId' });
    if (!VALID_MEDIA_TYPES.includes(mediaType)) return reply.status(400).send({ error: 'Invalid mediaType' });

    const media = await loadDetailMedia(tmdbIdNum, mediaType);

    // ── Phase 1: DB data (fast, local) ────────────────────────────────
    const cachedAudio = parseLanguages(media?.audioLanguages);
    const cachedSubs = parseLanguages(media?.subtitleLanguages);

    // ── Phase 2: Live check Radarr/Sonarr (with timeout) ────────────
    // Skipped when DB state is fresh — pending/processing still hit to catch transitions fast.
    const live = canSkipLiveCheck(media?.statusCategory, media?.availableAt ?? null)
      ? { liveAvailable: true, sonarrSeasonStats: null, audioLanguages: null, subtitleLanguages: null, timedOut: false }
      : await performLiveCheckWithTimeout(
          mediaType, tmdbIdNum, media?.tvdbId ?? null, !!cachedAudio, media?.serviceId ?? null,
        );

    // ── Phase 3: Assemble response ──────────────────────────────────
    if (!media) return buildUntrackedResponse(live);

    const languages = await applyLiveCheckSideEffects(media, live, cachedAudio, cachedSubs);
    return assembleDetailResponse(media, live, languages, await resolveActiveQualityOptions(media, live.liveAvailable));
  });

  // Is this title on the service's import-list exclusions? Drives the warning beside Request.
  app.get('/exclusion', async (request) => {
    const { tmdbId, mediaType } = request.query as { tmdbId?: string; mediaType?: string };
    if (!tmdbId) return { excluded: false, service: null };
    const id = parseId(tmdbId);
    if (!id || (mediaType !== 'movie' && mediaType !== 'tv')) return { excluded: false, service: null };
    const media = await prisma.media.findUnique({
      where: { tmdbId_mediaType: { tmdbId: id, mediaType } },
      select: { tvdbId: true },
    }).catch(() => null);
    const hit = await findExclusion(mediaType, id, media?.tvdbId ?? null);
    const inLibrary = isInMediaServerLibrary(mediaType, id, media?.tvdbId ?? null) === true;
    return { excluded: !!hit, service: hit?.service ?? null, inLibrary };
  });

  // Homepage "Missing movies / episodes" rows + the full Missing browse page — any signed-in user
  // (was admin-only, which made every non-admin home load end in a 403 "access denied" toast).
  // Sourced live from Radarr/Sonarr so a title deleted there disappears here (see services/missing).
  app.get('/missing', async (request) => {
    const { type, page, pageSize, sort, order } = request.query as {
      type?: string; page?: string; pageSize?: string; sort?: string; order?: string;
    };
    const wanted = type === 'tv' ? 'tv' : 'movie';
    const sortKey = sort && MISSING_SORTS.includes(sort as MissingSort) ? (sort as MissingSort) : 'recent';
    return getMissing(wanted, {
      page: Number.parseInt(page ?? '', 10) || 1,
      pageSize: Number.parseInt(pageSize ?? '', 10) || undefined,
      sort: sortKey,
      order: order === 'asc' || order === 'desc' ? order : undefined,
    });
  });

  // "Coming to digital" row: dated titles someone wants or holds, soonest first.
  app.get('/digital-upcoming', async (request) => {
    const limit = Math.min(Number.parseInt((request.query as { limit?: string }).limit || '20', 10) || 20, 50);
    const from = new Date().toISOString().slice(0, 10);
    const until = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
    const rows = await prisma.media.findMany({
      where: {
        mediaType: 'movie',
        digitalReleaseDate: { gte: from, lte: until },
        OR: [{ requests: { some: {} } }, { radarrId: { not: null } }],
      },
      orderBy: { digitalReleaseDate: 'asc' },
      take: limit,
      select: {
        tmdbId: true, mediaType: true, title: true, posterPath: true, backdropPath: true,
        releaseDate: true, voteAverage: true, statusCategory: true, digitalReleaseDate: true,
        digitalReleaseKind: true, digitalReleaseRegion: true,
      },
    });
    return rows.map((r) => ({ ...r, id: r.tmdbId }));
  });

  // "Notify me" without requesting.
  app.get<{ Params: { tmdbId: string } }>('/:tmdbId/follow', async (request) => {
    const tmdbId = Number(request.params.tmdbId);
    const media = await prisma.media.findFirst({ where: { tmdbId }, select: { id: true } });
    if (!media) return { following: false };
    const row = await prisma.mediaFollow.findUnique({ where: { userId_mediaId: { userId: request.user.id, mediaId: media.id } } });
    return { following: !!row };
  });

  app.post<{ Params: { tmdbId: string } }>('/:tmdbId/follow', async (request, reply) => {
    const tmdbId = Number(request.params.tmdbId);
    const media = await prisma.media.findFirst({ where: { tmdbId }, select: { id: true } });
    if (!media) return reply.status(404).send({ error: 'Media not found' });
    await prisma.mediaFollow.upsert({
      where: { userId_mediaId: { userId: request.user.id, mediaId: media.id } },
      update: {},
      create: { userId: request.user.id, mediaId: media.id },
    });
    return { following: true };
  });

  app.delete<{ Params: { tmdbId: string } }>('/:tmdbId/follow', async (request) => {
    const tmdbId = Number(request.params.tmdbId);
    const media = await prisma.media.findFirst({ where: { tmdbId }, select: { id: true } });
    if (media) await prisma.mediaFollow.deleteMany({ where: { userId: request.user.id, mediaId: media.id } });
    return { following: false };
  });

  app.get('/recent', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          limit: { type: 'string', description: 'Maximum number of results (default 20, max 50)' },
        },
      },
    },

  }, async (request) => {
    const { limit } = request.query as { limit?: string };
    const take = Math.min(Number.parseInt(limit || '20', 10) || 20, 50);

    // Zurg-derived rows only count as "recently added" while the admin has that source switched
    // on — turning it off must take them out of the row, not just stop new scans.
    const zurgRecent = (await getAppSettings())?.zurgRecentEnabled === true;

    const media = await prisma.media.findMany({
      where: {
        tmdbId: { gt: 0 },
        statusCategory: 'AVAILABLE',
        availableAt: { not: null },
        ...(zurgRecent ? {} : { NOT: { source: 'zurg', radarrId: null, sonarrId: null } }),
        // When the admin requires library confirmation, an unconfirmed title is not "recently
        // added" from the user's point of view — their player cannot open it.
        ...(await recentLibraryFilter()),
        // No *arr id required: a DMM-only install has none, and a title Zurg placed is still
        // "recently added" from the user's point of view.
      },
      orderBy: { availableAt: 'desc' },
      take,
      select: {
        tmdbId: true,
        mediaType: true,
        title: true,
        posterPath: true,
        backdropPath: true,
        releaseDate: true,
        voteAverage: true,
        statusCategory: true,
        lastEpisodeInfo: true,
        source: true,
      },
    });

    return media.map((m) => ({
      ...m,
      lastEpisodeInfo: m.lastEpisodeInfo ? parseEpisodeInfo(m.lastEpisodeInfo) : null,
    }));
  });

  /**
   * The criteria a requester may pick from.
   *
   * Only those the admin marked visible: the others exist purely to drive folder rules and are
   * none of a user's business. Values come along so the picker needs a single call.
   */
  app.get('/request-criteria', async () => (await selectedDmmService()) ? [] : prisma.requestCriterion.findMany({
    where: { showOnRequest: true },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      name: true,
      values: { orderBy: { position: 'asc' }, select: { id: true, label: true } },
    },
  }));

  // Batch lookup: check availability for multiple TMDB IDs
  app.post('/batch-status', {
    schema: {
      body: {
        type: 'object',
        required: ['ids'],
        properties: {
          ids: {
            type: 'array',
            description: 'Array of TMDB IDs with media types to check status for (max 50)',
            items: {
              type: 'object',
              required: ['tmdbId', 'mediaType'],
              properties: {
                tmdbId: { type: 'number', description: 'TMDB ID' },
                mediaType: { type: 'string', description: 'Media type (movie or tv)' },
              },
            },
          },
        },
      },
    },

  }, async (request, reply) => {
    const { ids } = request.body as { ids?: unknown };
    if (!Array.isArray(ids) || ids.length === 0) {
      return reply.status(400).send({ error: 'ids required (array of {tmdbId, mediaType})' });
    }

    // Limit to 50 per request
    const limited = ids.slice(0, 50) as { tmdbId: number; mediaType: string }[];

    // Single wire-Availability builder.
    const results: Record<string, Availability> = {};
    const blacklistedKeys = await loadBlacklistedKeys(limited);

    const userId = request.user?.id;
    const media = await prisma.media.findMany({
      where: {
        OR: limited.map((item) => ({
          tmdbId: item.tmdbId,
          mediaType: item.mediaType,
        })),
      },
      include: {
        // current user's own latest request (matches the detail page, not the latest global one)
        requests: {
          where: userId ? { userId } : undefined,
          select: { id: true, status: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    // Both resolved once per batch rather than per row.
    const gate = await loadLibraryGate();
    const freeQuality = await loadFreeQualityMediaIds(media.map((m) => m.id));
    for (const m of media) {
      const key = mediaKey(m);
      results[key] = buildAvailability(m, m.requests[0] ?? null, blacklistedKeys, gate, freeQuality);
    }

    return results;
  });

  // Get episodes for a season from Sonarr
  app.get('/episodes', {
    schema: {
      querystring: {
        type: 'object',
        required: ['tmdbId', 'seasonNumber'],
        properties: {
          tmdbId: { type: 'string', description: 'TMDB ID of the TV series' },
          seasonNumber: { type: 'string', description: 'Season number' },
        },
      },
    },

  }, async (request, reply) => {
    const { tmdbId, seasonNumber } = request.query as { tmdbId: string; seasonNumber: string };
    const tmdbIdNum = parseId(tmdbId);
    const seasonNum = Number.parseInt(seasonNumber, 10);
    if (!tmdbIdNum || Number.isNaN(seasonNum)) return reply.status(400).send({ error: 'Invalid parameters' });

    // Find the media in our DB to get sonarrId
    const media = await prisma.media.findUnique({
      where: { tmdbId_mediaType: { tmdbId: tmdbIdNum, mediaType: 'tv' } },
    });

    if (!media?.sonarrId) {
      return reply.status(404).send({ error: 'Series not found in Sonarr' });
    }

    try {
      const client = await getArrClientForMedia('sonarr', media.serviceId);
      if (!client.getEpisodesNormalized) return reply.status(400).send({ error: 'This service does not support episodes' });
      return await client.getEpisodesNormalized(media.sonarrId, seasonNum);
    } catch {
      return reply.status(502).send({ error: 'Unable to reach Sonarr' });
    }
  });

  /** TMDB IDs of NSFW media (mature rating or admin nsfw keyword tag). 5min cache. */
  app.get('/nsfw-ids', async () => {
    const cached = getNsfwIdsCache();
    if (cached) return cached;

    const nsfwIds = new Set<number>();

    const ratedMedia = await prisma.media.findMany({
      where: { contentRating: { not: null } },
      select: { tmdbId: true, contentRating: true },
    });
    for (const m of ratedMedia) {
      if (isMatureRating(m.contentRating)) nsfwIds.add(m.tmdbId);
    }

    const nsfwKeywords = await prisma.keyword.findMany({
      where: { tag: 'nsfw' },
      select: { tmdbId: true },
    });
    if (nsfwKeywords.length > 0) {
      // Integer IDs from a trusted DB column — safe to interpolate.
      const idList = nsfwKeywords.map((k) => k.tmdbId).join(',');
      const matching = await prisma.$queryRawUnsafe<{ tmdbId: number }[]>(
        `SELECT DISTINCT m.tmdbId
         FROM Media m, json_each(m.keywordIds)
         WHERE m.keywordIds IS NOT NULL
           AND CAST(json_each.value AS INTEGER) IN (${idList})`
      );
      for (const row of matching) nsfwIds.add(row.tmdbId);
    }

    const result = [...nsfwIds];
    setNsfwIdsCache(result);
    return result;
  });
}

let nsfwIdsCache: { data: number[]; expiresAt: number } | null = null;
const NSFW_CACHE_TTL_MS = 5 * 60 * 1000;

function getNsfwIdsCache(): number[] | null {
  if (!nsfwIdsCache || Date.now() > nsfwIdsCache.expiresAt) return null;
  return nsfwIdsCache.data;
}

function setNsfwIdsCache(data: number[]): void {
  nsfwIdsCache = { data, expiresAt: Date.now() + NSFW_CACHE_TTL_MS };
}

export function invalidateNsfwIdsCache(): void {
  nsfwIdsCache = null;
}

// ─── Detail route helpers ───────────────────────────────────────────

function loadDetailMedia(tmdbId: number, mediaType: string) {
  return prisma.media.findUnique({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
    include: {
      requests: { include: { user: { select: { id: true, displayName: true, avatar: true } } } },
      seasons: { orderBy: { seasonNumber: 'asc' } },
    },
  });
}

type DetailMedia = NonNullable<Awaited<ReturnType<typeof loadDetailMedia>>>;
type LiveCheck = Awaited<ReturnType<typeof performLiveCheckWithTimeout>>;

function parseLanguages(raw: string | null | undefined): string[] | null {
  return raw ? JSON.parse(raw) as string[] : null;
}

/** Media LeMedia has never tracked: the *arr may still hold it, so report what the live check saw. */
function buildUntrackedResponse(live: LiveCheck): Record<string, unknown> {
  const result: Record<string, unknown> = { exists: false };
  if (live.liveAvailable) {
    result.statusCategory = 'AVAILABLE';
    result.inLibrary = true;
  }
  if (live.sonarrSeasonStats) result.sonarrSeasons = live.sonarrSeasonStats;
  if (live.audioLanguages) result.audioLanguages = normalizeLanguages(live.audioLanguages);
  if (live.subtitleLanguages) result.subtitleLanguages = normalizeLanguages(live.subtitleLanguages);
  return result;
}

/** A category change has to carry its requests with it, or the page shows an available title
 *  above a request still labelled "approved". */
function syncRequestStatuses(media: DetailMedia, category: string): void {
  if (category === 'AVAILABLE') {
    media.requests = media.requests.map((r) =>
      (COMPLETABLE_REQUEST_STATUSES as readonly string[]).includes(r.status) ? { ...r, status: 'available' } : r
    );
  } else if (category === 'PROCESSING') {
    media.requests = media.requests.map((r) =>
      ['approved', 'failed'].includes(r.status) ? { ...r, status: 'processing' } : r
    );
  }
}

/** Applied only when the *arr actually answered: a timeout must not be read as "nothing there". */
async function applyLiveCheckSideEffects(
  media: DetailMedia,
  live: LiveCheck,
  cachedAudio: string[] | null,
  cachedSubs: string[] | null,
): Promise<{ audio: string[] | null; subs: string[] | null }> {
  if (live.timedOut) return { audio: cachedAudio, subs: cachedSubs };

  if ((live.audioLanguages || live.subtitleLanguages) && !cachedAudio) {
    await cacheLanguageData(media.id, live.audioLanguages, live.subtitleLanguages);
  }

  const refreshedCat = await refreshMediaCategory(media);
  if (refreshedCat && refreshedCat !== media.statusCategory) {
    media.statusCategory = refreshedCat;
    syncRequestStatuses(media, refreshedCat);
  }

  return {
    audio: (live.audioLanguages ? normalizeLanguages(live.audioLanguages) : null) || cachedAudio,
    subs: (live.subtitleLanguages ? normalizeLanguages(live.subtitleLanguages) : null) || cachedSubs,
  };
}

/** Which request-time quality options this media's *arr profile satisfies. */
async function resolveActiveQualityOptions(media: DetailMedia, liveAvailable: boolean): Promise<number[]> {
  if ((media.statusCategory !== 'AVAILABLE' && !liveAvailable) || !media.qualityProfileId) return [];
  return (await loadSatisfiedQualityOptions([media])).get(media.id) ?? [];
}

async function assembleDetailResponse(
  media: DetailMedia,
  live: LiveCheck,
  languages: { audio: string[] | null; subs: string[] | null },
  activeQualityOptionIds: number[],
): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = { ...media };
  result.hasFreeQualityOption = (await loadFreeQualityMediaIds([media.id])).has(media.id);
  // Same threshold as the batch endpoint — a detail page saying "Available" while the grid says
  // otherwise would be worse than either answer on its own.
  result.statusCategory = gateCategory(media.statusCategory, media.mediaType, media.libraryConfirmedAt, await loadLibraryGate());
  if (live.sonarrSeasonStats) result.sonarrSeasons = live.sonarrSeasonStats;
  if (live.liveAvailable) result.inLibrary = true;
  // The media server can hold a title the *arr never had a row for; the request guard already
  // refuses those ("already in your library"), so the page must agree.
  if (!result.inLibrary && isInMediaServerLibrary(media.mediaType, media.tmdbId, media.tvdbId)) result.inLibrary = true;
  if (activeQualityOptionIds.length > 0) result.activeQualityOptionIds = activeQualityOptionIds;
  if (languages.audio) result.audioLanguages = languages.audio;
  if (languages.subs) result.subtitleLanguages = languages.subs;
  if (media.contentRating && isMatureRating(media.contentRating)) result.nsfw = true;
  return result;
}
