import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage } from '@/shared/types/chatPage';

type Facts = Partial<FlujoChatMessage> & Record<string, unknown>;

export function says(role: 'user' | 'assistant' | 'tool', id: string, content: string, facts: Facts = {}): FlujoChatMessage {
  const timestamp = Number(/\d+/.exec(id)?.[0] ?? 0) * 1000;
  return { id, role, content, timestamp, ...facts } as FlujoChatMessage;
}

export const asks = (id: string, content = 'Do it', facts?: Facts) => says('user', id, content, facts);
export const answers = (id: string, content = 'Done', facts?: Facts) => says('assistant', id, content, facts);

export function calls(id: string, call: string, name = 'read_file', args: object = { path: 'a.ts' }, content = ''): FlujoChatMessage {
  return says('assistant', id, content, {
    tool_calls: [{ id: call, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
}

export function results(id: string, call: string, content = 'ok', facts: Facts = {}): FlujoChatMessage {
  return says('tool', id, content, { tool_call_id: call, ...facts });
}

export function pagesOf(messages: FlujoChatMessage[], size = messages.length): MessagePage[] {
  const pages: MessagePage[] = [];
  for (let at = 0; at < messages.length; at += size) pages.push({ messages: messages.slice(at, at + size) });
  return pages;
}
