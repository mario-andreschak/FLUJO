import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { undoDeletion } from '@/backend/services/trash/deletions';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { restoreFor } from '../../addresses';

/**
 * POST /api/deletions/{id}/undo: ends a deletion where it is and brings back everything it deleted. `trashIds` names it
 * for a FLUJO that has started anew since. `failed` says why something could not come back.
 */
async function POST_handler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { trashIds } = (await readJsonBodyOr(request, null) ?? {}) as { trashIds?: unknown };
  const known = Array.isArray(trashIds) ? trashIds.filter((id): id is string => typeof id === 'string') : [];
  return Response.json({ failed: await undoDeletion((await params).id, known, restoreFor(request)) });
}

export const POST = withWorkspaceRoute(POST_handler);
