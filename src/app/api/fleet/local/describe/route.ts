import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetReadDenied } from '@/app/api/fleet/_access';
import { describeThisMachine } from '@/backend/services/fleet/overview';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

/**
 * GET /api/fleet/local/describe -> `FleetLocalDescription`: what this machine tells its linked machines about
 * itself (signed card, counts, names of models, agents, tool servers, chats, personas and meetings, swarms). Kept 15
 * seconds; `?refresh=1` reads it again now. Scope `read`.
 */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await describeThisMachine({ fresh: new URL(request.url).searchParams.get('refresh') === '1' }));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
