import { afterClosing, isClosing } from '@/backend/closing';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { captureChat, writeConversationFile } from './conversationFiles';
import { StorageKey } from '@/shared/types/storage';
import { SharedState } from './types';
import { isConversationDeleted } from './cancellation';
import { createLogger } from '@/utils/logger';
import { persistConversationSummary } from './conversationSummaryStore';
import { commitExecutionExtensionMutation } from '@/backend/execution/extensions';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { reconcileSubflowFold, hasSubflowFoldFence } from './subflowFoldFence';
import { publishConversation } from './conversationPublication';
import { workspaceCacheKey } from '@/utils/workspace';
import { traceSpan } from './turnTrace';

const log = createLogger('backend/execution/flow/persistConversationState');
const RUNTIME_FIELDS = new Set(['executionTrace', 'emit', 'executionAuthority', 'executionExtensionContext',
  'personaCoreAppRefs', 'abortSignal', 'mcpContext', 'messages', 'openMessage']);

/**
 * Persist a conversation's SharedState to storage WITHOUT the debug execution
 * trace.
 *
 * The trace (`executionTrace`) re-snapshots state on every step, so persisting
 * it grows the conversation file with each step. It lives in memory
 * (`FlowExecutor.conversationStates`) and is shipped to the debugger in the live
 * response, so it does not need to be durable. Every code path that writes a
 * conversation's state should go through here so the on-disk file stays lean.
 *
 * This is ALSO the single enforcement point for the ephemeral policy: a state
 * marked `ephemeral` (subflow child runs, future scheduler runs) is refused
 * outright, so it can never appear as a conversation in the chat sidebar. The
 * policy lives here, on the state, because per-call-site guards proved leaky —
 * an incremental persist path nobody remembered to guard wrote a subflow child
 * to disk. Do NOT add call-site `if (!ephemeral)` guards; they are redundant.
 */
export function persistConversationState(key: StorageKey, state: SharedState): Promise<void> {
  return traceSpan('persist.snapshot', () => persistConversationStateUntraced(key, state));
}

async function persistConversationStateUntraced(key: StorageKey, state: SharedState): Promise<void> {
  if (isClosing()) return afterClosing();
  if (state.executionExtensionOwned && !state.executionExtensionContext) throw new Error('trusted_execution_context_required');
  // Path-traversal guard (issue #126): the key/id becomes a filesystem path via
  // getFilePath(), so an id like "../encryption_key" would escape db/conversations/
  // and yield an arbitrary .json write. Validate the id embedded in the key AND
  // state.conversationId before any write path (incl. the early returns below).
  const CONV_PREFIX = 'conversations/';
  const idFromKey = String(key).startsWith(CONV_PREFIX) ? String(key).slice(CONV_PREFIX.length) : String(key);
  assertSafeCollectionId(idFromKey);
  if (state.conversationId != null) assertSafeCollectionId(state.conversationId);

  if (state.ephemeral) {
    log.debug(`Refusing to persist ephemeral state (key ${key}); ephemeral runs never reach the conversations store.`);
    return Promise.resolve();
  }
  // Deleted-conversation tombstone: a run that was in flight when its
  // conversation was deleted must not re-write the file at its next run
  // boundary (that resurrected deleted conversations in the sidebar).
  if (isConversationDeleted(state.conversationId)) {
    log.info(`Refusing to persist state for deleted conversation ${state.conversationId} (key ${key}).`);
    return Promise.resolve();
  }
  if (state.personaAttribution && !state.executionAuthority) {
    throw new Error(
      'Persona-attributed conversation persistence requires current execution authority.',
    );
  }
  const authority = state.executionAuthority;
  const extension = state.executionExtensionContext;
  state.appNamesAt ??= Date.now();
  const chat = captureChat(state);
  return publishConversation(workspaceCacheKey('conversation-publication', idFromKey), hasSubflowFoldFence(state) ? null : state, async snapshot => {
    // A prior ambiguous fold owns the live state. Reconcile it before using the
    // capture; if it changed the winner, capture that resolved state afresh.
    if (await reconcileSubflowFold(state) || snapshot === null) return persistConversationState(key, state);
    const saved = { ...snapshot, messages: chat.messages } as SharedState;
    // Persona-attributed work may persist only while its exact Activity fence is
    // current. The capability itself remains runtime-only and is stripped from
    // the durable snapshot below.
    const writeSnapshot = () => writeConversationFile(idFromKey, snapshot, chat);
    if (extension) {
      await commitExecutionExtensionMutation(extension, async () => {
        await writeSnapshot();
        await persistConversationSummary(idFromKey, saved);
      });
      return;
    }
    // Snapshot and its sidebar projection belong to one admitted mutation.
    // Nested storage writes retain their per-key queues and ownership checks,
    // while recovery capture drains both publications before reading either.
    await withWorkspaceMutation(async () => {
      if (authority?.commitWhileCurrent) {
        await authority.commitWhileCurrent(writeSnapshot);
      } else {
        await authority?.assertCurrent();
        await writeSnapshot();
      }
      await persistConversationSummary(idFromKey, saved);
    });
  }, RUNTIME_FIELDS);
}

/**
 * Saves a change a person made while nobody answers in the chat. In a chat of an agent with memory no one holds the
 * right to work there then, which the ordinary save asks for. The caller holds the chat's execution lock.
 */
export async function persistConversationAtRest(conversationId: string, state: SharedState): Promise<void> {
  if (!state.personaAttribution) return persistConversationState(`conversations/${conversationId}` as StorageKey, state);
  if (isClosing()) return afterClosing();
  if (state.ephemeral || isConversationDeleted(conversationId)) return;
  state.appNamesAt ??= Date.now();
  const chat = captureChat(state);
  await publishConversation(workspaceCacheKey('conversation-publication', conversationId), state, snapshot => withWorkspaceMutation(async () => {
    await writeConversationFile(conversationId, snapshot, chat);
    await persistConversationSummary(conversationId, { ...snapshot, messages: chat.messages } as SharedState);
  }), RUNTIME_FIELDS);
}
