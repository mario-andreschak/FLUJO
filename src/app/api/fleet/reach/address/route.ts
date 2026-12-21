import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { acceptManagerNotice } from '@/backend/services/fleet/addressNotices';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';

export const runtime = 'nodejs';

/**
 * Peer route (scope `operate`, reached through `/api/fleet/protocol/rpc`): the machine that manages this one says
 * where its provider reaches it now (`address`), how it set it to run (`power`: `{ mode, idleMinutes }`), or both.
 * An address is taken only when it answers as this machine; both then go on this machine's card. Answers what it took.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Taking what the managing machine says about this one', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"address" or "power"');
    return fleetAnswer(await acceptManagerNotice(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
