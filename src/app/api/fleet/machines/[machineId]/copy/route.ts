import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { copyToMachine, validateCopyRequest } from '@/backend/services/fleet/copy';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * Copy models, tool servers, agents, settings and logins of the selected workspace to a linked machine (#1887).
 * Body: `FleetCopyRequest`. Answers `FleetCopyResult` with one result per item; what a picked agent or model needs
 * is added and named (`neededBy`). Only the owner's own page (JSON with `X-Flujo-Owner-Action: 1`) may copy, and the
 * agents of this FLUJO through `fleet_copy` (#1917): with `agent`, keys leave only after the person's yes in the chat.
 */
async function POST_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Copying to a machine', async () => {
    const machineId = checkMachineId((await params).machineId);
    const body = validateCopyRequest(await readFleetBody(request, '"items" and "withSecrets"'));
    return fleetAnswer(await copyToMachine(machineId, body, request.signal));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
