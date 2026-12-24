import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { Model } from '@/shared/types';
import { checkBaseRevision, currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import * as modelAdapter from '../frontend-model-adapter';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/model/[id]/route');

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/model/{id}
 * Get a single model by ID.
 */
async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;

    const result = await modelAdapter.getModel(id);
    if (!result.success || !result.model) {
      return new Response(JSON.stringify({ error: result.error || 'Model not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify(result.model), {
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

/**
 * PUT /api/model/{id}
 * Update an existing model. The path ID is authoritative and overrides any ID in the body.
 */
async function PUT_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value as Model;

    if (!body || typeof body !== 'object') {
      return new Response(JSON.stringify({ error: 'Model is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // The path segment is the source of truth for which model is being updated.
    const model: Model = { ...body, id };

    // Multi-user mode (#575): refuse to silently replace a newer save by
    // someone else. `editor` is null while the mode is off.
    const editor = await currentSharedEditor();
    const before = editor ? await loadSharedItem('model', id) : null;
    const conflict = await checkBaseRevision(request, editor, 'model', id, before);
    if (conflict) return conflict;

    const result = await modelAdapter.updateModel(model);
    if (!result.success) {
      const status = result.code === 'MODEL_CATALOG_BUSY' ? 409 : result.error === 'Model not found' ? 404 : 400;
      return new Response(JSON.stringify({ error: result.error, ...(result.code ? { code: result.code } : {}) }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (editor) {
      await recordChange(editor, { kind: 'model', itemId: id, action: 'saved', before, after: await loadSharedItem('model', id) });
    }

    return new Response(JSON.stringify(result.model), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    log.error('Error handling PUT request', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * DELETE /api/model/{id}
 * Delete a model by ID.
 */
async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;

    const editor = await currentSharedEditor();
    const before = editor ? await loadSharedItem('model', id) : null;
    const result = await modelAdapter.deleteModel(id);
    if (!result.success) {
      const status = result.code === 'MODEL_CATALOG_BUSY' ? 409 : result.error === 'Model not found' ? 404 : 400;
      return new Response(JSON.stringify({ error: result.error, ...(result.code ? { code: result.code } : {}) }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    await recordChange(editor, { kind: 'model', itemId: id, action: 'deleted', before, after: null });

    return new Response(null, {
      status: 204,
      headers: {
        ...(result.trashId ? { 'X-FLUJO-Trash-Id': result.trashId } : {}),
        'X-FLUJO-Running-Copies': String(result.deleteSummary?.runningCopies ?? 0),
        'X-FLUJO-Needs-Replacement': String(result.deleteSummary?.needsReplacement ?? 0),
        'X-FLUJO-Flows': String(result.deleteSummary?.flows ?? 0),
        'X-FLUJO-Fallback-Policies': String(result.deleteSummary?.fallbackPolicies ?? 0),
      },
    });
  } catch (error) {
    log.error('Error handling DELETE request', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
