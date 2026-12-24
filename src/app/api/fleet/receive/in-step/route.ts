import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { receiveInStep } from '@/backend/services/fleet/receiveInStep';

export const runtime = 'nodejs';

/**
 * Peer route (reached through `/api/fleet/protocol/rpc`): a linked machine keeps this one in step (#1892). Needs the
 * `manage` scope; items with keys also need `logins`. Body `FleetInStepRequest`, answers `FleetInStepResult`: what
 * was changed or deleted here since that machine last sent it is left alone and named.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Receiving items kept in step', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"items"');
    return fleetAnswer(await receiveInStep(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
