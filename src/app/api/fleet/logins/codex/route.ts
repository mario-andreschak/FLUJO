import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { receiveLoginPush } from '@/backend/services/fleet/loginRoaming';

export const runtime = 'nodejs';

/**
 * Peer route (scope `logins`): a machine that shares this FLUJO's Codex login sends the login it holds. Only a
 * newer login is kept; when this machine's own is newer it is sent back (`FleetLoginPushResult`).
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Receiving a Codex login', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"login" and "auth"');
    return fleetAnswer(await receiveLoginPush(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
