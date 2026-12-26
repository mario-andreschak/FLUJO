import { askOfConversation, functionsOf } from '@/app/v1/responses/waitingResponses';
import { hasCallerTools } from './callerToolOffers';
import { CALLER_TOOL_SET, offerCallerTools } from './callerToolWait';
import { getConversationStates } from './conversationStateRegistry';
import { stopConversationRun } from './stopConversationRun';
import { toolSetToolsFor } from './toolSets';
import type { SharedState } from './types';

async function stopRun(conversationId: string): Promise<void> {
  const state = getConversationStates().get(conversationId);
  if (state) await stopConversationRun(conversationId, state, `asker-gone-${conversationId}`);
}

/** Goes on with a run a linked machine asked for, with the tools it offered for it, also when FLUJO was restarted since. */
export async function withAskersTools<T>({ conversationId = '', modelCaller, toolNameMap = {} }: SharedState, work: () => Promise<T>): Promise<T> {
  const ask = modelCaller === 'outside-app' && !hasCallerTools(conversationId) ? await askOfConversation(conversationId) : undefined;
  const tools = functionsOf(ask?.tools);
  if (tools.length === 0) return work();
  const withdraw = offerCallerTools(conversationId, tools, () => { void stopRun(conversationId); }, true);
  toolSetToolsFor([CALLER_TOOL_SET], { conversationId }, new Set(Object.keys(toolNameMap)));
  try { return await work(); } finally { withdraw(); }
}
