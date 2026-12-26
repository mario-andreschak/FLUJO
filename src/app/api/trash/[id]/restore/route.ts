import { withWorkspaceRoute } from '@/app/api/_workspace';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import type { NextRequest } from 'next/server';
import { refuseTrashChange } from '../access';
import { refusal } from '@/shared/refusal';

/** POST /api/trash/{id}/restore: brings a deleted thing back. */
async function POST_handler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const { id } = await params;
  const refused = await refuseTrashChange(request, id);
  if (refused) return refused;
  const item = await restoreDeletedEntity(id);
  return item
    ? Response.json({ restored: true, item })
    : Response.json(refusal('trash-gone', 'Deleted item not found'), { status: 404 });
}

export const POST = withWorkspaceRoute(POST_handler);
