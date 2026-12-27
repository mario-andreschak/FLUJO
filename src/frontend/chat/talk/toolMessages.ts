import type { FlujoChatMessage } from '@/shared/types/chat';
import { KEPT_NOTE } from '@/shared/types/enduringAgent/personaMemoryGateway';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { answeredOf } from './cards/answered';
import { checklistOf } from './checklist';
import { textOf } from './messageContent';
import type { ChecklistItem, TalkHelper, TalkStep } from './types';

function readHelpers({ content }: FlujoChatMessage): TalkHelper[] {
  if (typeof content !== 'string') return [];
  try {
    const { lanes } = JSON.parse(content) as { lanes?: Array<Record<string, string | undefined>> };
    return (lanes ?? []).flatMap(({ conversationId, laneTitle, subflowName }) =>
      conversationId ? [{ chat: conversationId, name: laneTitle ?? subflowName }] : []);
  } catch {
    return [];
  }
}

type Call = NonNullable<Extract<FlujoChatMessage, { role: 'assistant' }>['tool_calls']>[number];

export function toolOf({ mcpToolCalls }: FlujoChatMessage, call: Call) {
  const target = mcpToolCalls?.[call.id];
  return {
    toolName: target?.toolName ?? call.function.name,
    app: target?.serverName,
    appShownAs: target?.shownAs,
    appBaseName: target?.baseName,
    machine: target?.machine,
    arguments: call.function.arguments,
  };
}

function readChecklist(message: FlujoChatMessage): ChecklistItem[] {
  const tools = (message.role === 'assistant' && message.tool_calls || []).map(call => toolOf(message, call));
  return tools.map(tool => stepLineOf(tool).key === 'chat.step.todo' ? checklistOf(tool.arguments) : [])
    .findLast(items => items.length > 0) ?? [];
}

/** The same message is asked again each time the talk grows: it is read once. */
function readOnce<Rest extends unknown[], Found>(read: (message: FlujoChatMessage, ...rest: Rest) => Found) {
  const known = new WeakMap<FlujoChatMessage, { found: Found }>();
  return (message: FlujoChatMessage, ...rest: Rest): Found => {
    const entry = known.get(message) ?? { found: read(message, ...rest) };
    known.set(message, entry);
    return entry.found;
  };
}

function readKeptNote(message: FlujoChatMessage): { id: string; personaId: string } | undefined {
  try {
    const { outcome, memory } = JSON.parse(textOf(message)) as { outcome?: string; memory?: { id: string; personaId: string } };
    return outcome === KEPT_NOTE && memory ? { id: memory.id, personaId: memory.personaId } : undefined;
  } catch {
    return undefined;
  }
}

/** The step the work was passed on to. Older chats do not say it. */
function readStep(result: FlujoChatMessage): string | undefined {
  try {
    const { step } = JSON.parse(textOf(result)) as { step?: unknown };
    return typeof step === 'string' ? step : undefined;
  } catch {
    return undefined;
  }
}

export const keptNoteIn = readOnce(readKeptNote);
export const stepIn = readOnce(readStep);
export const helpersIn = readOnce(readHelpers);
export const checklistIn = readOnce(readChecklist);
export const answeredIn = readOnce((_result, step: TalkStep) => answeredOf(step));
