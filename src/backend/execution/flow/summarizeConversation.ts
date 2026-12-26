import path from 'node:path';
import pick from 'lodash/pick';
import { MEMORY_UPKEEP_ROLE } from '@/shared/types/enduringAgent';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { HeldToolCall } from '@/shared/types/approval';
import { END_REASON } from '@/shared/types/chatPage';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import type { QuestionPrompt } from '@/shared/types/execution/events';
import { lineOf } from '@/shared/utils/lineOf';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { knownBranch } from '@/backend/services/projects/projectBranches';
import type { ChatProjectBinding } from '@/backend/services/projects/chatProjectBindings';
import type { SavedChat } from './chatSetup/setupOfChat';
import { findLastSavedMessage } from './conversationFiles';
import { deriveLastErrorFromLastResponse } from './normalizeError';
import { hasAllAnswers, pausedUntil, plainToolName, shownStatus } from './pendingInputs';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import { tellsMachine } from './shownMessages';
import type { SharedState } from './types';

export type ChatWait = Pick<ConversationSummary, 'waitingFor' | 'waitingSince' | 'waitingText' | 'waitingAbout' | 'resumesAt'>;

/** What stands in the list for these questions. */
export function waitOfQuestions(questions: readonly QuestionPrompt[]): Pick<ChatWait, 'waitingText' | 'waitingAbout'> {
  const [{ prompt, permission, skill }] = questions;
  const text = lineOf(prompt);
  return {
    ...(text ? { waitingText: text } : {}),
    ...(permission || skill ? { waitingAbout: { ...(permission ? { permission } : {}), ...(skill ? { skill } : {}) } } : {}),
  };
}

/** What stands in the list for a call that needs a yes. */
export function waitOfCall(state: Parameters<typeof plainToolName>[0], call: HeldToolCall): Pick<ChatWait, 'waitingText' | 'waitingAbout'> {
  const helper = call.asks?.helper;
  return { waitingText: lineOf(plainToolName(state, call)), ...(helper ? { waitingAbout: { helper } } : {}) };
}

/** What went wrong, when the chat ended with an error and nobody stopped it. */
export function errorOf(state: SavedChat): NormalizedChatError | undefined {
  return state.status === 'error' && !isStoppedConversation(state)
    ? state.lastError ?? deriveLastErrorFromLastResponse(state.lastResponse) : undefined;
}

/** Nobody but the person hears that this chat ended with an error. */
const isLedByPerson = ({ source, parentRunId, parentConversationId, plannedExecutionId, unattended, meetingParticipant }: SavedChat): boolean =>
  source === 'chat' && !parentRunId && !parentConversationId && !plannedExecutionId && !unattended && !meetingParticipant;

/** What a chat waits for, whether its run is still there or not. */
export function savedWaitOf(state: SavedChat): ChatWait {
  const resumesAt = pausedUntil(state);
  if (resumesAt !== undefined) return { resumesAt };
  const asked = state.pendingInputs?.find((input) => input.kind !== 'pause');
  if (asked) {
    const text = lineOf(asked.text);
    return {
      waitingFor: asked.kind === 'approval' && asked.cutOff ? 'decision' : asked.kind,
      waitingSince: asked.askedAt,
      ...(text ? { waitingText: text } : {}),
      ...(asked.kind === 'question' && asked.questions.length ? waitOfQuestions(asked.questions) : {}),
      ...(asked.kind === 'approval' ? waitOfCall(state, asked.toolCall) : {}),
    };
  }
  const error = errorOf(state);
  if (error && isLedByPerson(state)) {
    return { waitingFor: 'decision', waitingSince: state.lastError?.occurredAt ?? state.updatedAt ?? 0, waitingText: lineOf(error.message) };
  }
  if (state.status !== 'awaiting_tool_approval' || hasAllAnswers(state)) return {};
  const held = state.pendingToolCalls?.[0];
  const text = lineOf(state.humanTask?.prompt || state.humanTask?.title);
  return {
    waitingFor: state.humanTask ? 'question' : 'approval',
    waitingSince: state.updatedAt || 0,
    ...(text ? { waitingText: text } : held && !state.humanTask ? waitOfCall(state, held) : {}),
  };
}

export const hasEnded = ({ status }: Pick<SharedState, 'status'>): boolean => status === 'completed' || status === 'capped' || status === 'error';

/** It has ended, and an agent has not heard yet what it came to. */
export const owesResult = (state: Pick<SharedState, 'status' | 'resultFor'>): boolean => hasEnded(state) && Boolean(state.resultFor?.length);

function machineOf(state: SharedState): string | undefined {
  return state.messages?.findLast(tellsMachine)?.fleetRun?.machineName;
}

export function chatFolderOf(binding: ChatProjectBinding): NonNullable<ConversationSummary['folder']> {
  const branch = knownBranch(binding.path);
  return { path: binding.path, name: path.basename(binding.project), ...(branch ? { branch } : {}) };
}

const isAnswer = (message: FlujoChatMessage): boolean =>
  message.role === 'assistant' && typeof message.content === 'string' && message.content.trim() !== '';

function isAutomation(state: SharedState): boolean {
  return state.source === 'schedule'
    || (!state.source && Boolean(state.plannedExecutionId) && !state.parentConversationId);
}

function isTitledByAnswer(state: SharedState): boolean {
  return isAutomation(state) && (state.status === 'completed' || state.status === 'capped')
    && !(typeof state.lastResponse === 'string' && state.lastResponse.trim());
}

/** A saved chat with only the messages its summary is made from. */
export async function withSummaryMessages(conversationId: string, saved: SharedState): Promise<SharedState> {
  const machine = await findLastSavedMessage(conversationId, saved, tellsMachine, segment => segment.tellsMachine);
  const answer = isTitledByAnswer(saved) ? await findLastSavedMessage(conversationId, saved, isAnswer) : undefined;
  return { ...saved, messages: [machine, answer].filter(message => message !== undefined) };
}

/**
 * Resolve the title exposed by the conversation-list API.
 *
 * Automation prompts include a fenced trigger-data block for the model. That
 * content is useful in the transcript, but makes every saved automation look
 * identical in the sidebar. Successful automation runs therefore use their
 * returned output as the preview title. While output is unavailable (running,
 * paused, or failed), use the planned-execution name and never the trigger
 * prompt. Descendant subflow conversations keep their own authored titles.
 */
export function conversationSidebarTitle(
  state: SharedState,
  fallbackTitle = 'Untitled Conversation',
): string {
  if (!isAutomation(state)) return state.title || fallbackTitle;

  if (state.status === 'completed' || state.status === 'capped') {
    const outputText = isTitledByAnswer(state) ? state.messages.findLast(isAnswer)?.content as string | undefined : state.lastResponse as string;
    if (outputText) return buildConversationTitle(outputText);
  }

  const executionName = state.statisticsPlannedExecutionName?.trim();
  return executionName ? buildConversationTitle(executionName) : 'Automation run';
}

/** The chat this one stands under: the one that asked for it, or the meeting it takes part in. */
export const chatAboveOf = ({ parentConversationId, meetingParticipant }: Pick<SharedState, 'parentConversationId' | 'meetingParticipant'>): string | undefined =>
  parentConversationId ?? meetingParticipant?.belongsTo ?? meetingParticipant?.meetingId;

export function summarizeConversation(state: SharedState, fallbackId: string): ConversationSummary {
  const agentName = state.flowSnapshot?.name ?? state.statisticsFlowName;
  const machine = machineOf(state);
  const error = errorOf(state);
  return {
    id: state.conversationId || fallbackId,
    title: conversationSidebarTitle(state),
    flowId: state.flowId || null,
    ...(state.status ? { status: shownStatus(state) } : {}),
    createdAt: state.createdAt || 0,
    updatedAt: state.updatedAt || 0,
    ...(state.lastUserMessageAt !== undefined ? { lastUserMessageAt: state.lastUserMessageAt } : {}),
    ...(state.plannedExecutionId !== undefined ? { plannedExecutionId: state.plannedExecutionId } : {}),
    ...(chatAboveOf(state) !== undefined ? { parentConversationId: chatAboveOf(state) } : {}),
    ...(state.rootConversationId !== undefined ? { rootConversationId: state.rootConversationId } : {}),
    ...(state.subflowLane?.sessionKey ? { sessionKey: state.subflowLane.sessionKey } : {}),
    ...(state.subflowLane?.sessionIdentity ? { sessionIdentity: state.subflowLane.sessionIdentity } : {}),
    ...(state.recovery ? { recovery: state.recovery } : {}),
    ...(state.source !== undefined ? { source: state.source } : {}),
    ...(isExecutionProtectedState(state) ? { executionExtensionOwned: true as const } : {}),
    ...(isPersonaOwnedConversationState(state)
      ? { personaOwned: true as const }
      : {}),
    ...(state.personaArchived ? { personaArchived: true as const } : {}),
    ...((state.personaAttribution?.personaId ?? state.personaTargetId)
      ? { personaId: state.personaAttribution?.personaId ?? state.personaTargetId }
      : {}),
    ...((state.personaAttribution?.personaId ?? state.personaTargetId) && state.personaBehaviorSlotKey
      ? { personaBehaviorSlotKey: state.personaBehaviorSlotKey }
      : {}),
    ...(state.personaInstructionContext?.behaviorSlotKey === MEMORY_UPKEEP_ROLE ? { isMemoryUpkeep: true as const } : {}),
    ...(state.isTry ? { isTry: true as const } : {}),
    ...(state.personaAttribution?.activityId
      ? { activityId: state.personaAttribution.activityId }
      : {}),
    ...(state.personaAttribution?.behaviorRevisionId
      ? { behaviorRevisionId: state.personaAttribution.behaviorRevisionId }
      : {}),
    ...savedWaitOf(state),
    ...(owesResult(state) ? { owesResult: true as const } : {}),
    ...(state.meetingRoom ? { meetingHeardUpTo: state.meetingRoom.heardUpTo } : {}),
    ...(state.meetingRoom?.from ? { meetingFrom: state.meetingRoom.from } : {}),
    ...(agentName && !isQuickChatFlowId(state.flowId) ? { agentName } : {}),
    ...(machine ? { machine } : {}),
    ...(state.broughtIn ? { broughtIn: pick(state.broughtIn, 'app', 'at', 'goneFolder', 'mark') } : {}),
    ...pick(state, 'branchOf', 'versionOf'),
    ...(error ? { lastError: pick(error, END_REASON) } : {}),
  };
}
