import { withWorkspaceRoute } from '@/app/api/_workspace';
import { checkAccount } from '@/backend/services/fleet/accounts';
import { fleetAnswer, fleetFailure, guardWrite } from '@/backend/services/fleet/machineRoutes';

/** POST checks a saved provider account again with the provider (#1886) and stores what it said. */
async function POST_handler(request: Request, { params }: { params: Promise<{ accountId: string }> }): Promise<Response> {
  const refused = await guardWrite(request);
  if (refused) return refused;
  const { accountId } = await params;
  try {
    return fleetAnswer({ account: await checkAccount(accountId) });
  } catch (error) {
    return fleetFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
