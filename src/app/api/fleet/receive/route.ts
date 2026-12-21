import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { receiveItems } from '@/backend/services/fleet/receive';

export const runtime = 'nodejs';

/**
 * Peer route (reached through `/api/fleet/protocol/rpc`): a linked machine copies items here (#1887). Needs the
 * `manage` scope; items with secrets and logins also need `logins`. Stored in the default workspace through this
 * FLUJO's own stores. Answers `FleetCopyResult`.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Receiving copied items', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"items"');
    return fleetAnswer(await receiveItems(principal, body));
  });
}

export const POST = withWorkspaceRoute(POST_handler);
