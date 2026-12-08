import { prisma } from '../../utils/prisma.js';
import { getMovieDetails, extractDigitalRelease } from '../tmdb.js';
import { logEvent } from '../../utils/logEvent.js';
import { chunk } from '../../utils/batch.js';
import { notifyDigitalReleases } from './digitalReleaseNotify.js';

const BATCH_SIZE = 10;
const BATCH_DELAY_MS = 1000;
// Bound the work per tick, but large enough to make progress across a big library. TMDB details
// are cached 24h, so a repeat pass is cheap.
const MAX_PER_RUN = 300;
/** Titles someone asked for go to the front of the queue (~a fifth of the budget). */
const PRIORITY_PER_RUN = 60;
/** Rows TMDB cannot date are re-tried after this long instead of being picked every run. */
const RETRY_UNKNOWN_DAYS = 30;
/** Cap for the date-refresh pass (recent/upcoming + requested-but-missing titles). */
const MAX_REFRESH_PER_RUN = 250;

/**
 * Backfill TMDB digital release dates for tracked movies.
 *
 * The old query was `digitalReleaseDate: null ORDER BY updatedAt`, and a row TMDB has no date for
 * was never written — so its `updatedAt` never moved and the same ~100 undatable rows were
 * re-picked every single day (`synced 0, skipped 100`). `digitalReleaseCheckedAt` now records the
 * attempt, the queue is ordered by it, and unknowns wait out a cooldown, so every movie is
 * eventually reached.
 *
 * Ends with the notify pass so requested and in-library movies alert on detection + release day.
 */
export async function syncDigitalReleases(): Promise<{ synced: number; skipped: number; errors: number; discoveredNotified: number; releasedNotified: number }> {
  let synced = 0;
  let skipped = 0;
  let errors = 0;

  const stale = new Date(Date.now() - RETRY_UNKNOWN_DAYS * 86400000);
  const due = {
    mediaType: 'movie',
    tmdbId: { gt: 0 },
    digitalReleaseDate: null,
    OR: [{ digitalReleaseCheckedAt: null }, { digitalReleaseCheckedAt: { lt: stale } }],
  };

  const priority = await prisma.media.findMany({
    where: { ...due, requests: { some: {} } },
    select: { id: true, tmdbId: true, title: true },
    orderBy: [{ digitalReleaseCheckedAt: 'asc' }, { updatedAt: 'asc' }],
    take: PRIORITY_PER_RUN,
  });
  const seen = new Set(priority.map((m) => m.id));
  const rest = await prisma.media.findMany({
    where: due,
    select: { id: true, tmdbId: true, title: true },
    orderBy: [{ digitalReleaseCheckedAt: 'asc' }, { updatedAt: 'asc' }],
    take: MAX_PER_RUN - priority.length,
  });
  const candidates = [...priority, ...rest.filter((m) => !seen.has(m.id))];

  if (candidates.length > 0) {
    logEvent('debug', 'DigitalReleaseSync', `${candidates.length} movies to check (${priority.length} requested first)`);

    const batches = chunk(candidates, BATCH_SIZE);
    for (let b = 0; b < batches.length; b++) {
      for (const media of batches[b]) {
        try {
          const details = await getMovieDetails(media.tmdbId);
          const info = await extractDigitalRelease(details);
          if (info) {
            await prisma.media.update({
              where: { id: media.id },
              data: {
                digitalReleaseDate: info.date,
                digitalReleaseKind: info.kind,
                digitalReleaseRegion: info.region,
                digitalReleaseCheckedAt: new Date(),
              },
            });
            synced++;
          } else {
            // Remember the attempt. Without this the same undatable rows starve the queue.
            await prisma.media.update({ where: { id: media.id }, data: { digitalReleaseCheckedAt: new Date() } });
            skipped++;
          }
        } catch (err) {
          errors++;
          // Also cooldown a failing id, or it re-tries every run forever.
          await prisma.media.update({ where: { id: media.id }, data: { digitalReleaseCheckedAt: new Date() } }).catch(() => {});
          logEvent('debug', 'DigitalReleaseSync', `Failed for "${media.title}" (tmdb:${media.tmdbId}): ${err}`);
        }
      }

      if (b < batches.length - 1) {
        await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
      }
    }

    logEvent('info', 'DigitalReleaseSync', `Synced digital dates: ${synced} ok, ${skipped} unknown, ${errors} errors`);
  }

  // Refresh pass: TMDB dates move (placeholders get corrected, regions get added), so
  // re-check dates that still matter — recent/upcoming ones, plus requested titles we don't
  // have yet (a stale US date can hide a later UK one). A moved date re-arms both notifications.
  const day = 86400000;
  const recentFrom = new Date(Date.now() - 7 * day).toISOString().slice(0, 10);
  const requestedFrom = new Date(Date.now() - 120 * day).toISOString().slice(0, 10);
  const toRefresh = await prisma.media.findMany({
    where: {
      mediaType: 'movie',
      tmdbId: { gt: 0 },
      OR: [
        { digitalReleaseDate: { gte: recentFrom } },
        { digitalReleaseDate: { gte: requestedFrom }, requests: { some: {} }, statusCategory: { not: 'AVAILABLE' } },
        // Dates stored before provenance existed: fill kind/region and re-verify the date.
        { digitalReleaseDate: { not: null }, digitalReleaseKind: null },
      ],
    },
    select: { id: true, tmdbId: true, title: true, digitalReleaseDate: true },
    take: MAX_REFRESH_PER_RUN,
  });
  let refreshed = 0;
  for (const [b, batch] of chunk(toRefresh, BATCH_SIZE).entries()) {
    if (b > 0) await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
    for (const media of batch) {
      try {
        const info = await extractDigitalRelease(await getMovieDetails(media.tmdbId));
        if (!info) continue;
        if (info.date !== media.digitalReleaseDate) {
          await prisma.media.update({
            where: { id: media.id },
            data: {
              digitalReleaseDate: info.date,
              digitalReleaseKind: info.kind,
              digitalReleaseRegion: info.region,
              digitalReleaseCheckedAt: new Date(),
              // A corrected date is news again for both kinds.
              digitalDiscoveredNotifiedAt: null,
              digitalReleaseNotifiedAt: null,
            },
          });
          refreshed++;
          logEvent('debug', 'DigitalReleaseSync', `"${media.title}" digital date ${media.digitalReleaseDate} → ${info.date} (${info.kind}, ${info.region})`);
        } else {
          await prisma.media.update({
            where: { id: media.id },
            data: {
              digitalReleaseKind: info.kind,
              digitalReleaseRegion: info.region,
              digitalReleaseCheckedAt: new Date(),
            },
          });
        }
      } catch (err) {
        logEvent('debug', 'DigitalReleaseSync', `Refresh failed for "${media.title}" (tmdb:${media.tmdbId}): ${err}`);
      }
    }
  }
  if (refreshed > 0) logEvent('info', 'DigitalReleaseSync', `Updated ${refreshed} changed digital dates`);

  const { discoveredNotified, releasedNotified } = await notifyDigitalReleases();
  return { synced, skipped, errors, discoveredNotified, releasedNotified };
}
