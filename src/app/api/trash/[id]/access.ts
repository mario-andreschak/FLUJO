import { loadTrashItem, withTrashMembers } from '@/backend/services/trash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { assertLocalRequest } from '@/utils/http/localRequest';

const KEPT_ON_THIS_MACHINE = new Set(['persona', 'persona-task', 'persona-draft', 'persona-role']);
const LOCAL_ONLY_KINDS = new Set(['mcp-server', 'package', ...KEPT_ON_THIS_MACHINE]);

/** Agents with memory, their tasks, drafts and templates belong to this machine, like every address under /v1/personas. */
export function isKeptOnThisMachine(kind: string): boolean {
  return KEPT_ON_THIS_MACHINE.has(kind);
}

/** The refusal for a deleted thing this caller may not touch, by the same rules as before it was deleted. */
export async function refuseTrashChange(request: Request, id: string): Promise<Response | null> {
  const item = await loadTrashItem(id);
  if (!item) return Response.json({ error: 'Deleted item not found' }, { status: 404 });
  const items = await withTrashMembers(item);
  if (items.some(({ kind, payload }) => kind === 'automation' && isPersonaControlledPlannedExecution(payload as PlannedExecution))) {
    return assertLocalRequest(request, { strictLoopback: true });
  }
  return items.some(({ kind }) => LOCAL_ONLY_KINDS.has(kind)) ? assertLocalRequest(request) : null;
}
