import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { FleetError } from '@/backend/services/fleet/errors';
import { checkTeamId, teamOn } from '@/backend/services/fleet/remoteWork';
import type { FleetTeamAction } from '@/shared/types/fleet';

export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string; teamId: string }> };

/** A team on a linked machine as its card shows it (#1890, `fleet_team` with action `status`). */
async function GET_handler(_request: Request, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Reading a team on another machine', async () => {
    const { machineId, teamId } = await params;
    return fleetAnswer(await teamOn(checkMachineId(machineId), checkTeamId(teamId), 'status'));
  });
}

/** `{action: 'message', text}`, `{action: 'pause' | 'resume' | 'stop'}` for a team on a linked machine. */
async function PATCH_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Changing a team on another machine', async () => {
    const { machineId, teamId } = await params;
    const body = await readFleetBody(request, '"action" (message, pause, resume or stop)');
    const action = body.action;
    if (action !== 'message' && action !== 'pause' && action !== 'resume' && action !== 'stop') {
      throw FleetError.of('INVALID_REQUEST', 'The action must be message, pause, resume or stop.');
    }
    const text = typeof body.text === 'string' ? body.text : undefined;
    return fleetAnswer(await teamOn(checkMachineId(machineId), checkTeamId(teamId), action satisfies FleetTeamAction, text));
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
