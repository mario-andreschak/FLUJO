import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { forgetIntroduced } from '@/backend/services/fleet/introductions';
import { forgetFleetDescriptions } from '@/backend/services/fleet/overview';

export const runtime = 'nodejs';

/**
 * Peer route (scope `manage`, reached through `/api/fleet/protocol/rpc`): the FLUJO that introduced a machine here
 * removed it. `FleetIntroductionForgetRequest {machineId, gone?}` -> `FleetIntroductionForgetResult`; only a link that
 * FLUJO introduced is removed.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Forgetting a machine the introducing FLUJO removed', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"machineId"');
    const result = await forgetIntroduced(principal, body);
    if (result.forgotten && typeof body.machineId === 'string') forgetFleetDescriptions(body.machineId);
    return fleetAnswer(result);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
