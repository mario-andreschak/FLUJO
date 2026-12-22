import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { accountViewsKeptFresh, saveAccount } from '@/backend/services/fleet/accounts';
import { fleetAnswer, fleetFailure, guardRead, guardWrite, readBody } from '@/backend/services/fleet/machineRoutes';
import type { FleetAccountRequest, FleetAccountsInfo } from '@/shared/types/fleet';

/**
 * Provider accounts for Fleet (#1886). Owner only; keys never reach the browser.
 *   GET   the linked accounts (identity, balance, last check); a stale reading is read again in the background
 *   POST  { provider, label?, secret } checks the key with the provider, then saves it
 */
async function GET_handler(request: Request): Promise<Response> {
  const refused = guardRead(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const info: FleetAccountsInfo = { accounts: await accountViewsKeptFresh() };
    return fleetAnswer(info);
  } catch (error) {
    return fleetFailure(error);
  }
}

async function POST_handler(request: Request): Promise<Response> {
  const refused = guardWrite(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readBody(request);
  if (!body.ok) return body.response;
  try {
    return fleetAnswer({ account: await saveAccount(body.value as FleetAccountRequest) }, 201);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
