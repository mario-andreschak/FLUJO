import { HUMAN_STEP_TOOL_NAME } from '@/utils/shared/humanStep';
import { agentOfChat } from './chatSetup/agentOfChat';
import type { SharedState } from './types';

/** The step that did the last work: it goes on when the person who looked at it wants something else. */
export async function stepBehind(
  state: Pick<SharedState, 'flowId' | 'flowSnapshot' | 'messages'>,
): Promise<string | undefined> {
  const agent = await agentOfChat(state);
  const working = new Set(agent?.nodes.filter(({ type }) => type === 'process' || type === 'subflow').map(({ id }) => id));
  return state.messages.findLast(({ role, processNodeId, depth, tool_calls: calls }) =>
    role === 'assistant' && !depth && processNodeId !== undefined && working.has(processNodeId)
    && !calls?.some(call => call.type === 'function' && call.function.name === HUMAN_STEP_TOOL_NAME))?.processNodeId;
}
