import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetWriteDenied } from '@/app/api/fleet/_access';
import { connectAgain, forgetDisconnected } from '@/backend/services/fleet/links';
import { forgetFleetDescriptions } from '@/backend/services/fleet/overview';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet links belong to the installation, never to a workspace.

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ machineId: string }> };

async function change(request: Request, { params }: RouteContext, act: (machineId: string) => Promise<unknown>): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const { machineId } = await params;
    await act(machineId);
    forgetFleetDescriptions(machineId);
    return fleetAnswer({ ok: true });
  } catch (error) {
    return fleetFailure(error);
  }
}

/**
 * POST /api/fleet/links/deleted/[machineId]: connects a disconnected machine again, without an invitation. Refused when
 * that machine does not want to; one that is away is asked once it is back.
 */
const POST_handler = (request: Request, context: RouteContext) => change(request, context, connectAgain);

/** DELETE /api/fleet/links/deleted/[machineId]: from now on it needs an invitation. */
const DELETE_handler = (request: Request, context: RouteContext) => change(request, context, forgetDisconnected);

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
