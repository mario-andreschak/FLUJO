import { applyModelDeltaBatch } from '@/frontend/components/Chat/modelDeltaBatch';
import type { ChatPageWord, ChatRun, ChatSnapshot, StepLine } from '@/shared/types/chatPage';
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

function withStep(chat: ChatContent, event: ExecutionEvent, id: string, facts: Partial<StepLine>): ChatContent {
  const run: ChatRun = chat.run ?? { id: `run-${event.seq}`, startedAt: event.timestamp, steps: [] };
  const known = run.steps.some(step => step.id === id);
  const steps = known
    ? run.steps.map(step => step.id === id ? { ...step, ...facts } : step)
    : [...run.steps, { id, toolName: '', startedAt: event.timestamp, state: 'working' as const, ...facts }];
  return { ...chat, run: { ...run, steps } };
}

function withHelperEvent(chat: ChatContent, event: ExecutionEvent): ChatContent {
  if (event.depth !== 1 || (event.type !== 'subflow:start' && event.type !== 'subflow:done')) return chat;
  const id = `${event.laneRun ?? event.node?.nodeId ?? event.subflowId}:${event.laneIndex ?? 0}`;
  return withStep(chat, event, id, {
    toolName: 'subflow',
    ...(event.laneConversationId ? { helperChat: event.laneConversationId } : {}),
    ...(event.laneTitle ? { helperName: event.laneTitle } : {}),
    ...(event.type === 'subflow:start'
      ? {
          startedAt: event.timestamp,
          endedAt: undefined,
          state: 'working',
          ...(event.laneTitle || !event.subflowName ? {} : { helperName: event.subflowName }),
        }
      : { endedAt: event.timestamp, state: event.status === 'error' ? 'failed' : 'done' }),
  });
}

function withEvent(chat: ChatContent, event: ExecutionEvent): ChatContent {
  if (event.depth) return withHelperEvent(chat, event);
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
    case 'run:start':
      return { ...chat, run: { id: `run-${event.seq}`, startedAt: event.timestamp, steps: [] } };
    case 'run:done':
      return { ...chat, run: undefined, open: undefined };
    case 'recovery:retry':
      return chat.run ? { ...chat, run: { ...chat.run, retryAt: event.retryAt } } : chat;
    case 'tool:call':
      return withStep(chat, event, event.toolCallId, { toolName: event.name, arguments: event.args });
    case 'tool:result':
      return withStep(chat, event, event.toolCallId, {
        toolName: event.name,
        endedAt: event.timestamp,
        state: event.isError ? 'failed' : 'done',
      });
    default:
      return chat;
  }
}

export function withWord(chat: ChatContent, word: ChatWord): ChatContent {
  if (word.type === 'outbox') return { ...chat, outbox: word.data.entries };
  if (word.type === 'setup') return { ...chat, setup: word.data.setup };
  if (word.type === 'chat-reset') return chat;
  const goesOn = word.data.event.type !== 'recovery:retry' && chat.run?.retryAt !== undefined;
  return withEvent(goesOn ? { ...chat, run: { ...chat.run!, retryAt: undefined } } : chat, word.data.event);
}
