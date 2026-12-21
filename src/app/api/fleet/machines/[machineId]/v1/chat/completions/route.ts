import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetOpenAiRoute } from '@/backend/services/fleet/answers';
import { assertRelayToken } from '@/backend/services/fleet/relayTokens';
import { relay } from '@/backend/services/fleet/use';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * Model relay (#1884): a model created by "use here" calls this like any OpenAI-compatible endpoint. The request
 * goes unchanged to the linked machine's `/v1/chat/completions` (scope `models`); a streamed answer streams back
 * as it is produced.
 */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  return fleetOpenAiRoute('Relaying a chat to another machine', async () => {
    const machineId = checkMachineId((await params).machineId);
    await assertRelayToken(request, machineId);
    return relay(machineId, request, '/v1/chat/completions');
  });
}

export const POST = withWorkspaceRoute(POST_handler);
