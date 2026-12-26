import { runningChatsWith } from '@/backend/execution/flow/conversationStateRegistry';
import type { DeletedSummary } from '@/shared/types/trash';
import type { Flow } from '@/shared/types/flow';

const NAMES_IN_MESSAGE = 3;

/** The first few of these by name, and how many more there are. */
export function firstNames(names: readonly string[]): { names: string[]; more: number } {
  const all = [...new Set(names)];
  return { names: all.slice(0, NAMES_IN_MESSAGE), more: Math.max(0, all.length - NAMES_IN_MESSAGE) };
}

/** What a delete did: who keeps working with the old copy, and who needs another one now. */
export function deletedSummary(
  usedBy: (flow: Flow) => boolean,
  needsReplacement: readonly string[] = [],
): Omit<DeletedSummary, 'trashId'> {
  const { names, more } = firstNames(needsReplacement);
  return {
    runningChats: runningChatsWith(usedBy),
    needsReplacement: names.length + more,
    needsReplacementNames: names,
  };
}
