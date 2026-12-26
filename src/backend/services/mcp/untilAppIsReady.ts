import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { APP_UPDATE_WAIT_STATUS } from '@/shared/types/mcp/appWait';
import { workspaceCacheKey } from '@/utils/workspace';
import { untilFilesAreReady } from './restingApps';

interface Wait { chat: string }

const host = globalThis as typeof globalThis & { __flujoWaitsForApps?: Set<Wait> };
const waits = host.__flujoWaitsForApps ??= new Set();

/** Whether something in this chat waits until an app is updated, or its computer is back. Stop then ends its run at once. */
export const isWaitingForApp = (conversationId: string): boolean =>
  [...waits].some(({ chat }) => chat === workspaceCacheKey(conversationId));

export function tellWait(conversationId: string, app: string, kind = APP_UPDATE_WAIT_STATUS): () => void {
  const wait = { chat: workspaceCacheKey(conversationId) };
  const tell = (state: 'waiting' | 'over') => executionEventBus.emit(conversationId, { type: 'model:status', kind, state, app });
  waits.add(wait);
  tell('waiting');
  return () => { waits.delete(wait); tell('over'); };
}

/**
 * Lets a chat wait as long as the files of an app change, and says so in the chat. False when it was stopped meanwhile.
 * Work that nobody can stop does not wait here: `connectServer` gives it an answer after a while.
 */
export async function untilAppIsReady(
  read: () => Promise<MCPServerConfig | null>, { conversationId, signal }: { conversationId?: string; signal?: AbortSignal },
): Promise<boolean> {
  if (!signal) return true;
  let over: (() => void) | undefined;
  try {
    await untilFilesAreReady(read, { signal, onWait: ({ name, shownName }) => { over ??= conversationId ? tellWait(conversationId, shownName || name) : undefined; } });
    return true;
  } catch (error) {
    if (signal.aborted) return false;
    throw error;
  } finally {
    over?.();
  }
}
