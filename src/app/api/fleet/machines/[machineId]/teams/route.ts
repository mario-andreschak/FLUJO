import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { startTeamOn, validateTeamStart } from '@/backend/services/fleet/remoteWork';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/**
 * Start an Ultrateam on a linked machine (#1890, the `fleet_start_team` tool). Body: `FleetTeamStartRequest`. Only
 * the owner's own page or tools (JSON with `X-Flujo-Owner-Action: 1`) may start one.
 */
async function POST_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Starting a team on another machine', async () => {
    const machineId = checkMachineId((await params).machineId);
    const body = validateTeamStart(await readFleetBody(request, '"goal" and "members"'));
    return fleetAnswer(await startTeamOn(machineId, body), 201);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
