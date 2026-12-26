import { randomUUID } from 'node:crypto';
import { syncHumanTaskEntry, updateHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { HUMAN_STEP_MESSAGE_RESULT } from '@/utils/shared/humanStep';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { addToolResult } from './conversationMessages';
import type { FlowRunInput } from './runFlowContract';
import { stepBehind } from './stepBehind';
import type { SharedState } from './types';

/**
 * A step waits for a person, and they write a message instead of deciding. It is neither a yes nor a no: the AI that
 * did the work gets it, and the step asks again. Where no AI worked before the question, or the message comes from
 * somewhere else, the agent begins anew with it. Returns the step that goes on.
 */
export async function takeMessageAsAnswer(
  state: SharedState,
  { parentRunId, processNodeId }: Pick<FlowRunInput, 'parentRunId' | 'processNodeId'>,
): Promise<string | undefined> {
  const task = state.humanTask;
  if (!task) return undefined;
  if (state.status === 'awaiting_tool_approval') {
    state.status = 'running';
    state.pendingToolCalls = undefined;
  }
  if (task.decision) return task.nodeId;

  const message = state.messages.at(-1);
  const isStillAsked = state.messages.some(({ role, tool_calls: calls }) =>
    role === 'assistant' && calls?.some(({ id }) => id === task.toolCallId));
  const goesBackTo = !parentRunId && !processNodeId && task.goesBack && isStillAsked && message && isFromPerson(message)
    ? await stepBehind(state) : undefined;
  if (goesBackTo) {
    state.messages = [...state.messages.slice(0, -1), { ...message!, injected: true }];
    addToolResult(state.messages, {
      role: 'tool', tool_call_id: task.toolCallId, content: HUMAN_STEP_MESSAGE_RESULT, id: randomUUID(), timestamp: Date.now(),
    });
  }
  state.humanTask = undefined;
  if (!state.ephemeral) {
    await syncHumanTaskEntry(() => updateHumanTaskEntry(task.requestId, {
      status: 'cancelled', finishedAt: new Date().toISOString(),
    }), 'replaced by a new message');
  }
  return goesBackTo;
}
