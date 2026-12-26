import { getConversationStates } from './conversationStateRegistry';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from './conversationExecutionLock';
import type { SharedState } from './types';

type SettingsOfAChat = Partial<Pick<SharedState, 'requireApproval' | 'chosen' | 'title' | 'firstWordsTitle'>>;

function stateOfRun(conversationId: string): SharedState | undefined {
  const live = isConversationExecutionLocked(conversationId) ? getConversationStates().get(conversationId) : undefined;
  return live?.status === 'running' && !live.ephemeral ? live : undefined;
}

export const isRunOfChatWorking = (conversationId: string): boolean => stateOfRun(conversationId) !== undefined;

/** The state a run works with right now, when others may change its settings. */
export function runningConversation(conversationId: string): SharedState | undefined {
  const live = stateOfRun(conversationId);
  return live?.personaAttribution || live?.personaInstructionContext || live?.personaTargetId || live?.personaArchived ? undefined : live;
}

/**
 * Changes a chat and saves it. When that fails, the chat is as it was before and the error goes on, so nothing counts
 * that a restart would forget. Nothing is saved when `change` says no.
 */
export async function changeAndSave(
  chat: SharedState,
  change: () => boolean | void | Promise<boolean | void>,
  save: () => Promise<void>,
): Promise<boolean> {
  const before = { ...chat };
  let changed: SharedState | undefined;
  try {
    if (await change() === false) return false;
    changed = { ...chat };
    await save();
    return true;
  } catch (error) {
    changed ??= { ...chat };
    for (const field of new Set([...Object.keys(before), ...Object.keys(changed)]) as Set<keyof SharedState>) {
      if (before[field] === changed[field] || chat[field] !== changed[field]) continue;
      if (field in before) Object.assign(chat, { [field]: before[field] });
      else Reflect.deleteProperty(chat, field);
    }
    throw error;
  }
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
  const live = 'requireApproval' in settings ? runningConversation(conversationId) : stateOfRun(conversationId);
  if (!live || (live.personaAttribution && !live.executionAuthority)) return undefined;
  await changeAndSave(live, () => { Object.assign(live, settings); }, () => persist(live));
  return live;
}

/**
 * Changes a chat no run is using and saves it. The caller holds its lock. A chat with a finished answer need not stay in
 * memory afterwards.
 */
export async function changeAtRest(
  conversationId: string,
  chat: SharedState,
  change: () => boolean | void | Promise<boolean | void>,
): Promise<void> {
  const [{ persistConversationAtRest }, { markTerminal }] = await Promise.all([
    import('./persistConversationState'),
    import('./conversationStateCache'),
  ]);
  const isSaved = await changeAndSave(chat, change, () => persistConversationAtRest(conversationId, chat));
  if (isSaved) await markTerminal(conversationId, chat, async () => undefined);
}

/** Changes a saved chat once no run is using it. Nothing is saved when `change` says no. */
export async function saveBetweenRuns(conversationId: string, change: (chat: SharedState) => boolean | Promise<boolean>): Promise<void> {
  await outsideConversationExecutionLock(() => withConversationExecutionLock(conversationId, async () => {
    const [{ forgetOutdatedCopy }, { loadConversationState }] = await Promise.all([import('./conversationStateCache'), import('./loadConversationState')]);
    await forgetOutdatedCopy(conversationId);
    const chat = await loadConversationState(conversationId);
    if (chat) await changeAtRest(conversationId, chat, () => change(chat));
  }));
}
