import path from 'path';
import { promises as fs } from 'fs';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir } from '@/utils/workspace';
import {
  assertSafeCollectionId,
  runInWriteChain,
  writeFileAtomic,
} from '@/utils/storage/backend';
import type { SharedState } from './types';
import { deriveLastErrorFromLastResponse } from './normalizeError';
import { CONVERSATION_SUMMARY_VERSION as SUMMARY_VERSION, type ConversationSummary } from '@/shared/types/conversationSummary';
export type { ConversationStatus, ConversationSummary } from '@/shared/types/conversationSummary';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { commitExecutionExtensionMutation, isExecutionProtectedState } from '@/backend/execution/extensions';

const log = createLogger('backend/execution/flow/conversationSummaryStore');
interface IndexedConversationSummary extends ConversationSummary {
  version: typeof SUMMARY_VERSION;
  snapshotMtimeMs: number;
  snapshotSize: number;
}

function conversationsDir(): string {
  return path.join(getWorkspaceDataDir(), 'db', 'conversations');
}

function summariesDir(): string {
  return path.join(getWorkspaceDataDir(), 'db', 'conversation-summaries');
}

function snapshotPath(id: string): string {
  return path.join(conversationsDir(), `${id}.json`);
}

function summaryPath(id: string): string {
  return path.join(summariesDir(), `${id}.json`);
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
    ...(state.status === 'error' && !isStoppedConversation(state) ? (() => {
      const err = state.lastError ?? deriveLastErrorFromLastResponse(state.lastResponse);
      return err
        ? { lastError: { message: err.message, ...(err.code ? { code: err.code } : {}), ...(err.errorClass ? { errorClass: err.errorClass } : {}) } }
        : {};
    })() : {}),
  };
}

async function writeSummary(
  id: string,
  state: SharedState,
  stats?: { mtimeMs: number; size: number },
): Promise<void> {
  assertSafeCollectionId(id);
  if (isExecutionProtectedState(state) && !state.executionExtensionContext) return;
  if (state.personaAttribution && !state.executionAuthority) {
    throw new Error(
      'Persona-attributed conversation summaries require current execution authority.',
    );
  }
  const write = async () => {
    const snapshotStats = stats ?? await fs.stat(snapshotPath(id));
    const { upsertConversationIndexState } = await import('./conversationIndex');
    const summary = await upsertConversationIndexState(id, state, snapshotStats);
    const indexed: IndexedConversationSummary = {
      version: SUMMARY_VERSION,
      ...summary,
      snapshotMtimeMs: snapshotStats.mtimeMs,
      snapshotSize: snapshotStats.size,
    };
    await runInWriteChain(`conversation-summaries/${id}`, () =>
      writeFileAtomic(summaryPath(id), JSON.stringify(indexed, null, 2)));
  };
  if (state.executionExtensionContext) {
    await commitExecutionExtensionMutation(state.executionExtensionContext, write);
  } else if (state.executionAuthority?.commitWhileCurrent) {
    await state.executionAuthority.commitWhileCurrent(write);
  } else {
    await state.executionAuthority?.assertCurrent();
    await write();
  }
}

/** Refresh the derived summary after the authoritative snapshot has been saved. */
export async function persistConversationSummary(id: string, state: SharedState): Promise<void> {
  try {
    await writeSummary(id, state);
  } catch (error) {
    // The summary is a rebuildable index. A failed index write must never turn a
    // successful conversation-state write into a failed run.
    log.warn(`Could not refresh conversation summary ${id}; it will be rebuilt on list.`, error);
  }
}

/**
 * Privacy migrations cannot tolerate a stale identity-bearing sidecar. Unlike
 * the normal rebuildable-index path, surface any failure to the deletion
 * workflow so its durable tombstone remains retryable rather than completed.
 */
export async function persistConversationSummaryStrict(
  id: string,
  state: SharedState,
): Promise<void> {
  await writeSummary(id, state);
}

export async function deleteConversationSummary(id: string): Promise<void> {
  try {
    assertSafeCollectionId(id);
    await runInWriteChain(`conversation-summaries/${id}`, async () => {
      try {
        await fs.unlink(summaryPath(id));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    });
    const { removeConversationFromIndex } = await import('./conversationIndex');
    await removeConversationFromIndex(id);
  } catch (error) {
    // As with writes, stale derived index data must not turn a successful
    // authoritative conversation deletion into a failed API response.
    log.warn(`Could not delete conversation summary ${id}.`, error);
  }
}

export async function listConversationSummaries(): Promise<ConversationSummary[]> {
  const { getConversationIndexSnapshot } = await import('./conversationIndex');
  return (await getConversationIndexSnapshot()).summaries;
}
