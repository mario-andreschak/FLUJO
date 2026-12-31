import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { Model } from '@/shared/types';
import { answersNewChats } from '@/shared/types/model/newChats';
import { adoptFirstModelForDefaultAgent } from '@/backend/services/flow/defaultAgent';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import * as modelAdapter from './frontend-model-adapter';
import { withFollowedFleetModelNames } from '@/backend/services/fleet/fleetModelNames';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';
import { itemRevision } from '@/backend/services/sharedItems/kinds';
import { CURRENT_REVISION_HEADER } from '@/shared/sharedItems';

const log = createLogger('app/api/model/route');

/**
 * GET /api/model
 * List all models.
 */
async function GET_handler(_request: Request) {
  const _lock = await assertUnlocked({ toRead: true });
  if (_lock) return _lock;

  try {
    const result = await modelAdapter.loadModels();
    if (!result.success) {
      return new Response(JSON.stringify(refusalOf(result, 'Failed to load models')), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(await withFollowedFleetModelNames(result.models ?? [])), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    log.error('Error handling GET request', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/** The first AI also becomes the shipped FLUJO agent's AI. This never fails the save. */
async function adoptAsFirstAi(model: Model) {
  try {
    const listed = await modelAdapter.loadModels();
    const models = listed.models ?? [];
    const first = answersNewChats(models);
    if (listed.success && first?.id === model.id) {
      await adoptFirstModelForDefaultAgent(model, current => !models.some(({ id }) => id === current));
    }
  } catch (error) {
    log.warn('The FLUJO agent could not adopt the first AI; the user can choose it in the agent', error);
  }
}

/**
 * POST /api/model
 * Create a new model. The request body is the model object itself. A model
 * without an id gets a new one, returned in the 201 body.
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const model = jsonBody.value as Model;

    if (!model || typeof model !== 'object') {
      return new Response(JSON.stringify({ error: 'Model is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const result = await modelAdapter.addModel(model);
    if (!result.success) {
      // An id somebody else chose already is a conflict (409).
      const isDuplicate = typeof result.error === 'string' && result.error.includes('already exists');
      return new Response(JSON.stringify(refusalOf(result)), {
        status: result.code === 'ais-not-readable' ? 503 : isDuplicate ? 409 : 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (result.model) await adoptAsFirstAi(result.model);
    // Multi-user mode (#575): the change history starts with who made it.
    const editor = await currentSharedEditor();
    let revision: string | undefined;
    if (editor && result.model?.id) {
      const after = await loadSharedItem('model', result.model.id);
      await recordChange(editor, { kind: 'model', itemId: result.model.id, action: 'created', before: null, after });
      if (after) revision = itemRevision('model', after);
    }
    return new Response(JSON.stringify(result.model), {
      status: 201,
      headers: { 'Content-Type': 'application/json', ...(revision ? { [CURRENT_REVISION_HEADER]: revision } : {}) },
    });
  } catch (error) {
    log.error('Error handling POST request', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
export const POST = withWorkspaceRoute(POST_handler);
