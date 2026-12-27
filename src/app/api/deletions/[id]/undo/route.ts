import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deletionSoon, undoDeletion } from '@/backend/services/trash/deletions';
import { FILE_RECORD_ID_RULE } from '@/shared/recordId';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { handsOf } from '../../addresses';

/**
 * POST /api/deletions/{id}/undo: ends a deletion where it is and brings back everything it deleted. The work goes on to
 * its end without the page. The answer comes at the end or after a moment, with how far it is in `undo`: the same request
 * again waits for the rest. A deletion this FLUJO never heard of does not begin any more.
 */
async function POST_handler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { id } = await params;
  if (!FILE_RECORD_ID_RULE.pattern.test(id)) return Response.json({ error: 'No deletion has this id.' }, { status: 400 });
  await undoDeletion(id, handsOf(request));
  return Response.json(await deletionSoon(id));
}

export const POST = withWorkspaceRoute(POST_handler);
