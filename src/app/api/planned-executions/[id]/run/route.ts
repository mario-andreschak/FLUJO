import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { json } from '../../_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';

const log = createLogger('app/api/planned-executions/[id]/run/route');

/**
 * POST /api/planned-executions/{id}/run
 * "Run now": fire the execution immediately (works while disabled or paused).
 * Writes the start to the durable line and returns immediately. Repeated
 * requests keep their order and each one runs.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const scheduler = getSchedulerService();
    const execution = await scheduler.get(id);
    if (isPersonaControlledPlannedExecution(execution)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    const result = await scheduler.queueRunNow(id);
    if (result.error || !result.queued || !result.runId || !result.queuedAt) {
      return json({ error: result.error ?? 'Failed to run' }, execution ? 400 : 404);
    }
    return json({ queued: true, runId: result.runId, queuedAt: result.queuedAt }, 202);
  } catch (error) {
    log.error('Error handling POST request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
