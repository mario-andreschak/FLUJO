import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { acceptToldAddress } from '@/backend/services/fleet/addressNotices';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';

export const runtime = 'nodejs';

/**
 * Peer route (scope `operate`, reached through `/api/fleet/protocol/rpc`): the machine that manages this one says
 * where its provider reaches it now (`{ address }`). Taken only when that address answers as this machine; it then
 * goes on this machine's card. Answers `{ address }`.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Taking this machine\'s provider address', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"address"');
    return fleetAnswer(await acceptToldAddress(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
