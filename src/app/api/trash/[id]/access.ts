import type { ClearedStarts } from '@/backend/services/scheduler/startLine';
import { loadTrashItem, withTrashMembers } from '@/backend/services/trash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

/** Agents with memory, their tasks, drafts and templates belong to this machine, like every address under /v1/personas. */
export function isKeptOnThisMachine(kind: string): boolean {
  return ['persona', 'persona-task', 'persona-draft', 'persona-role'].includes(kind);
}

const LOCAL_ONLY_KINDS = new Set(['mcp-server', 'outside-agent', 'package']);

/** The refusal for a deleted thing this caller may not touch, by the same rules as before it was deleted. */
export async function refuseTrashChange(request: Request, id: string): Promise<Response | null> {
  const item = await loadTrashItem(id);
  if (!item) return Response.json(refusal('trash-gone', 'Deleted item not found'), { status: 404 });
  const items = await withTrashMembers(item);
  const automations = items.flatMap(({ kind, payload }) => kind === 'automation' ? [payload as PlannedExecution]
    : kind === 'automation-starts' ? [(payload as ClearedStarts).execution] : []);
  if (automations.some(isPersonaControlledPlannedExecution)) {
    return assertLocalRequest(request, { strictLoopback: true });
  }
  return items.some(({ kind }) => isKeptOnThisMachine(kind) || LOCAL_ONLY_KINDS.has(kind)) ? assertLocalRequest(request) : null;
}
