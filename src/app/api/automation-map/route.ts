import { withWorkspaceRoute } from '@/app/api/_workspace';
import { startBackendInBackground } from '@/backend/init';
import { flowService } from '@/backend/services/flow';
import { getSchedulerService } from '@/backend/services/scheduler';
import { OWN_ZONE } from '@/backend/services/scheduler/ownZone';
import { plannedNextRun } from '@/backend/services/scheduler/triggers/schedule';
import { loadAutomationMapPackages } from '@/backend/services/waves/automationMapPackageProvenance';
import {
  resolveAutomationMap,
  type AutomationMapExecutionEntry,
} from '@/backend/services/waves/automationMapResolver';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { shortTurn } from '@/utils/shortTurn';

const log = createLogger('app/api/automation-map/route');

/**
 * GET /api/automation-map
 *
 * Complete, read-only Automation Playground graph. Like GET /api/waves, this
 * never arms, fires, or persists anything. It preserves the same strict-local
 * Persona boundary (also accepting the owner's sign-in gate via `ownerGate`,
 * see `hasOwnerGateProof`) while adding full Flow definitions and package
 * provenance.
 */
async function GET_handler(request: Request) {
  const lock = await assertUnlocked();
  if (lock) return lock;

  try {
    const scheduler = getSchedulerService();
    const entries = await scheduler.list();
    const personaControlAllowed = assertLocalRequest(request, { strictLoopback: true, ownerGate: true }) === null;
    const listEntries = personaControlAllowed
      ? entries
      : entries.filter((entry) => !isPersonaControlledPlannedExecution(entry.execution));
    if (listEntries.length === entries.length) startBackendInBackground();

    const hasModelWorker = listEntries.some(({ execution }) => !execution.flowId && Boolean(execution.modelId));
    const [paused, flows, packages, models] = await Promise.all([
      scheduler.isPaused(),
      flowService.loadFlows(),
      loadAutomationMapPackages(),
      hasModelWorker
        ? import('@/backend/services/model').then(({ modelService }) => modelService.loadModels())
        : Promise.resolve(undefined),
    ]);

    const executions: AutomationMapExecutionEntry[] = listEntries.map((entry) => {
      const nextRun = entry.status?.nextRun ?? plannedNextRun(entry.execution.trigger);
      return {
        execution: entry.execution,
        status: { ...entry.status, nextRun },
        lastRun: entry.lastRun,
      };
    });

    const map = resolveAutomationMap({ executions, flows, packages, paused, ...(models ? { models } : {}) });
    await shortTurn();
    return json({ ...map, timezone: OWN_ZONE }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
