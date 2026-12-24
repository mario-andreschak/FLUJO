import { loadTrashItem } from '@/backend/services/trash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** Agents with memory and their tasks belong to this machine, like every address under /v1/personas. */
export function isKeptOnThisMachine(kind: string): boolean {
  return kind === 'persona' || kind === 'persona-task';
}

/** The refusal for a deleted thing this caller may not touch, by the same rules as before it was deleted. */
export async function refuseTrashChange(request: Request, id: string): Promise<Response | null> {
  const item = await loadTrashItem(id);
  if (!item) return Response.json({ error: 'Deleted item not found' }, { status: 404 });
  if (isKeptOnThisMachine(item.kind)) return assertLocalRequest(request);
  return item.kind === 'automation' && isPersonaControlledPlannedExecution(item.payload as PlannedExecution)
    ? assertLocalRequest(request, { strictLoopback: true })
    : null;
}
