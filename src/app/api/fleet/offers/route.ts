import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute } from '@/backend/services/fleet/answers';
import { FleetError } from '@/backend/services/fleet/errors';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { localOffers } from '@/backend/services/fleet/offers';

export const runtime = 'nodejs';

/**
 * Peer route (scope `read`): what this machine offers to a linked machine — its models and agents under the names
 * this machine's OpenAI-style API answers to, and its tool servers. Names only (`FleetOffers`).
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Listing what this machine offers', async () => {
    const principal = await readFleetPrincipal(request);
    if (!principal?.scopes.includes('read')) {
      throw FleetError.of('SCOPE_DENIED', 'Only a connected machine that may see what this one has can see what this machine offers.');
    }
    return fleetAnswer(await localOffers(principal.scopes));
  });
}

export const GET = withWorkspaceRoute(GET_handler);
