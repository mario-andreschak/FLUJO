import path from 'path';
import { promises as fs } from 'fs';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { commitExecutionExtensionMutation, isExecutionProtectedState } from '@/backend/execution/extensions';
import { indexSavedConversation } from './conversationIndex';
import type { SharedState } from './types';

export type { ConversationStatus, ConversationSummary } from '@/shared/types/conversationSummary';
export { conversationSidebarTitle, summarizeConversation } from './summarizeConversation';
export { listConversationSummaries } from './conversationIndex';

const log = createLogger('backend/execution/flow/conversationSummaryStore');

async function writeSummary(id: string, state: SharedState): Promise<void> {
  assertSafeCollectionId(id);
  if (isExecutionProtectedState(state) && !state.executionExtensionContext) return;
  if (state.personaAttribution && !state.executionAuthority) {
    throw new Error(
      'Persona-attributed conversation summaries require current execution authority.',
    );
  }
  const write = async () => {
    const file = path.join(getWorkspaceDataDir(), 'db', 'conversations', `${id}.json`);
    await indexSavedConversation(id, state, await fs.stat(file));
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
