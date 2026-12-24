import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { removeFromMachine, validateRemoveRequest } from '@/backend/services/fleet/remove';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * Delete an agent, an app or an AI model on a linked machine (#1917), for the tool `fleet_remove`. Body:
 * `FleetRemoveRequest`; what still uses it lets go of it and is named in the answer (`FleetRemoveResult.usedBy`).
 */
async function POST_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Deleting on a machine', async () => {
    const machineId = checkMachineId((await params).machineId);
    return fleetAnswer(await removeFromMachine(machineId, validateRemoveRequest(await readFleetBody(request, '"kind" and "name"'))));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
