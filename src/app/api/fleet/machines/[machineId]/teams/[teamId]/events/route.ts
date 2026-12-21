import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetReadDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute } from '@/backend/services/fleet/answers';
import { checkTeamId, checkTeamWorkspace, teamEventsOn } from '@/backend/services/fleet/remoteWork';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string; teamId: string }> };

/**
 * A page of the board events of a team on a linked machine, for the team view's Messages and Graph tabs: that
 * machine's `GET /api/ultrateam/[teamId]/events` with the same `after` and `limit` (scope `read` there).
 * `?teamWorkspace=` names the team's workspace on that machine.
 */
async function GET_handler(request: Request, { params }: Params) {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Reading a team\'s events on another machine', async () => {
    const { machineId, teamId } = await params;
    const search = new URL(request.url).searchParams;
    const workspace = checkTeamWorkspace(search.get('teamWorkspace'));
    return fleetAnswer(await teamEventsOn(checkMachineId(machineId), checkTeamId(teamId), { after: search.get('after'), limit: search.get('limit') }, workspace));
  });
}

export const GET = withWorkspaceRoute(GET_handler);
