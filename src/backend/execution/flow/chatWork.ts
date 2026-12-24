import { chatRunAfter } from '@/shared/chatRun';
import type { ChatRun } from '@/shared/types/chatPage';
import { workspaceCacheKey } from '@/utils/workspace';
import type { FollowedEvent } from './chatNews';

/** What a chat works on at this moment, and the messages of the person that this work answers. */
interface ChatWork {
  run?: ChatRun;
  messages: Set<string>;
}

declare global {
  var __flujoChatWork: Map<string, ChatWork> | undefined;
}

const works = globalThis.__flujoChatWork ??= new Map();
const keyOf = (chat: string) => workspaceCacheKey('chat-work', chat);

export function noteChatWork(event: FollowedEvent): void {
  if (event.type === 'outbox' || event.type === 'setup' || event.type === 'rewrite') return;
  const key = keyOf(event.conversationId);
  const known = works.get(key);
  if (event.type === 'run:done' && !event.depth) {
    works.delete(key);
    return;
  }
  if (event.type === 'message' && !event.depth && event.message.role === 'user') {
    const work = known ?? { messages: new Set<string>() };
    work.messages.add(event.message.id);
    works.set(key, work);
    return;
  }
  const run = chatRunAfter(known?.run, event);
  if (run !== known?.run) works.set(key, { messages: known?.messages ?? new Set(), run });
}

export function chatRunOf(chat: string): ChatRun | undefined {
  return works.get(keyOf(chat))?.run;
}

export function isWorkingOn(chat: string, messageId: string): boolean {
  return works.get(keyOf(chat))?.messages.has(messageId) ?? false;
}

export function forgetChatWork(chat: string): void {
  works.delete(keyOf(chat));
}
