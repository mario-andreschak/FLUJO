import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { changeIntroductionSettings, introductionsView } from '@/backend/services/fleet/introductions';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: whether this FLUJO introduces its machines belongs to the installation, never to a workspace.

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/fleet/introductions -> `FleetIntroductionsView`: whether this FLUJO introduces its machines to each other. */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer(await introductionsView());
  } catch (error) {
    return fleetFailure(error);
  }
}

/** PATCH /api/fleet/introductions `{ enabled }` -> `FleetIntroductionsView`: switches introductions on or off here. */
async function PATCH_handler(request: Request): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  try {
    return fleetAnswer(await changeIntroductionSettings(body.value));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
