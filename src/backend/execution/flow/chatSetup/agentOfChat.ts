import { flowService } from '@/backend/services/flow/index';
import type { Flow } from '@/shared/types/flow';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import type { SharedState } from '../types';

export type ChatWithAgent = Readonly<Partial<Pick<SharedState, 'flowId' | 'flowSnapshot'>>>;

/**
 * The agent a chat works with: its own copy, else the newest version of the saved one. `null` when it is gone.
 * Everything that asks "which agent is this chat's" asks here.
 */
export async function agentOfChat({ flowId, flowSnapshot }: ChatWithAgent): Promise<Flow | null> {
  if (flowSnapshot) return flowSnapshot;
  if (!flowId || isQuickChatFlowId(flowId)) return null;
  return await flowService.getFlow(flowId) ?? null;
}
