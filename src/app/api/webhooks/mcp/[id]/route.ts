import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { getSchedulerService } from '@/backend/services/scheduler';
import { receiveMcpEvent } from '@/backend/services/scheduler/mcpEventDelivery';
import { steerEventWithRuntime } from '@/backend/services/scheduler/eventSteering';
import { loadExecutionState, updateExecutionState } from '@/backend/services/scheduler/state';
import { ensureBackendInitialized } from '@/backend/init';
import { isLocalRequest } from '@/backend/services/mcp/proxyForward';
import { resolveWebhookExecutionScope } from '@/backend/services/accounts/hostAccess';
import { getCurrentWorkspace } from '@/utils/workspace';

const log = createLogger('app/api/webhooks/mcp/[id]/route');

/**
 * POST /api/webhooks/mcp/{id}
 * Signed event from an MCP server, for an automation with the `mcp-event` trigger.
 * The URL is handed to the server by FLUJO itself. This computer only.
 */
async function POST_handler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  if (!isLocalRequest(request.headers.get('host'), request.headers.get('origin'))) {
    return Response.json({ error: 'This endpoint only accepts calls from this computer' }, { status: 403 });
  }
  try {
    const { id } = await params;
    await ensureBackendInitialized().catch(() => { /* surfaced at startup */ });
    const scheduler = getSchedulerService();
    const workspace = getCurrentWorkspace();
    const runForExecution = async <T>(startedBy: string | undefined, action: () => Promise<T>): Promise<T> => {
      const scope = await resolveWebhookExecutionScope(workspace, startedBy);
      if (!scope.allowed) {
        throw Object.assign(new Error(scope.error), { status: scope.status });
      }
      return scope.run(action);
    };
    const scopedScheduler = {
      get: (executionId: string) => scheduler.get(executionId),
      isPaused: () => scheduler.isPaused(),
      isRunning: (executionId: string) => scheduler.isRunning(executionId),
      exclusiveGateFor: (execution: Parameters<typeof scheduler.exclusiveGateFor>[0]) => scheduler.exclusiveGateFor(execution),
      fire: (
        execution: Parameters<typeof scheduler.fire>[0],
        payload: Parameters<typeof scheduler.fire>[1],
        runId?: string,
      ) => runForExecution(execution.startedBy, () => scheduler.fire(execution, payload, runId)),
      admitPersonaFire: (
        execution: Parameters<typeof scheduler.admitPersonaFire>[0],
        payload: Parameters<typeof scheduler.admitPersonaFire>[1],
        runId?: string,
      ) => runForExecution(execution.startedBy, () => scheduler.admitPersonaFire(execution, payload, runId)),
    };
    const result = await receiveMcpEvent({
      scheduler: scopedScheduler,
      loadState: loadExecutionState,
      updateState: (executionId, update) => updateExecutionState(executionId, update),
      steer: async (steerRequest) => {
        const execution = await scheduler.get(id);
        return runForExecution(execution?.startedBy, () => steerEventWithRuntime(steerRequest));
      },
      onNotice: (executionId, message) => scheduler.reportTriggerNotice(executionId, message),
      onBackgroundError: (message, error) => log.warn(`${message} for ${id}:`, error),
    }, {
      id,
      fingerprint: new URL(request.url).searchParams.get('v'),
      webhookId: request.headers.get('webhook-id'),
      webhookTimestamp: request.headers.get('webhook-timestamp'),
      webhookSignature: request.headers.get('webhook-signature'),
      body: await request.text(),
    });
    return Response.json(result.body, {
      status: result.status,
      ...(result.retryAfterSeconds ? { headers: { 'Retry-After': String(result.retryAfterSeconds) } } : {}),
    });
  } catch (error) {
    if (error instanceof Error && 'status' in error && (error.status === 403 || error.status === 503)) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    log.error('Error handling MCP event', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
