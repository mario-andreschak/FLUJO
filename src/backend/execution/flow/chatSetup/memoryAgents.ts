import { getPersona } from '@/backend/services/enduringAgents/store';
import type { AnsweredBy } from '@/shared/types/chatPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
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

export function memoryAgentOfRecord({ kind, id }: AnsweredBy, chat: ChatWithMemory): string | undefined {
  return kind === 'memory' ? chat.memoryAgents?.[Number(id.slice(WORD.length)) - 1] || undefined : undefined;
}

/** The messages with the names the agents with memory have today. */
export async function withNamesOfMemoryAgents(messages: FlujoChatMessage[], chat: ChatWithMemory): Promise<FlujoChatMessage[]> {
  if (!chat.memoryAgents?.some(Boolean)) return messages;
  const names = new Map(await Promise.all(chat.memoryAgents.filter(id => id !== null && id !== '')
    .map(async id => [id, (await getPersona(id!))?.name ?? ''] as const)));
  return messages.map(message => {
    const id = message.answeredBy && memoryAgentOfRecord(message.answeredBy, chat);
    return id ? { ...message, answeredBy: { ...message.answeredBy!, id, name: names.get(id) ?? '' } } : message;
  });
}
