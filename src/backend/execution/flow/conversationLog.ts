import { constants, promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { withConversationLogReadAdmission, ConversationLogReadPressureError, type ConversationReadReservation } from './conversationLogReadAdmission';
import {
  ExecutionEvent,
  ExecutionEventType,
  RawExecutionEvent,
} from '@/shared/types/execution/events';
import { FlujoChatMessage } from '@/shared/types/chat';
import { SharedState } from './types';
import { getConversationStates } from './conversationStateRegistry';
import { commitExecutionExtensionMutation, isExecutionProtectedState } from '@/backend/execution/extensions';
import { persistConversationState } from './persistConversationState';
import type { StorageKey } from '@/shared/types/storage';
import { isConversationDeleted } from './cancellation';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { conversationLogFiles } from './conversationFiles';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { scanConversationLogSequence, scanConversationLogSequenceAsync, requireAllocatableSequence, getConversationSequenceScanDiagnostics } from './conversationLogSequence';
import { CONVERSATION_SEQUENCE_REGISTRY_LIMITS, admitSequenceRegistryKey, insertSequenceRegistryKey, newSequenceRegistryAccounting, refuseNewSequenceRegistryKey, sequenceRegistryDiagnostics,
  type SequenceRegistryAccounting } from './conversationSequenceRegistry';
import { publishConversation, publishConversationBatch, flushConversationPublication, conversationPublicationSnapshotCommits, retryConversationPublication,
  fenceConversationPublication, conversationPublicationIsFenced, ConversationPublicationError } from './conversationPublication';
import { withConversationLogWriter, withConversationPublicationIntent } from './conversationPublicationIO';
import { traceSpan } from './turnTrace';
import { freezeFinishedMessages } from './conversationMessages';
import {
  clearConversationLogPositions,
  currentConversationLogPosition,
  noteConversationLogPosition,
  restoreConversationLogPosition,
} from './conversationLogPosition';

const log = createLogger('backend/execution/flow/conversationLog');

/**
 * Append-only per-conversation event log — the persistence half of the
 * conversation-as-projection model (execution-core v2, Phase 3).
 *
 * One JSONL file per conversation under db/conversation-logs/. Every persisted
 * step is an APPEND of one line instead of a rewrite of the whole conversation
 * JSON, and the displayed conversation is a pure projection of the log (see
 * projectMessages). The live SSE stream and this log are the same events: the
 * ExecutionEventBus taps every emit into appendFromBus, so "the live stream is
 * the log being appended".
 *
 * Ordering is FILE ORDER, and (since issue #261) `seq` is AUTHORITATIVE and
 * MONOTONIC: the log allocates the per-conversation sequence number itself (see
 * allocateSeq), so it is durable, never reset between runs, survives channel
 * garbage-collection and process restarts, and is stamped on log-only events
 * too (no more seq -1). Append order equals seq order, so a persisted `seq` is
 * a valid resume cursor for the SSE stream. Readers may still project by file
 * order (the two agree); consumers MAY now sort by / resume from seq.
 */

// Event types worth persisting. Excluded on purpose:
//  - model:start/delta/end — streaming noise; the final content arrives as a
//    'message' event anyway.
//  - tool:progress — same: live liveness ticks during a long tool call; the
//    outcome arrives as tool:result.
//  - run:paused / run:awaiting_approval / breakpoint:hit — transient control
//    signals for live subscribers; they describe the run's momentary state,
//    not the conversation.
const PERSISTED_EVENT_TYPES: ReadonlySet<ExecutionEventType> = new Set<ExecutionEventType>([
  'run:start',
  'run:done',
  'recovery:checkpoint',
  'recovery:transition',
  'recovery:retry',
  'node:enter',
  'node:exit',
  'node:snapshot',
  'node:changed-files',
  'model:dispatch',
  'model:dispatch-result',
  'handoff',
  'message',
  'message:removed',
  'tool:call',
  'tool:result',
  'usage',
  'subflow:start',
  'subflow:done',
  'resource:read',
  'resource:write',
  'error',
]);

// Conversation ids are UUIDs; anything else (path separators, dots) is refused
// so a hostile id can never escape the log directory.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

// Resolved per call: conversation logs live in the selected workspace's db/
// (#406), so this must not be captured at import time.
let logDirOverride: string | undefined;
const logDir = () =>
  logDirOverride ?? conversationLogFiles();

/**
 * Cache/chain key for a conversation. Conversation ids are unique only WITHIN a
 * workspace, so the process-wide seq counters and append chains must be
 * namespaced by workspace — otherwise workspace B would continue workspace A's
 * sequence numbering, or serialize its appends behind A's (#406).
 */
const ck = (conversationId: string) => workspaceCacheKey('conversation-log', conversationId);
const publicationKey = (conversationId: string) => workspaceCacheKey('conversation-publication', conversationId);

/**
 * Test seam: point the store at a temp directory. Returns the previous
 * override, or the newly installed directory on first setup.
 *
 * Install the override before resolving the return value. Global Jest setup
 * runs after each suite's mocks are registered; asking workspace/path helpers
 * for the production default at that point can execute an intentionally
 * partial suite mock before the test has even started.
 */
export function _setConversationLogDirForTests(dir: string): string {
  const previous = logDirOverride;
  logDirOverride = dir;
  // Counters are seeded from the store on cold start; switching stores must
  // re-seed from the new directory rather than reuse a stale counter.
  nextSeq.clear();
  clearConversationLogPositions();
  sequenceAccounting.keyBytes = 0;
  sequenceAccounting.accountedCount = 0;
  return previous ?? dir;
}

function logFilePath(conversationId: string): string {
  return path.join(logDir(), `${conversationId}.jsonl`);
}

export const CONVERSATION_LOG_PART_BYTES = 16 * 1024 * 1024;
const LOG_PART_FILE = /^\d{12}\.jsonl$/;

function logPartDirectory(conversationId: string): string {
  return path.join(logDir(), `${conversationId}.parts`);
}

function logPartFile(conversationId: string, index: number): string {
  return path.join(logPartDirectory(conversationId), `${String(index).padStart(12, '0')}.jsonl`);
}

async function hasCompleteLogPart(conversationId: string, index: number): Promise<boolean> {
  try {
    const existing = await fs.lstat(logPartFile(conversationId, index));
    return existing.isFile() && !existing.isSymbolicLink() && existing.size === CONVERSATION_LOG_PART_BYTES;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function cleanupExtraLogParts(conversationId: string, completeParts: number): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try { entries = await fs.readdir(logPartDirectory(conversationId), { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !LOG_PART_FILE.test(entry.name) || Number.parseInt(entry.name, 10) < completeParts) continue;
    await retryTransientFileOperation(() => fs.unlink(path.join(logPartDirectory(conversationId), entry.name)), {
      label: 'conversation-log-part-cleanup',
    });
  }
}

async function syncCompleteLogParts(conversationId: string, totalBytes: number, firstPart = 0): Promise<void> {
  const completeParts = Math.floor(totalBytes / CONVERSATION_LOG_PART_BYTES);
  const directory = logPartDirectory(conversationId);
  if (completeParts === 0) return cleanupExtraLogParts(conversationId, 0);
  await fs.mkdir(directory, { recursive: true });
  const parent = await fs.lstat(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error('Conversation log part directory is unsafe');
  const source = await fs.open(logFilePath(conversationId), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const buffer = Buffer.alloc(64 * 1024);
  try {
    const sourceStat = await source.stat();
    if (!sourceStat.isFile() || sourceStat.size < completeParts * CONVERSATION_LOG_PART_BYTES) {
      throw new Error('Conversation log changed while its parts were being written');
    }
    for (let index = firstPart; index < completeParts; index++) {
      const destination = logPartFile(conversationId, index);
      if (await hasCompleteLogPart(conversationId, index)) continue;
      const temporary = `${destination}.tmp-${randomUUID()}`;
      let output: Awaited<ReturnType<typeof fs.open>> | undefined;
      try {
        output = await fs.open(temporary, 'wx', 0o600);
        let copied = 0;
        while (copied < CONVERSATION_LOG_PART_BYTES) {
          const length = Math.min(buffer.length, CONVERSATION_LOG_PART_BYTES - copied);
          const read = await source.read(buffer, 0, length, index * CONVERSATION_LOG_PART_BYTES + copied);
          if (!read.bytesRead) throw new Error('Conversation log made no read progress while writing a part');
          let written = 0;
          while (written < read.bytesRead) {
            const result = await output.write(buffer, written, read.bytesRead - written, copied + written);
            if (!result.bytesWritten) throw new Error('Conversation log part made no write progress');
            written += result.bytesWritten;
          }
          copied += read.bytesRead;
        }
        await output.sync();
        await output.close();
        output = undefined;
        await replaceFileWithRetry(temporary, destination, { label: 'conversation-log-part-replace' });
      } finally {
        await output?.close().catch(() => undefined);
        await fs.unlink(temporary).catch(() => undefined);
      }
    }
  } finally {
    await source.close();
  }
  if (firstPart === 0) await cleanupExtraLogParts(conversationId, completeParts);
}

async function healConversationLogParts(conversationId: string, totalBytes: number, appendStart?: number): Promise<void> {
  try {
    let firstPart = 0;
    if (appendStart !== undefined) {
      const completedBefore = Math.floor(appendStart / CONVERSATION_LOG_PART_BYTES);
      if (completedBefore > 0 && await hasCompleteLogPart(conversationId, completedBefore - 1)) firstPart = completedBefore;
    }
    await syncCompleteLogParts(conversationId, totalBytes, firstPart);
  } catch (error) {
    log.warn('Conversation log parts will be repaired on the next read or append', { conversationId, error });
  }
}

// Per-conversation append chains so concurrent appends for the same log never
// interleave (mirrors saveItem's writeChains). Different conversations still
// append concurrently.
declare global {
  var __flujo_conversation_log_state_v1: {
    appendChains: Map<string, Promise<unknown>>;
    nextSeq: Map<string, number>;
    pendingCommits: Map<string, Set<Promise<unknown>>>;
    sequenceAccounting?: SequenceRegistryAccounting;
  } | undefined;
}
// Next's request and execution bundles can evaluate this module independently.
// Separate counters let one bundle append seq 1 after another had reached 52;
// separate chains also fail to serialize their writes. Share both for the whole
// process, retaining the existing workspace-qualified keys and disk cold start.
const processLogState = globalThis.__flujo_conversation_log_state_v1
  ??= { appendChains: new Map(), nextSeq: new Map(), pendingCommits: new Map(), sequenceAccounting: newSequenceRegistryAccounting() };
const appendChains = processLogState.appendChains;
const pendingCommits = processLogState.pendingCommits;

function trackCommit(conversationId: string, pending: Promise<void>): Promise<void> {
  const key = ck(conversationId);
  const commits = pendingCommits.get(key) ?? new Set<Promise<unknown>>();
  commits.add(pending);
  pendingCommits.set(key, commits);
  return pending.finally(() => {
    commits.delete(pending);
    if (!commits.size && pendingCommits.get(key) === commits) pendingCommits.delete(key);
  });
}

// --- Authoritative per-conversation sequence (issue #261) --------------------
// The JSONL file is the source of truth for ordering, so the LOG allocates the
// event `seq`: a durable, per-conversation, never-reset monotonic counter. Both
// the bus (ExecutionEventBus.emit) and the log-only append paths draw the seq
// they persist from here (allocateSeq), so the number written to disk — and
// used as an SSE resume cursor — is authoritative and strictly increasing
// across runs, channel garbage-collection, and process restarts.
//
// In-memory: Map<conversationId, nextSeq>. Cold-start (first allocation for a
// conversation this process has not seen, e.g. after restart) seeds the counter
// by scanning the existing .jsonl and resuming at max(seq)+1, ignoring
// legacy sentinel/non-numeric values — so pre-#261 logs are tolerated, never
// rewritten. The counter then stays in memory for the process lifetime.
const nextSeq = processLogState.nextSeq;
const sequenceAccounting = processLogState.sequenceAccounting ??= newSequenceRegistryAccounting();

/** Numeric process diagnostics only; no conversation/workspace identities. */
export function getConversationSequenceDiagnostics() {
  let pendingCommitCount = 0;
  for (const commits of pendingCommits.values()) pendingCommitCount += commits.size;
  return { ...sequenceRegistryDiagnostics(nextSeq, sequenceAccounting), ...getConversationSequenceScanDiagnostics(),
    pendingAppendChains: appendChains.size, pendingCommitConversations: pendingCommits.size, pendingCommits: pendingCommitCount };
}

/** Cold-start init of the durable counter from the complete descriptor snapshot. Runs at
 *  most once per conversation per process; a one-time synchronous read keeps
 *  allocateSeq usable from the bus's synchronous emit path. */
function initSeqIfNeeded(conversationId: string): string {
  if (conversationId.length * 2 > CONVERSATION_SEQUENCE_REGISTRY_LIMITS.maxKeyBytes) {
    // A legacy/HMR owner must survive, but do not concatenate a new giant key
    // just to refuse it. This exceptional lookup retains no additional string.
    const prefix = ck('');
    for (const key of nextSeq.keys()) {
      if (key.length === prefix.length + conversationId.length && key.startsWith(prefix) && key.endsWith(conversationId)) return key;
    }
    refuseNewSequenceRegistryKey(sequenceAccounting);
  }
  const key = ck(conversationId);
  if (nextSeq.has(key)) return key;
  admitSequenceRegistryKey(nextSeq, sequenceAccounting, key);
  // The bus also has virtual/nonpersistent channel IDs. They never qualify
  // for a durable log path; keep their process HWM without touching storage.
  const max = SAFE_ID.test(conversationId) ? scanConversationLogSequence(logFilePath(conversationId)) : -1;
  requireAllocatableSequence(max + 1);
  insertSequenceRegistryKey(nextSeq, sequenceAccounting, key, max + 1);
  return key;
}

/** Seed the cold-start counter off the event loop, so the first synchronous
 * allocation for a large history does not stall every other chat and stream.
 * Best effort: any failure leaves the synchronous path to decide. */
export async function warmConversationSequence(conversationId: string): Promise<void> {
  if (!SAFE_ID.test(conversationId) || conversationId.length * 2 > CONVERSATION_SEQUENCE_REGISTRY_LIMITS.maxKeyBytes) return;
  const key = ck(conversationId);
  if (nextSeq.has(key)) return;
  let max: number;
  try { max = await scanConversationLogSequenceAsync(logFilePath(conversationId)); }
  catch { return; }
  // A synchronous allocation may have seeded the counter while this scan ran.
  if (nextSeq.has(key) || ck(conversationId) !== key) return;
  try {
    requireAllocatableSequence(max + 1);
    admitSequenceRegistryKey(nextSeq, sequenceAccounting, key);
    insertSequenceRegistryKey(nextSeq, sequenceAccounting, key, max + 1);
  } catch { /* the synchronous path reports registry or arithmetic refusals */ }
}

/** Validate cold-start storage and arithmetic before a run may mutate/dispatch.
 * Does not consume a sequence or evict an existing process high-water mark. */
export function prepareConversationSequence(conversationId: string): void {
  const key = initSeqIfNeeded(conversationId);
  requireAllocatableSequence(nextSeq.get(key)!);
}

/**
 * Allocate the next authoritative monotonic seq for a conversation. Synchronous
 * (safe from the bus's emit path); the returned value is strictly greater than
 * every previously allocated/persisted seq for this conversation this process
 * lifetime, seeded from disk on cold start.
 */
export function allocateSeq(conversationId: string): number {
  const key = initSeqIfNeeded(conversationId);
  const seq = nextSeq.get(key)!;
  requireAllocatableSequence(seq);
  nextSeq.set(key, seq + 1);
  return seq;
}

/**
 * Highest authoritative seq allocated/persisted for a conversation, or -1 when
 * nothing exists yet. Seeds from disk on cold start. Callers that must observe
 * in-flight bus-tap appends should flushConversationLog() first.
 */
export async function latestSequence(conversationId: string): Promise<number> {
  if (!SAFE_ID.test(conversationId)) return -1;
  await warmConversationSequence(conversationId);
  const key = initSeqIfNeeded(conversationId);
  return nextSeq.get(key)! - 1;
}

function chainLogMutation(conversationId: string, task: () => Promise<void>): Promise<void> {
  const key = ck(conversationId);
  const run = publishConversation(publicationKey(conversationId), null, () => withWorkspaceMutation(task));
  appendChains.set(key, run);
  return run.finally(() => {
    if (appendChains.get(key) === run) appendChains.delete(key);
  });
}

/**
 * Is this conversation allowed to persist a log? The ephemeral policy travels
 * ON the state (see persistConversationState): a state marked `ephemeral`
 * (subflow child runs, scheduler runs) must never leave anything on disk. When
 * the state is unknown (not in the executor's map) we REFUSE — the safe
 * default, since every legitimate emitter has the state registered before it
 * emits (runFlow registers it before run:start; control routes load it first).
 */
function persistableState(conversationId: string): SharedState | undefined {
  try {
    // A deleted conversation's in-flight run keeps emitting until its next
    // cancellation check; those events must not re-create the just-deleted log.
    if (isConversationDeleted(conversationId)) return undefined;
    // Static, dependency-free registry (no FlowExecutor import cycle). A lazy
    // require of FlowExecutor resolved to undefined in the production bundle
    // and silently dropped every bus event (issue #1319).
    const state: SharedState | undefined = getConversationStates().get(conversationId);
    if (!state || state.ephemeral) return undefined;
    return state;
  } catch (err) {
    log.warn(`Could not resolve persistence policy for ${conversationId}; not persisting.`, { err });
    return undefined;
  }
}

async function commitConversationWrite<T>(
  state: SharedState,
  task: () => Promise<T>,
): Promise<T> {
  if (isExecutionProtectedState(state) && !state.executionExtensionContext) throw new Error('trusted_execution_context_required');
  if (state.executionExtensionContext) return commitExecutionExtensionMutation(state.executionExtensionContext, task);
  if (state.personaAttribution && !state.executionAuthority) {
    throw new Error(
      'Persona-attributed transcript persistence requires current execution authority.',
    );
  }
  if (!state.executionAuthority) return task();
  if (state.executionAuthority?.commitWhileCurrent) {
    return state.executionAuthority.commitWhileCurrent(task);
  }
  await state.executionAuthority.assertCurrent();
  return task();
}

function noteCoveredLogPosition(
  conversationId: string,
  offset: number,
  events: Iterable<{ seq?: unknown }>,
): void {
  let sequence = currentConversationLogPosition(conversationId)?.sequence ?? -1;
  for (const event of events) {
    if (Number.isSafeInteger(event.seq)) sequence = Math.max(sequence, event.seq as number);
  }
  noteConversationLogPosition(conversationId, { offset, sequence });
}

/**
 * Bus tap: persist a just-emitted (stamped) event to its conversation's log.
 * Events emitted while an earlier one is still waiting to be written join the
 * same pending batch (group commit), so a burst costs one durable append, not
 * one queued write per event. Capture rejects synchronously; asynchronous
 * failures fence the conversation and are surfaced by the durability flush.
 */
export function appendFromBus(event: ExecutionEvent): void {
  if (!PERSISTED_EVENT_TYPES.has(event.type)) return;
  if (!SAFE_ID.test(event.conversationId)) {
    log.warn(`Refusing to log event for unsafe conversation id`, { conversationId: event.conversationId });
    return;
  }
  const state = persistableState(event.conversationId);
  if (!state) return;
  const conversationId = event.conversationId;
  // Synchronous capture/admission can reject the emit before it acknowledges a
  // required event. Async failures leave a finite fence that flush must surface.
  const pending = publishConversationBatch(publicationKey(conversationId), event, async owned => {
    try {
      await retryConversationPublication(() => commitConversationWrite(state, () => withWorkspaceMutation(() =>
        withConversationPublicationIntent(conversationId, () =>
          withConversationLogWriter(logFilePath(conversationId), async writer => {
            const appendStart = writer.position();
            await traceSpan('log.write', () => writer.append(owned));
            await healConversationLogParts(conversationId, writer.position(), appendStart);
            noteCoveredLogPosition(conversationId, writer.position(), owned);
          })))));
    } catch (error) {
      fenceConversationPublication('required bus event was not acknowledged durably', error);
      throw error;
    }
  }, state);
  void trackCommit(conversationId, pending).catch((err) =>
    log.warn(`Failed to append event to conversation log ${event.conversationId}`, { err })
  );
}

/**
 * Direct append of log-only events for a run whose state we hold (turn-start
 * reconcile, incremental streamed-message persistence). These never touch the
 * live bus, so they are stamped here with a freshly allocated authoritative
 * seq (issue #261 — no more seq -1), drawn from the same durable per-conversation
 * counter as bus events. The ephemeral policy is checked on the state itself.
 * Awaitable so callers that need durability (reconcile before a run) can wait;
 * required publication errors propagate to the caller.
 */
export async function appendRawForState(state: SharedState, raws: RawExecutionEvent[]): Promise<void> {
  if (raws.length === 0) return;
  if (state.ephemeral) return;
  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) return;
  if (isConversationDeleted(conversationId)) return;
  try {
    const pending = publishConversation(publicationKey(conversationId), raws,
      owned => retryConversationPublication(() => commitConversationWrite(state, () => withWorkspaceMutation(() =>
        withConversationPublicationIntent(conversationId, () =>
          withConversationLogWriter(logFilePath(conversationId), async writer => {
            const appendStart = writer.position();
            await traceSpan('log.write', () => writer.append(owned));
            await healConversationLogParts(conversationId, writer.position(), appendStart);
            noteCoveredLogPosition(conversationId, writer.position(), owned as Array<{ seq?: unknown }>);
          }))))),
      undefined, owned => {
        for (const raw of owned) Object.assign(raw, { conversationId, seq: allocateSeq(conversationId), timestamp: Date.now() });
      });
    await trackCommit(conversationId, pending);
  } catch (err) {
    log.warn(`Failed to append ${raws.length} event(s) to conversation log ${conversationId}`, { err });
    // Input and recovery/dispatch markers are acknowledged only after this
    // append succeeds; callers retain their canonical owner on failure.
    throw err;
  }
}

/**
 * Wait for this conversation's in-flight appends (as of the call) to reach
 * disk. Appends from the bus tap are fire-and-forget; readers that must
 * observe them (projection reads, tests) can flush first. Required publication
 * failures reject instead of acknowledging a missing canonical event.
 */
export async function flushConversationLog(conversationId: string): Promise<void> {
  const key = ck(conversationId);
  // Admission and Activity-authority checks may await before reaching the disk
  // chain. A flush must include those already-submitted commits too.
  const pending = [...pendingCommits.get(key) ?? []];
  const append = appendChains.get(key);
  if (append) pending.push(append);
  const results = await Promise.allSettled(pending);
  await flushConversationPublication(publicationKey(conversationId));
  const failed = results.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

/** Read paths include in-flight appends when they can, but a past write failure
 * belongs to the run that made it; it must never make the history unreadable. */
export async function flushConversationLogForRead(conversationId: string): Promise<void> {
  try { await flushConversationLog(conversationId); }
  catch (err) { log.warn(`Reading ${conversationId} after an unacknowledged append`, { err }); }
}

/**
 * Authoritatively replace a persisted conversation transcript while preserving
 * the append-only audit log. The log receives removals for every prior projected
 * message followed by the replacement in canonical order; the SharedState
 * snapshot is then persisted. A definitely uncommitted snapshot permits owned
 * suffix rollback; committed or unknown outcomes preserve the replacement.
 */
export async function replaceConversationTranscript(
  state: SharedState,
  replacement: FlujoChatMessage[],
): Promise<void> {
  if (state.ephemeral) throw new Error('Cannot rewrite an ephemeral conversation transcript.');
  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) {
    throw new Error('Cannot rewrite a transcript without a safe conversation id.');
  }

  freezeFinishedMessages(replacement);
  const captured = replacement.slice();
  const reservedEvents = state.messages.length + captured.length;
  let rewriteEnd = 0;
  return publishConversation(publicationKey(conversationId), null, () => withWorkspaceMutation(() => withConversationPublicationIntent(conversationId, () =>
    withConversationLogWriter(logFilePath(conversationId), async writer => {
      const originalMessages = state.messages;
      const originalCoveredLogPosition = currentConversationLogPosition(conversationId, state.coveredLogPosition);
      const projectedIds = await writer.activeMessageIds();
      const baselineIds = projectedIds;
      if (!baselineIds.length) {
        for (const message of originalMessages) {
          if (message.role !== 'system') baselineIds.push(message.id);
        }
      }
      let replacementEvents = 0;
      for (const message of captured) if (message.role !== 'system') replacementEvents++;
      // Seal the reserved high-water mark in the final durable event, so a
      // cold scan after restart cannot regress a successfully rewritten cursor.
      let rewriteSeq = rewriteEnd - baselineIds.length - replacementEvents;
      function* events(): Generator<ExecutionEvent> {
        for (const messageId of baselineIds) yield { type: 'message:removed', messageId, conversationId,
          seq: rewriteSeq++, timestamp: Date.now() } as ExecutionEvent;
        for (const message of captured) {
          if (message.role !== 'system') yield { type: 'message', message, conversationId,
            seq: rewriteSeq++, timestamp: Date.now() } as ExecutionEvent;
        }
      }
      const appendStart = writer.position();
      await commitConversationWrite(state, () => writer.append(events()));
      await healConversationLogParts(conversationId, writer.position(), appendStart);
      state.messages = captured;
      noteConversationLogPosition(conversationId, { offset: writer.position(), sequence: rewriteEnd - 1 });
      const commitsBefore = conversationPublicationSnapshotCommits();
      try { await persistConversationState(`conversations/${conversationId}` as StorageKey, state); }
      catch (error) {
        // A successful rename is a commit even when a later authority check
        // rejects. Unknown outcomes retain the new transcript and log for
        // reconciliation. Neither permits destructive rollback.
        if (conversationPublicationSnapshotCommits() === commitsBefore
          && !conversationPublicationIsFenced()) {
          try {
            await commitConversationWrite(state, () => writer.rollback());
            state.messages = originalMessages;
            restoreConversationLogPosition(conversationId, originalCoveredLogPosition);
          } catch (rollbackError) {
            fenceConversationPublication('transcript rollback did not finish', rollbackError);
            log.error('Failed to roll back conversation transcript', { conversationId, rollbackError });
          }
        }
        throw error;
      }
    }))), undefined, () => {
      const key = initSeqIfNeeded(conversationId);
      rewriteEnd = nextSeq.get(key)! + reservedEvents;
      requireAllocatableSequence(rewriteEnd);
      nextSeq.set(key, rewriteEnd);
    });
}

/**
 * Read a conversation's full event log, in file (= append) order. Returns
 * undefined when no log exists (legacy conversation, or nothing persisted
 * yet) so callers can fall back to the SharedState messages. Unparseable
 * lines — e.g. a tail truncated by a crash mid-append — are skipped.
 */
export async function readConversationLog(conversationId: string): Promise<ExecutionEvent[] | undefined> {
  // Compatibility API: callers own returned events after admission ends. Prefer callback-scoped projection.
  return withConversationLogEvents(conversationId, async events => events);
}

/** Keeps read/projection admission until the consumer has adopted or discarded the complete history. */
export function withConversationLogEvents<T>(conversationId: string,
  consume: (events: ExecutionEvent[] | undefined) => Promise<T>, reservation?: ConversationReadReservation): Promise<T> {
  return withConversationLogEventsFrom(conversationId, 0, events => consume(events), reservation);
}

async function withConversationLogEventsFrom<T>(
  conversationId: string,
  coveredOffset: number,
  consume: (events: ExecutionEvent[] | undefined, endOffset: number) => Promise<T>,
  reservation?: ConversationReadReservation,
): Promise<T> {
  if (!SAFE_ID.test(conversationId)) return consume(undefined, 0);
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(logFilePath(conversationId), constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return consume(undefined, 0);
    log.error(`Error reading conversation log ${conversationId}:`, error);
    return consume(undefined, 0);
  }
  let consuming = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) { consuming = true; return await consume(undefined, 0); }
    if (coveredOffset === 0) await healConversationLogParts(conversationId, stat.size);
    let readOffset = Number.isSafeInteger(coveredOffset) && coveredOffset >= 0 && coveredOffset <= stat.size
      ? coveredOffset
      : 0;
    if (readOffset > 0) {
      const boundary = Buffer.alloc(1);
      const { bytesRead } = await handle.read(boundary, 0, 1, readOffset - 1);
      if (bytesRead !== 1 || boundary[0] !== 0x0a) readOffset = 0;
    }
    return await withConversationLogReadAdmission(stat.size - readOffset, async () => {
      const events: ExecutionEvent[] = [];
      const buffer = Buffer.alloc(64 * 1024);
      const decoder = new StringDecoder('utf8');
      let fragments: string[] = [];
      let skipped = 0;
      const parse = (line: string) => {
        if (!line.trim()) return;
        try { events.push(JSON.parse(line) as ExecutionEvent); } catch { skipped++; }
      };
      const accept = (text: string) => {
        let start = 0;
        for (;;) {
          const end = text.indexOf('\n', start);
          if (end < 0) { if (start < text.length) fragments.push(text.slice(start)); break; }
          fragments.push(text.slice(start, end));
          parse(fragments.join('')); fragments = []; start = end + 1;
        }
      };
      let offset = readOffset;
      while (offset < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
        if (!bytesRead) throw new Error('Conversation history changed during reading. Retry the read.');
        offset += bytesRead; accept(decoder.write(buffer.subarray(0, bytesRead)));
      }
      accept(decoder.end());
      if (fragments.length) parse(fragments.join(''));
      if (skipped) log.warn(`Skipped ${skipped} unparseable line(s) in conversation log ${conversationId} (truncated append?)`);
      consuming = true;
      return consume(events, stat.size);
    }, reservation);
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    // Retain legacy storage-I/O fallback, but never swallow consumer or changed-history errors.
    if (!consuming && (error as NodeJS.ErrnoException).code) {
      log.error(`Error reading conversation log ${conversationId}:`, error);
      return consume(undefined, 0);
    }
    throw error;
  } finally { await handle.close(); }
}

export const SSE_LOG_REPLAY_LIMITS = Object.freeze({ maxBytes: 1024 * 1024, maxEvents: 1000 });

/** Bounded SSE projection only. Full-history APIs and durable writes stay unchanged. */
export async function readConversationLogForReplay(
  conversationId: string, fromSeq: number, signal?: AbortSignal,
): Promise<{ events?: ExecutionEvent[]; limited: boolean }> {
  signal?.throwIfAborted();
  if (!SAFE_ID.test(conversationId) || !Number.isSafeInteger(fromSeq) || fromSeq < 0) return { limited: true };
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(logFilePath(conversationId), constants.O_RDONLY | constants.O_NONBLOCK);
    signal?.throwIfAborted();
    const stat = await handle.stat();
    signal?.throwIfAborted();
    if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > SSE_LOG_REPLAY_LIMITS.maxBytes) {
      return { limited: true };
    }
    const buffer = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < buffer.length) {
      signal?.throwIfAborted();
      const result = await handle.read(buffer, read, Math.min(64 * 1024, buffer.length - read), read);
      signal?.throwIfAborted();
      if (!result.bytesRead) break;
      read += result.bytesRead;
    }
    if (read !== stat.size) return { limited: true };
    const content = buffer.toString('utf8', 0, read);
    const events: ExecutionEvent[] = [];
    let start = 0;
    let lines = 0;
    while (start < content.length) {
      signal?.throwIfAborted();
      if (++lines > SSE_LOG_REPLAY_LIMITS.maxEvents) return { limited: true };
      const end = content.indexOf('\n', start);
      const line = content.slice(start, end < 0 ? undefined : end);
      start = end < 0 ? content.length : end + 1;
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as ExecutionEvent;
        if (Number.isSafeInteger(event.seq) && event.seq >= fromSeq) events.push(event);
      } catch { return { limited: true }; } // SSE reloads a snapshot; full-history tolerance is unchanged.
    }
    return { events, limited: false };
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { limited: false };
    return { limited: true };
  } finally { await handle?.close(); }
}

/** Remove a conversation's log file (conversation deletion). Idempotent. */
export async function deleteConversationLog(conversationId: string): Promise<void> {
  if (!SAFE_ID.test(conversationId)) return;
  await chainLogMutation(conversationId, async () => {
    try {
      await fs.unlink(logFilePath(conversationId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn(`Error deleting conversation log ${conversationId}:`, error);
      }
    }
    try {
      await retryTransientFileOperation(() => fs.rm(logPartDirectory(conversationId), { recursive: true, force: true }), {
        label: 'conversation-log-parts-delete',
      });
    } catch (error) {
      log.warn(`Error deleting conversation log parts ${conversationId}:`, error);
    }
  });
}

/**
 * Project a conversation's durable, displayed Chat transcript from its event
 * log.
 *
 * Pure fold over 'message' / 'message:removed' events:
 *  - upsert by message id — a message that appears again (streamed live then
 *    materialized at end of step, or edited via edit-state) REPLACES the
 *    earlier copy in place, matching upsertMessageById semantics;
 *  - system-role messages are never part of the displayed conversation (a
 *    node's system prompt is model plumbing);
 *  - subflow child messages (event depth > 0) are inlined in order, tagged
 *    with `depth` for nested display — they are display-only and never part
 *    of the parent's model context;
 *  - 'message:removed' is deliberately ignored. It is a model-context
 *    tombstone emitted when a message is pruned from the next on-wire request;
 *    it must never erase the canonical Chat transcript.
 */
export function projectMessages(events: ExecutionEvent[]): FlujoChatMessage[] {
  return projectMessageEvents(events, false);
}

/**
 * Project the active model-context transcript. Unlike the durable Chat
 * projection, this fold applies `message:removed` tombstones. Execution and
 * wire-context recovery use this view; UI/history readers must use
 * projectMessages instead.
 */
export function projectModelContextMessages(events: ExecutionEvent[]): FlujoChatMessage[] {
  return projectMessageEvents(events, true);
}

function projectMessageEvents(
  events: ExecutionEvent[],
  applyContextRemovals: boolean,
  initial: readonly FlujoChatMessage[] = [],
): FlujoChatMessage[] {
  const messages: FlujoChatMessage[] = [...initial];
  const indexById = new Map(messages.map((message, index) => [message.id, index]));
  // The first Codex live-streaming release used SDK-local ids such as
  // `stream_codex_item_0`. Codex restarts that numbering on later model calls,
  // so distinct durable messages written during that release can share an id.
  // New messages carry a per-call namespace; preserve every legacy collision
  // here so old conversations recover on their next detail fetch.
  const legacyCodexIdOccurrences = new Map<string, number>();
  for (const message of messages) {
    const match = message.id.match(/^(stream_codex_item_.*?)(?:_legacy_(\d+))?$/);
    if (!match) continue;
    legacyCodexIdOccurrences.set(match[1], Math.max(
      legacyCodexIdOccurrences.get(match[1]) ?? 0,
      match[2] ? Number(match[2]) : 1,
    ));
  }

  for (const event of events) {
    if (event.type === 'message') {
      const incoming = event.message;
      if (!incoming || !incoming.id) continue;
      if (incoming.role === 'system') continue;
      const depth = event.depth ?? 0;
      let projectedId = incoming.id;
      let existingIndex = indexById.get(projectedId);
      if (existingIndex !== undefined && /^stream_codex_item_/.test(projectedId)) {
        const occurrence = (legacyCodexIdOccurrences.get(projectedId) ?? 1) + 1;
        legacyCodexIdOccurrences.set(projectedId, occurrence);
        projectedId = `${projectedId}_legacy_${occurrence}`;
        existingIndex = undefined;
      } else if (!legacyCodexIdOccurrences.has(projectedId)) {
        legacyCodexIdOccurrences.set(projectedId, 1);
      }
      const withRecoveredId =
        projectedId === incoming.id ? incoming : { ...incoming, id: projectedId };
      const { executionOrigin: _discardedOrigin, ...untrustedFields } = withRecoveredId;
      // Provenance belongs to the log event, not its caller-controlled message.
      // Legacy events remain unknown rather than inferring origin from content.
      const projected: FlujoChatMessage = {
        ...untrustedFields,
        ...(depth > 0 ? { depth } : {}),
        ...(!applyContextRemovals && (event.messageOrigin === 'input' || event.messageOrigin === 'internal')
          ? { executionOrigin: event.messageOrigin } : {}),
      } as FlujoChatMessage;
      if (existingIndex !== undefined) {
        messages[existingIndex] = projected;
      } else {
        indexById.set(projectedId, messages.length);
        messages.push(projected);
      }
    } else if (event.type === 'node:changed-files') {
      const nodeId = event.node?.nodeId;
      if (!nodeId || event.changedFiles.length === 0) continue;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].processNodeId !== nodeId) continue;
        messages[i] = {
          ...messages[i],
          changedFiles: event.changedFiles.map(({ path, status }) => ({ path, status })),
        };
        break;
      }
    } else if (applyContextRemovals && event.type === 'message:removed') {
      const existingIndex = indexById.get(event.messageId);
      if (existingIndex === undefined) continue;
      messages.splice(existingIndex, 1);
      indexById.delete(event.messageId);
      for (const [id, i] of indexById) {
        if (i > existingIndex) indexById.set(id, i - 1);
      }
    }
  }
  return messages;
}

// Change signature for the reconcile diff: which fields make a message "the
// same" across turns. The chat client sends the full history each turn with
// stable ids; content may be re-encoded (attachments collapse to text/parts),
// which the persisted state also adopts today — so an upsert on signature
// change keeps the projection aligned with SharedState semantics.
function messageSignature(m: FlujoChatMessage): string {
  return JSON.stringify([
    m.role,
    m.content,
    (m as { tool_calls?: unknown }).tool_calls ?? null,
    m.disabled ?? false,
    m.processNodeId ?? null,
  ]);
}

/**
 * Turn-start reconcile: bring the log in line with the state's just-configured
 * messages. The chat client sends its FULL (possibly pruned or edited) history
 * every turn and runFlow REPLACES SharedState.messages with it, so the log
 * cannot assume pure append. Called once per runFlow invocation, after state
 * configuration and before the run loop:
 *  - no log yet (brand-new conversation, or a legacy one from before the log
 *    existed) → bootstrap: the whole current transcript becomes the baseline;
 *  - log exists → diff current vs the pre-turn messages: changed/new messages
 *    become 'message' upserts, vanished ids become 'message:removed'.
 * System-role messages never enter the log. Awaitable: the turn's input is on
 * disk before the run loop starts.
 */
export async function reconcileConversationLog(
  state: SharedState,
  previousMessages: FlujoChatMessage[],
  inputMessageIds: ReadonlySet<string> = new Set(),
): Promise<void> {
  if (state.ephemeral) return;
  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) return;

  const current = (state.messages ?? []).filter((m) => m.role !== 'system' && !!m.id);
  const logExists = await hasConversationLog(conversationId);
  const baseline = logExists
    ? previousMessages.filter((m) => m.role !== 'system' && !!m.id)
    : [];

  const baselineById = new Map(baseline.map((m) => [m.id, m]));
  const currentIds = new Set(current.map((m) => m.id));

  const raws: RawExecutionEvent[] = [];
  for (const m of current) {
    const previous = baselineById.get(m.id);
    if (!previous || messageSignature(previous) !== messageSignature(m)
      || (m.role === 'user' && inputMessageIds.has(m.id))) {
      raws.push({ type: 'message', message: m,
        ...(inputMessageIds.has(m.id) ? { messageOrigin: 'input' as const } : {}) });
    }
  }
  for (const m of baseline) {
    if (!currentIds.has(m.id)) {
      raws.push({ type: 'message:removed', messageId: m.id });
    }
  }
  await appendRawForState(state, raws);
}

/**
 * Default synthetic result wording for a tool call that was emitted but never
 * answered because FLUJO died mid-tool (crash, dev-server restart, deploy).
 * Kept as one exported const so the run-start, load, cancel and resume paths
 * plus the tests all reuse the exact string; callers may pass a cause-specific
 * variant (e.g. the cancellation path) without touching call sites (issue #256).
 */
export const INTERRUPTED_TOOL_RESULT_CONTENT =
  'Tool execution interrupted (FLUJO restarted before this tool finished)';

/**
 * Reconcile dangling tool calls (issue #256). If a crash/restart lands between
 * "the assistant emitted tool_calls" and "the tool results were appended", the
 * persisted history keeps an assistant `tool_calls` turn whose calls are
 * unanswered — a shape every provider rejects with a 400 on the next request.
 *
 * This is a pure, in-place repair: it derives GROUND TRUTH strictly from the
 * message history (which tool_call_ids already have a matching role:'tool'
 * result) — never from `pendingToolCalls`, which can be out of sync after a
 * crash — synthesizes a role:'tool' "interrupted" result for each unanswered
 * call, and inserts it immediately after the owning assistant turn's existing
 * result block (or right after the assistant turn if it has none) so ordering
 * stays valid for providers. `processNodeId`/`depth` are carried over from the
 * owning assistant message so subflow projection tagging stays correct.
 *
 * Mutates `state.messages` and RETURNS the synthesized messages (empty array =
 * nothing to do). It does NOT persist them itself — callers decide persistence
 * (via appendRawForState), mirroring applyApprovalDecision's contract.
 */
export function repairDanglingToolCalls(
  state: SharedState,
  content: string = INTERRUPTED_TOOL_RESULT_CONTENT,
): FlujoChatMessage[] {
  // An approval/debug pause intentionally persists an unanswered assistant
  // tool-call turn. It is not crash damage: the parked state carries the exact
  // calls/action that resume must process. Repairing it here would insert fake
  // "interrupted" results before Step/Continue and either duplicate execution
  // or erase the approval boundary.
  const intentionallyPending =
    (state.status === 'paused_debug'
      && (!!state.debugPendingAction || !!state.debugPendingToolCalls?.length))
    || (state.status === 'awaiting_tool_approval' && !!state.pendingToolCalls?.length)
    // A mixed tool batch keeps its handoff unanswered until all ordinary calls
    // finish. runFlow resumes this persisted staged operation deterministically.
    || !!state.handoffRequested
    // A person decided on a Static node's wait. The node answers the call when it
    // resumes, and a crash before that leaves this decision to be picked up.
    || !!state.staticHold?.decision
    // The same for a Human step: the node applies the saved answer when it resumes.
    || !!state.humanTask?.decision;
  if (intentionallyPending) return [];
  // Continue leaves the debugger before the run picks up its parked calls, so
  // the run is already `running` here. Those calls are still waiting, not lost
  // (#1649). A stopped run never runs them, so it answers them like any other.
  const parked = new Set(state.status === 'running' ? (state.debugPendingToolCalls ?? []).map((call) => call.id) : []);

  const messages = state.messages ?? [];
  if (messages.length === 0) return [];

  // Ground truth: every tool_call_id that already has a role:'tool' result.
  const answered = new Set<string>();
  for (const m of messages) {
    if (m.role === 'tool') {
      const id = (m as { tool_call_id?: string }).tool_call_id;
      if (id) answered.add(id);
    }
  }

  const synthesized: FlujoChatMessage[] = [];
  // Rebuild so each synthetic result lands right after the owning assistant
  // turn's existing (contiguous) tool-result block, not blindly at the end.
  const rebuilt: FlujoChatMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    rebuilt.push(m);
    const toolCalls = (m as { tool_calls?: Array<{ id?: string }> }).tool_calls;
    if (m.role !== 'assistant' || !Array.isArray(toolCalls) || toolCalls.length === 0) continue;
    const unanswered = toolCalls.filter((tc) => !!tc.id && !answered.has(tc.id) && !parked.has(tc.id));
    if (unanswered.length === 0) continue;
    // Copy this turn's existing contiguous tool-result block first so the
    // synthetic results are appended AFTER them.
    let j = i + 1;
    while (j < messages.length && messages[j].role === 'tool') {
      rebuilt.push(messages[j]);
      j++;
    }
    for (const tc of unanswered) {
      const synthetic: FlujoChatMessage = {
        id: crypto.randomUUID(),
        role: 'tool',
        tool_call_id: tc.id!,
        content,
        timestamp: Date.now(),
        ...(m.processNodeId !== undefined ? { processNodeId: m.processNodeId } : {}),
        ...(m.depth !== undefined ? { depth: m.depth } : {}),
      };
      rebuilt.push(synthetic);
      synthesized.push(synthetic);
      answered.add(tc.id!);
    }
    i = j - 1; // skip the tool block already copied
  }

  if (synthesized.length === 0) return [];
  state.messages = rebuilt;
  return synthesized;
}

/**
 * Crash recovery: fold log messages missing from a storage-loaded snapshot
 * back into the state. Per-step durability is the LOG (appends); the full
 * SharedState snapshot is only written at run boundaries, so a crash mid-run
 * leaves the snapshot behind the log. Adopt the log's parent-level projection
 * (depth>0 subflow steps are display-only and never enter the transcript)
 * ONLY when it strictly extends the snapshot — every snapshot message id
 * present, plus at least one more. Anything else (no log, log incomplete or
 * diverged) keeps the snapshot untouched. Returns true when recovery applied.
 */
export async function recoverMessagesFromLog(state: SharedState, reservation?: ConversationReadReservation): Promise<boolean> {
  if (state.ephemeral) return false;
  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) return false;

  const covered = state.coveredLogPosition;
  if (covered && Number.isSafeInteger(covered.offset) && covered.offset >= 0
    && Number.isSafeInteger(covered.sequence) && covered.sequence >= -1) {
    return withConversationLogEventsFrom(conversationId, covered.offset, async (events, endOffset) => {
      if (!events) return false;
      const before = state.messages;
      const recovered = projectMessageEvents(events, true, before).filter((message) => !((message.depth ?? 0) > 0));
      let sequence = covered.sequence;
      for (const event of events) if (Number.isSafeInteger(event.seq)) sequence = Math.max(sequence, event.seq);
      state.coveredLogPosition = { offset: endOffset, sequence };
      const changed = recovered.length !== before.length || recovered.some((message, index) => message !== before[index]);
      if (!changed) return false;
      log.info(`Recovered ${events.length} event(s) after the saved log position for ${conversationId}.`);
      state.messages = recovered;
      return true;
    }, reservation);
  }

  return withConversationLogEventsFrom(conversationId, 0, async (events, endOffset) => {
    if (!events) return false;

    const projectedParent = projectModelContextMessages(events).filter((message) => !((message.depth ?? 0) > 0));
    const snapshotIds = (state.messages ?? [])
      .filter((message) => message.role !== 'system' && !!message.id)
      .map((message) => message.id);
    const projectedIds = new Set(projectedParent.map((message) => message.id));
    if (!snapshotIds.every((id) => projectedIds.has(id)) || projectedParent.length < snapshotIds.length) return false;
    let sequence = -1;
    for (const event of events) if (Number.isSafeInteger(event.seq)) sequence = Math.max(sequence, event.seq);
    state.coveredLogPosition = { offset: endOffset, sequence };
    if (projectedParent.length === snapshotIds.length) return false;

    log.info(
      `Recovered ${projectedParent.length - snapshotIds.length} message(s) from the conversation log for ${conversationId} (snapshot was behind).`
    );
    state.messages = projectedParent;
    return true;
  }, reservation);
}

/**
 * Inverse of recoverMessagesFromLog: repair a log that lost events so the
 * projection fell BEHIND the SharedState snapshot (issue #49). The
 * conversation-log bus tap used to drop every event of a planned
 * (saveConversations) run because FlowExecutor.conversationStates was
 * per-instance; the fix global-backs that map, but conversations already
 * written keep a complete `.json` snapshot and a truncated `.jsonl` (often just
 * the turn-start reconcile line). Because the display route prefers the
 * projection, those still render as one message until the log is rebuilt.
 *
 * We rebuild ONLY when it is safe and clearly the #49 signature:
 *  - a log exists, and
 *  - its parent-level projection is STRICTLY shorter than the snapshot's
 *    non-system messages, and
 *  - every projected id still exists in the snapshot (a subset) — so we are
 *    extending a truncated prefix, not clobbering a legitimately diverged log
 *    (edited/pruned history, where lengths match or ids differ).
 * On a match the snapshot-only messages are APPENDED as `message` events
 * (system messages excluded). Existing audit history and context tombstones
 * remain intact. The authoritative active messages are returned for display;
 * otherwise this returns undefined and leaves the log untouched. Resource pressure propagates.
 */
export async function repairTruncatedConversationLog(
  state: SharedState,
): Promise<FlujoChatMessage[] | undefined> {
  if (state.ephemeral) return undefined;
  if (isExecutionProtectedState(state) && !state.executionExtensionContext) return undefined;
  if (state.personaAttribution && !state.executionAuthority) {
    // A read/detail route must never rewrite a Persona-owned transcript. The
    // dispatcher may perform this repair only after reinstalling live authority.
    return undefined;
  }
  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) return undefined;

  return withConversationLogEvents(conversationId, async events => {
  if (!events) return undefined; // no log — route falls back to the snapshot itself

  const projectedParent = projectModelContextMessages(events).filter((m) => !((m.depth ?? 0) > 0));
  const snapshot = (state.messages ?? []).filter((m) => m.role !== 'system' && !!m.id);
  // Not the truncation signature: log is level with / ahead of the snapshot.
  if (projectedParent.length >= snapshot.length) return undefined;
  const snapshotIds = new Set(snapshot.map((m) => m.id));
  // Diverged (not a truncated prefix) — don't clobber a legitimately edited log.
  if (!projectedParent.every((m) => snapshotIds.has(m.id))) return undefined;

  const projectedIds = new Set(projectedParent.map((message) => message.id));
  const missing = snapshot.filter((message) => !projectedIds.has(message.id));
  try {
    await appendRawForState(
      state,
      missing.map((message) => ({ type: 'message' as const, message })),
    );
    log.info(
      `Repaired truncated conversation log for ${conversationId} from snapshot (${projectedParent.length} → ${snapshot.length} active message(s), ${missing.length} append(s)); issue #49 self-heal.`
    );
  } catch (err) {
    log.warn(`Failed to repair truncated conversation log ${conversationId}`, { err });
    // Still return the snapshot for display; the append can retry next read.
  }
  return snapshot;
  });
}

export interface RecoveredConversationTranscript {
  messages: FlujoChatMessage[];
  source: 'snapshot' | 'durable-log';
}

/**
 * Resolve the canonical Chat transcript and self-heal recoverable persistence
 * gaps. The JSONL is the durable source of truth for anything it observed;
 * context tombstones are ignored, and snapshot-only messages are merged as a
 * crash/legacy fallback. This function never mutates `state.messages`, because
 * that array is the active model-context view.
 */
export async function recoverConversationTranscript(
  state: SharedState,
): Promise<RecoveredConversationTranscript> {
  const snapshot = (state.messages ?? [])
    .filter((message) => message.role !== 'system')
    .map((message) => {
      const projected = { ...message, id: message.id || crypto.randomUUID() };
      // Snapshots may contain round-tripped input. Only log events can attest
      // origin, including when snapshot-only messages fill a damaged log gap.
      delete projected.executionOrigin;
      return projected;
    });
  if (state.ephemeral) return { messages: snapshot, source: 'snapshot' };

  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) {
    return { messages: snapshot, source: 'snapshot' };
  }

  await flushConversationLogForRead(conversationId);
  await repairTruncatedConversationLog(state);
  return withConversationLogEvents(conversationId, async events => {
  const durable = events ? projectMessages(events) : [];
  if (durable.length === 0) return { messages: snapshot, source: 'snapshot' };

  // A crash can leave the materialized snapshot one append ahead of a damaged
  // log tail. Keep all durable history, then surface any snapshot-only messages
  // until a later successful self-heal makes them durable too.
  const durableIds = new Set(durable.map((message) => message.id));
  const snapshotOnly = snapshot.filter((message) => !durableIds.has(message.id));
  return {
    messages: [...durable, ...snapshotOnly],
    source: 'durable-log',
  };
  });
}

/** True if a persisted log exists for this conversation. */
export async function hasConversationLog(conversationId: string): Promise<boolean> {
  if (!SAFE_ID.test(conversationId)) return false;
  try {
    await fs.access(logFilePath(conversationId));
    return true;
  } catch {
    return false;
  }
}
