import type { FastifyInstance } from 'fastify';
import { prisma } from '../../utils/prisma.js';
import { logEvent } from '../../utils/logEvent.js';
import { safeNotify, safeUserNotify, buildSiteLink } from '../../utils/safeNotify.js';
import { parseId } from '../../utils/params.js';
import { sendToService } from '../../services/requestService.js';
import { transitionRequestStatus } from '../../services/requestStatusTransition.js';
import { maybeUnwant } from '../../services/dmmWantedList.js';

/** Per-request state transitions — approve, decline, edit routing, delete. Owner-scoping on
 *  delete prevents a non-admin from deleting someone else's request. */
export async function requestLifecycleRoutes(app: FastifyInstance) {
  app.post('/:id/approve', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      body: { type: 'object', properties: { qualityOptionId: { type: 'number' } } },
    },
  }, async (request, reply) => {
    const user = request.user;
    const requestId = parseId((request.params as { id: string }).id);
    if (!requestId) return reply.status(400).send({ error: 'Invalid ID' });
    const { qualityOptionId: overrideQuality } = (request.body as { qualityOptionId?: number }) || {};

    const mediaRequest = await prisma.mediaRequest.findUnique({
      where: { id: requestId },
      include: {
        media: true,
        user: { select: { displayName: true, email: true, id: true } },
        // Approving routes the request for real, so it needs what was asked for, criteria included.
        criteria: { select: { valueId: true } },
      },
    });
    if (!mediaRequest) return reply.status(404).send({ error: 'Request not found' });
    if (mediaRequest.status !== 'pending') return reply.status(400).send({ error: 'This request cannot be approved' });

    const effectiveQuality = overrideQuality ?? mediaRequest.qualityOptionId ?? undefined;
    if (overrideQuality && overrideQuality !== mediaRequest.qualityOptionId) {
      await prisma.mediaRequest.update({ where: { id: requestId }, data: { qualityOptionId: overrideQuality } });
    }

    // Claim the request before the external effect. Two admins hitting approve at the same time
    // both used to read `pending`, both push the media to Radarr/Sonarr, then both write the
    // status — the *arr gets a duplicate add and the second write silently overwrites the first.
    // `updateMany` puts the status in the WHERE clause, so the flip is conditional in SQL and
    // exactly one caller comes back with count === 1.
    const claim = await transitionRequestStatus(
      { requestId, from: 'pending', to: 'approved', why: 'admin-approve' },
      () => prisma.mediaRequest.updateMany({
        where: { id: requestId, status: 'pending' },
        data: { status: 'approved', approvedById: user.id },
      }),
      request.log,
    );
    if (claim.count === 0) return reply.status(409).send({ error: 'REQUEST_ALREADY_HANDLED' });

    const seasons = mediaRequest.seasons ? JSON.parse(mediaRequest.seasons) : undefined;
    const tagName = mediaRequest.user.displayName || mediaRequest.user.email || `user-${mediaRequest.user.id}`;
    const outcome = await sendToService(
      mediaRequest.media, mediaRequest.mediaType, tagName, mediaRequest.userId, seasons,
      effectiveQuality, mediaRequest.rootFolder,
      // Approving must route on what was actually asked for, criteria included.
      mediaRequest.criteria?.map((c) => c.valueId) ?? [],
      mediaRequest.seasonNumbering, mediaRequest.targetDmmServiceId,
    );

    if (outcome !== 'sent') {
      // `conflict` is permanent (the *arr holds a different title at the target folder) and is
      // terminal; `failed` stays retryable by the scheduler.
      const nextStatus = outcome === 'conflict' ? 'conflict' : 'failed';
      await transitionRequestStatus(
        { requestId, from: 'approved', to: nextStatus, why: outcome === 'conflict' ? 'dispatch-conflict' : 'dispatch-failed' },
        () => prisma.mediaRequest.update({ where: { id: requestId }, data: { status: nextStatus } }),
        request.log,
      );
    }

    // Flip to 'searching' so the UI reflects the service-side pickup; preserve 'available' and
    // 'processing' (TV partial) so the "request rest" CTA stays visible.
    if (outcome === 'sent' && mediaRequest.media.statusCategory !== 'AVAILABLE' && mediaRequest.media.statusCategory !== 'PROCESSING') {
      await prisma.media.update({
        where: { id: mediaRequest.media.id },
        data: { statusCategory: 'SEARCHING' },
      }).catch((err) => {
        request.log.warn({ err, mediaId: mediaRequest.media.id, requestId }, 'status flip to searching failed');
      });
    }

    const updated = await prisma.mediaRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { media: true, user: { select: { id: true, displayName: true, avatar: true } }, qualityOption: { select: { id: true, label: true } } },
    });

    if (outcome === 'sent') {
      const approvedUrl = await buildSiteLink(`/${updated.mediaType}/${updated.media.tmdbId}`);
      safeNotify('request_approved', { title: updated.media.title, mediaType: updated.mediaType as 'movie' | 'tv', username: updated.user?.displayName || 'User', posterPath: updated.media.posterPath, url: approvedUrl });
      safeUserNotify(updated.user.id, { type: 'request_approved', title: updated.media.title, message: 'notifications.msg.request_approved', metadata: { mediaId: updated.mediaId, tmdbId: updated.media.tmdbId, mediaType: updated.mediaType, msgParams: { title: updated.media.title } } });
      logEvent('info', 'Request', `Request "${updated.media.title}" approved`);
    } else if (outcome === 'conflict') {
      logEvent('error', 'Request', `Request "${updated.media.title}" approved but conflicts with an existing ${updated.mediaType} entry in the service, marked as conflict`);
    } else {
      logEvent('error', 'Request', `Request "${updated.media.title}" approved but failed to send to service`);
    }

    return reply.send(updated);
  });

  // Timeline for the request card: what happened and when. Times are exact where the record
  // has them (created, available); approval is inferred from the last status change.
  app.get('/:id/timeline', async (request, reply) => {
    const id = parseId((request.params as { id: string }).id);
    if (!id) return reply.status(400).send({ error: 'Invalid ID' });
    const req = await prisma.mediaRequest.findUnique({ where: { id }, include: { media: true } });
    if (!req) return reply.status(404).send({ error: 'Request not found' });
    if ((request as { ownerScoped?: boolean }).ownerScoped && req.userId !== request.user.id) {
      return reply.status(403).send({ error: 'Unauthorized' });
    }

    const steps: { key: string; at: string | null; approximate?: boolean }[] = [
      { key: 'requested', at: req.createdAt.toISOString() },
    ];
    if (req.status === 'declined') {
      steps.push({ key: 'declined', at: req.updatedAt.toISOString() });
    } else if (req.status !== 'pending') {
      steps.push({ key: 'approved', at: req.approvedById ? req.updatedAt.toISOString() : null, approximate: true });
      if (req.targetDmmServiceId != null || req.media.serviceId != null) {
        steps.push({ key: 'sent', at: null });
      }
      if (req.media.statusCategory === 'AVAILABLE') {
        steps.push({ key: 'available', at: req.media.availableAt?.toISOString() ?? null });
      }
    }
    return { status: req.status, steps };
  });

  // Retry a failed request without waiting for the scheduler.
  app.post('/:id/retry', async (request, reply) => {
    const id = parseId((request.params as { id: string }).id);
    if (!id) return reply.status(400).send({ error: 'Invalid ID' });
    const req = await prisma.mediaRequest.findUnique({
      where: { id },
      include: { media: true, user: { select: { displayName: true, email: true } }, criteria: { select: { valueId: true } } },
    });
    if (!req) return reply.status(404).send({ error: 'Request not found' });
    if (req.status !== 'failed') return reply.status(400).send({ error: 'Only failed requests can be retried' });

    const seasons = req.seasons ? (JSON.parse(req.seasons) as number[]) : undefined;
    const tagName = req.user.displayName || req.user.email || `user-${req.userId}`;
    const outcome = await sendToService(
      req.media, req.mediaType, tagName, req.userId, seasons, req.qualityOptionId ?? undefined,
      req.rootFolder, req.criteria.map((c) => c.valueId), req.seasonNumbering, req.targetDmmServiceId,
    );
    if (outcome !== 'sent') {
      return reply.status(502).send({ error: outcome === 'conflict' ? 'CONFLICT' : 'The service still refused the request' });
    }
    await transitionRequestStatus(
      { requestId: id, from: 'failed', to: 'approved', why: 'manual-retry' },
      () => prisma.mediaRequest.update({ where: { id }, data: { status: 'approved' } }),
      request.log,
    );
    return { ok: true };
  });

  app.post('/:id/decline', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
  }, async (request, reply) => {
    const user = request.user;
    const requestId = parseId((request.params as { id: string }).id);
    if (!requestId) return reply.status(400).send({ error: 'Invalid ID' });

    const current = await prisma.mediaRequest.findUnique({
      where: { id: requestId },
      select: { status: true },
    });
    if (!current) return reply.status(404).send({ error: 'Request not found' });
    if (current.status !== 'pending') return reply.status(400).send({ error: 'This request cannot be declined' });

    // Same conditional flip as approve — a declined request must not also be approvable, and
    // the decline notification must fire once.
    const claim = await transitionRequestStatus(
      { requestId, from: 'pending', to: 'declined', why: 'admin-decline' },
      () => prisma.mediaRequest.updateMany({
        where: { id: requestId, status: 'pending' },
        data: { status: 'declined', approvedById: user.id },
      }),
      request.log,
    );
    if (claim.count === 0) return reply.status(409).send({ error: 'REQUEST_ALREADY_HANDLED' });

    const updated = await prisma.mediaRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { media: true, user: { select: { id: true, displayName: true, avatar: true } } },
    });

    const declinedUrl = await buildSiteLink(`/${updated.mediaType}/${updated.media.tmdbId}`);
    safeNotify('request_declined', { title: updated.media.title, mediaType: updated.mediaType as 'movie' | 'tv', username: updated.user?.displayName || 'User', posterPath: updated.media.posterPath, url: declinedUrl });
    safeUserNotify(updated.user.id, { type: 'request_declined', title: updated.media.title, message: 'notifications.msg.request_declined', metadata: { mediaId: updated.mediaId, tmdbId: updated.media.tmdbId, mediaType: updated.mediaType, msgParams: { title: updated.media.title } } });
    logEvent('info', 'Request', `Request "${updated.media.title}" declined`);
    // Fire-and-forget: a declined title should leave DMM's wanted list, but only if no other
    // request still wants it. Never hold the response on a third party.
    void maybeUnwant(updated.media);

    return reply.send(updated);
  });

  app.put('/:id', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      body: { type: 'object', properties: { rootFolder: { type: 'string' }, qualityOptionId: { type: 'number' } } },
    },
  }, async (request, reply) => {
    const requestId = parseId((request.params as { id: string }).id);
    if (!requestId) return reply.status(400).send({ error: 'Invalid ID' });
    const { rootFolder, qualityOptionId } = (request.body as { rootFolder?: string; qualityOptionId?: number }) || {};

    const data: Record<string, unknown> = {};
    if (rootFolder !== undefined) data.rootFolder = rootFolder || null;
    if (qualityOptionId !== undefined) data.qualityOptionId = qualityOptionId || null;

    if (Object.keys(data).length === 0) return reply.status(400).send({ error: 'Nothing to update' });

    const existing = await prisma.mediaRequest.findUnique({ where: { id: requestId } });
    if (!existing) return reply.status(404).send({ error: 'Request not found' });

    const updated = await prisma.mediaRequest.update({
      where: { id: requestId },
      data,
      include: { media: true, qualityOption: { select: { id: true, label: true } } },
    });
    return reply.send(updated);
  });

  app.delete('/:id', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
  }, async (request, reply) => {
    const user = request.user;
    const requestId = parseId((request.params as { id: string }).id);
    if (!requestId) return reply.status(400).send({ error: 'Invalid ID' });

    const mediaRequest = await prisma.mediaRequest.findUnique({ where: { id: requestId }, include: { media: true } });
    if (!mediaRequest) return reply.status(404).send({ error: 'Request not found' });
    if (request.ownerScoped && mediaRequest.userId !== user.id) return reply.status(403).send({ error: 'Unauthorized' });

    await prisma.mediaRequest.delete({ where: { id: requestId } });
    void maybeUnwant(mediaRequest.media);
    return reply.send({ ok: true });
  });
}
