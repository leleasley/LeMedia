import type { FastifyInstance } from 'fastify';
import { prisma } from '../../utils/prisma.js';
import { getZurgConn } from '../../services/zurg/client.js';
import { getRexConn } from '../../services/rex.js';
import { arrHealthSummary } from '../../services/arrAdmin.js';

/**
 * Admin → Health: the operational picture in one place — digital-date coverage, list sync,
 * zurg's WebDAV latency, rex presence, the scan jobs and the deletion trail. Everything here is
 * read-only; the buttons in the UI run the existing jobs.
 */
export async function opsAdminRoutes(app: FastifyInstance) {
  app.get('/health/overview', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const [digitalTotal, digitalDated, digitalChecked, digitalUpcoming, subsTotal, subsPaused, deletions, arrHealth] = await Promise.all([
      prisma.media.count({ where: { mediaType: 'movie' } }),
      prisma.media.count({ where: { mediaType: 'movie', digitalReleaseDate: { not: null } } }),
      prisma.media.count({ where: { mediaType: 'movie', digitalReleaseCheckedAt: { not: null } } }),
      prisma.media.count({ where: { mediaType: 'movie', digitalReleaseDate: { gte: today } } }),
      prisma.listSubscription.count(),
      prisma.listSubscription.count({ where: { enabled: false } }),
      prisma.deletionAudit.findMany({ orderBy: { createdAt: 'desc' }, take: 15 }),
      arrHealthSummary(),
    ]);

    const jobs = await prisma.cronJob.findMany({
      where: { key: { in: ['digital_release_sync', 'list_sync', 'library_scan', 'full_sync', 'zurg_recent_scan'] } },
      select: { key: true, enabled: true, lastRunAt: true, lastStatus: true, lastDuration: true, lastResult: true },
    });

    const zurg = await getZurgConn().catch(() => null);
    let davMs: number | null = null;
    if (zurg) {
      const headers: Record<string, string> = { Depth: '0' };
      if (zurg.auth) headers.Authorization = 'Basic ' + Buffer.from(`${zurg.auth.username}:${zurg.auth.password}`).toString('base64');
      const started = Date.now();
      const res = await fetch(`${zurg.base}/dav/__magic__`, { method: 'PROPFIND', headers, signal: AbortSignal.timeout(5000) }).catch(() => null);
      davMs = res ? Date.now() - started : null;
    }
    const rex = await getRexConn().catch(() => null);

    return {
      digital: { total: digitalTotal, dated: digitalDated, checked: digitalChecked, upcoming: digitalUpcoming },
      lists: { total: subsTotal, paused: subsPaused },
      jobs,
      zurg: { configured: !!zurg, name: zurg?.name ?? null, base: zurg?.base ?? null, davMs },
      rex: { configured: !!rex, name: rex?.name ?? null },
      apps: arrHealth,
      deletions,
    };
  });
}
