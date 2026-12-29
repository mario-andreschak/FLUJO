import { withWorkspaceRoute } from '@/app/api/_workspace';
import { brokeOff } from '@/app/api/_brokeOff';
import { onceItIsBack } from '@/backend/services/trash/comingBack';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { json } from '../_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { concernsAgentWithMemory } from '@/backend/services/scheduler/wholeAgent';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusal, refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/planned-executions/[id]/route');

/**
 * GET /api/planned-executions/{id}
 * Fetch one planned execution (config only).
 */
async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const execution = await getSchedulerService().get(id);
    if (!execution) {
      return json(refusal('automation-gone', `No planned execution with id "${id}"`), 404);
    }
    if (isPersonaControlledPlannedExecution(execution)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    return json(execution, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return brokeOff(error, 'Internal server error');
  }
}

/**
 * PATCH /api/planned-executions/{id}
 * Update fields of a planned execution (partial body). Rearms the trigger.
 */
async function PATCH_handler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    await onceItIsBack('automation', id);
    const patch = jsonBody.value;
    // JSON has no representation for undefined. Accept an explicit null from
    // the editor as "remove this Persona route" and hand the scheduler the
    // undefined value it already canonicalizes by deleting the stored field.
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      if (
        Object.prototype.hasOwnProperty.call(patch, 'personaId')
        && patch.personaId === null
      ) {
        patch.personaId = undefined;
      }
      if (
        Object.prototype.hasOwnProperty.call(patch, 'behaviorSlotKey')
        && patch.behaviorSlotKey === null
      ) {
        patch.behaviorSlotKey = undefined;
      }
      if (patch.modelId === null) patch.modelId = undefined;
      if (patch.pausedUntil === null) patch.pausedUntil = undefined;
      if (patch.given === null) patch.given = undefined;
    }
    const scheduler = getSchedulerService();
    const existing = await scheduler.get(id);
    if (
      isPersonaControlledPlannedExecution(existing)
      || await concernsAgentWithMemory(patch)
    ) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    const result = await scheduler.update(id, patch);
    if (result.error || !result.execution) {
      const missing = result.error?.startsWith('No planned execution');
      return json(refusalOf(result, 'Failed to update'), missing ? 404 : 400);
    }
    return json({ execution: result.execution, status: scheduler.getStatus(result.execution) }, 200);
  } catch (error) {
    log.error('Error handling PATCH request', error);
    return brokeOff(error, 'Internal server error');
  }
}

/**
 * DELETE /api/planned-executions/{id}
 * Delete a planned execution, its run history and trigger state.
 */
async function DELETE_handler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const scheduler = getSchedulerService();
    const existing = await scheduler.get(id);
    if (isPersonaControlledPlannedExecution(existing)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    const result = await scheduler.delete(id);
    if (!result.success) {
      return json(refusalOf(result, 'Failed to delete'), 404);
    }
    return json({ success: true, undoId: result.undoId }, 200);
  } catch (error) {
    log.error('Error handling DELETE request', error);
    return brokeOff(error, 'Internal server error');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
