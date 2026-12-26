import { randomUUID } from 'node:crypto';
import { syncHumanTaskEntry, updateHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { declineOutcome } from '@/utils/shared/humanStep';
import { isFromPerson } from '@/shared/utils/talkTurns';
import type { FlowRunInput } from './runFlowContract';
import { stepBehind } from './stepBehind';
import type { SharedState } from './types';

/**
 * A step waits for a person, and they write a message instead of pressing a button. They want the work to be
 * different, so the message is their "no" with its reason. Where no AI worked before the question, or the message
 * comes from somewhere else, the agent begins anew with it.
 */
export async function takeMessageAsAnswer(
  state: SharedState,
  { parentRunId, processNodeId }: Pick<FlowRunInput, 'parentRunId' | 'processNodeId'>,
): Promise<void> {
  const task = state.humanTask;
  if (!task) return;
  if (state.status === 'awaiting_tool_approval') {
    state.status = 'running';
    state.pendingToolCalls = undefined;
  }
  if (task.decision) return;

  const message = state.messages.at(-1);
  const isStillAsked = state.messages.some(({ role, tool_calls: calls }) =>
    role === 'assistant' && calls?.some(({ id }) => id === task.toolCallId));
  if (!parentRunId && !processNodeId && task.mode !== 'input' && isStillAsked
    && message && isFromPerson(message) && await stepBehind(state)) {
    state.messages = [...state.messages.slice(0, -1), { ...message, injected: true }];
    task.decision = {
      decisionId: randomUUID(), outcome: declineOutcome(task.mode), isMessage: true,
      decidedAt: new Date().toISOString(), channel: 'chat',
    };
    return;
  }
  state.humanTask = undefined;
  if (state.ephemeral) return;
  await syncHumanTaskEntry(() => updateHumanTaskEntry(task.requestId, {
    status: 'cancelled', finishedAt: new Date().toISOString(),
  }), 'replaced by a new message');
}
