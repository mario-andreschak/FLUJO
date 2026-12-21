import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetOpenAiRoute } from '@/backend/services/fleet/answers';
import { assertRelayTokenHeld } from '@/backend/services/fleet/relayHolders';
import { relay } from '@/backend/services/fleet/use';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/** Model relay (#1884): the models and agents of a linked machine, from its `/v1/models` (scope `models`). */
async function GET_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  return fleetOpenAiRoute('Listing another machine\'s models', async () => {
    const machineId = checkMachineId((await params).machineId);
    await assertRelayTokenHeld(request, machineId, { kind: 'model' });
    return relay(machineId, request, '/v1/models');
  });
}

export const GET = withWorkspaceRoute(GET_handler);
