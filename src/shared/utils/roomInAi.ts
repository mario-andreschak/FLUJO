import type { RoomInAi } from '@/shared/types/chatPage';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';

/** What the newest request filled of what this AI can have in view. Nothing when one of both is not known. */
export function roomIn(usage: Partial<ModelContextUsage> | null | undefined): RoomInAi | undefined {
  const used = usage?.totalTokens ?? usage?.promptTokens;
  return used !== undefined && usage?.contextWindow ? { used, total: usage.contextWindow } : undefined;
}
