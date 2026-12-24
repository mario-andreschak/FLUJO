import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { acceptPeerCard, reachCardAnswer } from '@/backend/services/fleet/addressNotices';
import { fleetAnswer, fleetRoute, MACHINE_ID, readFleetBody } from '@/backend/services/fleet/answers';
import { FleetError } from '@/backend/services/fleet/errors';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';

export const runtime = 'nodejs';

/**
 * Peer route (scope `read`, reached through `/api/fleet/protocol/rpc`). GET answers `FleetReachCardAnswer`: this
 * machine's signed card and, for `?machineId=`, the addresses it knows for that machine (hints the caller checks).
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Answering where a machine can be reached', async () => {
    const principal = await readFleetPrincipal(request);
    if (!principal || !(principal.scopes.includes('read') || principal.scopes.includes('impersonate'))) {
      throw FleetError.of('SCOPE_DENIED', 'Only a connected machine that may see what this one has can ask this.');
    }
    const machineId = new URL(request.url).searchParams.get('machineId');
    if (machineId !== null && !MACHINE_ID.test(machineId)) throw FleetError.of('INVALID_REQUEST', 'machineId is not a machine id.');
    return fleetAnswer(await reachCardAnswer(machineId));
  });
}

/** POST `SignedFleetMachineCard` -> `FleetReachCardNoticeResult`: the calling machine's new card (its own only). */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Taking a linked machine\'s new addresses', async () => {
    const principal = await readFleetPrincipal(request);
    const body = await readFleetBody(request, '"card" and "signature"');
    return fleetAnswer(await acceptPeerCard(principal, body));
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
