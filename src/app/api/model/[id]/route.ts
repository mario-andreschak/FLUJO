import { withWorkspaceRoute } from '@/app/api/_workspace';
import { onceItIsBack } from '@/backend/services/trash/comingBack';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest } from 'next/server';
import { createLogger } from '@/utils/logger';
import { Model } from '@/shared/types';
import { checkBaseRevision, currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import * as modelAdapter from '../frontend-model-adapter';
import { adoptFirstModelForDefaultAgent } from '@/backend/services/flow/defaultAgent';
import type { ModelChangeRequest, ModelChanges } from '@/shared/types/model/changes';
import { answersNewChats } from '@/shared/types/model/newChats';
import { isRecord } from '@/shared/utils/records';
import { readJsonBody } from '@/utils/http/jsonBody';
import { deletedHeaders } from '@/shared/types/trash';
import { refusal, refusalOf, type Refusal } from '@/shared/refusal';
import { itemRevision } from '@/backend/services/sharedItems/kinds';
import { CURRENT_REVISION_HEADER } from '@/shared/sharedItems';

const log = createLogger('app/api/model/[id]/route');

type RouteContext = { params: Promise<{ id: string }> };

const statusOf = ({ error, code }: Partial<Refusal>): number =>
  code === 'ais-not-readable' ? 503 : error === 'Model not found' ? 404 : 400;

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
      return new Response(JSON.stringify(refusalOf(result, 'Model not found')), {
        status: result.code === 'ais-not-readable' ? 503 : 404,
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
    await onceItIsBack('ai', id);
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
      const status = statusOf(result);
      return new Response(JSON.stringify(refusalOf(result)), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    let revision: string | undefined;
    if (editor) {
      const after = await loadSharedItem('model', id);
      await recordChange(editor, { kind: 'model', itemId: id, action: 'saved', before, after });
      if (after) revision = itemRevision('model', after);
    }

    return new Response(JSON.stringify(result.model), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...(revision ? { [CURRENT_REVISION_HEADER]: revision } : {}) },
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
 * The FLUJO agent goes on with the AI at the top of the list: always with one the person has just put there,
 * otherwise when it used the one that stood there. This never fails the save.
 */
async function followTop(moved: string, before: Model | undefined) {
  try {
    const answers = answersNewChats((await modelAdapter.loadModels()).models ?? []);
    if (answers) await adoptFirstModelForDefaultAgent(answers, current => answers.id === moved || current === before?.id);
  } catch (error) {
    log.warn('The FLUJO agent could not follow the AI at the top; the user can choose it in the agent', error);
  }
}

async function saveChanges(id: string, changes: ModelChanges) {
  const editor = await currentSharedEditor();
  const before = editor ? await loadSharedItem('model', id) : null;
  const result = await modelAdapter.changeModel(id, changes);
  if (result.success) {
    await recordChange(editor, { kind: 'model', itemId: id, action: 'saved', before, after: editor ? await loadSharedItem('model', id) : null });
  }
  return result;
}

/**
 * PATCH /api/model/{id}
 * Change some fields of a model on the version saved now, so edits made elsewhere stay.
 * `null` removes a field. `before` (a model id, or `null` for the end) moves it in the
 * list, where the first one answers new chats. `forSameKey` with an `ApiKey` changes the
 * key of every AI of the service that has the same one now. Returns the saved model, and in
 * `keptOldKey` why and with which names some of the others could not be changed.
 */
async function PATCH_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    await onceItIsBack('ai', id);
    if (!isRecord(jsonBody.value) || Object.keys(jsonBody.value).length === 0) {
      return Response.json({ error: 'Send the fields to change' }, { status: 400 });
    }

    const { forSameKey, ...changes } = jsonBody.value as ModelChangeRequest;
    const others = forSameKey ? await modelAdapter.othersWithSameKey(id) : [];
    const moves = changes.before !== undefined;
    const answeredBefore = moves ? answersNewChats((await modelAdapter.loadModels()).models ?? []) : undefined;
    const result = await saveChanges(id, changes);
    if (!result.success) {
      const status = statusOf(result);
      return Response.json(refusalOf(result), { status });
    }
    if (moves) await followTop(id, answeredBefore);
    const names: string[] = [];
    for (const other of others) {
      const { success, error } = await saveChanges(other.id, { ApiKey: changes.ApiKey }).catch((error: unknown) => ({ success: false, error }));
      if (success) continue;
      log.warn('An AI with the same key keeps the old one', { id: other.id, error });
      names.push(other.name);
    }
    return Response.json({ ...result.model, ...(result.keyNeeded ? { keyNeeded: result.keyNeeded } : {}), ...(names.length ? { keptOldKey: refusal('old-token-kept', 'Some AIs keep the old key.', { names }) } : {}) });
  } catch (error) {
    log.error('Error handling PATCH request', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * DELETE /api/model/{id}
 * Move a model to the trash. What it did is in the `X-FLUJO-Deleted` header:
 * a URI-encoded JSON `DeletedSummary` with the `trashId` to restore.
 */
async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;

    const editor = await currentSharedEditor();
    const before = editor ? await loadSharedItem('model', id) : null;
    const result = await modelAdapter.deleteModel(id);
    if (!result.success || !result.deleted) {
      const status = statusOf(result);
      return new Response(JSON.stringify(refusalOf(result)), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    await recordChange(editor, { kind: 'model', itemId: id, action: 'deleted', before, after: null });

    return new Response(null, { status: 204, headers: deletedHeaders(result.deleted) });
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
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
