import { withWorkspaceRoute } from '@/app/api/_workspace';
import { factoryObservatoryConfigured, readFactoryObservatorySnapshot } from '@/backend/services/factory/observatorySnapshot';
import { listUltrateams } from '@/backend/services/ultrateam/teamStore';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** Local operator view; the FACTORY bearer never reaches browser code. */
async function GET_handler(request: Request): Promise<Response> {
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  if (new URL(request.url).searchParams.has('status')) {
    // Chat teams (#1706) run on FACTORY boards inside the workspace, so the view also shows without the settings.
    const chatTeams = (await listUltrateams().catch(() => [])).length;
    return Response.json({ configured: factoryObservatoryConfigured(), chatTeams }, { headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const snapshot = await readFactoryObservatorySnapshot();
    return Response.json(snapshot, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const code = error instanceof Error && error.message === 'FACTORY_NOT_CONFIGURED'
      ? 'FACTORY_NOT_CONFIGURED' : 'FACTORY_UNAVAILABLE';
    return Response.json({ error: code }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
