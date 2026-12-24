import { workspaceCacheKey } from '@/utils/workspace';

export interface ConversationLogPosition {
  offset: number;
  sequence: number;
}

const host = globalThis as typeof globalThis & {
  __flujoConversationLogPositionsV1?: Map<string, ConversationLogPosition>;
};
const positions = host.__flujoConversationLogPositionsV1 ??= new Map();
const key = (conversationId: string) => workspaceCacheKey('conversation-log-position', conversationId);

export function noteConversationLogPosition(conversationId: string, position: ConversationLogPosition): void {
  positions.set(key(conversationId), position);
}

export function currentConversationLogPosition(
  conversationId: string,
  fallback?: ConversationLogPosition,
): ConversationLogPosition | undefined {
  return positions.get(key(conversationId)) ?? fallback;
}

export function restoreConversationLogPosition(
  conversationId: string,
  position: ConversationLogPosition | undefined,
): void {
  if (position) positions.set(key(conversationId), position);
  else positions.delete(key(conversationId));
}

export function clearConversationLogPositions(): void {
  positions.clear();
}
