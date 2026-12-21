import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createCloudMachine, machinesInfo } from '@/backend/services/fleet/machines';
import { fleetAnswer, fleetFailure, guardRead, guardWrite, readBody } from '@/backend/services/fleet/machineRoutes';
import type { FleetCreateMachineRequest, FleetCreateMachineResult } from '@/shared/types/fleet';

/**
 * Cloud machines (#1885). Owner only.
 *   GET   machines being made (and recently made), and the sizes each provider offers with their costs
 *   POST  { provider, accountId, name, size, region?, power, idleMinutes?, copy? } starts making one and answers
 *         202 { creationId } at once; progress arrives as `machine.step` fleet events
 */
async function GET_handler(request: Request): Promise<Response> {
  const refused = guardRead(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await machinesInfo());
  } catch (error) {
    return fleetFailure(error);
  }
}

async function POST_handler(request: Request): Promise<Response> {
  const refused = guardWrite(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readBody(request);
  if (!body.ok) return body.response;
  try {
    const result: FleetCreateMachineResult = await createCloudMachine(body.value as FleetCreateMachineRequest);
    return fleetAnswer(result, 202);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
