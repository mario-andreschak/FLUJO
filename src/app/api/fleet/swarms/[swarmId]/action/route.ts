import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetWriteDenied } from '@/app/api/fleet/_access';
import { actOnSwarm, validateSwarmAction } from '@/backend/services/fleet/swarmActions';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: a swarm is found in its own workspace on the machine that runs it.

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ swarmId: string }> };

/**
 * POST /api/fleet/swarms/[swarmId]/action `FleetSwarmActionRequest` -> `FleetSwarmActionResult`: pause, resume or
 * stop a swarm of the Fleet map, on this machine (an Ultrateam or a FACTORY fleet) or on a linked one.
 */
async function POST_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  try {
    const checked = validateSwarmAction((await context.params).swarmId, body.value);
    return fleetAnswer(await actOnSwarm(checked.swarmId, checked.request));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
