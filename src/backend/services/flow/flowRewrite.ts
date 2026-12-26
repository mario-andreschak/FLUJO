import { flowService } from '@/backend/services/flow';
import { recordChange, type SharedEditor } from '@/backend/services/sharedItems/guard';
import type { Flow } from '@/shared/types/flow';

/**
 * Change one saved flow before the thing it points at is deleted (#1389), as it is
 * in its file at that moment. Returns a plain reason when the flow could not be
 * changed, or `null` when it was changed or no longer needs a change.
 */
export async function rewriteSavedFlow(
  flowId: string,
  needsChange: (flow: Flow) => boolean,
  rewrite: (flow: Flow) => Flow,
  editor: SharedEditor | null,
): Promise<string | null> {
  const current = await flowService.getFlow(flowId);
  if (!current || !needsChange(current)) return null;
  const { found, success, error, before, flow } = await flowService.updateStoredFlow(flowId, rewrite);
  if (!found) return null;
  if (!success || !flow) return `Could not change flow "${current.name}": ${error ?? 'unknown error'}.`;
  await recordChange(editor, { kind: 'flow', itemId: flowId, action: 'saved', before, after: flow });
  return null;
}
