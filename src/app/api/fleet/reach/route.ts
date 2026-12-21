import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { changeReachSettings, reachView } from '@/backend/services/fleet/reach';
import { parseReachPatch } from '@/backend/services/fleet/reachStore';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: how other FLUJOs reach this one belongs to the installation, never to a workspace.

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/fleet/reach -> `FleetReachView`: the reach settings and what runs now (listener, Tailscale, tunnel). */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await reachView());
  } catch (error) {
    return fleetFailure(error);
  }
}

/** PATCH /api/fleet/reach `FleetReachPatch` -> `FleetReachView`: saves the change and applies it at once. */
async function PATCH_handler(request: Request): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  try {
    return fleetAnswer(await changeReachSettings(parseReachPatch(body.value)));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
