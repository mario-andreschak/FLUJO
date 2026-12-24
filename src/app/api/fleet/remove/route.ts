import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { removeHere, validateRemoveRequest } from '@/backend/services/fleet/remove';

export const runtime = 'nodejs';

/**
 * Peer route (reached through `/api/fleet/protocol/rpc`): an agent on a linked machine deletes an agent, an app or an
 * AI model here (#1917). Needs the `manage` scope; the change can be taken back on the Fleet page.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Deleting for a linked machine', async () => {
    const principal = await readFleetPrincipal(request);
    return fleetAnswer(await removeHere(principal, validateRemoveRequest(await readFleetBody(request, '"kind" and "name"'))));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
