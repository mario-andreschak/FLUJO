import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, guardWrite, readBody } from '@/backend/services/fleet/machineRoutes';
import { actOnMachines } from '@/backend/services/fleet/severalMachines';
import type { FleetMachinesActionRequest } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

/**
 * POST `FleetMachinesActionRequest` { machineIds, action: update | wake | sleep | disconnect } -> 200
 * `FleetMachinesActionResult` as soon as they are told; `disconnect` is done then, the others go on.
 */
async function POST_handler(request: Request): Promise<Response> {
  const refused = guardWrite(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readBody(request);
  if (!body.ok) return body.response;
  try {
    return fleetAnswer(await actOnMachines(body.value as Partial<FleetMachinesActionRequest> | null));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
