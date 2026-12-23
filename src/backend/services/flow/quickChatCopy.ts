import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { isQuickChatFlowId, quickChatFlowId } from '@/utils/shared/quickChat';

const SOURCE_ID = /^quickchat-([A-Za-z0-9_-]{1,64})$/;

/**
 * The setup of another Quick Chat (AI, apps, instructions and chat settings) for
 * a chat split from it. Null when that chat is gone or is no Quick Chat any more.
 */
export async function copyQuickChatSetup(
  sourceFlowId: string,
  conversationId: string,
): Promise<Pick<SharedState, 'flowId' | 'flowSnapshot' | 'modelOverrides'> | null> {
  const sourceId = SOURCE_ID.exec(sourceFlowId)?.[1];
  if (!sourceId) return null;
  const source = getConversationStates().get(sourceId)
    ?? await loadConversationFile<SharedState | undefined>(sourceId, undefined);
  if (!source?.flowSnapshot || !isQuickChatFlowId(source.flowId)) return null;
  const flowId = quickChatFlowId(conversationId);
  return {
    flowId,
    flowSnapshot: { ...structuredClone(source.flowSnapshot), id: flowId },
    ...(source.modelOverrides ? { modelOverrides: { ...source.modelOverrides } } : {}),
  };
}
