import type { StorageKey } from '@/shared/types/storage';
import { getConversationStates } from './conversationStateRegistry';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from './conversationExecutionLock';
import type { SharedState } from './types';

type SettingsOfAChat = Partial<Pick<SharedState, 'requireApproval' | 'chosen' | 'title' | 'firstWordsTitle'>>;

/** The state a run works with right now, when others may change its settings. */
export function runningConversation(conversationId: string): SharedState | undefined {
  if (!isConversationExecutionLocked(conversationId)) return undefined;
  const live = getConversationStates().get(conversationId);
  if (!live || live.status !== 'running' || live.ephemeral || live.personaAttribution
    || live.personaInstructionContext || live.personaTargetId || live.personaArchived) return undefined;
  return live;
}

/**
 * Saves settings of a chat while its run goes on, without waiting for that run
 * to end: they go into the run's own state, so its later saves keep them.
 * Returns the saved state, or undefined when no run is going (the caller saves
 * the usual way then). A failed save puts the old values back and throws.
 */
export async function saveDuringRun(
  conversationId: string,
  settings: SettingsOfAChat,
  persist: (state: SharedState) => Promise<void>,
): Promise<SharedState | undefined> {
  const live = runningConversation(conversationId);
  if (!live) return undefined;
  const before = Object.fromEntries((Object.keys(settings) as Array<keyof SettingsOfAChat>).map(key => [key, live[key]]));
  Object.assign(live, settings);
  try {
    await persist(live);
    return live;
  } catch (error) {
    for (const key of Object.keys(settings) as Array<keyof SettingsOfAChat>) {
      if (live[key] === settings[key]) Object.assign(live, { [key]: before[key] });
    }
    throw error;
  }
}

/** Changes a saved chat once no run is using it. Nothing is saved when `change` says no. */
export async function saveBetweenRuns(conversationId: string, change: (state: SharedState | undefined) => state is SharedState): Promise<void> {
  await outsideConversationExecutionLock(() => withConversationExecutionLock(conversationId, async () => {
    const [{ loadConversationState }, { persistConversationState }, { markTerminal }] = await Promise.all([
      import('./loadConversationState'),
      import('./persistConversationState'),
      import('./conversationStateCache'),
    ]);
    const state = await loadConversationState(conversationId);
    if (!change(state)) return;
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    await markTerminal(conversationId, state, async () => undefined);
  }));
}
