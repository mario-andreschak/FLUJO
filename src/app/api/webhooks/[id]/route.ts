import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createHash, timingSafeEqual } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { ensureBackendInitialized } from '@/backend/init';
import { isLocalRequest } from '@/backend/services/mcp/proxyForward';

const log = createLogger('app/api/webhooks/[id]/route');

/** Reject bodies larger than this (webhook payloads should be small events). */
const MAX_BODY_BYTES = 256 * 1024;

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Constant-time token comparison (hash both sides to equalize length). */
function tokenMatches(provided: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

/**
 * POST /api/webhooks/{id}
 * Inbound webhook trigger for a planned execution. Auth: per-execution secret
 * token via the `X-Flujo-Token` header or `?token=`. Localhost-only unless
 * the trigger opts into external callers.
 *
 * Responds `202 { runId }` once the start is written down and runs the flow in the background —
 * callers that need the flow's answer synchronously should use the
 * OpenAI-compatible endpoint (/v1/chat/completions) instead.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    await ensureBackendInitialized().catch(() => { /* surfaced at startup */ });
    const scheduler = getSchedulerService();

    const execution = await scheduler.get(id);
    // Unknown id and non-webhook executions are indistinguishable (404), so
    // the endpoint doesn't leak which ids exist.
    if (!execution || execution.trigger.type !== 'webhook') {
      return json({ error: 'Not found' }, 404);
    }
    const trigger = execution.trigger;

    if (!trigger.allowExternal) {
      const local = isLocalRequest(
        request.headers.get('host'),
        request.headers.get('origin')
      );
      if (!local) {
        return json({ error: 'External callers are not allowed for this webhook' }, 403);
      }
    }

    const provided =
      request.headers.get('x-flujo-token') ??
      new URL(request.url).searchParams.get('token') ??
      '';
    if (!provided || !tokenMatches(provided, trigger.token)) {
      return json({ error: 'Invalid or missing token' }, 401);
    }

    if (!execution.enabled) {
      return json({ error: 'This planned execution is turned off' }, 409);
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) {
      return json({ error: 'Payload too large' }, 413);
    }
    let body: unknown = raw;
    const contentType = request.headers.get('content-type') ?? '';
    if (raw && contentType.includes('application/json')) {
      try {
        body = JSON.parse(raw);
      } catch {
        return json({ error: 'Body is not valid JSON' }, 400);
      }
    }

    // Persona mailbox retries need a stable delivery identity. Only trusted
    // headers participate; fields inside the untrusted webhook body can never
    // select a Persona or Activity. Legacy direct-Flow webhooks retain their
    // historical random run id even when a caller sends this header.
    const deliveryKey = execution.personaId
      ? request.headers.get('idempotency-key')
        ?? request.headers.get('x-flujo-delivery-id')
        ?? undefined
      : undefined;
    if (execution.personaId && deliveryKey === undefined) {
      return json({
        error: 'Persona webhooks require Idempotency-Key or X-FLUJO-Delivery-Id',
      }, 428);
    }
    if (
      deliveryKey !== undefined
      && (deliveryKey.length < 1 || deliveryKey.length > 512 || /[\u0000-\u001f\u007f]/.test(deliveryKey))
    ) {
      return json({ error: 'Invalid delivery identity header' }, 400);
    }
    const deliveryDigest = deliveryKey
      ? createHash('sha256')
        .update(`${execution.id}\0${execution.generationId ?? execution.createdAt}\0${deliveryKey}`)
        .digest('hex')
      : undefined;
    const runId = execution.personaId && deliveryDigest
      ? `delivery-${deliveryDigest.slice(0, 48)}`
      : uuidv4();
    const firePayload = {
      kind: 'webhook' as const,
      summary: 'Webhook',
      context: {
        body,
        contentType: contentType || undefined,
        // Mutable receipt time would turn a legitimate retry into changed
        // work under the same durable delivery key.
        ...(deliveryDigest ? {} : { receivedAt: new Date().toISOString() }),
      },
      ...(execution.personaId && deliveryDigest
        ? { deliveryId: `webhook-${deliveryDigest}` }
        : {}),
    };

    // The answers below describe what this start will find, so look before it is on its way.
    // 'error' (issue #121) rejects a start during a run with 409, and an exclusive automation
    // whose nonExclusiveBehavior is 'error' (issue #171) rejects others with 423. Every other
    // rule answers 202: the start runs or waits, also while automations are paused.
    const paused = await scheduler.isPaused();
    const overlapRejected = !paused && execution.overlapStrategy === 'error' && scheduler.isRunning(execution.id);
    const lockRejected = !paused && scheduler.exclusiveGateFor(execution) === 'error';
    let queued;
    try {
      queued = await scheduler.queueFire(execution, firePayload, runId);
    } catch (error) {
      log.error(`Could not save a webhook start for ${execution.id}:`, error);
      return new Response(JSON.stringify({ error: 'The start could not be saved. Send it again.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '5' },
      });
    }
    void queued.completion.catch((error) => {
      log.error(`Webhook continuation failed for ${execution.id}:`, error);
    });

    if (lockRejected) {
      return json({ error: 'The scheduler is locked by an exclusive execution', runId }, 423);
    }
    if (overlapRejected) {
      return json({ error: 'A previous run is still in progress', runId }, 409);
    }
    return json({ accepted: true, runId }, 202);
  } catch (error) {
    log.error('Error handling webhook request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
