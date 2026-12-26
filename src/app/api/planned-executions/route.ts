import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { flowService } from '@/backend/services/flow';
import { appProblemOf } from '@/backend/services/flow/appsAgentsNeed';
import { mcpService } from '@/backend/services/mcp';
import { loadProjectState } from '@/backend/services/projects/projectStore';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import { OWN_ZONE } from '@/backend/services/scheduler/ownZone';
import { startBackendInBackground } from '@/backend/init';
import { json } from './_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { peopleOfAutomations } from '@/backend/services/accounts/automationStarter';
import { agentOfPart } from '@/backend/services/scheduler/wholeAgent';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/planned-executions/route');

/**
 * GET /api/planned-executions
 * List all planned executions with live trigger status and last run.
 * Response: { paused, timezone, executions: [{ execution, status, lastRun, runsFor?, needsStarter?, mayNotRun?, missing?, appProblem? }] }
 * With several people, `runsFor` is the name of the person whose rights it has.
 * `needsStarter` marks an automation of a team that nobody is recorded for:
 * it still acts for the team's owners until somebody takes it over. `mayNotRun`
 * says that its person may not run things here now, so its starts wait. `missing`
 * (`agent` or `app`) marks one whose agent or app was deleted, and `appProblem`
 * one whose agent has an app that is gone or switched off. While FLUJO is
 * starting, the answer has `status.notArmedReason` `starting`; the page hears when that changes.
 */
async function GET_handler(request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const scheduler = getSchedulerService();
    const [paused, goesOnAt, all, peopleOf] = await Promise.all([scheduler.isPaused(), scheduler.goesOnAt(), scheduler.list(), peopleOfAutomations()]);
    // Public callers never see Persona-targeted work, nor arm it by starting the backend.
    const ownWork = all.filter(entry => !isPersonaControlledPlannedExecution(entry.execution));
    const entries = ownWork.length < all.length && assertLocalRequest(request, { strictLoopback: true }) ? ownWork : all;
    if (entries === all) startBackendInBackground();
    const [missing, flows, apps, projects] = await Promise.all([
      missingTargets(entries.map(({ execution }) => execution)), flowService.loadFlows(), mcpService.loadServerConfigs(), loadProjectState(),
    ]);
    const appProblem = ({ execution }: typeof entries[number]) =>
      isPersonaControlledPlannedExecution(execution) || !execution.flowId || !Array.isArray(apps) ? undefined : appProblemOf(execution.flowId, flows, apps);
    return json({
      paused,
      goesOnAt,
      timezone: OWN_ZONE,
      folder: projects.activeProject,
      executions: entries.map(entry => ({
        ...entry,
        ...(entry.execution.personaRetired || entry.execution.personaArchived ? {} : peopleOf(entry.execution.startedBy)),
        ...(missing.has(entry.execution.id) ? { missing: missing.get(entry.execution.id) } : {}),
        appProblem: appProblem(entry),
      })),
    }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

/**
 * POST /api/planned-executions
 * Create a planned execution. Body: PlannedExecution minus id/createdAt/updatedAt.
 * The bound flow is validated advisorily — the result is returned, not enforced.
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value;
    if (isPersonaControlledPlannedExecution(body) || await agentOfPart(body?.flowId)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    const scheduler = getSchedulerService();
    const result = await scheduler.create(body);
    if (result.error || !result.execution) {
      // A client-supplied id that collides with an existing execution is a
      // conflict, not a bad request — mirror POST /api/flow's 409 so package
      // appliers can distinguish "already installed" from "invalid" (issue #113).
      const status = result.conflict ? 409 : 400;
      return json({ error: result.error ?? 'Failed to create planned execution' }, status);
    }
    const validation = result.execution.flowId ? await validateFlowAdvisory(result.execution.flowId) : undefined;
    return json({ execution: result.execution, status: scheduler.getStatus(result.execution), validation }, 201);
  } catch (error) {
    log.error('Error handling POST request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

/**
 * PATCH /api/planned-executions
 * Global scheduler controls. Body: { paused: boolean }.
 */
async function PATCH_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value;
    if (typeof body?.paused !== 'boolean') {
      return json({ error: '"paused" (boolean) is required' }, 400);
    }
    const scheduler = getSchedulerService();
    const entries = await scheduler.list();
    if (entries.some(entry => isPersonaControlledPlannedExecution(entry.execution))) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    await scheduler.setPaused(body.paused);
    return json({ paused: body.paused }, 200);
  } catch (error) {
    log.error('Error handling PATCH request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

/**
 * Advisory flow validation for save responses: never blocks saving (flows can
 * be fixed later), never throws.
 */
async function validateFlowAdvisory(flowId: string) {
  try {
    const { validateFlowForRun } = await import(
      '@/backend/execution/flow/validateFlowForRun'
    );
    return await validateFlowForRun(flowId);
  } catch (error) {
    log.warn('Advisory flow validation failed:', error);
    return undefined;
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
export const POST = withWorkspaceRoute(POST_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
