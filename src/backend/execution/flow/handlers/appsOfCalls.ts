import type { FlujoChatMessage } from '@/shared/types/chat';
import { decodeToolName } from './toolNamespace';
import { innerCall, toolAndAppOf, type StepFacts } from '@/shared/utils/stepLineOf';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import type { ModelCallInput } from '../types/modelHandler';

/** What the lists call the app this call ends at, when that is another name than its key. */
export function shownAppOf(call: StepFacts, names: ReadonlyMap<string, string>): string | undefined {
  const { app } = innerCall(call);
  const shown = app && names.get(app);
  return shown === app ? undefined : shown;
}

const sanitizeCliName = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, '_');

function resolveCallTarget(name: string | undefined, toolNameMap: ModelCallInput['toolNameMap']) {
  if (!name) return null;
  const direct = decodeToolName(name, toolNameMap);
  if (direct) return direct;
  if (!toolNameMap) return null;
  const parsed = toolAndAppOf({ toolName: name });
  if (!parsed.app) return null;
  const entries = Object.values(toolNameMap);
  const withoutCollisionSuffix = name.replace(/_\d+$/, '');
  return entries.find(entry => entry.server === parsed.app && entry.tool === parsed.tool)
    ?? entries.find(entry => sanitizeCliName(entry.server) === parsed.app && sanitizeCliName(entry.tool) === parsed.tool)
    ?? entries.find(entry => sanitizeCliName(entry.server) === parsed.app
      && `${sanitizeCliName(entry.server)}__${sanitizeCliName(entry.tool)}`.startsWith(withoutCollisionSuffix))
    ?? null;
}

/** The message with the app each of its tool calls goes to, by its key and by the name the lists show for it. */
export async function withAppsOfCalls<Message extends FlujoChatMessage>(message: Message, toolNameMap: ModelCallInput['toolNameMap']): Promise<Message> {
  const calls = message.role === 'assistant' && Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const targets = calls.flatMap(call => {
    const target = call?.type === 'function' && typeof call.id === 'string' && resolveCallTarget(call.function?.name, toolNameMap);
    return target ? [{ id: call.id, arguments: call.function.arguments, ...target }] : [];
  });
  if (!targets.length) return message;
  const names = await shownAppNames();
  return {
    ...message,
    mcpToolCalls: Object.fromEntries(targets.map(({ id, server, tool, arguments: args }) => {
      const shownAs = shownAppOf({ toolName: tool, app: server, arguments: args }, names);
      return [id, { serverName: server, toolName: tool, ...(shownAs ? { shownAs } : {}) }];
    })),
  };
}
