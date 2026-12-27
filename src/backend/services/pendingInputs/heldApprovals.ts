import { delegatedHumanTasks } from '@/backend/execution/flow/humanTask';
import type { PendingApprovalInput } from '@/backend/execution/flow/pendingInputs';
import type { SharedState } from '@/backend/execution/flow/types';

/** Calls an API model's chat holds for a person: they wait in `pendingToolCalls` alone until one is answered in the list. */
export function heldApprovals(state: Readonly<Omit<SharedState, 'messages'>>, askedAt = state.updatedAt ?? 0): PendingApprovalInput[] {
  if (state.status !== 'awaiting_tool_approval') return [];
  const listed = new Set([
    state.humanTask?.toolCallId, ...delegatedHumanTasks(state).map((task) => task.toolCallId), ...(state.pendingInputs ?? []).map((input) => input.id),
  ]);
  return (state.pendingToolCalls ?? []).filter((call) => !listed.has(call.id)).map((toolCall) => ({
    kind: 'approval', id: toolCall.id, toolCallId: toolCall.id, toolCall, text: toolCall.function.name,
    askedAt, askedBy: { kind: 'model' },
  }));
}

/** The answer to one of them is saved with the chat like every other answer, so they become open inputs of it. */
export function openHeldApprovals(state: SharedState, inputId: string): void {
  const held = heldApprovals(state);
  if (held.some((input) => input.id === inputId)) state.pendingInputs = [...(state.pendingInputs ?? []), ...held];
}
