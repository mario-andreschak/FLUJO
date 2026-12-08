import { flowService } from '@/backend/services/flow';
import { recordChange, type SharedEditor } from '@/backend/services/sharedItems/guard';
import type { Flow } from '@/shared/types/flow';
import type { FlowLabelsChange } from '@/shared/types/flow/flowLabels';

export type FlowLabelsOutcome =
  | { status: 'saved'; flow: Flow }
  | { status: 'not-found' }
  | { status: 'failed'; error: string };

function applyLabels(flow: Flow, change: FlowLabelsChange): Flow {
  const next: Flow = { ...flow };
  if (change.favorite !== undefined) next.favorite = change.favorite || undefined;
  if (change.folder !== undefined) next.folder = change.folder?.trim() || undefined;
  return next;
}

/**
 * Star or file one saved flow without sending the rest of it back (#1555).
 * The change is applied to the flow as it is in its file, under the save lock,
 * so edits saved in another tab are kept.
 */
export async function setFlowLabels(
  flowId: string,
  change: FlowLabelsChange,
  editor: SharedEditor | null,
): Promise<FlowLabelsOutcome> {
  const result = await flowService.updateStoredFlow(flowId, (flow) => applyLabels(flow, change));
  if (!result.found) return { status: 'not-found' };
  if (!result.success || !result.flow) return { status: 'failed', error: result.error ?? 'Failed to update flow' };
  await recordChange(editor, { kind: 'flow', itemId: flowId, action: 'saved', before: result.before, after: result.flow });
  return { status: 'saved', flow: result.flow };
}
