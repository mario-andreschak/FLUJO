import type { SharedState } from '@/backend/execution/flow/types';
import { knownConversationSummaries } from '@/backend/execution/flow/conversationSummaryStore';
import { isTurnStart, messageText } from '@/backend/execution/flow/context/turns';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { getBehaviorBinding } from '@/backend/services/enduringAgents/store';
import type { HarnessCase, HarnessExamplePage } from '@/shared/types/harness';
import type { HarnessObservation, HarnessToolReplay } from '@/shared/types/harnessIntegration';
import { createLogger } from '@/utils/logger';
import { harnessDigest } from './executionScope';
import type { HarnessOwner } from './profiles';

const log = createLogger('backend/services/harness/examples');

/** What one request of a chat was, with everything a test needs to ask it again. */
export type RecordedTurn = Pick<HarnessObservation, 'input' | 'tools' | 'messages' | 'executionInputs' | 'invocation' | 'personaToolPolicy'>;

const startsTurn = (message: SharedState['messages'][number]) =>
  isTurnStart(message) && !message.injected && !message.goalTurn && !message.agentMessage;
const requestWords = (message: SharedState['messages'][number]): string => {
  const text = messageText(message).trim();
  if (text || !Array.isArray(message.content)) return text;
  return message.content.flatMap(part => part && typeof part === 'object' && 'type' in part
    ? [`[${String(part.type).replace(/^input_|_url$/g, '')} ${harnessDigest(part).slice(0, 8)}]`] : []).join('\n');
};
export const isRequest = (message: SharedState['messages'][number]) =>
  startsTurn(message) && requestWords(message) !== '';

/** How a request was asked, apart from the history before it and what its tools answered. */
export const turnContext = (state: SharedState, userIndex: number, variables?: Record<string, unknown>): Omit<RecordedTurn, 'tools' | 'messages'> => ({
  input: requestWords(state.messages[userIndex]),
  executionInputs: { variables, mcpAppContexts: state.mcpAppContexts },
  invocation: !state.personaAttribution ? 'flow' : state.personaInstructionContext ? 'persona-activity' : 'persona-behavior',
  ...(state.personaAttribution ? { personaToolPolicy: {
    maintenanceMemoryProposal: Boolean(state.executionAuthority?.proposePersonaMemoryMaintenance),
  } } : {}),
});

/** The request at `userIndex` with the tool results that came after it, up to the person's next request. */
export function recordedTurn(state: SharedState, userIndex: number, variables?: Record<string, unknown>): RecordedTurn {
  const messages = state.messages;
  const next = messages.findIndex((message, index) => index > userIndex && startsTurn(message));
  const turn = messages.slice(userIndex + 1, next < 0 ? undefined : next);
  const results = new Map(turn.flatMap(message => message.role === 'tool' && typeof message.content === 'string'
    ? [[message.tool_call_id, message.content] as const] : []));
  const tools: HarnessToolReplay[] = [];
  for (const message of turn) {
    for (const call of message.role === 'assistant' ? message.tool_calls ?? [] : []) {
      const output = results.get(call.id);
      if (call.type !== 'function' || output === undefined) continue;
      let args: unknown;
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { continue; }
      if (!args || typeof args !== 'object' || Array.isArray(args)) continue;
      const recorded = { arguments: args as Record<string, unknown>, output,
        recordingId: harnessDigest({ chat: state.conversationId, call: call.id }) };
      tools.push({ name: call.function.name, ...recorded });
      const mapping = state.toolNameMap?.[call.function.name];
      if (mapping) tools.push({ name: `${mapping.server}::${mapping.tool}`, ...recorded });
    }
  }
  return { ...turnContext(state, userIndex, variables), tools, messages: structuredClone(messages.slice(0, userIndex + 1)) };
}

/** The answered requests of a chat before message number `before`, newest first, with the tools of apps that answered in them. */
function* answeredRequests({ messages, toolNameMap }: Pick<SharedState, 'messages' | 'toolNameMap'>, before: number) {
  let answered = false;
  let results = new Set<string>();
  let tools: string[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'tool') results.add(message.tool_call_id);
    else if (message.role === 'assistant') {
      answered ||= messageText(message).trim() !== '' || Boolean(message.media?.length);
      for (const call of message.tool_calls?.toReversed() ?? []) {
        if (call.type !== 'function' || !results.has(call.id)) continue;
        const mapping = toolNameMap?.[call.function.name];
        tools.push(mapping ? `${mapping.server}::${mapping.tool}` : call.function.name);
      }
    } else if (startsTurn(message)) {
      if (answered && index < before && isRequest(message)) {
        yield { index, message, tools: [...new Set(tools.toReversed().filter(name => name.includes('::')))] };
      }
      answered = false; results = new Set(); tools = [];
    }
  }
}

/** The saved request an example stands for, or nothing when that chat or message is gone. */
export async function findRecordedTurn(from: NonNullable<HarnessCase['from']>): Promise<RecordedTurn | undefined> {
  const state = await loadConversationStateReadOnly(from.conversationId);
  const index = state?.messages.findIndex(message => message.id === from.messageId && isRequest(message)) ?? -1;
  return state && index >= 0 ? recordedTurn(state as SharedState, index) : undefined;
}

const PAGE = 20;

/**
 * Answered requests from the chats with an agent, newest first. `cursor` is the `next` of the page before: the chat the
 * page ended in, and before which of its messages the next one goes on.
 */
export async function listHarnessExamples(owner: HarnessOwner, cursor?: string): Promise<HarnessExamplePage> {
  const slotKey = owner.kind === 'persona' ? (await getBehaviorBinding(owner.behaviorId))?.slotKey : undefined;
  const place = (chat: { id: string; updatedAt?: number }) => `${String(chat.updatedAt ?? 0).padStart(15, '0')}-${chat.id}`;
  const [, before, reached] = /^(\d+)~(.*)$/.exec(cursor ?? '') ?? [];
  const chats = (await knownConversationSummaries())
    .filter(chat => owner.kind === 'flow' ? chat.flowId === owner.flowId && !chat.personaId
      : chat.personaId === owner.personaId && (chat.personaBehaviorSlotKey ?? 'primary') === slotKey)
    .map(chat => ({ chat, at: place(chat) }))
    .filter(({ at }) => reached === undefined || at < reached || (at === reached && before !== '0'))
    .sort((a, b) => a.at < b.at ? 1 : -1);
  const examples: HarnessExamplePage['examples'] = [];
  let lastPosition = 0;
  for (const [index, { chat, at }] of chats.entries()) {
    try {
      const state = await loadConversationStateReadOnly(chat.id);
      for (const { index: position, message, tools } of state ? answeredRequests(state as SharedState, at === reached ? Number(before) : Infinity) : []) {
        if (examples.length === PAGE) return { examples, next: `${lastPosition}~${at}` };
        examples.push({ from: { conversationId: chat.id, messageId: message.id }, chat: chat.title ?? '', at: message.timestamp,
          input: requestWords(message), tools });
        lastPosition = position;
      }
    } catch (error) {
      log.warn('A chat could not be read and gives no examples', { conversationId: chat.id, error });
    }
    if (examples.length === PAGE && index < chats.length - 1) return { examples, next: `0~${at}` };
  }
  return { examples, next: null };
}
