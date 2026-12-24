import type { ExecutionEvent } from '@/shared/types/execution/events';
import { getCurrentWorkspace } from '@/utils/workspace';

export type ConversationNews =
  | ExecutionEvent
  | { type: 'approval:answered' | 'folder:changed'; conversationId: string };

declare global {
  var __flujoConversationNews: Map<string, (news: ConversationNews) => void> | undefined;
}

const readers = globalThis.__flujoConversationNews ??= new Map();

/** Something happened in a chat. Kept apart from the index, so that the code that tells it does not load the index. */
export function tellConversationIndex(news: ConversationNews): void {
  readers.get(getCurrentWorkspace())?.(news);
}

export function readConversationNews(reader: (news: ConversationNews) => void): void {
  readers.set(getCurrentWorkspace(), reader);
}
