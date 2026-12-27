import { randomUUID } from 'node:crypto';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { EmitFn } from '@/shared/types/execution/events';
import type { SharedState } from '../types';
import { eventsOfShownMessages, shownMessages } from '../shownMessages';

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
