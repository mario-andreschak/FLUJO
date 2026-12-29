import isEqual from 'lodash/isEqual';
import pick from 'lodash/pick';
import { chatRunAfter } from '@/shared/chatRun';
import type { ChatRun } from '@/shared/types/chatPage';
import { workspaceCacheKey } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import type { FollowedEvent } from './chatNews';

/** What a chat works on at this moment, and the messages of the person that this work answers. */
interface ChatWork {
  run?: ChatRun;
  /** The id this run had before it had really begun. */
  earlierId?: string;
  messages: Set<string>;
}

declare global {
  var __flujoChatWork: Map<string, ChatWork> | undefined;
}

const works = globalThis.__flujoChatWork ??= new Map();
/** The page of an automation says what its run waits for. */
const waitOf = (run: ChatRun | undefined) => pick(run, 'retryAt', 'there', 'waitsFor', 'app', 'automation', 'agent');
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
  if (run === known?.run) return;
  const earlierId = known?.run && known.run.id !== run?.id ? known.run.id : known?.earlierId;
  works.set(key, { messages: known?.messages ?? new Set(), run, earlierId });
  if (!isEqual(waitOf(run), waitOf(known?.run))) tellChange('automations');
}

export function chatRunOf(chat: string): ChatRun | undefined {
  return works.get(keyOf(chat))?.run;
}

/** The work of this chat is the run with this id, also when it has another one since it really began. */
export function isWorkOf(chat: string, runId: string): boolean {
  const { run, earlierId } = works.get(keyOf(chat)) ?? {};
  return run !== undefined && (run.id === runId || earlierId === runId);
}

export function isWorkingOn(chat: string, messageId: string): boolean {
  return works.get(keyOf(chat))?.messages.has(messageId) ?? false;
}
