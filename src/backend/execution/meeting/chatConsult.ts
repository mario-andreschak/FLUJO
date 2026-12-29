import type { FleetRunInfo } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { SECOND_OPINION_TITLE, type CreateMeetingParticipantInput, type MeetingEvent, type MeetingRecord } from '@/shared/types/meeting';
import type { StorageKey } from '@/shared/types/storage';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { tellLogLine } from '@/backend/execution/flow/chatNews';
import { asNextAnswerFinds, memoryAgentOf } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { allocateSeqWithoutLine, appendRawForState, warmConversationSequence } from '@/backend/execution/flow/conversationLog';
import { deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { withoutDisabledMessages } from '@/backend/execution/flow/disabledMessages';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { chatThatTakesChanges } from '@/backend/execution/flow/restingChat';
import { enqueueSteeringMessage, peekSteeringMessages, watchSteeringDelivery } from '@/backend/execution/flow/steeringInbox';
import { COMPACTION_SUMMARY_MARKER } from '@/backend/execution/flow/handlers/summarizingCompaction';
import type { SharedState } from '@/backend/execution/flow/types';
import { loadChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { isForSomebodyElse, whoseSavedWork, type WhoseWork } from '@/backend/services/accounts/whoseWork';
import { withMeetingControlLock } from '@/backend/services/meetings/controlLock';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, meetingsOfChat, saveMeeting } from '@/backend/services/meetings/store';
import { getQuickChatModelId, isQuickChatFlowId } from '@/utils/shared/quickChat';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { anotherAIFor } from './anotherAI';
import { MeetingActionError } from './meetingAccess';
import { textFromMessage } from './remoteAndModelParticipants';

export interface ConsultOriginContext {
  title: string;
  openingPrompt: string;
  /** The last message the guests read, so a guest that is asked later reads the same chat. */
  upToMessageId?: string;
  hostPersonaId?: string;
  hostFlowId?: string;
  hostModelId?: string;
  isPersonaChat: boolean;
  /** The AI FLUJO picks when nobody is named. */
  anotherAI: () => Promise<CreateMeetingParticipantInput>;
}

const DEFAULT_CONTEXT_TOKENS = 200_000;
/** Cautious: English text has about four characters in a token, code and other languages fewer. */
const CHARACTERS_PER_TOKEN = 3;

/**
 * How much of a chat a guest reads: half of what its AI can still hold beside what the guest has already, the rest is
 * for its own work and later rounds. A guest that has a lot already keeps only the newest of it in mind.
 */
export function chatCharactersFor(contextTokens = DEFAULT_CONTEXT_TOKENS, hasAlready: readonly FlujoChatMessage[] = []): number {
  const whole = contextTokens * CHARACTERS_PER_TOKEN;
  const used = hasAlready.reduce((sum, message) => sum + textFromMessage(message).length, 0);
  return Math.floor(Math.max(whole - used, whole / 2) / 2);
}

/** The chat up to and including the chosen message, whatever kind that is; the whole chat when none is chosen. */
function messagesUpTo(messages: FlujoChatMessage[], messageId: string | undefined): FlujoChatMessage[] {
  if (!messageId) return messages;
  const chosen = messages.findIndex(({ id }) => id === messageId);
  if (chosen < 0) throw new MeetingActionError('upToMessageId is not a message of this chat.', 400);
  return messages.slice(0, chosen + 1);
}

/** The messages the guests read: none that is disabled, no step of an agent inside, no notice of FLUJO, no tool result, nothing that was only for some. */
function messagesForGuests(messages: FlujoChatMessage[]): FlujoChatMessage[] {
  const isAnyDisabled = messages.some((message) => message.disabled);
  return withoutDisabledMessages(messages).filter((message) =>
    (message.role === 'user' || message.role === 'assistant')
    && !(message.depth && message.depth > 0) && !message.flujoNotice && !message.notForAll
    // A saved summary retells earlier messages without saying which, so with any message disabled it stays out too.
    && !(isAnyDisabled && textFromMessage(message).startsWith(COMPACTION_SUMMARY_MARKER)));
}

function lineOf(message: FlujoChatMessage): string {
  const tools = message.role === 'assistant'
    ? (message.tool_calls ?? []).flatMap((call) => ('function' in call && call.function.name ? [call.function.name] : [])).join(', ')
    : '';
  const text = [textFromMessage(message), tools && `(Used tools: ${tools})`].filter(Boolean).join('\n');
  if (!text) return '';
  if (message.role === 'assistant') return `[Host Assistant]\n${text}`;
  return `[${message.agentMessage?.senderName ? `Agent (${message.agentMessage.senderName})` : 'User'}]\n${text}`;
}

const cutTo = (text: string, characters: number) => (text.length <= characters
  ? text
  : `${text.slice(0, Math.max(0, characters))}\n[The rest of this text, ${(text.length - characters).toLocaleString('en-US')} characters, is left out]`);

/**
 * The chat in at most `maxCharacters`. One that is longer keeps the request it began with, the summary FLUJO made of
 * its older part, and as many of the newest messages as fit; it says how many are missing.
 */
function chatWithin(messages: FlujoChatMessage[], summary: string, maxCharacters: number): string {
  const lines = messages.map(lineOf).filter(Boolean);
  if (lines.join('\n\n').length <= maxCharacters) return lines.join('\n\n');
  if (lines.length === 1) return cutTo(lines[0], maxCharacters);
  const share = Math.floor(maxCharacters / 4);
  const beginning = [cutTo(lines[0], share), summary && `[Summary of the older part]\n${cutTo(summary, share)}`].filter(Boolean).join('\n\n');
  let left = maxCharacters - beginning.length;
  let first = lines.length;
  while (first > 1 && lines[first - 1].length <= left) {
    first -= 1;
    left -= lines[first].length + 2;
  }
  // The newest message is what the question is about, so it comes even when it alone is longer than what is left.
  const newest = first === lines.length && lines.length > 1 ? [cutTo(lines[lines.length - 1], left)] : lines.slice(first);
  const missing = lines.length - 1 - newest.length;
  return [beginning, missing > 0 && `[${missing} messages in between are left out, because the whole chat is too long for you]`, ...newest]
    .filter(Boolean).join('\n\n');
}

/** FLUJO's own summary of the older part of what the guests read, when it made one. */
function savedSummary(state: SharedState, read: readonly FlujoChatMessage[]): string {
  const newest = Object.values(state.contextCheckpoints ?? {})
    .filter(({ summary, boundaryId }) => summary.trim() && read.some(({ id }) => id === boundaryId))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  return newest?.summary.trim() ?? '';
}

export async function buildConsultPromptFromConversation(
  conversationId: string,
  options: { upToMessageId?: string; ask?: string; maxCharacters?: number } = {},
): Promise<ConsultOriginContext> {
  const state = await loadConversationState(conversationId);
  if (!state) {
    throw new Error(`Origin conversation "${conversationId}" was not found.`);
  }
  const read = messagesUpTo(state.messages, options.upToMessageId);
  const goal = await loadChatGoal(conversationId);
  const transcript = chatWithin(messagesForGuests(read), savedSummary(state, read), options.maxCharacters ?? chatCharactersFor());
  const ask = options.ask?.trim();
  const next = asNextAnswerFinds(state);
  const hostPersonaId = memoryAgentOf(next);
  const isQuickChat = !hostPersonaId && (isQuickChatFlowId(next.flowId) || (!next.flowId && isQuickChatFlowId(next.flowSnapshot?.id)));
  const quickModelId = isQuickChat ? getQuickChatModelId(next.flowSnapshot) : undefined;
  return {
    // Never the chat's name: it is made of words of its messages, also of one that is disabled or that a split left behind.
    title: (ask || SECOND_OPINION_TITLE).slice(0, 160),
    openingPrompt: [
      'Conversation context (what tools answered in it is not included):',
      transcript || '(No prior messages in the conversation yet.)',
      goal && `The goal of this chat:\n${goal.text}`,
      `Question / Request:\n${ask || DEFAULT_ASK}`,
      'You are asked for your opinion. Read and search as much as you need. Everything else, such as changing a file, first asks the person, so do it only when the question calls for it.',
    ].filter(Boolean).join('\n\n'),
    upToMessageId: read.at(-1)?.id,
    ...(hostPersonaId ? { hostPersonaId } : {}),
    ...(!hostPersonaId && next.flowId && !quickModelId ? { hostFlowId: next.flowId } : {}),
    ...(quickModelId ? { hostModelId: quickModelId } : {}),
    isPersonaChat: isPersonaOwnedConversationState(state),
    anotherAI: () => anotherAIFor(state),
  };
}

const answerIdsOf = (meetingId: string) => `consult-${meetingId}-`;

/** What was written in the chat of a second opinion after `readUpTo`, without the answers of that second opinion. */
export async function chatSince(meeting: MeetingRecord, readUpTo: string | undefined, maxCharacters: number): Promise<string> {
  const { conversationId, wentOnToMessageId } = meeting.origin!;
  const chat = await loadConversationState(conversationId);
  const { messages = [] } = chat ?? {};
  const isRead = (id: string | undefined) => messages.findIndex((message) => message.id === id) + 1;
  const written = messages.slice(isRead(readUpTo), isRead(wentOnToMessageId));
  return chatWithin(messagesForGuests(written).filter(({ id }) => !id?.startsWith(answerIdsOf(meeting.id))), '', maxCharacters);
}

/** The newest message of a chat, or none when the chat is gone. */
export const newestMessageOf = async (conversationId: string): Promise<string | undefined> =>
  (await loadConversationState(conversationId))?.messages.at(-1)?.id;

const DEFAULT_ASK = 'Provide a concise, independent second opinion on the conversation above: point out blind spots, trade-offs, or better alternatives.';

interface PassiveChatAgentEntry {
  id: string;
  timestamp?: number;
  senderConversationId: string;
  senderName?: string;
  content: string;
  kind: 'asked' | 'opinion' | 'completion';
  asked?: string[];
  fleetRun?: FleetRunInfo;
}

function toPassiveChatMessage(conversationId: string, entry: PassiveChatAgentEntry): FlujoChatMessage {
  return {
    id: entry.id,
    role: 'user',
    timestamp: entry.timestamp ?? Date.now(),
    injected: true,
    content: entry.content,
    ...(entry.fleetRun ? { fleetRun: entry.fleetRun } : {}),
    agentMessage: {
      senderConversationId: entry.senderConversationId,
      ...(entry.senderName ? { senderName: entry.senderName } : {}),
      recipientConversationId: conversationId,
      kind: entry.kind,
      ...(entry.asked ? { asked: entry.asked } : {}),
    },
  };
}

/** How long answers wait for a chat that is busy with something else than a turn, such as shortening its history. */
const BUSY_CHAT_WAIT_MS = 5_000;

/**
 * Adds messages to a chat without giving it a turn. `saved`: the chat has them. `waiting`: they are still due, because
 * its running agent only saves them at its next step, works for somebody else than whoever asked, or the chat stays busy. `gone`: there is no such chat, also not in the trash.
 */
async function appendPassiveMessagesToChat(
  conversationId: string,
  entries: readonly PassiveChatAgentEntry[],
  { meetingId, busyChatWaitMs, isFor }: { meetingId: string; busyChatWaitMs: number; isFor: WhoseWork },
): Promise<'saved' | 'waiting' | 'gone'> {
  const toChatMsg = (entry: PassiveChatAgentEntry): FlujoChatMessage => toPassiveChatMessage(conversationId, entry);
  const missingFrom = (state: Pick<SharedState, 'messages'>) => {
    const known = new Set(state.messages.map((message) => message.id));
    return entries.filter((entry) => !known.has(entry.id));
  };
  const handOver = (missing: readonly PassiveChatAgentEntry[]): { outcome: 'saved' | 'waiting'; freshCount: number } => {
    const alreadyQueued = new Set(peekSteeringMessages(conversationId).map((message) => message.id));
    let freshCount = 0;
    for (const entry of missing) {
      if (!alreadyQueued.has(entry.id)) {
        freshCount += 1;
        const watch = watchSteeringDelivery(conversationId, entry.id);
        void watch.delivered.then(bindToCurrentWorkspace(async () => {
          await mirrorAnswersToOriginChat(meetingId).catch(() => undefined);
        }));
      }
      enqueueSteeringMessage(conversationId, toChatMsg(entry));
    }
    return { outcome: missing.length ? 'waiting' : 'saved', freshCount };
  };

  const notifyNew = async (freshCount: number) => {
    if (freshCount <= 0) return;
    await warmConversationSequence(conversationId);
    tellLogLine({ type: 'rewrite', conversationId, seq: allocateSeqWithoutLine(conversationId) });
  };

  // The meeting does not wait for a chat that stays busy.
  const chat = await chatThatTakesChanges(conversationId, busyChatWaitMs);
  if (chat === 'busy') return 'waiting';
  if (chat !== 'free') {
    if (isForSomebodyElse(isFor, chat)) return 'waiting';
    const { outcome, freshCount } = handOver(missingFrom(chat));
    await notifyNew(freshCount);
    return outcome;
  }

  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!state) return (await deletedConversations()).has(conversationId) ? 'waiting' : 'gone';
    const missing = missingFrom(state);
    if (isAnsweredByPersona(state) || state.executionExtensionOwned) {
      const { outcome, freshCount } = handOver(missing);
      await notifyNew(freshCount);
      return outcome;
    }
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

const isStart = ({ type }: MeetingEvent): boolean => type === 'meeting:started';

/** What the person wanted to know from the others. */
function questionOf({ id, mode, origin, participants }: MeetingRecord, event: MeetingEvent): PassiveChatAgentEntry | undefined {
  const asksAgain = event.type === 'meeting:resumed' && event.direction;
  if (mode !== 'consult' || !(isStart(event) || asksAgain)) return undefined;
  const asked = participants.filter(({ status }) => status !== 'left').map(({ name }) => name);
  return {
    id: `${answerIdsOf(id)}${asksAgain ? event.eventId : 'question'}`,
    timestamp: event.timestamp,
    senderConversationId: origin!.conversationId,
    content: `[The person asked ${asked.join(', ')} for a second opinion]\n${asksAgain || origin!.ask || ''}`,
    kind: 'asked',
    asked,
  };
}

function chatEntryOf(meeting: MeetingRecord, event: MeetingEvent): PassiveChatAgentEntry | undefined {
  if (event.type === 'participant:spoke' && event.content.trim()) {
    const participant = meeting.participants.find((candidate) => candidate.id === event.participantId);
    return {
      id: `${answerIdsOf(meeting.id)}${event.turnId}`,
      timestamp: event.timestamp,
      senderConversationId: participant?.conversationId ?? event.participantId,
      senderName: event.participantName,
      content: `[Second opinion from ${event.participantName}]\n${event.content.trim()}`,
      kind: 'opinion',
      ...(event.fleetRun ? { fleetRun: event.fleetRun } : {}),
    };
  }
  if (event.type === 'breakout:completed' && event.childKind === 'ultrateam') {
    return {
      id: `consult-${event.eventId}`,
      timestamp: event.timestamp,
      senderConversationId: event.leadConversationId ?? `meeting-${meeting.id}`,
      senderName: 'AI team',
      content: `[AI team result]\n${event.summary}`,
      kind: 'completion',
    };
  }
  return questionOf(meeting, event);
}

async function unmirroredEntriesOf(meeting: MeetingRecord): Promise<{ events: MeetingEvent[]; entries: PassiveChatAgentEntry[] }> {
  const events = await readMeetingEvents(meeting.id, { fromSeq: (meeting.mirroredSeq ?? -1) + 1 });
  // It starts anew after every restart, and the person asked only once.
  const firstStart = events.some(isStart) ? (await readMeetingEvents(meeting.id)).find(isStart) : undefined;
  const entries = events
    .filter((event) => !isStart(event) || event.seq === firstStart?.seq)
    .map((event) => chatEntryOf(meeting, event))
    .filter((entry): entry is PassiveChatAgentEntry => entry !== undefined);
  return { events, entries };
}

export async function dueConsultMessages(
  conversationId: string,
  state: Omit<SharedState, 'messages'>,
): Promise<FlujoChatMessage[]> {
  const due = (await meetingsOfChat(conversationId))
    .filter((meeting) => (meeting.mirroredSeq ?? -1) < meeting.lastEventSeq && !isForSomebodyElse(whoseSavedWork(meeting), state))
    .sort((a, b) => a.createdAt - b.createdAt);
  if (due.length === 0) return [];
  const out: FlujoChatMessage[] = [];
  for (const meeting of due) {
    const { entries } = await unmirroredEntriesOf(meeting);
    for (const entry of entries) out.push(toPassiveChatMessage(conversationId, entry));
  }
  return out;
}

/**
 * Brings what was asked and every answer of a meeting into the chat it was asked from. The meeting remembers how far the chat has them
 * saved, so this can run again at any time (after a restart, when the meeting is opened) without losing or repeating
 * an answer.
 */
export async function mirrorAnswersToOriginChat(
  meetingId: string,
  { busyChatWaitMs = BUSY_CHAT_WAIT_MS }: { busyChatWaitMs?: number } = {},
): Promise<void> {
  const meeting = await getMeeting(meetingId);
  if (!meeting?.origin?.conversationId || (meeting.mirroredSeq ?? -1) >= meeting.lastEventSeq) return;
  const { events, entries } = await unmirroredEntriesOf(meeting);
  if (events.length === 0) return;
  if (entries.length > 0 && await appendPassiveMessagesToChat(meeting.origin.conversationId, entries, { meetingId, busyChatWaitMs, isFor: whoseSavedWork(meeting) }) === 'waiting') return;
  const savedUpTo = events[events.length - 1].seq;
  await withMeetingControlLock(meetingId, async () => {
    const latest = await getMeeting(meetingId);
    if (!latest || (latest.mirroredSeq ?? -1) >= savedUpTo) return;
    await saveMeeting({ ...latest, mirroredSeq: savedUpTo });
  });
}
