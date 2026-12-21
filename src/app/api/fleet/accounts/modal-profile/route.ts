import { withWorkspaceRoute } from '@/app/api/_workspace';
import { importModalProfile, modalProfileOffer } from '@/backend/services/fleet/accounts';
import { fleetAnswer, fleetFailure, guardRead, guardWrite } from '@/backend/services/fleet/machineRoutes';
import type { FleetModalProfileOffer } from '@/shared/types/fleet';

/**
 * The Modal login on this computer (`MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET`, or the active `~/.modal.toml` profile).
 *   GET   whether one exists and its workspace; the token itself never leaves the server
 *   POST  imports it as a provider account, only when the person asked for it
 */
async function GET_handler(request: Request): Promise<Response> {
  const refused = await guardRead(request);
  if (refused) return refused;
  try {
    const offer: FleetModalProfileOffer = await modalProfileOffer();
    return fleetAnswer(offer);
  } catch (error) {
    return fleetFailure(error);
  }
}

async function POST_handler(request: Request): Promise<Response> {
  const refused = await guardWrite(request);
  if (refused) return refused;
  try {
    return fleetAnswer({ account: await importModalProfile() }, 201);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
