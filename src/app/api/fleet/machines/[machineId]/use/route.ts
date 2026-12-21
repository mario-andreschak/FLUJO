import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { makeUsableHere, validateUseRequest } from '@/backend/services/fleet/use';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * "Use here" (#1884): `{kind: 'model'|'agent'|'tool-server', id}` makes another machine's model, agent or tool
 * server usable in the selected workspace. Answers `FleetUseResult`. Only the owner's own page (JSON with
 * `X-Flujo-Owner-Action: 1`) may add one.
 */
async function POST_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Using another machine\'s model or tool server', async () => {
    const machineId = checkMachineId((await params).machineId);
    const body = validateUseRequest(await readFleetBody(request, '"kind" and "id"'));
    return fleetAnswer(await makeUsableHere(machineId, body), 201);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
