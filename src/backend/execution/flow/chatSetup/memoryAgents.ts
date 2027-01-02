import { getPersona } from '@/backend/services/enduringAgents/store';
import type { MessagePage, WriterOfTurn } from '@/shared/types/chatPage';
import type { SharedState } from '../types';

type ChatWithMemory = Pick<SharedState, 'memoryAgents'>;

const WORD = 'memory-';

/**
 * The word for an agent with memory in the records of a chat: its place in the chat's own list. The log is never
 * written anew, so it must not hold what goes away when the agent is deleted.
 */
export function wordForMemoryAgent(chat: ChatWithMemory, id: string): string {
  if (!chat.memoryAgents?.includes(id)) chat.memoryAgents = [...chat.memoryAgents ?? [], id];
  return `${WORD}${chat.memoryAgents.indexOf(id) + 1}`;
}

export function memoryAgentOfRecord({ kind, id }: WriterOfTurn, chat: ChatWithMemory): string | undefined {
  return kind === 'memory' ? chat.memoryAgents?.[Number(id.slice(WORD.length)) - 1] || undefined : undefined;
}

/** The page with the names the agents with memory have today. */
export async function withNamesOfMemoryAgents<Page extends Pick<MessagePage, 'messages' | 'begin'>>(page: Page, chat: ChatWithMemory): Promise<Page> {
  if (!chat.memoryAgents?.some(Boolean)) return page;
  const names = new Map(await Promise.all(chat.memoryAgents.filter(id => id !== null && id !== '')
    .map(async id => [id, (await getPersona(id!))?.name ?? ''] as const)));
  const named = <Writer extends WriterOfTurn>(by: Writer): Writer => {
    const id = memoryAgentOfRecord(by, chat);
    return id ? { ...by, id, name: names.get(id) ?? '' } : by;
  };
  return {
    ...page,
    messages: page.messages.map(message => message.answeredBy ? { ...message, answeredBy: named(message.answeredBy) } : message),
    ...(page.begin?.by ? { begin: { ...page.begin, by: named(page.begin.by) } } : {}),
  };
}
