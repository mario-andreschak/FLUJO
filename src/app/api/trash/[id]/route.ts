import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deleteTrashItemForGood } from '@/backend/services/trash';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import type { NextRequest } from 'next/server';
import { refuseTrashChange } from './access';

/** DELETE /api/trash/{id}: deletes it for good, with everything that was kept for it. */
async function DELETE_handler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const { id } = await params;
  const refused = await refuseTrashChange(request, id);
  if (refused) return refused;
  await deleteTrashItemForGood(id);
  return Response.json({ deleted: true });
}

export const DELETE = withWorkspaceRoute(DELETE_handler);
