import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deleteAccount } from '@/backend/services/fleet/accounts';
import { fleetAnswer, fleetFailure, guardWrite } from '@/backend/services/fleet/machineRoutes';

/** DELETE forgets a provider account (#1886); refused while machines made with it still exist. */
async function DELETE_handler(request: Request, { params }: { params: Promise<{ accountId: string }> }): Promise<Response> {
  const refused = await guardWrite(request);
  if (refused) return refused;
  const { accountId } = await params;
  try {
    await deleteAccount(accountId);
    return fleetAnswer({ ok: true });
  } catch (error) {
    return fleetFailure(error);
  }
}

export const DELETE = withWorkspaceRoute(DELETE_handler);
