import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetWriteDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { isMachineId } from '@/backend/services/fleet/identity';
import { openMachine } from '@/backend/services/fleet/open';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: opens another FLUJO of the installation's fleet, never workspace data here.

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ machineId: string }> };

/**
 * POST /api/fleet/machines/[machineId]/open -> `FleetOpenResult`: the address of a view of that FLUJO on
 * `http://<machineId>.localhost:<port>/`, with a one-time ticket (2 minutes). Needs the "impersonate" scope there.
 */
async function POST_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const { machineId } = await context.params;
    if (!isMachineId(machineId)) throw FleetError.of('INVALID_REQUEST', 'That is not a machine id.', { detail: String(machineId).slice(0, 80) });
    return fleetAnswer(await openMachine(machineId));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
