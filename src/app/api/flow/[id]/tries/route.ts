import { withWorkspaceRoute } from '@/app/api/_workspace';
import { triesOfAgent } from '@/backend/execution/flow/triesOfAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { json } from '../../_helpers';

/**
 * GET /api/flow/{id}/tries?step={nodeId}
 * The chats in which somebody tried this flow while building it, newest
 * first. With `step` also what that step was given in its last runs.
 */
async function GET_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const { id } = await params;
  const step = new URL(request.url).searchParams.get('step') ?? undefined;
  return json(await triesOfAgent(id, step, assertLocalRequest(request, { strictLoopback: true }) === null, request.signal), 200);
}

export const GET = withWorkspaceRoute(GET_handler);
