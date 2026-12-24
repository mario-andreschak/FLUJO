import { loadTrashItem, withTrashChildren } from '@/backend/services/trash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { assertLocalRequest } from '@/utils/http/localRequest';

const LOCAL_ONLY_KINDS = new Set(['mcp-server', 'package']);

/** The refusal for a deleted thing this caller may not touch, by the same rules as before it was deleted. */
export async function refuseTrashChange(request: Request, id: string): Promise<Response | null> {
  const item = await loadTrashItem(id);
  if (!item) return Response.json({ error: 'Deleted item not found' }, { status: 404 });
  const items = await withTrashChildren(item);
  if (items.some(({ kind, payload }) => kind === 'automation' && isPersonaControlledPlannedExecution(payload as PlannedExecution))) {
    return assertLocalRequest(request, { strictLoopback: true });
  }
  return items.some(({ kind }) => LOCAL_ONLY_KINDS.has(kind)) ? assertLocalRequest(request) : null;
}
