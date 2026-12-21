import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetFailure, fleetReadDenied } from '@/app/api/fleet/_access';
import { copyableSettings } from '@/backend/services/fleet/copy';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

/**
 * GET /api/fleet/copyable-settings -> `FleetCopyableSettings`: the settings of the selected workspace that the Fleet
 * page offers to copy to another machine (the allow-list in `copyRules.ts`, only those with a value here).
 */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await copyableSettings());
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
