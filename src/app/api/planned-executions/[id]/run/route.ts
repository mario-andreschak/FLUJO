import { withWorkspaceRoute } from '@/app/api/_workspace';
import { brokeOff } from '@/app/api/_brokeOff';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { refusalOf } from '@/shared/refusal';
import { json } from '../../_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';

const log = createLogger('app/api/planned-executions/[id]/run/route');

/**
 * POST /api/planned-executions/{id}/run
 * "Run now", also while the automation is switched off or everything is paused. Repeated requests keep their order and
 * each one runs.
 *
 * Answers 200 `{ record }` when the run has ended, or 202 `{ queued, runId, queuedAt }` when the start has to wait in
 * line. Body `{ wait: false }` never waits for the run. `{ interruptedRunId }` runs an interrupted run once more with
 * the data it was given.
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
    const body = await readJsonBodyOr(request, null);
    if (body?.wait === false) {
      const interrupted = typeof body.interruptedRunId === 'string' ? body.interruptedRunId : undefined;
      const result = await scheduler.queueRunNow(id, interrupted);
      const { runId, queuedAt } = result;
      return result.error ? json(refusalOf(result), execution ? 400 : 404) : json({ queued: true, runId, queuedAt }, 202);
    }
    const result = await scheduler.runNow(id);
    const { record, queued } = result;
    if (queued) return json({ queued: true, ...queued }, 202);
    return record ? json({ record }, 200) : json(refusalOf(result), execution ? 400 : 404);
  } catch (error) {
    log.error('Error handling POST request', error);
    return brokeOff(error, 'Internal server error');
  }
}

export const POST = withWorkspaceRoute(POST_handler);
