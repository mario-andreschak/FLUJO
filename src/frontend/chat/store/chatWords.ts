import { applyModelDeltaBatch } from '@/frontend/components/Chat/modelDeltaBatch';
import { chatRunAfter } from '@/shared/chatRun';
import type { ChatPageWord, ChatSnapshot } from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { keepKnownMessages, leaveEndOpen, placeMessage } from './messagePages';
import type { ChatContent } from './state';

export type ChatWord = Extract<ChatPageWord, { type: 'chat' | 'outbox' | 'setup' | 'chat-reset' }>;

export function chatOfWord(word: ChatWord): string {
  return word.type === 'chat' ? word.data.event.conversationId : word.data.chat;
}

export function seqOfWord(word: ChatWord): number {
  return word.type === 'chat' ? word.data.event.seq : word.data.seq;
}

/** The person took messages out of the chat. One that only left the memory of the AI stays in the talk. */
export function makesAnotherChat(word: ChatWord): boolean {
  if (word.type !== 'chat') return word.type === 'chat-reset';
  return word.data.event.type === 'message:removed' && word.data.event.fromChat === true;
}

export function contentOf(snapshot: ChatSnapshot, before: ChatContent | undefined): ChatContent {
  const { messages, before: older, begin, after: newer, end, setup, open, run, outbox, seen } = snapshot;
  return {
    setup,
    pages: [{
      messages: keepKnownMessages(before?.pages ?? [], messages),
      ...(older !== undefined ? { before: older } : {}),
      ...(begin ? { begin } : {}),
      ...(newer !== undefined ? { after: newer } : {}),
      ...(end !== undefined ? { end } : {}),
    }],
    outbox,
    ...(open ? { open: open.message } : {}),
    ...(run ? { run } : {}),
    ...(seen ? { seen } : {}),
  };
}

function withEvent(chat: ChatContent, event: ExecutionEvent): ChatContent {
  if (event.depth) return chat;
  switch (event.type) {
    case 'model:delta': {
      if (!event.delta && !event.mediaPart && !event.toolCallDelta) return chat;
      const messages = chat.open?.id === event.messageId ? [chat.open] : [];
      const written = applyModelDeltaBatch({ id: event.conversationId, messages }, [event]);
      return { ...chat, open: written.messages[0] };
    }
    case 'model:end':
      return event.discard && chat.open?.id === event.messageId ? { ...chat, open: undefined } : chat;
    case 'message': {
      const open = chat.open?.id === event.message.id ? undefined : chat.open;
      const pages = placeMessage(chat.pages, event.message);
      return pages
        ? { ...chat, open, pages }
        : { ...chat, open, pages: leaveEndOpen(chat.pages), unplacedSeq: event.seq };
    }
    case 'run:done':
      return { ...chat, open: undefined };
    default:
      return chat;
  }
}

export function withWord(chat: ChatContent, word: ChatWord): ChatContent {
  if (word.type === 'outbox') return { ...chat, outbox: word.data.entries };
  if (word.type === 'setup') return { ...chat, setup: word.data.setup };
  if (word.type === 'chat-reset') return chat;
  const { event } = word.data;
  const run = chatRunAfter(chat.run, event);
  return withEvent(run === chat.run ? chat : { ...chat, run }, event);
}
