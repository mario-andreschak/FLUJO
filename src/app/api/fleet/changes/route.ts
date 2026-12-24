import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetReadDenied } from '@/app/api/fleet/_access';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

/** GET /api/fleet/changes -> `{ changes: MachineChangeView[] }`: what linked machines' work changed in this workspace. */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer({ changes: await listMachineChanges() });
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
