import { getConversationStates } from './conversationStateRegistry';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { loadConversationFileMetadata, withConversationFile, type ConversationMetadata } from './conversationFiles';
import { StorageKey } from '@/shared/types/storage';
import { SharedState } from './types';
import { recoverMessagesFromLog, repairDanglingToolCalls, appendRawForState } from './conversationLog';
import { persistConversationState } from './persistConversationState';
import { createLogger } from '@/utils/logger';
import { isInterruptedRun, takeOverInterruptedRun } from './interruptedRun';
import { recoveryOwnerId } from './runOwner';
import { markDanglingToolEffectsUnknown } from './recoveryCheckpoint';
import { coalesceLoad, noteRead, noteWrite } from './conversationStateCache';
import { validateContextCheckpoints } from './context/checkpoint';
import { validateResponsesSessions } from '@/backend/services/model/adapters/responsesSessionState';
import { getCurrentWorkspace } from '@/utils/workspace';
import { assertExecutionConversationAccess, assertExecutionStateAccess, isExecutionProtectedState } from '@/backend/execution/extensions';

const log = createLogger('backend/execution/flow/loadConversationState');

/**
 * A Persona run or a protected run is only repaired by its owner. Without that owner's authority
 * its saved state may be read, but not replayed, reclassified or saved again.
 */
export function mayRepairSavedState(state: Omit<SharedState, 'messages'>): boolean {
  return (!state.personaAttribution || Boolean(state.executionAuthority))
    && (!isExecutionProtectedState(state) || Boolean(state.executionExtensionContext));
}

/**
 * Read canonical conversation state without adopting it into the runtime cache,
 * replaying logs, reconciling recovery, repairing tool calls, or persisting.
 * Live state is returned as a readonly view; callers must snapshot the fields
 * they inspect because an active run may continue updating it.
 *
 * With `throwOnReadError` a failed read is thrown instead of looking like an
 * unknown conversation.
 */
export function loadConversationStateReadOnly(
  conversationId: string,
  assertGuardEligibility?: (state?: unknown) => void,
  options: { throwOnReadError?: boolean } = {},
): Promise<Readonly<SharedState> | undefined> {
  return readWithoutRepair<Readonly<SharedState>>(conversationId, withConversationFile, assertGuardEligibility, options);
}

/** The same without the messages, for callers that ask whether a chat is there, whose it is or how it is set up. */
export function loadConversationMetadataReadOnly(
  conversationId: string,
  options: { throwOnReadError?: boolean } = {},
): Promise<Readonly<ConversationMetadata<SharedState>> | undefined> {
  return readWithoutRepair<Readonly<ConversationMetadata<SharedState>>>(conversationId,
    async (id, consume) => consume(await loadConversationFileMetadata<SharedState>(id)), undefined, options);
}

async function readWithoutRepair<Chat extends object>(
  conversationId: string,
  withSavedChat: (id: string, consume: (state: Chat | undefined) => Promise<Chat | undefined>) => Promise<Chat | undefined>,
  assertGuardEligibility: ((state?: unknown) => void) | undefined,
  options: { throwOnReadError?: boolean },
): Promise<Chat | undefined> {
  assertGuardEligibility?.();
  await assertExecutionConversationAccess(conversationId);
  try {
    assertSafeCollectionId(conversationId);
  } catch {
    log.warn('Rejected unsafe conversationId on read-only load', { conversationId });
    return undefined;
  }

  const live = getConversationStates().get(conversationId);
  if (live) {
    assertGuardEligibility?.(live);
    await assertExecutionStateAccess(live, conversationId);
    log.debug('Read state from memory without cache mutation', { conversationId });
    return live as Readonly<SharedState> & Chat;
  }

  let guardEligibilityFailed = false;
  try {
    return await withSavedChat(conversationId, async state => {
      try { assertGuardEligibility?.(state); }
      catch (error) { guardEligibilityFailed = true; throw error; }
      await assertExecutionStateAccess(state, conversationId);
      return state || undefined;
    });
  } catch (error) {
    if (options.throwOnReadError || guardEligibilityFailed) throw error;
    log.warn('Error reading conversation state without recovery', { conversationId, error });
    return undefined;
  }
}

/** Another FLUJO with the same folder can have worked in the chat since this one read it. What it saved counts then. */
export async function forgetOutdatedCopy(conversationId: string): Promise<void> {
  const chats = getConversationStates();
  const known = chats.get(conversationId);
  if (!known || known.ephemeral) return;
  const saved = (await loadConversationFileMetadata<SharedState>(conversationId))?.recovery;
  const isOutdated = saved !== undefined && saved.ownerId !== recoveryOwnerId() && saved.updatedAt > (known.recovery?.updatedAt ?? 0);
  if (isOutdated && chats.get(conversationId) === known) chats.delete(conversationId);
}

/**
 * Load a conversation's SharedState, preferring the in-memory map and falling
 * back to durable storage (adopting the loaded state into the map so subsequent
 * lookups hit memory). Returns undefined when the conversation is unknown or a
 * storage read fails.
 *
 * Centralizes the memory→storage lookup that the resume/control routes
 * (respond, debug/step, debug/continue, breakpoints, edit-state) each repeated.
 * NOTE: the cancel route deliberately keeps its own load (it treats a storage
 * read error as a hard 500 rather than "not found"), so it does not use this.
 *
 * Issue #413: the durable half is COALESCED per conversation id. Once the bounded
 * cache may evict a completed conversation, several control routes can miss at
 * the same instant; without coalescing each would independently replay the log
 * and re-persist the same dangling-tool repair.
 *
 * With `throwOnReadError` a failed read is thrown instead of looking like an
 * unknown conversation, for callers that would otherwise repeat its work.
 */
export async function loadConversationState(
  conversationId: string,
  options: { throwOnReadError?: boolean } = {},
): Promise<SharedState | undefined> {
  await assertExecutionConversationAccess(conversationId);
  // Path-traversal guard (issue #126): the conversationId becomes a filesystem
  // path via getFilePath(). Reject unsafe ids as "not found" to preserve the
  // existing undefined-on-failure contract for callers.
  try {
    assertSafeCollectionId(conversationId);
  } catch {
    log.warn('Rejected unsafe conversationId on load', { conversationId });
    return undefined;
  }
  if (getConversationStates().has(conversationId)) {
    await assertExecutionStateAccess(getConversationStates().get(conversationId), conversationId);
    log.debug('Loaded state from memory', { conversationId });
    noteRead(conversationId, true);
    return getConversationStates().get(conversationId);
  }
  noteRead(conversationId, false);
  try {
    return await coalesceLoad(conversationId, () => loadFromDurableStorage(conversationId));
  } catch (error) {
    if (options.throwOnReadError) throw error;
    return undefined;
  }
}

function validateSessions(state: SharedState, conversationId: string): void {
  state.responsesSessions = validateResponsesSessions(state.responsesSessions, { workspace: getCurrentWorkspace(), conversationId });
}

/** A run that began while this chat was read has its own copy, and that is the one that counts. */
function keepInMemory(conversationId: string, state: SharedState): SharedState {
  const live = getConversationStates().get(conversationId);
  if (live) return live;
  getConversationStates().set(conversationId, state);
  noteWrite(conversationId, state);
  return state;
}

/**
 * The durable half of the load: snapshot -> conversation-log replay ->
 * interrupted-recovery reconciliation -> dangling-tool repair -> cache adoption.
 * Extracted so `coalesceLoad` can guarantee exactly one execution per id.
 */
async function loadFromDurableStorage(conversationId: string): Promise<SharedState | undefined> {
  const storageKey = `conversations/${conversationId}` as StorageKey;
  try {
    return await withConversationFile<SharedState, SharedState | undefined>(conversationId, async state => {
      await assertExecutionStateAccess(state, conversationId);
      if (state) {
        log.debug('Loaded state from storage', { conversationId });
        // Persona snapshots deliberately omit their runtime capability. A read or
        // legacy control route may inspect that durable projection, but it must
        // never replay logs, classify interruption, repair tools, or persist a
        // replacement snapshot without first reacquiring the owning Activity.
        // The Persona dispatcher installs authority before runFlow performs these
        // recovery steps.
        if (!mayRepairSavedState(state)) {
          validateSessions(state, conversationId);
          return isInterruptedRun(state) ? state : keepInMemory(conversationId, state);
        }
        // Per-step durability lives in the append-only log; the snapshot is only
        // written at run boundaries. Fold in anything the snapshot missed.
        await recoverMessagesFromLog(state);
        const settled = await takeOverInterruptedRun(storageKey, state);
        if (!settled) return state;
        state = settled;
        validateSessions(state, conversationId);
        // Saves from before #1877 still hold the summary cache of the old trimming chain.
        delete (state as { compactionState?: unknown }).compactionState;
        state.contextCheckpoints = validateContextCheckpoints(state.contextCheckpoints, state.messages);
        // Issue #256: a crash mid-tool leaves an assistant tool_calls turn with no
        // matching role:'tool' result, which every provider 400s on. Heal it on
        // first load (covers /respond, /approvals, /debug/*, /edit-state) so the
        // conversation is well-formed before any request is built. Persist the
        // synthetic results to the append-only log AND back to the snapshot so the
        // repair survives even if no runFlow follows.
        try {
          const repaired = repairDanglingToolCalls(state);
          if (repaired.length) {
            log.info('Repaired dangling tool call(s) on load', { conversationId, count: repaired.length });
            markDanglingToolEffectsUnknown(state);
            await appendRawForState(state, [
              ...repaired.map(m => ({ type: 'message' as const, message: m })),
              { type: 'recovery:checkpoint', checkpoint: state.recovery!.currentCheckpoint! },
              { type: 'recovery:transition', recovery: { ...state.recovery! } },
            ]);
            await persistConversationState(storageKey, state);
          }
        } catch (repairError) {
          log.warn('Failed to repair dangling tool calls on load; continuing', { conversationId, repairError });
        }
        return keepInMemory(conversationId, state);
      }
      return undefined;
    });
  } catch (error) {
    log.warn('Error loading conversation state from storage', { conversationId, error });
    throw error;
  }
}
