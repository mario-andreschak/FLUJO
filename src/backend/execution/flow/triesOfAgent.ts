import type { AgentTries, StepInput } from '@/shared/types/agents';
import { lineOf } from '@/shared/utils/lineOf';
import { messageText } from '@/utils/shared/edgeConditions';
import { chatsInList, openChats } from './conversationList';
import { loadConversationStateReadOnly } from './loadConversationState';

const INPUTS_SHOWN = 3;

/** What stood in the talk last before this step began, in the newest run that came to it. */
async function inputIn(chat: string, step: string): Promise<{ text: string; at: number } | undefined> {
  const messages = (await loadConversationStateReadOnly(chat))?.messages ?? [];
  const answer = messages.findLastIndex(({ role, processNodeId }) => role === 'assistant' && processNodeId === step);
  const given = messages.slice(0, Math.max(answer, 0)).findLast(message =>
    (message.role === 'assistant' || message.role === 'user') && message.processNodeId !== step && messageText(message.content).trim());
  return given && { text: messageText(given.content), at: given.timestamp };
}

async function inputsOf(agent: string, step: string, personas: boolean, signal: AbortSignal): Promise<StepInput[]> {
  const chats = await openChats(personas);
  const runs = [...chats.ids()].map(id => chats.get(id)!).filter(({ flowId }) => flowId === agent)
    .sort((left, right) => right.updatedAt - left.updatedAt);
  const found = new Map<string, StepInput>();
  for (const { id } of runs) {
    if (found.size === INPUTS_SHOWN || signal.aborted) break;
    const input = await inputIn(id, step);
    if (input && !found.has(input.text)) found.set(input.text, { chat: id, line: lineOf(input.text) ?? '', ...input });
  }
  return [...found.values()];
}

/** How somebody tried an agent, newest first, and what `step` was given in its last runs. */
export async function triesOfAgent(agent: string, step: string | undefined, personas: boolean, signal: AbortSignal): Promise<AgentTries> {
  const [{ rows }, inputs] = await Promise.all([
    chatsInList({ triesOf: agent, view: 'all' }, personas),
    step ? inputsOf(agent, step, personas, signal) : [],
  ]);
  return { tries: rows.sort((left, right) => right.updatedAt - left.updatedAt), inputs };
}
