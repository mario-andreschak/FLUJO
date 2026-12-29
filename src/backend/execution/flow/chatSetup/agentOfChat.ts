import { flowService } from '@/backend/services/flow/index';
import type { Flow } from '@/shared/types/flow';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import type { SharedState } from '../types';

export type ChatWithAgent = Readonly<Partial<Pick<SharedState, 'conversationId' | 'flowId' | 'flowSnapshot'>>>;

/**
 * The agent a chat works with: its own copy, else the newest version of the saved one. `null` when it is gone.
 * Everything that asks "which agent is this chat's" asks here.
 */
export async function agentOfChat({ conversationId, flowId, flowSnapshot }: ChatWithAgent): Promise<Flow | null> {
  if (flowSnapshot) return flowSnapshot;
  if (!flowId) return null;
  if (isQuickChatFlowId(flowId)) {
    const { withQuickChatCopy } = await import('@/backend/services/flow/quickChatCopy');
    return (await withQuickChatCopy<ChatWithAgent>(conversationId || 'quickchat-copy', { flowId })).flowSnapshot ?? null;
  }
  return await flowService.getFlow(flowId) ?? null;
}
