import { runningChatsWith } from '@/backend/execution/flow/conversationStateRegistry';
import type { DeletedSummary } from '@/shared/types/trash';
import type { Flow } from '@/shared/types/flow';

const NAMES_IN_MESSAGE = 3;

/** What a delete did: who keeps working with the old copy, and who needs another one now. */
export function deletedSummary(
  usedBy: (flow: Flow) => boolean,
  needsReplacement: readonly string[] = [],
): Omit<DeletedSummary, 'trashId'> {
  const names = [...new Set(needsReplacement)];
  return {
    runningChats: runningChatsWith(usedBy),
    needsReplacement: names.length,
    needsReplacementNames: names.slice(0, NAMES_IN_MESSAGE),
  };
}
