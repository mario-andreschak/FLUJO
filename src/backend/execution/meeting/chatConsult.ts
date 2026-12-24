import type { FleetRunInfo } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MeetingEvent, MeetingRecord } from '@/shared/types/meeting';
import type { StorageKey } from '@/shared/types/storage';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { appendRawForState, recoverConversationTranscript } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { COMPACTION_SUMMARY_MARKER } from '@/backend/execution/flow/handlers/summarizingCompaction';
import type { SharedState } from '@/backend/execution/flow/types';
import { withMeetingControlLock } from '@/backend/services/meetings/controlLock';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { getQuickChatModelId } from '@/utils/shared/quickChat';
import { MeetingActionError } from './meetingAccess';
import { textFromMessage } from './remoteAndModelParticipants';

const MAX_TRANSCRIPT_CHARS = 24_000;

export interface ConsultOriginContext {
  title: string;
  openingPrompt: string;
  hostFlowId?: string;
  hostModelId?: string;
  isPersonaChat: boolean;
}

/** The chat up to and including the chosen message, whatever kind that is; the whole chat when none is chosen. */
function messagesUpTo(messages: FlujoChatMessage[], messageId: string | undefined): FlujoChatMessage[] {
  if (!messageId) return messages;
  const chosen = messages.findIndex((message) => message.id === messageId);
  if (chosen < 0) throw new MeetingActionError('upToMessageId is not a message of this chat.', 400);
  return messages.slice(0, chosen + 1);
}

/** The messages the guests read: none that is left out, no step of an agent inside, no notice of FLUJO, no tool result. */
function messagesForGuests(messages: FlujoChatMessage[], leftOut: ReadonlySet<string>): FlujoChatMessage[] {
  return messages.filter((message) =>
    (message.role === 'user' || message.role === 'assistant')
    && !message.disabled && !leftOut.has(message.id) && !(message.depth && message.depth > 0) && !message.flujoNotice);
}

/** What `one` says goes out with `other`: the same text, also inside the result a sub-agent returned, or the same tool call. */
function isRepeatedIn(one: FlujoChatMessage, other: FlujoChatMessage): boolean {
  const text = textFromMessage(one);
  return (text !== '' && `\n\n${textFromMessage(other)}\n\n`.includes(`\n\n${text}\n\n`))
    || Boolean(one.tool_calls?.some((call) => other.tool_calls?.some((same) => same.id === call.id && same.function?.name === call.function?.name)));
}

/**
 * Refuses when a message the person disabled could go out after all. The page names messages by the id it shows, and
 * the chat can have the same message saved under another id or without one. So an id must be one of the saved messages,
 * or one the page shows from the chat's log whose words are in nothing the guests get: a step of an agent inside, or
 * an earlier message that left the chat's memory.
 */
async function assertStaysOut(state: SharedState, leftOut: ReadonlySet<string>, going: FlujoChatMessage[]): Promise<void> {
  const saved = new Set(state.messages.map((message) => message.id));
  const missing = [...leftOut].filter((id) => !saved.has(id));
  if (missing.length === 0) return;
  const shown = new Map((await recoverConversationTranscript(state)).messages.map((message) => [message.id, message]));
  const isUnknown = missing.some((id) => !shown.has(id));
  const isTwice = missing.some((id) => going.some((message) => shown.has(id) && isRepeatedIn(shown.get(id)!, message)));
  if (!isUnknown && !isTwice) return;
  // A message saved without an id gets another made-up one at each reload; the next turn of the chat saves one for it.
  const first = going.some((message) => !message.id) ? 'Send a message in this chat, wait for its answer' : "Wait until the chat's answer is finished";
  throw new MeetingActionError(
    `FLUJO could not make sure that a message you disabled stays out, so nobody was asked. ${first}, reload the chat, `
      + `disable ${isTwice ? 'every message with that text' : 'the message'} again and ask once more.`,
    409,
  );
}

export async function buildConsultPromptFromConversation(
  conversationId: string,
  options: { upToMessageId?: string; leftOutMessageIds?: readonly string[]; ask?: string } = {},
): Promise<ConsultOriginContext> {
  const state = await loadConversationState(conversationId);
  if (!state) {
    throw new Error(`Origin conversation "${conversationId}" was not found.`);
  }

  const leftOut = new Set(options.leftOutMessageIds);
  // A saved summary retells earlier messages without saying which, so with any message left out it stays out too.
  const isAnyLeftOut = leftOut.size > 0 || state.messages.some((message) => message.disabled);
  const going = messagesForGuests(messagesUpTo(state.messages, options.upToMessageId), leftOut)
    .filter((message) => !isAnyLeftOut || !textFromMessage(message).startsWith(COMPACTION_SUMMARY_MARKER));
  await assertStaysOut(state, leftOut, going);

  const lines: string[] = [];
  for (const msg of going) {
    if (msg.role === 'user') {
      const text = textFromMessage(msg);
      if (text) {
        const speaker = msg.agentMessage?.senderName
          ? `Agent (${msg.agentMessage.senderName})`
          : 'User';
        lines.push(`[${speaker}]\n${text}`);
      }
    } else if (msg.role === 'assistant') {
      const text = textFromMessage(msg);
      const toolSummary = msg.tool_calls?.length
        ? `(Used tools: ${msg.tool_calls.map((tc) => ('function' in tc ? tc.function?.name : undefined)).filter(Boolean).join(', ')})`
        : '';
      const combined = [text, toolSummary].filter(Boolean).join('\n');
      if (combined) {
        lines.push(`[Host Assistant]\n${combined}`);
      }
    }
  }

  let transcript = lines.join('\n\n');
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = `…[earlier messages omitted]…\n\n${transcript.slice(-MAX_TRANSCRIPT_CHARS)}`;
  }

  const ask =
    options.ask?.trim()
    || 'Provide a concise, independent second opinion on the conversation above: point out blind spots, trade-offs, or better alternatives.';
  // Never the chat's name: it is made of words of its messages, also of one that is disabled or that a split left behind.
  const title = (options.ask?.trim() ? `Second opinion: ${options.ask.trim()}` : 'Second opinion').slice(0, 160);

  const openingPrompt = [
    'Conversation context:',
    transcript || '(No prior messages in the conversation yet.)',
    `Question / Request:\n${ask}`,
  ].join('\n\n');

  const quickModelId = getQuickChatModelId(state.flowSnapshot);

  return {
    title,
    openingPrompt,
    ...(state.flowId && !quickModelId ? { hostFlowId: state.flowId } : {}),
    ...(quickModelId ? { hostModelId: quickModelId } : {}),
    isPersonaChat: isPersonaOwnedConversationState(state),
  };
}

interface PassiveChatAgentEntry {
  id: string;
  senderConversationId: string;
  senderName: string;
  content: string;
  kind: 'message' | 'completion';
  fleetRun?: FleetRunInfo;
}

const LOCKED_CHAT_RECHECK_MS = 100;
/** How long answers wait for a chat that is busy with something else than a turn, such as shortening its history. */
const BUSY_CHAT_WAIT_MS = 5_000;

function runningChat(conversationId: string): SharedState | undefined {
  const live = FlowExecutor.conversationStates.get(conversationId);
  return live && !live.isCancelled
    && (live.status === 'running' || live.status === 'awaiting_tool_approval' || live.status === 'paused_debug')
    ? live
    : undefined;
}

/**
 * Adds messages to a chat without giving it a turn. `saved`: the chat has them. `waiting`: they are still due, because
 * its running agent only saves them at its next step or the chat stays busy. `gone`: there is no such chat.
 */
async function appendPassiveMessagesToChat(
  conversationId: string,
  entries: readonly PassiveChatAgentEntry[],
  busyChatWaitMs: number,
): Promise<'saved' | 'waiting' | 'gone'> {
  const toChatMsg = (entry: PassiveChatAgentEntry): FlujoChatMessage => ({
    id: entry.id,
    role: 'user',
    timestamp: Date.now(),
    injected: true,
    content: entry.content,
    ...(entry.fleetRun ? { fleetRun: entry.fleetRun } : {}),
    agentMessage: {
      senderConversationId: entry.senderConversationId,
      senderName: entry.senderName,
      recipientConversationId: conversationId,
      kind: entry.kind,
    },
  });
  const missingFrom = (state: Pick<SharedState, 'messages'>) => {
    const known = new Set(state.messages.map((message) => message.id));
    return entries.filter((entry) => !known.has(entry.id));
  };
  const handOver = (missing: readonly PassiveChatAgentEntry[]): 'saved' | 'waiting' => {
    for (const entry of missing) enqueueSteeringMessage(conversationId, toChatMsg(entry));
    return missing.length ? 'waiting' : 'saved';
  };

  // A chat that is just starting its turn holds its lock before it counts as running; waiting for that lock would
  // hold the answers back until the whole turn ended. The meeting does not wait for a chat that stays busy.
  const giveUpAt = Date.now() + busyChatWaitMs;
  for (;;) {
    const live = runningChat(conversationId);
    if (live) return handOver(missingFrom(live));
    if (!isConversationExecutionLocked(conversationId)) break;
    if (Date.now() >= giveUpAt) return 'waiting';
    await new Promise((resolve) => { setTimeout(resolve, LOCKED_CHAT_RECHECK_MS); });
  }

  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state) return 'gone';
    const missing = missingFrom(state);
    if (isPersonaOwnedConversationState(state) || state.executionExtensionOwned) return handOver(missing);
    if (missing.length === 0) return 'saved';

    const added = missing.map(toChatMsg);
    state.messages.push(...added);
    try {
      await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    } catch (error) {
      // Left in memory, they would count as saved at the next try.
      state.messages = state.messages.filter((message) => !added.includes(message));
      throw error;
    }
    FlowExecutor.conversationStates.set(conversationId, state);
    await appendRawForState(
      state,
      added.map((message) => ({ type: 'message', message })),
    );
    return 'saved';
  });
}

function chatEntryOf(meeting: MeetingRecord, event: MeetingEvent): PassiveChatAgentEntry | undefined {
  if (event.type === 'participant:spoke' && event.content.trim()) {
    const participant = meeting.participants.find((candidate) => candidate.id === event.participantId);
    return {
      id: `consult-${meeting.id}-${event.turnId}`,
      senderConversationId: participant?.conversationId ?? event.participantId,
      senderName: event.participantName,
      content: `[Second opinion from ${event.participantName}]\n${event.content.trim()}`,
      kind: 'message',
      ...(event.fleetRun ? { fleetRun: event.fleetRun } : {}),
    };
  }
  if (event.type === 'breakout:completed' && event.childKind === 'ultrateam') {
    return {
      id: `consult-${event.eventId}`,
      senderConversationId: event.leadConversationId ?? `meeting-${meeting.id}`,
      senderName: 'Ultrateam',
      content: `[Ultrateam result]\n${event.summary}`,
      kind: 'completion',
    };
  }
  return undefined;
}

/**
 * Brings every answer of a meeting into the chat it was asked from. The meeting remembers how far the chat has them
 * saved, so this can run again at any time (after a restart, when the meeting is opened) without losing or repeating
 * an answer.
 */
export async function mirrorAnswersToOriginChat(
  meetingId: string,
  { busyChatWaitMs = BUSY_CHAT_WAIT_MS }: { busyChatWaitMs?: number } = {},
): Promise<void> {
  const meeting = await getMeeting(meetingId);
  if (!meeting?.origin?.conversationId || (meeting.mirroredSeq ?? -1) >= meeting.lastEventSeq) return;
  const events = await readMeetingEvents(meetingId, { fromSeq: (meeting.mirroredSeq ?? -1) + 1 });
  const entries = events
    .map((event) => chatEntryOf(meeting, event))
    .filter((entry): entry is PassiveChatAgentEntry => entry !== undefined);
  if (events.length === 0) return;
  if (entries.length > 0 && await appendPassiveMessagesToChat(meeting.origin.conversationId, entries, busyChatWaitMs) !== 'saved') return;
  const savedUpTo = events[events.length - 1].seq;
  await withMeetingControlLock(meetingId, async () => {
    const latest = await getMeeting(meetingId);
    if (!latest || (latest.mirroredSeq ?? -1) >= savedUpTo) return;
    await saveMeeting({ ...latest, mirroredSeq: savedUpTo });
  });
}
