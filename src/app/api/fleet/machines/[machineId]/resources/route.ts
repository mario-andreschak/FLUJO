import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetReadDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { isMachineId, thisMachineId } from '@/backend/services/fleet/identity';
import { describeThisMachine, remoteResources } from '@/backend/services/fleet/overview';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ machineId: string }> };

/**
 * GET /api/fleet/machines/[machineId]/resources -> `FleetRemoteResources`: the models, agents, tool servers, chats,
 * personas and meetings a machine offers (names only), read through the link now. A sleeping machine is woken, unless
 * the page only looks again (`?wake=0`).
 */
async function GET_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const { machineId } = await context.params;
    if (!isMachineId(machineId)) throw FleetError.of('INVALID_REQUEST', 'That is not a machine id.', { detail: String(machineId).slice(0, 80) });
    if (machineId === await thisMachineId()) return fleetAnswer((await describeThisMachine()).resources);
    return fleetAnswer(await remoteResources(machineId, { background: new URL(request.url).searchParams.get('wake') === '0' }));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
