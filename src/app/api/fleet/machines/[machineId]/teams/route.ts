import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { startTeamOn, validateTeamStart } from '@/backend/services/fleet/remoteWork';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/** Start an Ultrateam on a linked machine (#1890, the `fleet_start_team` tool). Body: `FleetTeamStartRequest`. */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Starting a team on another machine', async () => {
    const machineId = checkMachineId((await params).machineId);
    const body = validateTeamStart(await readFleetBody(request, '"goal" and "members"'));
    return fleetAnswer(await startTeamOn(machineId, body), 201);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
