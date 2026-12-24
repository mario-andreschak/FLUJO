import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { checkMachineId, fleetAnswer, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { changeKeepInStep, keepInStepView } from '@/backend/services/fleet/inStepChoices';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Params = { params: Promise<{ machineId: string }> };

/** What of the selected workspace is kept in step on a linked machine (#1892). Answers `FleetKeepInStepView`. */
async function GET_handler(request: Request, { params }: Params) {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Reading what is kept in step', async () => fleetAnswer(await keepInStepView(checkMachineId((await params).machineId))));
}

/** Body `FleetKeepInStepChange`: what to keep in step, whether keys go along, and what to replace there anyway. */
async function PATCH_handler(request: Request, { params }: Params) {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Changing what is kept in step', async () => {
    const machineId = checkMachineId((await params).machineId);
    return fleetAnswer(await changeKeepInStep(machineId, await readFleetBody(request, '"kinds", "withKeys" or "replace"')));
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
