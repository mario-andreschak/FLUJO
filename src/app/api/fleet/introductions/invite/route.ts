import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { offerIntroductionInvite } from '@/backend/services/fleet/introductions';

export const runtime = 'nodejs';

/**
 * Peer route (scope `manage`, reached through `/api/fleet/protocol/rpc`): a FLUJO that may change this machine
 * introduces it to another of its machines. `FleetIntroductionInviteRequest {forMachineId}` -> `FleetIntroductionAnswer`
 * with a one-time invite only that machine can use (or why there is none).
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Making an invite for an introduction', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"forMachineId"');
    return fleetAnswer(await offerIntroductionInvite(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
