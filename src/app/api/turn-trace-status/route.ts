import { withWorkspaceRoute } from '@/app/api/_workspace';
import { getTurnTraceStatus } from '@/backend/execution/flow/turnTrace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

async function GET_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  return Response.json(getTurnTraceStatus(), { headers: { 'Cache-Control': 'no-store' } });
}

export const GET = withWorkspaceRoute(GET_handler);
