import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { loadRunHistoryPage } from '@/backend/services/scheduler/runHistory';
import { parseHistoryCursor } from '@/utils/storage/packedPages';
import { json } from '../../_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { isPersonaControlledPlannedExecution, type ShownRun } from '@/shared/types/plannedExecution';
import { refusal } from '@/shared/refusal';

const log = createLogger('app/api/planned-executions/[id]/runs/route');

/**
 * GET /api/planned-executions/{id}/runs
 * The newest runs, oldest first. "older" is the "before" of the request for the
 * runs before them, and null when there are none.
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
    const before = parseHistoryCursor(new URL(request.url).searchParams.get('before'));
    if (before === null) return json({ error: '"before" must be the "older" value of a previous answer' }, 400);
    const { entries: runs, older } = await loadRunHistoryPage(id, before);
    if (
      isPersonaControlledPlannedExecution(execution)
      || runs.some(run => (
        isPersonaControlledPlannedExecution(run)
        || Boolean(run.activityId || run.behaviorRevisionId)
      ))
    ) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    const chats = await openConversationIndex();
    const shown = runs.map((run): ShownRun => chats.get(run.conversationId) ? { ...run, hasChat: true } : run);
    return json({ runs: shown, older }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
