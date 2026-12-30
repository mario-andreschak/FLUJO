import { constants, promises as fs } from 'fs';
import path from 'path';
import { StringDecoder } from 'node:string_decoder';
import { withConversationLogReadAdmission } from './conversationLogReadAdmission';
import {
  ExecutionEvent,
  ExecutionEventType,
  RawExecutionEvent,
} from '@/shared/types/execution/events';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FlujoFunctionToolCall } from '@/shared/types/openai';
import { SharedState } from './types';
import { accumulateUsage } from './runUsage';
import { getConversationStates } from './conversationStateRegistry';
import { commitExecutionExtensionMutation, isExecutionProtectedState } from '@/backend/execution/extensions';
import { persistConversationState } from './persistConversationState';
import type { StorageKey } from '@/shared/types/storage';
import { isConversationDeleted } from './cancellation';
import { resultOfLostCall } from './pendingInputs';
import { foldRecoveryEvent } from './recoveryRecord';
import { afterClosing, isClosing } from '@/backend/closing';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { tellLogLine } from './chatNews';
import { conversationLogFiles, holdsMessagesOf, loadConversationFileMetadata, withSavedMessages, type ConversationMetadata } from './conversationFiles';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { scanConversationLogSequence, scanConversationLogSequenceAsync, requireAllocatableSequence, getConversationSequenceScanDiagnostics } from './conversationLogSequence';
import { publishConversation, publishConversationBatch, flushConversationPublication, conversationPublicationSnapshotCommits, retryConversationPublication,
  fenceConversationPublication, conversationPublicationIsFenced, ConversationPublicationError } from './conversationPublication';
import { withConversationLogWriter, withConversationPublicationIntent } from './conversationPublicationIO';
import { traceSpan } from './turnTrace';
import { shortTurn } from '@/utils/shortTurn';
import { isStorageError } from '@/utils/durableSave';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { freezeFinishedMessages } from './conversationMessages';
import { learnChat, LookedThrough, placesInChat, resultsInChat, sameAtStart } from './grownChat';
import {
  chatHistory,
  displayedMessage,
  isInModelContext,
  isNestedStep,
  LoggedMessages,
  mergeShownMessages,
  noteChatEvents,
  noteChatRewrite,
  noteLogGrowth,
  setChatHistory,
  shownMessages,
  type LogPosition,
} from './shownMessages';
import { answeredUpTo, answersOpenToolCallsItself, parkedToolCallIds } from './toolCallIds';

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
//    outcome arrives as tool:result. Of a call that is not safe to repeat, the
//    end of its output is logged now and then as tool:output (callOutput.ts).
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
  'files:changed',
  'files:back',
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
  sequenceReleaseRequests.clear();
  return previous ?? dir;
}

function logFilePath(conversationId: string): string {
  return path.join(logDir(), `${conversationId}.jsonl`);
}

// Per-conversation append chains so concurrent appends for the same log never
// interleave (mirrors saveItem's writeChains). Different conversations still
// append concurrently.
declare global {
  var __flujo_conversation_log_state_v1: {
    appendChains: Map<string, Promise<unknown>>;
    nextSeq: Map<string, number>;
    pendingCommits: Map<string, Set<Promise<unknown>>>;
    sequenceReleaseRequests?: Set<string>;
    aheadOfLog?: Set<string>;
  } | undefined;
}
// Next's request and execution bundles can evaluate this module independently.
// Separate counters let one bundle append seq 1 after another had reached 52;
// separate chains also fail to serialize their writes. Share both for the whole
// process, retaining the existing workspace-qualified keys and disk cold start.
const processLogState = globalThis.__flujo_conversation_log_state_v1
  ??= { appendChains: new Map(), nextSeq: new Map(), pendingCommits: new Map(), sequenceReleaseRequests: new Set(), aheadOfLog: new Set() };
const appendChains = processLogState.appendChains;
const pendingCommits = processLogState.pendingCommits;
const sequenceReleaseRequests = processLogState.sequenceReleaseRequests ??= new Set();
const aheadOfLog = processLogState.aheadOfLog ??= new Set();

function trackCommit(conversationId: string, pending: Promise<void>): Promise<void> {
  const key = ck(conversationId);
  const commits = pendingCommits.get(key) ?? new Set<Promise<unknown>>();
  commits.add(pending);
  pendingCommits.set(key, commits);
  return pending.finally(() => {
    commits.delete(pending);
    if (!commits.size && pendingCommits.get(key) === commits) pendingCommits.delete(key);
    forgetReleasedSequence(key);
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
// In-memory: Map<conversationId, nextSeq>. Cold-start (first allocation for an
// active conversation) seeds the counter by scanning the existing .jsonl and
// resuming at max(seq)+1, ignoring legacy sentinel/non-numeric values. Once its
// live replay channel and pending writes are gone, the entry is released and a
// later run reads the chat's own log again. A chat whose last number was told
// without a line in its log keeps the entry, so no number is given twice.
const nextSeq = processLogState.nextSeq;

function forgetReleasedSequence(key: string): void {
  if (!sequenceReleaseRequests.has(key) || appendChains.has(key) || pendingCommits.get(key)?.size) return;
  sequenceReleaseRequests.delete(key);
  if (!aheadOfLog.has(key)) nextSeq.delete(key);
}

export function releaseConversationSequence(conversationId: string): void {
  const key = ck(conversationId);
  sequenceReleaseRequests.add(key);
  forgetReleasedSequence(key);
}

/** Numeric process diagnostics only; no conversation/workspace identities. */
export function getConversationSequenceDiagnostics() {
  let pendingCommitCount = 0;
  for (const commits of pendingCommits.values()) pendingCommitCount += commits.size;
  return { keys: nextSeq.size, ...getConversationSequenceScanDiagnostics(),
    pendingAppendChains: appendChains.size, pendingCommitConversations: pendingCommits.size, pendingCommits: pendingCommitCount };
}

/** Cold-start init of the durable counter from the complete descriptor snapshot. Runs at
 *  most once per conversation per process; a one-time synchronous read keeps
 *  allocateSeq usable from the bus's synchronous emit path. */
function initSeqIfNeeded(conversationId: string): string {
  const key = ck(conversationId);
  sequenceReleaseRequests.delete(key);
  if (nextSeq.has(key)) return key;
  // The bus also has virtual/nonpersistent channel IDs. They never qualify
  // for a durable log path; keep their process HWM without touching storage.
  const max = SAFE_ID.test(conversationId) ? scanConversationLogSequence(logFilePath(conversationId)) : -1;
  requireAllocatableSequence(max + 1);
  nextSeq.set(key, max + 1);
  return key;
}

/** Seed the cold-start counter off the event loop, so the first synchronous
 * allocation for a large history does not stall every other chat and stream.
 * Best effort: any failure leaves the synchronous path to decide. */
export async function warmConversationSequence(conversationId: string): Promise<void> {
  if (!SAFE_ID.test(conversationId)) return;
  const key = ck(conversationId);
  if (nextSeq.has(key)) return;
  let max: number;
  try { max = await savedSequence(conversationId) ?? await scanConversationLogSequenceAsync(logFilePath(conversationId)); }
  catch { return; }
  seedSequence(conversationId, key, max);
}

/** The highest sequence number of a chat that saved how much of its log it holds: only the rest is read. */
async function savedSequence(conversationId: string): Promise<number | undefined> {
  const saved = await loadConversationFileMetadata<SharedState>(conversationId);
  if (!saved?.coveredLogPosition) return undefined;
  return (await foldConversationLog(conversationId, saved.coveredLogPosition, () => undefined))?.sequence;
}

function seedSequence(conversationId: string, key: string, max: number): void {
  // A synchronous allocation may have seeded the counter while the log was read.
  if (nextSeq.has(key) || ck(conversationId) !== key) return;
  try {
    requireAllocatableSequence(max + 1);
    nextSeq.set(key, max + 1);
  } catch { /* the synchronous path reports storage or arithmetic failures */ }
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
 * every previously allocated/persisted seq for this active conversation,
 * seeded from disk when the owner becomes active.
 */
export function allocateSeq(conversationId: string): number {
  const key = initSeqIfNeeded(conversationId);
  const seq = nextSeq.get(key)!;
  requireAllocatableSequence(seq);
  nextSeq.set(key, seq + 1);
  return seq;
}

/** The number of a change that is told to those who follow the chat and leaves no line in its log. */
export function allocateSeqWithoutLine(conversationId: string): number {
  const seq = allocateSeq(conversationId);
  aheadOfLog.add(ck(conversationId));
  return seq;
}

const tellRewrite = (conversationId: string) =>
  tellLogLine({ type: 'rewrite', conversationId, seq: allocateSeqWithoutLine(conversationId) });

/** The last number of a chat at this moment, or -1 before its first. Warm the sequence first. */
export function currentSequence(conversationId: string): number {
  return nextSeq.get(initSeqIfNeeded(conversationId))! - 1;
}

/** Takes `count` numbers in a row. Resolves to the first one after them. */
function reserveSequence(conversationId: string, count: number): number {
  const key = initSeqIfNeeded(conversationId);
  const end = nextSeq.get(key)! + count;
  requireAllocatableSequence(end);
  nextSeq.set(key, end);
  return end;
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
    forgetReleasedSequence(key);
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

interface LogLines { state: SharedState; events: () => Iterable<unknown>; numbers: () => Iterable<{ seq?: unknown }> }
/** What the disk did not take of a chat, in the order it was said, and why. */
interface LinesNotSaved { lines: LogLines[]; failure: unknown }
const linesHost = globalThis as typeof globalThis & { __flujoLinesNotSaved?: Map<string, LinesNotSaved> };
const linesNotSaved = linesHost.__flujoLinesNotSaved ??= new Map();

function writeToLog(conversationId: string, lines: LogLines[]): Promise<void> {
  return withWorkspaceMutation(() => withConversationPublicationIntent(conversationId, () =>
    withConversationLogWriter(logFilePath(conversationId), async writer => {
      const start = writer.position();
      await traceSpan('log.write', () => writer.append(allOf(lines.map(({ events }) => events))));
      const numbers = lines.flatMap(line => [...line.numbers()]);
      for (const state of new Set(lines.map(line => line.state))) noteLogGrowth(state, start, writer.position(), numbers);
      linesNotSaved.delete(ck(conversationId));
    })));
}

function* allOf(lists: Array<() => Iterable<unknown>>): Generator<unknown> {
  for (const list of lists) yield* list();
}

/**
 * Writes events to the log, and notes that this state knows it up to there. When the disk does not take them while an
 * answer is written, the answer goes on: its lines wait here, and are saved with the chat once there is room.
 */
async function addToLog(state: SharedState, conversationId: string, events: () => Iterable<unknown>, numbers: () => Iterable<{ seq?: unknown }>): Promise<void> {
  const key = ck(conversationId);
  const lines = [...linesNotSaved.get(key)?.lines ?? [], { state, events, numbers }];
  const failed = linesNotSaved.get(key)?.failure;
  const waits = async (failure: unknown) => {
    const { isAnswering, saveChatLater } = await import('./saveChatLater');
    if (!isAnswering(state)) return false;
    linesNotSaved.set(key, { lines, failure });
    saveChatLater(conversationId, failure);
    return true;
  };
  if (failed && await waits(failed)) return;
  try {
    await retryConversationPublication(() => commitConversationWrite(state, () => writeToLog(conversationId, lines)));
  } catch (error) {
    if (!isStorageError(error) || !await waits(error)) throw error;
  }
}

/** The chat was deleted, or replaced by a backup. */
export function forgetLinesNotSaved(conversationId: string): void {
  linesNotSaved.delete(ck(conversationId));
}

/** Writes the lines of a chat that wait for the disk: with the right of the answer that is written, or without one when nobody works on the chat. */
export async function saveLinesNotSaved(conversationId: string, answering?: SharedState): Promise<void> {
  const key = ck(conversationId);
  await publishConversation(publicationKey(conversationId), null, async () => {
    const waiting = linesNotSaved.get(key);
    if (!waiting || isConversationDeleted(conversationId)) return forgetLinesNotSaved(conversationId);
    const write = () => writeToLog(conversationId, waiting.lines);
    await (answering ? commitConversationWrite(answering, write) : write());
  });
}

/** Marks events as one unit: a chat whose last one is not in the log is what it was before the first. */
function* asOneUnit(conversationId: string, events: readonly RawExecutionEvent[], end: number): Generator<ExecutionEvent> {
  const id = crypto.randomUUID();
  let left = events.length;
  for (const event of events) {
    yield { ...event, conversationId, seq: end - left, timestamp: Date.now(), rewrite: { id, left: --left } } as ExecutionEvent;
  }
}

/** The chat a state may log for, unless nothing of it is kept. */
function loggedChatOf(state: SharedState): string | undefined {
  const { conversationId, ephemeral } = state;
  if (ephemeral || !conversationId || !SAFE_ID.test(conversationId) || isConversationDeleted(conversationId)) return undefined;
  return conversationId;
}

/**
 * Bus tap: persist a just-emitted (stamped) event to its conversation's log.
 * Events emitted while an earlier one is still waiting to be written join the
 * same pending batch (group commit), so a burst costs one durable append, not
 * one queued write per event. Capture rejects synchronously; asynchronous
 * failures fence the conversation and are surfaced by the durability flush.
 */
export function appendFromBus(event: ExecutionEvent): void {
  if (!PERSISTED_EVENT_TYPES.has(event.type) || isClosing()) return;
  if (!SAFE_ID.test(event.conversationId)) {
    log.warn(`Refusing to log event for unsafe conversation id`, { conversationId: event.conversationId });
    return;
  }
  const state = persistableState(event.conversationId);
  if (!state) return;
  const conversationId = event.conversationId;
  aheadOfLog.delete(ck(conversationId));
  // Synchronous capture/admission can reject the emit before it acknowledges a
  // required event. Async failures leave a finite fence that flush must surface.
  const pending = publishConversationBatch(publicationKey(conversationId), event, async take => {
    try {
      await addToLog(state, conversationId, take, take as () => Array<{ seq?: unknown }>);
    } catch (error) {
      fenceConversationPublication('required bus event was not acknowledged durably', error);
      throw error;
    }
  }, state);
  noteChatEvents(state, [event]);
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
  if (isClosing()) return afterClosing();
  const conversationId = loggedChatOf(state);
  if (!conversationId || raws.length === 0) return;
  try {
    let lines: ExecutionEvent[] = [];
    const pending = publishConversation(publicationKey(conversationId), raws,
      owned => addToLog(state, conversationId, () => owned, () => owned as Array<{ seq?: unknown }>),
      undefined, owned => {
        for (const raw of owned) Object.assign(raw, { conversationId, seq: allocateSeq(conversationId), timestamp: Date.now() });
        lines = owned as ExecutionEvent[];
      });
    aheadOfLog.delete(ck(conversationId));
    noteChatEvents(state, raws);
    lines.forEach(tellLogLine);
    await trackCommit(conversationId, pending);
  } catch (err) {
    log.warn(`Failed to append ${raws.length} event(s) to conversation log ${conversationId}`, { err });
    // Input and recovery/dispatch markers are acknowledged only after this
    // append succeeds; callers retain their canonical owner on failure.
    throw err;
  }
}

/** What the chat holds and its log does not. A helper tells its steps to the chat that called it, and only this puts them into its own log. */
export function messagesNotLogged(state: SharedState): RawExecutionEvent[] {
  const { logged } = chatHistory(state);
  return (state.messages ?? []).flatMap((message) => message.role === 'system' || !message.id || logged.has(message.id) ? [] : [{ type: 'message', message }]);
}

/**
 * Appends events that belong together: after a crash the chat holds all of them or none. They are
 * read while they are written, so even a very long list never holds up other chats.
 */
export async function appendAsOne(state: SharedState, events: readonly RawExecutionEvent[]): Promise<void> {
  const conversationId = loggedChatOf(state);
  if (!conversationId || events.length === 0) return;
  await warmConversationSequence(conversationId);
  let end = 0;
  const pending = publishConversation(publicationKey(conversationId), null,
    () => addToLog(state, conversationId, () => asOneUnit(conversationId, events, end), () => [{ seq: end - 1 }]),
    undefined, () => { end = reserveSequence(conversationId, events.length); });
  noteChatEvents(state, events);
  await trackCommit(conversationId, pending);
  tellRewrite(conversationId);
}

/**
 * Wait for this conversation's in-flight appends (as of the call) to reach
 * disk. Appends from the bus tap are fire-and-forget; readers that must
 * observe them (projection reads, tests) can flush first. Required publication
 * failures reject instead of acknowledging a missing canonical event. Lines of an
 * answer that wait for a full disk are no failure: they are saved with the chat.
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

/** The same for one that counts on every line being on disk. */
export async function everyLineSaved(conversationId: string): Promise<void> {
  await flushConversationLog(conversationId);
  const waiting = linesNotSaved.get(ck(conversationId));
  if (waiting) throw waiting.failure;
}

/** Read paths include in-flight appends when they can, but a past write failure
 * belongs to the run that made it; it must never make the history unreadable. */
export async function flushConversationLogForRead(conversationId: string): Promise<void> {
  try { await flushConversationLog(conversationId); }
  catch (err) { log.warn(`Reading ${conversationId} after an unacknowledged append`, { err }); }
}

/**
 * Authoritatively replace a persisted conversation transcript while preserving
 * the append-only audit log. The log receives removals for every message the AI was
 * given before, followed by the replacement in canonical order; the SharedState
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
  const given = new Set<string>();
  if (!chatHistory(state).covered) {
    for (const message of projectModelContextMessages(await readConversationLog(conversationId) ?? [])) given.add(message.id);
  }
  for (const message of shownMessages(state)) if (isInModelContext(message)) given.add(message.id);
  const events: RawExecutionEvent[] = [
    ...Array.from(given, messageId => ({ type: 'message:removed' as const, messageId })),
    ...captured.filter(message => message.role !== 'system').map(message => ({ type: 'message' as const, message })),
  ];
  let end = 0;
  await publishConversation(publicationKey(conversationId), null, () => withWorkspaceMutation(() => withConversationPublicationIntent(conversationId, () =>
    withConversationLogWriter(logFilePath(conversationId), async writer => {
      const originalMessages = state.messages;
      const originalPosition = chatHistory(state).covered;
      const start = writer.position();
      await commitConversationWrite(state, () => writer.append(asOneUnit(conversationId, events, end)));
      state.messages = captured;
      const takeBack = noteChatRewrite(state, events);
      noteLogGrowth(state, start, writer.position(), [{ seq: end - 1 }]);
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
            takeBack();
            chatHistory(state).covered = originalPosition;
          } catch (rollbackError) {
            fenceConversationPublication('transcript rollback did not finish', rollbackError);
            log.error('Failed to roll back conversation transcript', { conversationId, rollbackError });
          }
        }
        throw error;
      }
    }))), undefined, () => { end = reserveSequence(conversationId, events.length); });
  tellRewrite(conversationId);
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
  consume: (events: ExecutionEvent[] | undefined) => Promise<T>): Promise<T> {
  const events: ExecutionEvent[] = [];
  return foldConversationLog(conversationId, undefined, event => { events.push(event); }, end => consume(end && events));
}

/** A crash can leave a broken last line; whatever is appended after it starts on a new one. */
async function startsAtLine(handle: Awaited<ReturnType<typeof fs.open>>, offset: number, size: number): Promise<boolean> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) return false;
  if (offset === 0 || offset === size) return true;
  const around = Buffer.alloc(2);
  await handle.read(around, 0, 2, offset - 1);
  return around.includes(0x0a);
}

/** The log of a chat, or undefined when it has none. */
async function openLog(conversationId: string): Promise<Awaited<ReturnType<typeof fs.open>> | undefined> {
  if (!SAFE_ID.test(conversationId)) return undefined;
  try {
    return await retryTransientFileOperation(
      () => fs.open(logFilePath(conversationId), constants.O_RDONLY | constants.O_NONBLOCK), { label: 'chat-log-open' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * The events of a log, the newest first, for as long as somebody asks for more: what happened lately is found without
 * reading what was before it. A rewrite that a crash cut short is left out.
 */
export async function* loggedBackwards(conversationId: string): AsyncGenerator<ExecutionEvent> {
  const handle = await openLog(conversationId);
  if (!handle) return;
  try {
    let end = (await handle.stat()).size;
    let atOnce = 256 * 1024;
    let endOfLine: Buffer = Buffer.alloc(0);
    let wholeRewrite: string | undefined;
    while (end > 0) {
      const part = Buffer.alloc(Math.min(atOnce, end));
      const start = end - part.length;
      const { bytesRead } = await handle.read(part, 0, part.length, start);
      if (bytesRead < part.length) throw new Error('Conversation history changed during reading. Retry the read.');
      end = start;
      const bytes = Buffer.concat([part, endOfLine]);
      const firstLine = start === 0 ? 0 : bytes.indexOf(0x0a) + 1;
      if (!firstLine && start > 0) {
        endOfLine = bytes;
        atOnce *= 2;
        continue;
      }
      endOfLine = bytes.subarray(0, Math.max(0, firstLine - 1));
      for (const line of bytes.toString('utf8', firstLine).split('\n').reverse()) {
        const event = eventOf(line);
        if (!event) continue;
        if (event.rewrite?.left === 0) wholeRewrite = event.rewrite.id;
        if (event.rewrite && event.rewrite.id !== wholeRewrite) continue;
        await shortTurn();
        yield event;
      }
    }
  } finally { await handle.close(); }
}

function eventOf(line: string): ExecutionEvent | undefined {
  if (!line.trim()) return undefined;
  try { return JSON.parse(line) as ExecutionEvent ?? undefined; } catch { return undefined; }
}

/**
 * Reads the log after `covered`, one event at a time, or all of it when the log has no line there.
 * A rewrite of the transcript that a crash cut short is left out: the chat is what it was before.
 * Accepting an event a second time changes nothing, so that is always safe. Resolves to where the
 * log ends now, or to undefined without a log. `consume` still runs within the memory this read
 * was granted.
 */
export async function foldConversationLog<T = LogPosition | undefined>(
  conversationId: string,
  covered: LogPosition | undefined,
  accept: (event: ExecutionEvent) => void,
  consume: (end: LogPosition | undefined) => Promise<T> = async end => end as T,
): Promise<T> {
  const handle = await openLog(conversationId).catch(error => {
    log.error(`Error reading conversation log ${conversationId}:`, error);
    return undefined;
  });
  if (!handle) return consume(undefined);
  let consuming = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) { consuming = true; return await consume(undefined); }
    const start = covered && await startsAtLine(handle, covered.offset, stat.size) ? covered.offset : 0;
    return await withConversationLogReadAdmission(stat.size - start, async () => {
      const buffer = Buffer.alloc(64 * 1024);
      const decoder = new StringDecoder('utf8');
      let fragments: string[] = [];
      let skipped = 0, sequence = covered?.sequence ?? -1;
      let rewrite: ExecutionEvent[] = [];
      const take = (event: ExecutionEvent) => {
        if (rewrite[0]?.rewrite!.id !== event.rewrite?.id) rewrite = [];
        if (!event.rewrite) { accept(event); return; }
        rewrite.push(event);
        if (event.rewrite.left === 0) rewrite.forEach(accept);
      };
      const parse = (line: string) => {
        if (!line.trim()) return;
        let event: ExecutionEvent;
        try { event = JSON.parse(line) as ExecutionEvent; } catch { skipped++; return; }
        if (!event) return;
        if (Number.isSafeInteger(event.seq)) sequence = Math.max(sequence, event.seq);
        take(event);
      };
      const split = (text: string) => {
        let from = 0;
        for (;;) {
          const end = text.indexOf('\n', from);
          if (end < 0) { if (from < text.length) fragments.push(text.slice(from)); break; }
          fragments.push(text.slice(from, end));
          parse(fragments.join('')); fragments = []; from = end + 1;
        }
      };
      let offset = start;
      while (offset < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
        if (!bytesRead) throw new Error('Conversation history changed during reading. Retry the read.');
        offset += bytesRead; split(decoder.write(buffer.subarray(0, bytesRead)));
      }
      split(decoder.end());
      if (fragments.length) parse(fragments.join(''));
      if (skipped) log.warn(`Skipped ${skipped} unparseable line(s) in conversation log ${conversationId} (truncated append?)`);
      consuming = true;
      return consume({ offset: stat.size, sequence });
    });
  } catch (error) {
    // Retain legacy storage-I/O fallback, but never swallow consumer or changed-history errors.
    if (!consuming && (error as NodeJS.ErrnoException).code) {
      log.error(`Error reading conversation log ${conversationId}:`, error);
      return consume(undefined);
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
  return projectLoggedMessages('shown', events).map(displayedMessage);
}

/**
 * Project the active model-context transcript. Unlike the durable Chat
 * projection, this fold applies `message:removed` tombstones. Execution and
 * wire-context recovery use this view; UI/history readers must use
 * projectMessages instead.
 */
export function projectModelContextMessages(events: ExecutionEvent[]): FlujoChatMessage[] {
  return projectLoggedMessages('context', events);
}

function projectLoggedMessages(view: 'shown' | 'context', events: ExecutionEvent[]): FlujoChatMessage[] {
  const logged = new LoggedMessages(view, [], true);
  for (const event of events) logged.accept(event);
  return logged.list();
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
    (m as { tool_call_id?: string }).tool_call_id ?? null,
    m.disabled ?? false,
    m.processNodeId ?? null,
  ]);
}

const chatsInTheLog = new LookedThrough();

/** What a run asks of its chat first is learned in short turns after a load. */
export async function learnLoadedChat(state: SharedState): Promise<void> {
  const { messages = [] } = state;
  await learnChat(messages);
  const { logged, holdsChat } = chatHistory(state);
  await logged.learnPlaces();
  if (holdsChat) chatsInTheLog.note(messages);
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

  const messages = state.messages ?? [];
  const logExists = await hasConversationLog(conversationId);
  const places = placesInChat(messages);
  let known = logExists ? Math.min(sameAtStart(messages, previousMessages), chatsInTheLog.count(messages)) : 0;
  for (const id of inputMessageIds) known = Math.min(known, places.first(id) ?? known);
  const isLogged = (m: FlujoChatMessage) => m.role !== 'system' && !!m.id;
  const current = messages.slice(known).filter(isLogged);
  const baseline = logExists ? previousMessages.slice(known).filter(isLogged) : [];

  const unchanged = sameAtStart(current, baseline);
  const baselineById = new Map(baseline.slice(unchanged).map((m) => [m.id, m]));
  const currentIds = new Set(current.slice(unchanged).map((m) => m.id));
  const { logged } = chatHistory(state);
  const historyKnown = logged.list().length > 0;

  const raws: RawExecutionEvent[] = [];
  for (const [index, m] of current.entries()) {
    const previous = index < unchanged ? m : baselineById.get(m.id);
    if (!previous || (historyKnown && !logged.has(m.id))
      || (previous !== m && messageSignature(previous) !== messageSignature(m))
      || (m.role === 'user' && inputMessageIds.has(m.id))) {
      raws.push({ type: 'message', message: m,
        ...(inputMessageIds.has(m.id) ? { messageOrigin: 'input' as const } : {}) });
    }
  }
  for (const m of baseline.slice(unchanged)) {
    if (!currentIds.has(m.id)) {
      raws.push({ type: 'message:removed', messageId: m.id });
    }
  }
  await appendRawForState(state, raws);
  chatsInTheLog.note(messages);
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
  content: string | ((call: FlujoFunctionToolCall) => string) = INTERRUPTED_TOOL_RESULT_CONTENT,
): FlujoChatMessage[] {
  if (answersOpenToolCallsItself(state)) return [];
  const parked = parkedToolCallIds(state);

  const messages = state.messages ?? [];
  const firstOpen = answeredUpTo(messages);
  if (firstOpen === messages.length) return [];

  const results = resultsInChat(messages);
  const repaired = new Set<string>();
  const synthesized: FlujoChatMessage[] = [];
  // Rebuild so each synthetic result lands right after the owning assistant
  // turn's existing (contiguous) tool-result block, not blindly at the end.
  const rebuilt = messages.slice(0, firstOpen);
  for (let i = firstOpen; i < messages.length; i++) {
    const m = messages[i];
    rebuilt.push(m);
    const toolCalls = m.tool_calls;
    if (m.role !== 'assistant' || !Array.isArray(toolCalls) || toolCalls.length === 0) continue;
    const unanswered = toolCalls.filter((tc) => !!tc.id && !results.has(tc.id) && !repaired.has(tc.id) && !parked.has(tc.id));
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
        ...resultOfLostCall(state, tc.id!, typeof content === 'string' ? content : content(tc)),
        timestamp: Date.now(),
        ...(m.processNodeId !== undefined ? { processNodeId: m.processNodeId } : {}),
        ...(m.depth !== undefined ? { depth: m.depth } : {}),
      };
      rebuilt.push(synthetic);
      synthesized.push(synthetic);
      repaired.add(tc.id!);
    }
    i = j - 1; // skip the tool block already copied
  }

  if (synthesized.length === 0) return [];
  state.messages = rebuilt;
  return synthesized;
}

/**
 * Folds in what the log holds beyond a loaded state. Every step is appended to the log at once,
 * the state is only saved now and then, so a crash leaves the state behind.
 *
 * A saved chat says how much of the log it already holds, and only the rest is read. A chat saved
 * by FLUJO 3.51.4 or older, or one that lost a message file, is read from the whole log once: its
 * messages for the AI are replaced only when the log holds all of them and more. Otherwise the
 * two have gone different ways and the saved ones stay. A log that is there but cannot be read right
 * now changes nothing: the next time the chat is opened reads on from the same place. Returns true
 * when messages were added.
 */
export async function recoverMessagesFromLog(state: SharedState): Promise<boolean> {
  if (state.ephemeral) return false;
  const conversationId = state.conversationId;
  if (!conversationId || !SAFE_ID.test(conversationId)) return false;

  const { covered, logged: known } = chatHistory(state);
  if (covered && await holdsWholeLog(state)) {
    seedSequence(conversationId, ck(conversationId), covered.sequence);
    chatHistory(state).notStarted = new Set();
    return false;
  }
  const before = state.messages ?? [];
  const logged = covered ? known : new LoggedMessages('shown', [], true);
  const context = covered ? await new LoggedMessages('context', before).learnPlaces() : new LoggedMessages('context', [], true);
  const notStarted = new Set<string>();
  let isAtRest = state.status !== 'running';
  const end = await foldConversationLog(conversationId, covered, event => {
    logged.accept(event);
    context.accept(event);
    foldRecoveryEvent(state, event, covered?.sequence);
    if (event.type === 'recovery:transition' && event.recovery.terminalAt) isAtRest = true;
    if (event.type !== 'message' || event.depth) return;
    if (event.message.role === 'assistant') notStarted.clear();
    else if (isAtRest && event.messageOrigin === 'input') notStarted.add(event.message.id);
  });
  if (!end && covered && await hasConversationLog(conversationId)) return false;
  const reached = end ?? { offset: 0, sequence: covered?.sequence ?? -1 };
  if (end) seedSequence(conversationId, ck(conversationId), reached.sequence);
  const recovered = context.list().filter(message => !isNestedStep(message));

  const foldRecoveredUsage = (messages: readonly FlujoChatMessage[]) => {
    const knownIds = new Set(before.map(message => message.id));
    for (const message of messages) {
      if (!knownIds.has(message.id)) accumulateUsage(state, () => undefined, message);
    }
  };

  if (covered) {
    Object.assign(chatHistory(state), { covered: reached, notStarted });
    if (recovered.length === before.length && recovered.every((message, index) => message === before[index])) return false;
    foldRecoveredUsage(recovered);
    state.messages = recovered;
    log.info(`Recovered what ${conversationId} logged after it was last saved.`);
    return true;
  }

  const given = before.filter(message => message.role !== 'system' && !!message.id);
  const adopted = recovered.length > given.length && given.every(message => context.has(message.id));
  if (adopted) {
    foldRecoveredUsage(recovered);
    state.messages = recovered;
  }
  const inContext = new Set(state.messages?.map(message => message.id));
  const shown = mergeShownMessages(logged.list(), known.list(), id => logged.get(id)).map(message =>
    isInModelContext(message) && !inContext.has(message.id) ? { ...message, outOfContext: true as const } : message);
  setChatHistory(state, shown, reached);
  chatHistory(state).notStarted = notStarted;
  if (adopted) log.info(`Recovered ${recovered.length - given.length} message(s) from the conversation log for ${conversationId}.`);
  return adopted;
}

export interface RecoveredConversationTranscript {
  messages: FlujoChatMessage[];
  source: 'snapshot' | 'durable-log';
}

/** A copy of `state` that also holds what was logged since it was saved. `state` stays as it is. */
export async function withLoggedMessages(state: Readonly<SharedState>): Promise<SharedState> {
  const view: SharedState = {
    ...state,
    ...(state.usage ? { usage: structuredClone(state.usage) } : {}),
  };
  if (!state.ephemeral && SAFE_ID.test(state.conversationId ?? '')) {
    await flushConversationLogForRead(state.conversationId!);
    if (await holdsWholeLog(state)) return view;
    const { logged, covered } = chatHistory(state);
    setChatHistory(view, logged.list(), covered);
    await recoverMessagesFromLog(view);
  }
  return view;
}

/**
 * A saved chat in one piece, with what only its log holds. `complete` is false when messages of
 * a lost file are not in the log either.
 */
export async function wholeConversation(id: string, saved: ConversationMetadata<SharedState>): Promise<{ item: SharedState; complete: boolean }> {
  const item = await withSavedMessages<unknown>(id, saved) as SharedState;
  const { missing = [] } = chatHistory(item);
  await recoverMessagesFromLog(item);
  return { item, complete: missing.length === 0 || holdsMessagesOf(missing, shownMessages(item)) };
}

/** Everything the chat shows, with what was logged since `state` was saved. `state` stays as it is. */
export async function recoverConversationTranscript(state: SharedState): Promise<RecoveredConversationTranscript> {
  const view = await withLoggedMessages(state);
  return {
    messages: shownMessages(view).map(displayedMessage),
    source: chatHistory(view).logged.list().length > 0 ? 'durable-log' : 'snapshot',
  };
}

/** Did the chat change after `covered`? Then the messages saved with that position are not all of them. */
export async function hasMessagesAfter(conversationId: string, covered: LogPosition): Promise<boolean> {
  let changed = false;
  await foldConversationLog(conversationId, covered, event => {
    changed ||= event.type === 'message' || event.type === 'message:removed' || event.type === 'node:changed-files' || event.type === 'files:changed' || event.type === 'files:back';
  });
  return changed;
}

/** Nothing was logged that the chat does not know. */
async function holdsWholeLog(state: Readonly<SharedState>): Promise<boolean> {
  const written = await fs.stat(logFilePath(state.conversationId!)).catch(() => undefined);
  return written !== undefined && written.size === chatHistory(state).covered?.offset;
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
