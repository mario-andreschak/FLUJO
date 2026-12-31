import type { ExecutionEvent } from '@/shared/types/execution/events';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';

export type ConversationNews =
  | ExecutionEvent
  | { type: 'approval:answered' | 'folder:changed' | 'team:moved'; conversationId: string }
  | { type: 'branch:changed'; folder: string; branch: string | null };

declare global {
  var __flujoConversationNews: Map<string, (news: ConversationNews) => void> | undefined;
}

const readers = globalThis.__flujoConversationNews ??= new Map();

/** News after which a list shows the chat differently; the steps of a run in between do not count. */
const CHANGES_LISTS = new Set<ConversationNews['type']>([
  'run:held', 'run:begins', 'run:start', 'run:done', 'run:paused', 'run:awaiting_approval', 'run:awaiting_question', 'run:awaiting_elicitation',
  'run:question_resolved', 'run:elicitation_resolved', 'run:elicitation_cancelled',
  'recovery:transition', 'recovery:retry', 'approval:answered', 'folder:changed', 'team:moved',
]);

/** Something happened in a chat. Kept apart from the index, so that the code that tells it does not load the index. */
export function tellConversationIndex(news: ConversationNews): void {
  if (news.type === 'branch:changed') {
    for (const reader of readers.values()) reader(news);
    return;
  }
  readers.get(getWorkspaceDataDir())?.(news);
  if (CHANGES_LISTS.has(news.type)) tellChange('chats');
}

export function readConversationNews(reader: (news: ConversationNews) => void): void {
  readers.set(getWorkspaceDataDir(), reader);
}
