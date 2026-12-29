import { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { getSchedulerService } from '@/backend/services/scheduler';
import { loadRunsBetween } from '@/backend/services/scheduler/runHistory';
import { isPersonaControlledPlannedExecution, type RunsOfAutomation } from '@/shared/types/plannedExecution';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { json } from '../_helpers';

const log = createLogger('app/api/planned-executions/runs/route');

/**
 * GET /api/planned-executions/runs?from=&to=&each=
 * What really ran between two times, for every automation that ran then:
 * { automations: [{ id, count, runs }] }. `runs` are the newest ones, `each` of
 * them at most, and `count` says how many there were.
 */
async function GET_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const query = new URL(request.url).searchParams;
    const [from, to] = ['from', 'to'].map(key => Date.parse(query.get(key) ?? ''));
    const each = Number(query.get('each'));
    if (Number.isNaN(from) || Number.isNaN(to) || !Number.isInteger(each) || each < 1) {
      return json({ error: '"from" and "to" must be times and "each" a whole number above 0' }, 400);
    }
    const all = await getSchedulerService().list();
    const isLocal = !assertLocalRequest(request, { strictLoopback: true });
    const chats = await openConversationIndex();
    const automations = await Promise.all(all
      .filter(({ execution }) => isLocal || !isPersonaControlledPlannedExecution(execution))
      .map(async ({ execution: { id }, lastRun }): Promise<RunsOfAutomation> => {
        if (!lastRun) return { id, count: 0, runs: [] };
        const runs = (await loadRunsBetween(id, from, to))
          .filter(run => isLocal || !(isPersonaControlledPlannedExecution(run) || run.activityId || run.behaviorRevisionId));
        return { id, count: runs.length, runs: runs.slice(0, each).map(run => (chats.get(run.conversationId) ? { ...run, hasChat: true } : run)) };
      }));
    return json({ automations: automations.filter(({ count }) => count > 0) }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
