import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { describeMachineChange, keepMachineChange, undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import type { MachineChangeActionAnswer } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ changeId: string }> };

/** GET /api/fleet/changes/[changeId] -> `MachineChangeDetail`: what differs between now and before the change. */
async function GET_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await describeMachineChange((await context.params).changeId));
  } catch (error) {
    return fleetFailure(error);
  }
}

/** POST /api/fleet/changes/[changeId] `MachineChangeActionRequest` -> `MachineChangeActionAnswer`: take the change back, or keep it. */
async function POST_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  try {
    const { changeId } = await context.params;
    if (typeof body.value.revision !== 'string' || !body.value.revision) {
      throw FleetError.of('INVALID_REQUEST', 'Send the revision of the change that was shown.');
    }
    let filesLeft: string[] | null = [];
    if (body.value.action === 'undo') filesLeft = await undoMachineChange(changeId, body.value.revision);
    else if (body.value.action === 'keep') {
      if (!await keepMachineChange(changeId, body.value.revision)) filesLeft = null;
    } else throw FleetError.of('INVALID_REQUEST', 'Say what to do with the change: "undo" or "keep".');
    return fleetAnswer(filesLeft === null ? { filesLeft: [], changed: true } : { filesLeft } satisfies MachineChangeActionAnswer);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
