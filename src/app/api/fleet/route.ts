import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetReadDenied } from '@/app/api/fleet/_access';
import { getFleetOverview } from '@/backend/services/fleet/overview';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

/**
 * GET /api/fleet: everything the Fleet page shows (`FleetOverview`): this machine, every linked machine with its
 * state, route and controls, provider accounts, swarms and recent events. Linked machines are read in parallel,
 * each for at most 10 seconds, and kept 30 seconds; `?refresh=1` reads them again now.
 */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await getFleetOverview({ force: new URL(request.url).searchParams.get('refresh') === '1' }));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
