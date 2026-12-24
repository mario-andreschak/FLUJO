import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { askMachine, validateAsk } from '@/backend/services/fleet/remoteWork';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * Ask an agent or model on a linked machine and wait for the answer (#1890, the `fleet_ask` tool).
 * Body: `FleetAskRequest`; answers `FleetAskResult` with the conversation id to continue it. Only the owner's own
 * page or tools (JSON with `X-Flujo-Owner-Action: 1`) may ask.
 */
async function POST_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Asking another machine', async () => {
    const machineId = checkMachineId((await params).machineId);
    const body = validateAsk(await readFleetBody(request, '"message" and an "agent" or "model"'));
    return fleetAnswer(await askMachine(machineId, body, request.signal));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
