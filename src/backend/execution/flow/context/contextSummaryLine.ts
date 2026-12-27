import { randomUUID } from 'node:crypto';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { EmitFn } from '@/shared/types/execution/events';
import { contextCompactionStatus } from '@/shared/types/contextCompaction';
import { createLogger } from '@/utils/logger';
import { getConversationStates } from '../conversationStateRegistry';
import type { WireContextResult } from './wireContext';
import type { SharedState } from '../types';
import { eventsOfShownMessages, shownMessages } from '../shownMessages';

const log = createLogger('backend/execution/flow/context/contextSummaryLine');

export function contextSummaryLine(
  messages: readonly FlujoChatMessage[],
  boundaryId: string,
  nodeId: string | undefined,
  timestamp = Date.now(),
): FlujoChatMessage | undefined {
  if (messages.some(message => message.contextSummary?.boundaryId === boundaryId)) return undefined;
  return {
    id: `context-summary-${randomUUID()}`,
    role: 'assistant',
    content: COMPACTION_SUMMARY_MARKER,
    timestamp,
    outOfContext: true,
    contextSummary: { boundaryId },
    ...(nodeId ? { processNodeId: nodeId } : {}),
  };
}

export function showContextSummaryLine(state: SharedState, boundaryId: string, nodeId: string | undefined, emit: EmitFn): boolean {
  const message = contextSummaryLine(shownMessages(state), boundaryId, nodeId);
  if (!message) return false;
  for (const event of eventsOfShownMessages([message])) emit(event);
  return true;
}

export const contextCompactionProgress = (notify: (status: ReturnType<typeof contextCompactionStatus>) => void) =>
  (active: boolean) => notify(contextCompactionStatus(active));

export function showContextSummaryAfterCompaction(
  compaction: WireContextResult | null | undefined,
  conversationId: string | undefined,
  nodeId: string | undefined,
  emit: EmitFn | undefined,
): void {
  if (!compaction?.checkpoint || !conversationId || !emit) return;
  const state = getConversationStates().get(conversationId);
  if (!state) return;
  try { showContextSummaryLine(state, compaction.checkpoint.boundaryId, nodeId, emit); }
  catch (error) { log.warn('Could not show the context summary line yet; the next model call tries again', { conversationId, error }); }
}
