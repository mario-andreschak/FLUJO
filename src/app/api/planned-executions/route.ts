import { withWorkspaceRoute } from '@/app/api/_workspace';
import { brokeOff } from '@/app/api/_brokeOff';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { flowService } from '@/backend/services/flow';
import { appProblemOf } from '@/backend/services/flow/appsAgentsNeed';
import { mcpService } from '@/backend/services/mcp';
import { appCalled } from '@/backend/services/mcp/appNames';
import type { AppProblem } from '@/shared/types/execution/errors';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import { OWN_ZONE } from '@/backend/services/scheduler/ownZone';
import { startBackendInBackground } from '@/backend/init';
import { json } from './_helpers';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { peopleOfAutomations } from '@/backend/services/accounts/automationStarter';
import { concernsAgentWithMemory } from '@/backend/services/scheduler/wholeAgent';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/planned-executions/route');

/**
 * GET /api/planned-executions
 * List all planned executions with live trigger status and last run.
 * Response: { paused, timezone, executions: [{ execution, status, lastRun, runsFor?, needsStarter?, mayNotRun?, missing?, appProblem? }] }
 * With several people, `runsFor` is the name of the person whose rights it has.
 * `needsStarter` marks an automation of a team that nobody is recorded for:
 * it still acts for the team's owners until somebody takes it over. `mayNotRun`
 * says that its person may not run things here now, so its starts wait. `missing`
 * says what of it was deleted, its agent or its app, and `appProblem` marks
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
    const [missing, flows, apps] = await Promise.all([
      missingTargets(entries.map(({ execution }) => execution)), flowService.loadFlows(), mcpService.loadServerConfigs(),
    ]);
    const missingOf = ({ execution }: typeof entries[number]) => {
      const thing = missing.get(execution.id);
      return thing?.kind === 'memory' && assertLocalRequest(request, { strictLoopback: true }) ? undefined : thing;
    };
    const givenAppProblem = (givenApps: readonly { server: string }[] | undefined): AppProblem | undefined => {
      if (!givenApps?.length || !Array.isArray(apps)) return undefined;
      for (const { server } of givenApps) {
        const app = appCalled(apps, server);
        if (!app) return { kind: 'app-missing', app: server };
        if (app.disabled) return { kind: 'app-off', app: app.name };
      }
      return undefined;
    };
    const appProblem = ({ execution }: typeof entries[number]): AppProblem | undefined => {
      if (isPersonaControlledPlannedExecution(execution) || !Array.isArray(apps)) return undefined;
      return (execution.flowId ? appProblemOf(execution.flowId, flows, apps) : undefined)
        ?? givenAppProblem(execution.given?.apps);
    };
    return json({
      paused,
      goesOnAt,
      timezone: OWN_ZONE,
      executions: entries.map(entry => ({
        ...entry,
        ...(entry.execution.personaRetired || entry.execution.personaArchived ? {} : peopleOf(entry.execution.startedBy)),
        missing: missingOf(entry),
        appProblem: appProblem(entry),
      })),
    }, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return brokeOff(error, 'Internal server error');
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
    if (await concernsAgentWithMemory(body)) {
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
      return json(refusalOf(result, 'Failed to create planned execution'), status);
    }
    const validation = result.execution.flowId ? await validateFlowAdvisory(result.execution.flowId) : undefined;
    return json({ execution: result.execution, status: scheduler.getStatus(result.execution), validation }, 201);
  } catch (error) {
    log.error('Error handling POST request', error);
    return brokeOff(error, 'Internal server error');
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
    return brokeOff(error, 'Internal server error');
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
