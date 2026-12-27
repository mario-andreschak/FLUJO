import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { changeTeamOn, checkTeamId, checkTeamWorkspace, readTeamOn, validateTeamChange } from '@/backend/services/fleet/remoteWork';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string; teamId: string }> };

/**
 * A team on a linked machine as its card shows it (#1890, `fleet_team` with action `status`, the team view).
 * `?teamWorkspace=` names the team's workspace on that machine; left out, that machine's default workspace.
 * `?changesOf=<taskId>` adds to that task everything that was changed about it, and what was handed in for it;
 * with `&file=<path>` only this file of it, whole.
 */
async function GET_handler(request: Request, { params }: Params) {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Reading a team on another machine', async () => {
    const { machineId, teamId } = await params;
    const { searchParams } = new URL(request.url);
    const workspace = checkTeamWorkspace(searchParams.get('teamWorkspace'));
    return fleetAnswer(await readTeamOn(checkMachineId(machineId), checkTeamId(teamId), workspace, searchParams.get('changesOf') ?? undefined, searchParams.get('file') ?? undefined));
  });
}

/**
 * A change to a team on a linked machine, with the same bodies as `PATCH /api/ultrateam/[teamId]` there
 * (`FleetTeamChangeRequest`: message, add-task, change-task, pause, resume, stop, add-member, set-member, replace-member,
 * retire-member, stop-member). Answers the team as it is now. Only the owner's own page or tools may change it.
 */
async function PATCH_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Changing a team on another machine', async () => {
    const { machineId, teamId } = await params;
    const workspace = checkTeamWorkspace(new URL(request.url).searchParams.get('teamWorkspace'));
    const change = validateTeamChange(await readFleetBody(request, '"action"'));
    return fleetAnswer(await changeTeamOn(checkMachineId(machineId), checkTeamId(teamId), change, workspace));
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
