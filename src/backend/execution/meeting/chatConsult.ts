import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MeetingEvent, MeetingRecord } from '@/shared/types/meeting';
import type { StorageKey } from '@/shared/types/storage';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { getQuickChatModelId } from '@/utils/shared/quickChat';

const MAX_TRANSCRIPT_CHARS = 24_000;

function extractMessageText(message: FlujoChatMessage): string {
  if (typeof message.content === 'string') return message.content.trim();
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

export interface ConsultOriginContext {
  title: string;
  openingPrompt: string;
  hostFlowId?: string;
  hostModelId?: string;
  hostTitle?: string;
  isPersonaChat: boolean;
}

export async function buildConsultPromptFromConversation(
  conversationId: string,
  options: { upToMessageId?: string; ask?: string } = {},
): Promise<ConsultOriginContext> {
  const state = await loadConversationState(conversationId);
  if (!state) {
    throw new Error(`Origin conversation "${conversationId}" was not found.`);
  }

  const lines: string[] = [];
  for (const msg of state.messages) {
    if (msg.disabled || (msg.depth && msg.depth > 0)) continue;
    if (msg.flujoNotice) continue;
    if (msg.role === 'user') {
      const text = extractMessageText(msg);
      if (text) {
        const speaker = msg.agentMessage?.senderName
          ? `Agent (${msg.agentMessage.senderName})`
          : 'User';
        lines.push(`[${speaker}]\n${text}`);
      }
    } else if (msg.role === 'assistant') {
      const text = extractMessageText(msg);
      const toolSummary = msg.tool_calls?.length
        ? `(Used tools: ${msg.tool_calls.map((tc) => ('function' in tc ? tc.function?.name : undefined)).filter(Boolean).join(', ')})`
        : '';
      const combined = [text, toolSummary].filter(Boolean).join('\n');
      if (combined) {
        lines.push(`[Host Assistant]\n${combined}`);
      }
    }
    if (options.upToMessageId && msg.id === options.upToMessageId) {
      break;
    }
  }

  let transcript = lines.join('\n\n');
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = `…[earlier messages omitted]…\n\n${transcript.slice(-MAX_TRANSCRIPT_CHARS)}`;
  }

  const ask =
    options.ask?.trim()
    || 'Provide a concise, independent second opinion on the conversation above: point out blind spots, trade-offs, or better alternatives.';
  const chatTitle = state.title?.trim() || 'Talk conversation';
  const title = (options.ask?.trim() ? `Second opinion: ${options.ask.trim()}` : `Second opinion · ${chatTitle}`).slice(0, 160);

  const openingPrompt = [
    `Conversation context ("${chatTitle}"):`,
    transcript || '(No prior messages in the conversation yet.)',
    `Question / Request:\n${ask}`,
  ].join('\n\n');

  const quickModelId = getQuickChatModelId(state.flowSnapshot);

  return {
    title,
    openingPrompt,
    ...(state.flowId && !quickModelId ? { hostFlowId: state.flowId } : {}),
    ...(quickModelId ? { hostModelId: quickModelId } : {}),
    hostTitle: chatTitle,
    isPersonaChat: isPersonaOwnedConversationState(state),
  };
}

export interface PassiveChatAgentEntry {
  id: string;
  senderConversationId: string;
  senderName: string;
  content: string;
  kind: 'message' | 'completion';
}

export async function appendPassiveMessagesToChat(
  conversationId: string,
  entries: readonly PassiveChatAgentEntry[],
): Promise<number> {
  if (!entries.length) return 0;

  const toChatMsg = (entry: PassiveChatAgentEntry): FlujoChatMessage => ({
    id: entry.id,
    role: 'user',
    timestamp: Date.now(),
    injected: true,
    content: entry.content,
    agentMessage: {
      senderConversationId: entry.senderConversationId,
      senderName: entry.senderName,
      recipientConversationId: conversationId,
      kind: entry.kind,
    },
  });

  const live = FlowExecutor.conversationStates.get(conversationId);
  if (
    live
    && !live.isCancelled
    && (live.status === 'running' || live.status === 'awaiting_tool_approval' || live.status === 'paused_debug')
  ) {
    let count = 0;
    for (const entry of entries) {
      if (!live.messages.some((m) => m.id === entry.id)) {
        enqueueSteeringMessage(conversationId, toChatMsg(entry));
        count += 1;
      }
    }
    return count;
  }

  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state) return 0;

    if (isPersonaOwnedConversationState(state) || state.executionExtensionOwned) {
      let queued = 0;
      for (const entry of entries) {
        if (!state.messages.some((m) => m.id === entry.id)) {
          enqueueSteeringMessage(conversationId, toChatMsg(entry));
          queued += 1;
        }
      }
      return queued;
    }

    const existingIds = new Set(state.messages.map((m) => m.id));
    const added: FlujoChatMessage[] = [];
    for (const entry of entries) {
      if (existingIds.has(entry.id)) continue;
      const msg = toChatMsg(entry);
      state.messages.push(msg);
      added.push(msg);
      existingIds.add(entry.id);
    }
    if (added.length === 0) return 0;

    FlowExecutor.conversationStates.set(conversationId, state);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    await appendRawForState(
      state,
      added.map((message) => ({ type: 'message', message })),
    );
    return added.length;
  });
}

export async function deliverConsultRoundToOriginChat(
  meeting: MeetingRecord,
  events: readonly MeetingEvent[],
): Promise<number> {
  if (!meeting.origin?.conversationId) return 0;
  const spokeEvents = events.filter(
    (event): event is Extract<MeetingEvent, { type: 'participant:spoke' }> =>
      event.type === 'participant:spoke' && Boolean(event.content.trim()),
  );
  if (spokeEvents.length === 0) return 0;

  const entries: PassiveChatAgentEntry[] = spokeEvents.map((event) => {
    const participant = meeting.participants.find((p) => p.id === event.participantId);
    return {
      id: `consult-${meeting.id}-${event.turnId}`,
      senderConversationId: participant?.conversationId ?? event.participantId,
      senderName: event.participantName,
      content: `[Second opinion from ${event.participantName}]\n${event.content.trim()}`,
      kind: 'message',
    };
  });

  return appendPassiveMessagesToChat(meeting.origin.conversationId, entries);
}
