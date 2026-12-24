import path from 'node:path';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { knownBranch } from '@/backend/services/projects/projectBranches';
import type { ChatProjectBinding } from '@/backend/services/projects/chatProjectBindings';
import { deriveLastErrorFromLastResponse } from './normalizeError';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import type { SharedState } from './types';

/** One line that fits under a chat in the list. */
export function lineOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return [...value.replace(/\s+/g, ' ').trim()].slice(0, 200).join('') || undefined;
}

/** What a chat waits for, whether its run is still there or not. */
export function savedWaitOf(state: SharedState): Pick<ConversationSummary, 'waitingFor' | 'waitingSince' | 'waitingText'> {
  const asked = state.pendingInputs?.[0];
  if (asked) {
    const text = lineOf(asked.text);
    return { waitingFor: asked.kind, waitingSince: asked.askedAt, ...(text ? { waitingText: text } : {}) };
  }
  if (state.status !== 'awaiting_tool_approval') return {};
  const text = lineOf(state.humanTask?.prompt || state.humanTask?.title || state.pendingToolCalls?.[0]?.function?.name);
  return {
    waitingFor: state.humanTask ? 'question' : 'approval',
    waitingSince: state.updatedAt || 0,
    ...(text ? { waitingText: text } : {}),
  };
}

function machineOf(state: SharedState): string | undefined {
  const messages = state.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const machine = messages[index].fleetRun?.machineName;
    if (machine) return machine;
  }
  return undefined;
}

export function chatFolderOf(binding: ChatProjectBinding): NonNullable<ConversationSummary['folder']> {
  const branch = knownBranch(binding.path);
  return { path: binding.path, name: path.basename(binding.project), ...(branch ? { branch } : {}) };
}

function latestAssistantText(state: SharedState): string | undefined {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    const message = state.messages[index];
    if (message.role === 'assistant' && typeof message.content === 'string' && message.content.trim()) {
      return message.content;
    }
  }
  return undefined;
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
  const isAutomation = state.source === 'schedule'
    || (!state.source && Boolean(state.plannedExecutionId) && !state.parentConversationId);
  if (!isAutomation) return state.title || fallbackTitle;

  if (state.status === 'completed' || state.status === 'capped') {
    const outputText = typeof state.lastResponse === 'string' && state.lastResponse.trim()
      ? state.lastResponse
      : latestAssistantText(state);
    if (outputText) return buildConversationTitle(outputText);
  }

  const executionName = state.statisticsPlannedExecutionName?.trim();
  return executionName ? buildConversationTitle(executionName) : 'Automation run';
}

export function summarizeConversation(state: SharedState, fallbackId: string): ConversationSummary {
  const agentName = state.flowSnapshot?.name ?? state.statisticsFlowName;
  const machine = machineOf(state);
  return {
    id: state.conversationId || fallbackId,
    title: conversationSidebarTitle(state),
    flowId: state.flowId || null,
    ...(state.status ? { status: state.status } : {}),
    createdAt: state.createdAt || 0,
    updatedAt: state.updatedAt || 0,
    ...(state.lastUserMessageAt !== undefined ? { lastUserMessageAt: state.lastUserMessageAt } : {}),
    ...(state.plannedExecutionId !== undefined ? { plannedExecutionId: state.plannedExecutionId } : {}),
    ...(state.parentConversationId !== undefined ? { parentConversationId: state.parentConversationId } : {}),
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
    ...(state.personaAttribution?.activityId
      ? { activityId: state.personaAttribution.activityId }
      : {}),
    ...(state.personaAttribution?.behaviorRevisionId
      ? { behaviorRevisionId: state.personaAttribution.behaviorRevisionId }
      : {}),
    ...savedWaitOf(state),
    ...(agentName && !isQuickChatFlowId(state.flowId) ? { agentName } : {}),
    ...(machine ? { machine } : {}),
    ...(state.status === 'error' && !isStoppedConversation(state) ? (() => {
      const err = state.lastError ?? deriveLastErrorFromLastResponse(state.lastResponse);
      return err
        ? { lastError: { message: err.message, ...(err.code ? { code: err.code } : {}), ...(err.errorClass ? { errorClass: err.errorClass } : {}) } }
        : {};
    })() : {}),
  };
}
