import { loadTrashItem } from '@/backend/services/trash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** The refusal for a deleted thing this caller may not touch, by the same rules as before it was deleted. */
export async function refuseTrashChange(request: Request, id: string): Promise<Response | null> {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const item = await loadTrashItem(id);
  if (!item) return Response.json({ error: 'Deleted item not found' }, { status: 404 });
  return item.kind === 'automation' && isPersonaControlledPlannedExecution(item.payload as PlannedExecution)
    ? assertLocalRequest(request, { strictLoopback: true })
    : null;
}
