import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetOpenAiRoute } from '@/backend/services/fleet/answers';
import { FleetError } from '@/backend/services/fleet/errors';
import { assertRelayTokenHeld } from '@/backend/services/fleet/relayHolders';
import { relay } from '@/backend/services/fleet/use';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string; responseId: string }> };

const RESPONSE_ID = /^resp_[A-Za-z0-9_-]{1,128}$/;

/**
 * Stop of a Fleet model while the linked machine waits for this one (#1954): cancels the response that machine keeps
 * for this chat's tool results or approval, so the run there stops too. Same rights as the model relay.
 */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  return fleetOpenAiRoute('Stopping a run on another machine', async () => {
    const { machineId: rawMachineId, responseId } = await params;
    const machineId = checkMachineId(rawMachineId);
    if (!RESPONSE_ID.test(responseId)) throw FleetError.of('INVALID_REQUEST', 'That is not a response id.');
    await assertRelayTokenHeld(request, machineId, { kind: 'model' });
    return relay(machineId, request, `/v1/responses/${responseId}/cancel`);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
