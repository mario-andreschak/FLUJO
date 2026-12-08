import { flowService } from '@/backend/services/flow';
import { recordChange, type SharedEditor } from '@/backend/services/sharedItems/guard';
import type { Flow } from '@/shared/types/flow';
import type { FlowLabelsChange } from '@/shared/types/flow/flowLabels';

const ATTEMPTS = 5;
const CHANGED_SINCE_INSPECTION = 'Flow changed since inspection.';

export type FlowLabelsOutcome =
  | { status: 'saved'; flow: Flow }
  | { status: 'not-found' }
  | { status: 'failed'; error: string; busy?: true };

function applyLabels(flow: Flow, change: FlowLabelsChange): Flow {
  const next: Flow = { ...flow };
  if (change.favorite !== undefined) next.favorite = change.favorite || undefined;
  if (change.folder !== undefined) next.folder = change.folder?.trim() || undefined;
  return next;
}

/**
 * Star or file one saved flow without sending the rest of it back (#1555).
 * The change is applied to the flow as saved right now, so edits saved in
 * another tab are kept; a save that lands in between is read again and the
 * change applied once more.
 */
export async function setFlowLabels(
  flowId: string,
  change: FlowLabelsChange,
  editor: SharedEditor | null,
): Promise<FlowLabelsOutcome> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const current = await flowService.getFlow(flowId);
    if (!current) return { status: 'not-found' };
    const before = structuredClone(current);
    const next = applyLabels(structuredClone(current), change);
    const result = await flowService.saveFlow(
      next,
      typeof current.updatedAt === 'number' ? { expectedUpdatedAt: current.updatedAt } : {},
    );
    if (result.success) {
      await recordChange(editor, { kind: 'flow', itemId: flowId, action: 'saved', before, after: next });
      return { status: 'saved', flow: next };
    }
    if (result.error !== CHANGED_SINCE_INSPECTION) {
      return { status: 'failed', error: result.error ?? 'Failed to update flow' };
    }
  }
  return { status: 'failed', error: 'This agent kept changing while it was being saved. Try again in a moment.', busy: true };
}
