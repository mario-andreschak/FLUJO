import type { FlujoChatMessage } from '@/shared/types/chat';
import { decodeToolName } from './toolNamespace';
import { shownApps } from '@/backend/services/fleet/shownServerName';
import type { ModelCallInput } from '../types/modelHandler';

/** The message with the app each of its tool calls goes to, by its key and by the name the lists show for it. */
export async function withAppsOfCalls<Message extends FlujoChatMessage>(message: Message, toolNameMap: ModelCallInput['toolNameMap']): Promise<Message> {
  const calls = message.role === 'assistant' && Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const targets = calls.flatMap(call => {
    const target = call?.type === 'function' && typeof call.id === 'string' && decodeToolName(call.function?.name, toolNameMap);
    return target ? [{ id: call.id, ...target }] : [];
  });
  if (!targets.length) return message;
  const names = await shownApps();
  return {
    ...message,
    mcpToolCalls: Object.fromEntries(targets.map(({ id, server, tool }) => {
      const { shownAs = server, baseName } = names.get(server) ?? {};
      return [id, {
        serverName: server,
        toolName: tool,
        ...(shownAs !== server ? { shownAs } : {}),
        ...(baseName ? { baseName } : {}),
      }];
    })),
  };
}
