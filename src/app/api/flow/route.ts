import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { Flow } from '@/shared/types/flow';
import { flowService } from '@/backend/services/flow';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { json } from './_helpers';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { FILE_RECORD_ID_RULE, newRecordId } from '@/shared/recordId';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/flow/route');

/**
 * GET /api/flow
 * List all flows.
 */
async function GET_handler(_request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const flows = await flowService.loadFlows();
    return json(flows, 200);
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

/**
 * POST /api/flow
 * Create a new flow. The request body is the flow object itself.
 *
 * Create semantics: a flow without an id gets a new one; a flow whose id
 * already exists is rejected (use PUT /api/flow/{id} to update it).
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value as Flow;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'A flow is required' }, 400);
    }
    const newId = newRecordId(body.id, FILE_RECORD_ID_RULE);
    if (!newId.ok) return json({ error: newId.error }, 400);
    const flow: Flow = { ...body, id: newId.id };

    // Persona ownership is server-authored only through the scoped copy API.
    flow.personaOwnership = undefined;

    const existing = await flowService.getFlow(flow.id);
    if (existing) {
      return json({ error: `A flow with id "${flow.id}" already exists` }, 409);
    }

    const result = await flowService.saveFlow(flow);
    if (!result.success) {
      return json({ error: result.error || 'Failed to create flow' }, 400);
    }
    // Multi-user mode (#575): the change history starts with who made it.
    await recordChange(await currentSharedEditor(), { kind: 'flow', itemId: flow.id, action: 'created', before: null, after: flow });

    return json(flow, 201);
  } catch (error) {
    log.error('Error handling POST request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}


// Workspaces (#406): flows live in the selected workspace's db/.
const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
export const POST = withWorkspaceRoute(POST_handler);
