import { withWorkspaceRoute } from '@/app/api/_workspace';
import { factoryFleetsConfigured, readFactoryFleets } from '@/backend/services/factory/fleetsSnapshot';
import { factoryObservatoryConfigured, readFactoryObservatorySnapshot } from '@/backend/services/factory/observatorySnapshot';
import { listUltrateams } from '@/backend/services/ultrateam/teamStore';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

const NO_STORE = { 'Cache-Control': 'no-store' };

function unavailable(error: unknown): Response {
  const code = error instanceof Error && error.message === 'FACTORY_NOT_CONFIGURED' ? 'FACTORY_NOT_CONFIGURED' : 'FACTORY_UNAVAILABLE';
  return Response.json({ error: code }, { status: 503, headers: NO_STORE });
}

/**
 * Local operator view; the FACTORY bearers never reach browser code. Read only. Besides a loopback request it also
 * answers one that came through the owner's sign-in proxy (`ownerGate`, see hasOwnerGateProof), so a FLUJO kept in
 * localhost mode on a server can show its swarm to its signed-in owner.
 *   ?status  whether there is anything to show (settings, chat teams, fleets)
 *   ?fleets  the cloud-lite fleets (FACTORY_FLEETS_URL / FACTORY_FLEETS_TOKEN)
 *   (none)   the one configured FACTORY (FACTORY_OBSERVATORY_URL / _ID / _TOKEN)
 */
async function GET_handler(request: Request): Promise<Response> {
  const notLocal = assertLocalRequest(request, { strictLoopback: true, ownerGate: true });
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const query = new URL(request.url).searchParams;
  if (query.has('status')) {
    // Chat teams (#1706) run on FACTORY boards inside the workspace, so the view also shows without the settings.
    const chatTeams = (await listUltrateams().catch(() => [])).length;
    return Response.json({ configured: factoryObservatoryConfigured(), chatTeams, fleets: factoryFleetsConfigured() }, { headers: NO_STORE });
  }
  if (query.has('fleets')) {
    try { return Response.json(await readFactoryFleets(), { headers: NO_STORE }); } catch (error) { return unavailable(error); }
  }
  try {
    const snapshot = await readFactoryObservatorySnapshot();
    return Response.json(snapshot, { headers: NO_STORE });
  } catch (error) {
    return unavailable(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
