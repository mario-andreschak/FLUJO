import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { fingerprint, getThisMachine, renameThisMachine } from '@/backend/services/fleet/identity';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { announceOwnName } from '@/backend/services/fleet/introductions';
import type { FleetThisMachine, SignedFleetMachineCard } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: the machine identity belongs to the installation, never to a workspace.

export const dynamic = 'force-dynamic';

const view = (signed: SignedFleetMachineCard): FleetThisMachine => ({ ...signed, fingerprint: fingerprint(signed.card.publicKey) });

/** GET /api/fleet/this -> `FleetThisMachine`: this machine's signed card and its four words. */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(view(await getThisMachine()));
  } catch (error) {
    return fleetFailure(error);
  }
}

/**
 * PATCH /api/fleet/this `{ name }` -> `FleetThisMachine`: the name other machines see. A FLUJO that may change this
 * machine (scope `manage`) sends the name the person gave it there. Every linked machine gets the new card, and the
 * activity says who named it.
 */
async function PATCH_handler(request: Request): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  try {
    if (typeof body.value.name !== 'string') throw FleetError.of('INVALID_REQUEST', 'Send the new name as text.');
    const renamed = view(await renameThisMachine(body.value.name));
    await announceOwnName(renamed.card.name, await readFleetPrincipal(request));
    return fleetAnswer(renamed);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
