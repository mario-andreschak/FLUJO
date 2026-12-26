import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { getSchedulerService } from '@/backend/services/scheduler';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { json } from '../../_helpers';
import { refusal } from '@/shared/refusal';

/**
 * DELETE /api/planned-executions/{id}/starts
 * Takes the starts that wait in line out of it. Answers `{ cleared, undoId }`; POST /api/trash/{undoId}/restore puts
 * them back.
 */
async function DELETE_handler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const { id } = await params;
  const scheduler = getSchedulerService();
  if (isPersonaControlledPlannedExecution(await scheduler.get(id))) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }
  const cleared = await scheduler.clearStarts(id);
  return cleared ? json(cleared) : json(refusal('automation-gone', `No planned execution with id "${id}"`), 404);
}

export const DELETE = withWorkspaceRoute(DELETE_handler);
