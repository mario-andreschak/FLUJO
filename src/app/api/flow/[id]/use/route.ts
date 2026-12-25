import { withWorkspaceRoute } from '@/app/api/_workspace';
import { agentUse } from '@/backend/services/flow/agentList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { json } from '../../_helpers';

/**
 * GET /api/flow/{id}/use
 * Who uses a flow (automations, other flows, Personas, programs outside
 * FLUJO) and its last chats, newest first.
 */
async function GET_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const { id } = await params;
  const use = await agentUse(id, assertLocalRequest(request, { strictLoopback: true }) === null);
  return use ? json(use, 200) : json({ error: `Flow "${id}" not found` }, 404);
}

export const GET = withWorkspaceRoute(GET_handler);
