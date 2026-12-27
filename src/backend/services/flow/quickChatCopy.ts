import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { setupForCopy } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';

const SOURCE_ID = /^quickchat-([A-Za-z0-9_-]{1,64})$/;

/**
 * The setup of another Quick Chat (AI, apps, instructions and chat settings) for
 * a chat split from it. Null when that chat is gone or is no Quick Chat any more.
 */
export async function copyQuickChatSetup(
  sourceFlowId: string,
  conversationId: string,
): Promise<Awaited<ReturnType<typeof setupForCopy>> | null> {
  const sourceId = SOURCE_ID.exec(sourceFlowId)?.[1];
  if (!sourceId) return null;
  const source = getConversationStates().get(sourceId)
    ?? await loadConversationFileMetadata<SharedState>(sourceId);
  const setup = source && await setupForCopy(source as Readonly<SharedState>, conversationId);
  return setup?.flowSnapshot && isQuickChatFlowId(setup.flowId) ? setup : null;
}
