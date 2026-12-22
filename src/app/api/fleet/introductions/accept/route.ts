import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { acceptIntroduction } from '@/backend/services/fleet/introductions';

export const runtime = 'nodejs';

/**
 * Peer route (scope `manage`, reached through `/api/fleet/protocol/rpc`): a FLUJO that may change this machine has it
 * link directly with another of its machines. `FleetIntroductionAcceptRequest {invite, addresses?}` ->
 * `FleetIntroductionAnswer` (`linked`, `already`, `declined` or `unreachable` with the problem).
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Linking with an introduced machine', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"invite"');
    return fleetAnswer(await acceptIntroduction(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
