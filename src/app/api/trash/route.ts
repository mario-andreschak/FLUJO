import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listTrash } from '@/backend/services/trash';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import type { NextRequest } from 'next/server';
import { isKeptOnThisMachine } from './[id]/access';

/**
 * GET /api/trash?kind=automation: what was deleted and can still be restored, newest first.
 * With `parentId`, what belonged to one thing, like the tasks of one agent with memory.
 */
async function GET_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const kind = request.nextUrl.searchParams.get('kind')?.trim() || undefined;
  const entries = await listTrash({ kind, parentId: request.nextUrl.searchParams.get('parentId')?.trim() || undefined });
  return Response.json(assertLocalRequest(request) ? entries.filter(entry => !isKeptOnThisMachine(entry.kind)) : entries);
}

export const GET = withWorkspaceRoute(GET_handler);
