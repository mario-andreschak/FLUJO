import { applyModelDeltaBatch } from '@/frontend/components/Chat/modelDeltaBatch';
import { chatRunAfter } from '@/shared/chatRun';
import type { AnsweredBy, ChatPageWord, ChatSetup, ChatSnapshot } from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { afterFilesBack, carriesFilesOf, withChangedFiles } from '@/shared/utils/changedFilesInTalk';
import { roomIn } from '@/shared/utils/roomInAi';
import { endIsLoaded, keepKnownMessages, leaveEndOpen, placeMessage } from './messagePages';
import type { ChatContent, ChatTopic } from './state';

export type ChatWord = Extract<ChatPageWord, { type: 'chat' | 'outbox' | 'setup' | 'chat-reset' }>;

export function chatOfWord(word: ChatWord): string {
  return word.type === 'chat' ? word.data.event.conversationId : word.data.chat;
}

export function seqOfWord(word: ChatWord): number {
  return word.type === 'chat' ? word.data.event.seq : word.data.seq;
}

const lifeOfRun: readonly ChatTopic[] = ['goal', 'helpers', 'debugger'];

const topicsOfEvent: { [Type in ExecutionEvent['type']]?: readonly ChatTopic[] } = {
  'goal:update': ['goal'],
  'team:update': ['team'],
  'workflow:update': ['workflows'],
  'resource:write': ['files'],
  'files:changed': ['files'],
  'files:back': ['files'],
  usage: ['usage'],
  'subflow:start': ['helpers'],
  'subflow:done': ['helpers'],
  'run:start': lifeOfRun,
  'run:paused': lifeOfRun,
  'run:done': lifeOfRun,
  'breakpoint:hit': ['debugger'],
};

/** What a helper does comes with a depth, and every message of it changes what is shown of it. */
function topicsOf(event: ExecutionEvent): readonly ChatTopic[] {
  if (!event.depth) return topicsOfEvent[event.type] ?? [];
  return event.type === 'message' || topicsOfEvent[event.type]?.includes('helpers') ? ['helpers'] : [];
}

const untouched: Record<ChatTopic, number> = {
  goal: 0, team: 0, workflows: 0, files: 0, usage: 0, helpers: 0, debugger: 0,
};

function withChanges(chat: ChatContent, topics: readonly ChatTopic[]): ChatContent {
  if (!topics.length) return chat;
  const changes = { ...untouched, ...chat.changes };
  for (const topic of topics) changes[topic] += 1;
  return { ...chat, changes };
}

/** The person took messages out of the chat. One that only left the memory of the AI stays in the talk. */
export function makesAnotherChat(word: ChatWord): boolean {
  if (word.type !== 'chat') return word.type === 'chat-reset';
  return word.data.event.type === 'message:removed' && word.data.event.fromChat === true;
}

export function contentOf(snapshot: ChatSnapshot, before: ChatContent | undefined): ChatContent {
  const { messages, before: older, begin, after: newer, end, setup, open, run, room, outbox, seen, todos } = snapshot;
  return withChanges({
    ...(before?.changes ? { changes: before.changes } : {}),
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
    ...(room ? { room } : {}),
    ...(seen ? { seen } : {}),
    ...(todos ? { todos } : {}),
  }, Object.keys(untouched) as ChatTopic[]);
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
      const room = roomIn(event.message.contextUsage) ?? chat.room;
      const pages = placeMessage(chat.pages, event.message);
      return pages
        ? { ...chat, open, room, pages }
        : endIsLoaded(chat.pages)
          ? { ...chat, open, room }
          : { ...chat, open, room, pages: leaveEndOpen(chat.pages), unplacedSeq: event.seq };
    }
    case 'files:changed': {
      const messages = chat.pages.flatMap(page => page.messages);
      const message = messages.findLast(carriesFilesOf(event.toolCallId)) ?? messages.findLast(carriesFilesOf(undefined));
      return message ? { ...chat, pages: placeMessage(chat.pages, withChangedFiles(message, event.files)) ?? chat.pages } : chat;
    }
    case 'files:back':
      return { ...chat, pages: chat.pages.map(page => ({ ...page, messages: page.messages.map(message => afterFilesBack(message, event)) })) };
    case 'run:done':
      return { ...chat, open: undefined };
    case 'todo:update':
      return { ...chat, todos: event.todos };
    default:
      return chat;
  }
}

/** The live words leave out the name of an agent with memory. The work that goes on has it, or the setup when it begins. */
function withNameOfMemory(event: ExecutionEvent, { run, setup }: ChatContent): ExecutionEvent {
  const works = event.type === 'run:start' ? undefined : run?.answeredBy;
  const answerer = works?.kind === 'memory' ? works : setup?.answerer;
  if (answerer?.kind !== 'memory') return event;
  const named = (by: AnsweredBy) => by.kind === 'memory' ? { ...by, name: answerer.name } : by;
  if (event.type === 'run:start' && event.answeredBy) return { ...event, answeredBy: named(event.answeredBy) };
  if (event.type !== 'message' || !event.message.answeredBy) return event;
  return { ...event, message: { ...event.message, answeredBy: named(event.message.answeredBy) } };
}

export function withWord(chat: ChatContent, word: ChatWord): ChatContent {
  if (word.type === 'outbox') return { ...chat, outbox: word.data.entries };
  if (word.type === 'setup') return { ...chat, setup: word.data.setup };
  if (word.type === 'chat-reset') return chat;
  const event = withNameOfMemory(word.data.event, chat);
  const run = chatRunAfter(chat.run, event);
  return withChanges(withEvent(run === chat.run ? chat : { ...chat, run }, event), topicsOf(event));
}
