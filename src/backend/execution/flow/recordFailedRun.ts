import type { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from './FlowExecutor';
import { executionEventBus } from './engine/ExecutionEventBus';
import { normalizeChatError } from './normalizeError';
import { persistConversationState } from './persistConversationState';

const log = createLogger('backend/execution/flow/recordFailedRun');

/** A run threw instead of ending. Its chat says so, and everybody who follows it hears that the run is over. */
export async function recordFailedRun(conversationId: string, error: unknown): Promise<void> {
  const state = FlowExecutor.conversationStates.get(conversationId);
  if (state) {
    state.status = 'error';
    state.lastResponse = { success: false, error: error instanceof Error ? error.message : String(error) };
    if (!state.errorEventEmitted) {
      state.errorEventEmitted = true;
      state.lastError = normalizeChatError(error);
    }
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state)
      .catch(storageError => log.error(`Failed to save error state for conversation ${conversationId}:`, storageError));
  }
  executionEventBus.emitterFor(conversationId)({
    type: 'run:done',
    status: 'error',
    ...(state?.lastError ? { error: state.lastError } : {}),
  });
}
