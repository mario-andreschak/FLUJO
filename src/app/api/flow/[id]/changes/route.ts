import { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { saveFlowEdit, type FlowEdit } from '@/backend/services/flow/flowEdits';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import { onceItIsBack } from '@/backend/services/trash/comingBack';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';
import { failed, json } from '../../_helpers';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/flow/[id]/changes/route');

type RouteContext = { params: Promise<{ id: string }> };

const isFlow = (value: unknown): boolean => typeof value === 'object' && value !== null
  && Array.isArray((value as { nodes?: unknown }).nodes) && Array.isArray((value as { edges?: unknown }).edges);

/**
 * POST /api/flow/{id}/changes
 * Save what a person changed on the page of an agent: `{ base, mine }`, the
 * flow as the page last read it and the same flow with the changes. Steps that
 * are the same in both may be left out. What others saved since `base` stays;
 * where both changed the same field, `mine` counts and the other text becomes
 * a version. With `keepsVersion: true` the flow as saved until now becomes one
 * in any case. Returns the flow as saved.
 */
async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    await onceItIsBack('agent', id);
    const edit = body.value as Partial<FlowEdit> | null;
    if (!isFlow(edit?.base) || !isFlow(edit?.mine)) return json({ error: 'Send the flow before (base) and after (mine) the changes.' }, 400);

    const outcome = await saveFlowEdit(id, edit as FlowEdit, await currentSharedEditor());
    if (outcome.status === 'not-found') return json({ error: `Flow "${id}" not found` }, 404);
    if (outcome.status === 'refused') return json(refusalOf(outcome), 400);
    return json(outcome.flow, 200);
  } catch (error) {
    log.error('Error handling POST request', error);
    return failed(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
