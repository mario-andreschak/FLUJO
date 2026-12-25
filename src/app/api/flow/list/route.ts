import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listAgents } from '@/backend/services/flow/agentList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { json } from '../_helpers';

/**
 * GET /api/flow/list
 * What a list shows of every flow: name, description, folder, star, AI models,
 * when it was last used and whether it works or waits for the person now.
 */
async function GET_handler(request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  return json(await listAgents(assertLocalRequest(request, { strictLoopback: true }) === null), 200);
}

export const GET = withWorkspaceRoute(GET_handler);
