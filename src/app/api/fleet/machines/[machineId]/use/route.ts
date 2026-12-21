import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { makeUsableHere, validateUseRequest } from '@/backend/services/fleet/use';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * "Use here" (#1884): `{kind: 'model'|'agent'|'tool-server', id}` makes another machine's model, agent or tool
 * server usable in the selected workspace. Answers `FleetUseResult`.
 */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Using another machine\'s model or tool server', async () => {
    const machineId = checkMachineId((await params).machineId);
    const body = validateUseRequest(await readFleetBody(request, '"kind" and "id"'));
    return fleetAnswer(await makeUsableHere(machineId, body), 201);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
