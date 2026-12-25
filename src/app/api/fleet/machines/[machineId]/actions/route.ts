import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { forgetFailedAction, machineAction } from '@/backend/services/fleet/machines';
import { fleetAnswer, fleetFailure, guardWrite, readBody } from '@/backend/services/fleet/machineRoutes';
import type { FleetMachineAction } from '@/shared/types/fleet';

/**
 * POST { action: wake | sleep | restart | resize {size} | set-power {power, idleMinutes?} | delete } on a machine Fleet
 * made (#1885). Answers `FleetMachineActionResult` when the provider has done it.
 */
async function POST_handler(request: Request, { params }: { params: Promise<{ machineId: string }> }): Promise<Response> {
  const refused = guardWrite(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readBody(request);
  if (!body.ok) return body.response;
  const { machineId } = await params;
  try {
    return fleetAnswer(await machineAction(machineId, body.value as FleetMachineAction));
  } catch (error) {
    return fleetFailure(error);
  }
}

/** DELETE -> 204: the person has seen why the last action did not work, so no page shows it any more. */
async function DELETE_handler(request: Request, { params }: { params: Promise<{ machineId: string }> }): Promise<Response> {
  const refused = guardWrite(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  forgetFailedAction((await params).machineId);
  return new Response(null, { status: 204 });
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
