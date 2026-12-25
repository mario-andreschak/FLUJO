import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetReadDenied } from '@/app/api/fleet/_access';
import { getFleetOverview } from '@/backend/services/fleet/overview';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

/**
 * GET /api/fleet: everything the Fleet page shows (`FleetOverview`): this machine, every linked machine with its
 * state, route and controls, provider accounts, swarms and recent events. It answers at once with what the machines
 * said last; those asked more than 30 seconds ago are asked again meanwhile, and the change stream tells `fleet` when
 * something is different. `?refresh=1` asks all of them now and waits, each for at most 10 seconds.
 */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await getFleetOverview({ ask: new URL(request.url).searchParams.get('refresh') === '1' }));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
