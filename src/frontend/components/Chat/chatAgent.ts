import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';
import { quickChatConversationId } from '@/utils/shared/quickChat';

/**
 * The agent a chat works with. A chat that is not stored yet (a copy before its
 * first message, a helper without a chat of its own) uses the agent it starts from.
 */
export async function loadChatAgent(conversationId: string | undefined, flowId: string | null): Promise<Flow | null> {
  const agent = conversationId ? await chatService.getConversationFlow(conversationId) : null;
  if (agent || !flowId) return agent;
  const sourceId = quickChatConversationId(flowId);
  if (!sourceId) return flowService.getFlow(flowId);
  return sourceId === conversationId ? null : chatService.getConversationFlow(sourceId);
}
