import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { createLogger } from '@/utils/logger';
import { loadConversationFileMetadata, withConversationFile } from './conversationFiles';
import { knownConversationSummaries, listConversationSummaries } from './conversationSummaryStore';
import type { StorageKey } from '@/shared/types/storage';
import type { ModelMediaPart } from '@/shared/types/model/media';
import { FlowExecutor } from './FlowExecutor';
import { loadConversationState, mayRepairSavedState } from './loadConversationState';
import { saveWhileAnswering } from './saveChatLater';
import { isInterruptedRun } from './interruptedRun';
import type {
  FlowInvocationSource,
  SharedState,
  SubflowInvocation,
  SubflowInvocationLane,
  SubflowInvocationLaneStatus,
} from './types';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { latestAssistantMedia, latestAssistantText } from './conversationMessages';
import { publishConversation } from './conversationPublication';
import { FlowExecutionAuthorityError } from './executionAuthority';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import type { FlowRunInput } from './runFlowContract';

const log = createLogger('backend/execution/flow/subflowRecovery');

declare global {
  var __flujo_subflow_parent_resume_leases: Set<string> | undefined;
}

function resumeLeases(): Set<string> {
  if (!global.__flujo_subflow_parent_resume_leases) {
    global.__flujo_subflow_parent_resume_leases = new Set<string>();
  }
  return global.__flujo_subflow_parent_resume_leases;
}

/** Starts a run. runFlow passes itself in, so this module never imports runFlow.ts. */
export type SubflowRunner = (input: FlowRunInput) => Promise<SubflowRunOutcome>;

export interface SubflowRunOutcome {
  status: string;
  conversationId: string;
  outputText: string;
  outputMedia?: ModelMediaPart[];
  error?: { message: string };
  sharedState: SharedState;
}

export interface SubflowRecoveryOptions {
  conversationId: string;
  parentConversationId?: string;
  invocationId?: string;
  laneId?: string;
  hasRecoverableFamily: boolean;
  incompleteSiblingCount: number;
  deepestFailedCount: number;
  canRetryBranch: boolean;
  canRetrySiblings: boolean;
  canRetryDeepest: boolean;
}

export type SubflowRecoveryScope = 'branch' | 'siblings' | 'deepest';

export interface SubflowRecoveryResult {
  scope: SubflowRecoveryScope;
  startedConversationIds: string[];
  completedConversationIds: string[];
  failed: Array<{ conversationId: string; error: string }>;
}

function storageKey(conversationId: string): StorageKey {
  return `conversations/${conversationId}` as StorageKey;
}

type ParentCheckpoint = { key: string; dirty: boolean; promise: Promise<void>;
  authority: SharedState['executionAuthority']; extension: SharedState['executionExtensionContext'] };
const checkpointHost = globalThis as typeof globalThis & { __flujoParentCheckpoints?: WeakMap<SharedState, ParentCheckpoint> };
const parentCheckpoints = checkpointHost.__flujoParentCheckpoints ??= new WeakMap();

export async function persistSubflowParent(state: SharedState, options?: { publishLive?: boolean }): Promise<void> {
  if (!state.conversationId || state.ephemeral) return;
  const conversationId = state.conversationId;
  const key = workspaceCacheKey('conversation-publication', conversationId);
  const authority = state.executionAuthority, extension = state.executionExtensionContext;
  const existing = options?.publishLive === false ? undefined : parentCheckpoints.get(state);
  if (existing && (existing.key !== key || existing.authority !== authority || existing.extension !== extension)) {
    throw new FlowExecutionAuthorityError('Parent checkpoint ownership changed.');
  }
  if (options?.publishLive !== false) FlowExecutor.conversationStates.set(conversationId, state);
  state.updatedAt = Date.now();
  // Staged fold/KV intents and parked recovery/terminal states own exact
  // independent snapshots. Coalesce only progress of a running parent (or the
  // final transition of an already active cohort), never a resume lease write.
  if (options?.publishLive === false || (!existing && state.status !== 'running')) {
    return saveWhileAnswering(storageKey(conversationId), state);
  }
  if (existing) {
    existing.dirty = true;
    return existing.promise;
  }
  // The run/preparation owner already retains this canonical live state. Admit
  // a bounded publisher owner before retaining the closure; do not capture the
  // same large history once per concurrent lane while waiting for its writer.
  const pending = publishConversation(key, null, async () => {
    try {
      do {
        checkpoint.dirty = false;
        if (state.conversationId !== conversationId || state.executionAuthority !== authority
          || state.executionExtensionContext !== extension) {
          throw new FlowExecutionAuthorityError('Parent checkpoint ownership changed.');
        }
        await saveWhileAnswering(storageKey(conversationId), state);
        // Every caller waits for the trailing checkpoint containing its progress
        // or a later state of the same owned run. No caller is acknowledged after
        // only the older snapshot; one dirty bit replaces a queue of histories.
      } while (checkpoint.dirty);
    } finally {
      // Close acceptance synchronously with the final dirty check. Publisher
      // frame draining still awaits afterwards; progress arriving in that gap
      // must start a new ordered cohort rather than join this completed loop.
      if (parentCheckpoints.get(state) === checkpoint) parentCheckpoints.delete(state);
    }
  });
  const checkpoint: ParentCheckpoint = { key, dirty: true, authority, extension, promise: pending.finally(() => {
    if (parentCheckpoints.get(state) === checkpoint) parentCheckpoints.delete(state);
  }) };
  parentCheckpoints.set(state, checkpoint);
  return checkpoint.promise;
}

/** Read the actual durable commit, bypassing the live-state cache after an
 * ambiguous write (e.g. snapshot committed but summary publication failed). */
export function readPersistedSubflowParent(conversationId: string): Promise<SharedState | undefined> {
  return withConversationFile<SharedState, SharedState | undefined>(conversationId, async stored => stored);
}

/** Call only when currentNodeId/status advance in the same state publication. */
export function acknowledgeSubflowContinuation(state: SharedState, nodeId: string | undefined): boolean {
  if (!nodeId) return false;
  const id = state.activeSubflowInvocationByNode?.[nodeId];
  const invocation = id ? state.subflowInvocations?.[id] : undefined;
  if (!invocation?.foldReceipt || !invocation.foldedAt) return false;
  invocation.foldReceipt.continuedAt = Date.now();
  delete state.activeSubflowInvocationByNode?.[nodeId];
  return true;
}

/** Derive the same callable output shape runFlow returns from a persisted child.
 *  Used to heal the small crash window where the child reached completed but the
 *  parent lane record was not updated yet. */
function latestTurnReachedOutputLimit(state: SharedState): boolean {
  const start = state.messages.findLastIndex(message => message.role === 'user' && !message.depth);
  return state.messages.slice(start + 1).some(message => message.role === 'assistant' && message.cutOff === 'length');
}

export function completedOutputFromState(state: SharedState): {
  outputText: string;
  outputMedia?: ModelMediaPart[];
  outputLimitReached?: boolean;
} {
  const outputMedia = latestAssistantMedia(state.messages);
  const answer = typeof state.lastResponse === 'string' ? state.lastResponse : '';
  const outputText = answer.trim() || outputMedia ? answer : latestAssistantText(state.messages);
  const outputLimitReached = latestTurnReachedOutputLimit(state);
  return { outputText: withoutHelperNotes(outputText), ...(outputMedia ? { outputMedia } : {}), ...(outputLimitReached ? { outputLimitReached } : {}) };
}

export async function syncLaneFromPersistedChild(lane: SubflowInvocationLane): Promise<boolean> {
  const child = await loadConversationState(lane.conversationId, { throwOnReadError: true });
  if (!child || (child.status !== 'completed' && child.status !== 'capped')) return false;
  const output = completedOutputFromState(child);
  lane.status = 'completed';
  lane.outputText = output.outputText;
  lane.outputMedia = output.outputMedia;
  lane.outputLimitReached = output.outputLimitReached;
  lane.error = undefined;
  lane.updatedAt = Date.now();
  return true;
}

function laneStatusForOutcome(result: SubflowRunOutcome): SubflowInvocationLaneStatus {
  if (result.status === 'completed' || result.status === 'capped') return 'completed';
  if (
    result.sharedState.isCancelled ||
    result.sharedState.recovery?.classification === 'cancelled'
  ) {
    return 'cancelled';
  }
  return 'error';
}

function applyOutcome(lane: SubflowInvocationLane, result: SubflowRunOutcome): void {
  const status = laneStatusForOutcome(result);
  lane.status = status;
  lane.updatedAt = Date.now();
  if (status === 'completed') {
    lane.outputText = result.outputText;
    lane.outputMedia = result.outputMedia;
    lane.outputLimitReached = completedOutputFromState(result.sharedState).outputLimitReached;
    lane.error = undefined;
  } else {
    lane.outputText = undefined;
    lane.outputMedia = undefined;
    lane.outputLimitReached = undefined;
    lane.error = result.error?.message || 'Subflow execution failed';
  }
}

function invocationReady(invocation: SubflowInvocation): boolean {
  return invocation.lanes.length > 0 && invocation.lanes.every((lane) => lane.status === 'completed');
}

function findInvocation(
  parent: SharedState,
  invocationId: string,
): SubflowInvocation | undefined {
  return parent.subflowInvocations?.[invocationId];
}

async function resumeReadyParent(parent: SharedState, invocation: SubflowInvocation, runFlow: SubflowRunner): Promise<void> {
  const parentId = parent.conversationId;
  if (!parentId || parent.ephemeral || parent.isCancelled) return;
  if (parent.status !== 'error' || parent.currentNodeId !== invocation.parentNodeId) return;
  if (parent.activeSubflowInvocationByNode?.[invocation.parentNodeId] !== invocation.id) return;
  const source: FlowInvocationSource = parent.source ?? (parent.parentRunId ? 'subflow' : 'chat');
  if (source === 'meeting') {
    log.warn('Refusing to resume a meeting participant outside MeetingEngine', {
      parentConversationId: parentId,
      invocationId: invocation.id,
    });
    return;
  }
  if (isAnsweredByPersona(parent)) {
    log.warn('Refusing to resume a Persona-owned parent outside its dispatcher', {
      parentConversationId: parentId,
      invocationId: invocation.id,
      ...(parent.personaAttribution
        ? { personaId: parent.personaAttribution.personaId }
        : { archived: true }),
    });
    return;
  }

  const leases = resumeLeases();
  const leaseKey = workspaceCacheKey(invocation.id);
  if (leases.has(leaseKey)) return;
  leases.add(leaseKey);
  try {
    invocation.status = 'ready';
    invocation.resumeRequestedAt = Date.now();
    invocation.updatedAt = Date.now();
    await persistSubflowParent(parent);

    try {
      log.info('Resuming parent after recovered subflow join became ready', {
        parentConversationId: parentId,
        invocationId: invocation.id,
        nodeId: invocation.parentNodeId,
      });
      const result = await runFlow({
        conversationId: parentId,
        mode: 'conversation',
        source,
        flujo: true,
        requireApproval: approvalLevelOf(parent),
        debug: parent.debugMode ?? false,
        userTurn: false,
        depth: parent.runDepth,
        chainDepth: parent.chainDepth,
        onApprovalRequired: parent.onApprovalRequired,
        ...(parent.requestModelOverrides ? { requestModelOverrides: parent.requestModelOverrides } : {}),
      });
      // Awaiting this propagation makes nested recovery deterministic. runFlow's
      // background notification is intentionally redundant and idempotent.
      await reportSubflowRunOutcome(result, runFlow);
    } catch (error) {
      log.error('Automatic parent continuation after subflow recovery failed', {
        parentConversationId: parentId,
        invocationId: invocation.id,
        error,
      });
    }
  } finally {
    leases.delete(leaseKey);
  }
}

/** Update the exact parent lane owned by a child terminal run and, when every
 * required lane is now complete, continue the parked parent from its Subflow
 * node with `runFlow`. Safe to call more than once for the same result. */
export async function reportSubflowRunOutcome(result: SubflowRunOutcome, runFlow: SubflowRunner): Promise<void> {
  await reportSubflowLaneOutcome(result, runFlow, false);
}

async function reportSubflowLaneOutcome(
  result: SubflowRunOutcome,
  runFlow: SubflowRunner,
  fromManualRecovery: boolean,
): Promise<boolean> {
  const child = result.sharedState;
  const laneRef = child.subflowLane ?? child.recovery?.lane;
  const parentId = child.parentRunId ?? child.parentConversationId;
  if (!parentId || !laneRef?.invocationId || !laneRef.laneId) return false;

  const parent = await retryTransientFileOperation(
    () => loadConversationState(parentId, { throwOnReadError: true }), { label: 'subflow-parent-read' });
  if (!parent) return false;
  const invocation = findInvocation(parent, laneRef.invocationId);
  if (!invocation || invocation.status === 'folded') return false;
  const lane = invocation.lanes.find((candidate) => candidate.id === laneRef.laneId);
  if (!lane || lane.conversationId !== result.conversationId) return false;

  applyOutcome(lane, result);
  invocation.updatedAt = Date.now();
  if (invocationReady(invocation)) {
    invocation.status = 'ready';
    if (fromManualRecovery && parent.isCancelled && parent.status === 'error') {
      parent.isCancelled = false;
    }
  }
  await persistSubflowParent(parent);

  if (invocation.status === 'ready') {
    await resumeReadyParent(parent, invocation, runFlow);
  }
  return true;
}

async function reportDetachedHelperOutcome(outcome: SubflowRunOutcome): Promise<void> {
  const child = outcome.sharedState;
  const parentId = child.parentRunId ?? child.parentConversationId;
  if (!parentId || !outcome.conversationId) return;
  const { listTasks, patchTask } = await import('@/backend/services/subflowTasks');
  const task = (await listTasks({ conversationId: parentId, recent: true }))
    .find((candidate) => candidate.childConversationId === outcome.conversationId);
  if (!task) return;
  const completed = outcome.status === 'completed' || outcome.status === 'capped';
  const updated = await patchTask(task.taskId, completed
    ? {
        status: 'completed',
        outputText: outcome.outputText,
        error: undefined,
        failureReason: undefined,
        cancelRequestedAt: undefined,
        interruption: undefined,
      }
    : {
        status: 'failed',
        failureReason: 'child-error',
        error: outcome.error?.message || 'Recovery run failed.',
      });
  if (!updated || updated.helper?.deliverToParent === false) return;
  const liveParent = FlowExecutor.conversationStates.get(parentId);
  if (liveParent && ['running', 'awaiting_tool_approval', 'paused_debug'].includes(liveParent.status ?? '') && !liveParent.isCancelled) {
    const { publishSubflowCompletion } = await import('./subflowCommunication');
    await publishSubflowCompletion(updated);
    return;
  }
  if (!completed) return;
  const [{ isRunOfChatWorking, saveBetweenRuns }, { writeToAgent }, { resultForChat }] = await Promise.all([
    import('./conversationChange'),
    import('./chatMessages'),
    import('./stepToolResults'),
  ]);
  if (!isRunOfChatWorking(parentId)) {
    await saveBetweenRuns(parentId, (parentState) => {
      if (['running', 'awaiting_tool_approval', 'paused_debug'].includes(parentState.status ?? '')) return false;
      if (!parentState.isCancelled && parentState.recovery?.classification !== 'cancelled') return false;
      parentState.isCancelled = false;
      if (parentState.recovery?.classification === 'cancelled') {
        parentState.status = 'completed';
        parentState.lastError = undefined;
        parentState.recovery = { ...parentState.recovery, classification: 'completed', failure: undefined };
      }
      return true;
    });
  }
  const parent = await loadConversationState(parentId);
  const messageId = `subflow-result-${updated.taskId}`;
  if (!parent || parent.messages.some((message) => message.id === messageId)) return;
  const senderName = child.flowSnapshot?.name ?? child.title ?? updated.flowName ?? outcome.conversationId;
  const result = await resultForChat(parent, parentId, messageId, updated.outputText ?? '');
  await writeToAgent(parentId, {
    id: messageId,
    content: `[Agent result from ${senderName} (${outcome.conversationId})]\nTask ${updated.taskId} completed.\n${result}`,
    agentMessage: { senderConversationId: outcome.conversationId, senderName, recipientConversationId: parentId, kind: 'completion' },
  });
}

/** Do not lengthen the child HTTP request just to run its ancestors. The
 * durable lane update/resume starts on the next microtask and is also healed by
 * syncLaneFromPersistedChild if the process stops in between. */
export function queueSubflowRunOutcome(result: SubflowRunOutcome, runFlow: SubflowRunner): void {
  if (result.status !== 'completed' && result.status !== 'capped' && result.status !== 'error') return;
  queueMicrotask(bindToCurrentWorkspace(() => {
    void reportSubflowRunOutcome(result, runFlow).catch((error) => {
      log.error('Could not propagate subflow terminal outcome to its parent', {
        conversationId: result.conversationId,
        error,
      });
    });
  }));
}

type RecoveryInvocation = Pick<SubflowInvocation, 'id' | 'parentNodeId' | 'status'> & {
  continuationPending?: boolean;
  lanes: Array<Pick<SubflowInvocationLane, 'id' | 'conversationId' | 'status'>>;
};
type RecoveryConversation = Pick<SharedState,
  'conversationId' | 'status' | 'source' | 'parentRunId' | 'parentConversationId' | 'rootConversationId' | 'subflowLane'
> & {
  recovery?: Pick<NonNullable<SharedState['recovery']>, 'classification' | 'lane'>;
  subflowInvocations?: Record<string, RecoveryInvocation>;
  activeSubflowInvocationByNode?: SharedState['activeSubflowInvocationByNode'];
  personaOwned: boolean;
};

/** Recovery decisions need identities and lane status, never transcripts or lane outputs. */
function recoveryProjection(state: Omit<SharedState, 'messages'>): RecoveryConversation {
  return {
    conversationId: state.conversationId, status: state.status, source: state.source,
    parentRunId: state.parentRunId, parentConversationId: state.parentConversationId,
    rootConversationId: state.rootConversationId, subflowLane: state.subflowLane,
    recovery: state.recovery ? { classification: state.recovery.classification, lane: state.recovery.lane } : undefined,
    personaOwned: isAnsweredByPersona(state),
    activeSubflowInvocationByNode: state.activeSubflowInvocationByNode,
    subflowInvocations: state.subflowInvocations && Object.fromEntries(Object.entries(state.subflowInvocations).map(([id, invocation]) => [id, {
      id: invocation.id, parentNodeId: invocation.parentNodeId, status: invocation.status,
      continuationPending: Boolean(invocation.foldReceipt && !invocation.foldReceipt.continuedAt),
      lanes: invocation.lanes.map(lane => ({ id: lane.id, conversationId: lane.conversationId, status: lane.status })),
    }])),
  };
}

function isFailedState(state: RecoveryConversation): boolean {
  return state.status === 'error' ||
    state.recovery?.classification === 'cancelled' ||
    state.recovery?.classification === 'interrupted' ||
    state.recovery?.classification === 'retryable_failure' ||
    state.recovery?.classification === 'permanent_failure';
}

function activeInvocationForChild(
  state: RecoveryConversation,
  byId: Map<string, RecoveryConversation>,
): { parent: RecoveryConversation; invocation: RecoveryInvocation; lane: RecoveryInvocation['lanes'][number] } | undefined {
  const laneRef = state.subflowLane ?? state.recovery?.lane;
  const parentId = state.parentRunId ?? state.parentConversationId;
  if (!parentId || !laneRef?.invocationId || !laneRef.laneId || !state.conversationId) return undefined;
  const parent = byId.get(parentId);
  const invocation = parent?.subflowInvocations?.[laneRef.invocationId];
  if (!parent || !invocation || invocation.status === 'folded') return undefined;
  if (parent.activeSubflowInvocationByNode?.[invocation.parentNodeId] !== invocation.id) return undefined;
  const lane = invocation.lanes.find((candidate) =>
    candidate.id === laneRef.laneId && candidate.conversationId === state.conversationId,
  );
  if (!lane || lane.status === 'completed') return undefined;
  return { parent, invocation, lane };
}

function activeInvocationOwnedBy(state: RecoveryConversation): RecoveryInvocation | undefined {
  const activeIds = Object.values(state.activeSubflowInvocationByNode ?? {});
  return activeIds
    .map((id) => state.subflowInvocations?.[id])
    .find((invocation): invocation is RecoveryInvocation => !!invocation && (invocation.status !== 'folded' || !!invocation.continuationPending));
}

async function familyConversationStates(
  conversationId: string, signal?: AbortSignal, listChats = listConversationSummaries,
): Promise<RecoveryConversation[]> {
  signal?.throwIfAborted();
  const byId = new Map<string, RecoveryConversation>();
  const read = async (id: string) => {
    signal?.throwIfAborted();
    if (byId.has(id)) return byId.get(id);
    const live = FlowExecutor.conversationStates.get(id);
    const saved = live ?? await loadConversationFileMetadata<SharedState>(id);
    signal?.throwIfAborted();
    if (!saved) return undefined;
    const projected = recoveryProjection(live || !isInterruptedRun(saved) || !mayRepairSavedState(saved)
      ? saved
      : await loadConversationState(id, { throwOnReadError: true }) ?? saved);
    signal?.throwIfAborted();
    byId.set(id, projected);
    return projected;
  };
  const current = await read(conversationId);
  if (!current) return [];
  const summaries = await listChats();
  signal?.throwIfAborted();
  const rootId = current.rootConversationId ?? conversationId;
  const wanted = new Set([conversationId, rootId]);
  if (current.parentRunId ?? current.parentConversationId) wanted.add((current.parentRunId ?? current.parentConversationId)!);
  // Discover family identities from compact sidecars, including legacy parent links.
  let changed = true;
  while (changed) {
    changed = false;
    for (const summary of summaries) {
      if (wanted.has(summary.id) || summary.rootConversationId === rootId || (summary.parentConversationId && wanted.has(summary.parentConversationId))) {
        for (const id of [summary.id, summary.parentConversationId, summary.rootConversationId]) {
          if (id && !wanted.has(id)) { wanted.add(id); changed = true; }
        }
      }
    }
  }
  for (const [id, state] of FlowExecutor.conversationStates) {
    if (state.rootConversationId === rootId || state.parentConversationId === conversationId) wanted.add(id);
  }
  // Materialize one admitted snapshot at a time and retain only its small projection.
  // Active lane identities also cover children not yet visible in a persisted sidecar.
  for (const id of wanted) {
    const state = await read(id);
    if (!state) continue;
    if (state.parentRunId ?? state.parentConversationId) wanted.add((state.parentRunId ?? state.parentConversationId)!);
    for (const invocation of Object.values(state.subflowInvocations ?? {})) {
      if (invocation.status !== 'folded') for (const lane of invocation.lanes) wanted.add(lane.conversationId);
    }
  }
  return Array.from(byId.values());
}

function deepestFailedStates(states: RecoveryConversation[], rootId: string): RecoveryConversation[] {
  const byId = new Map(states.flatMap((state) =>
    state.conversationId ? [[state.conversationId, state] as const] : [],
  ));
  const family = states.filter((state) =>
    state.conversationId === rootId || state.rootConversationId === rootId,
  );
  const failed = family.filter((state) => {
    if (!state.conversationId || !isFailedState(state)) return false;
    if (state.conversationId === rootId) return true;
    const laneRef = state.subflowLane ?? state.recovery?.lane;
    // New durable children are recoverable as family leaves only while their
    // exact parent join is still active. This excludes historical failed lanes
    // from a collect-all invocation that the parent already folded and left.
    if (laneRef?.invocationId || laneRef?.laneId) {
      const active = activeInvocationForChild(state, byId);
      return !!active && active.parent.status !== 'running';
    }
    // Legacy children did not carry durable invocation ids. Keep their existing
    // branch-level recovery behavior rather than hiding them after upgrade.
    const parentId = state.parentRunId ?? state.parentConversationId;
    return !parentId || byId.get(parentId)?.status !== 'running';
  });
  const failedIds = new Set(failed.map((state) => state.conversationId!));
  const children = new Map<string, string[]>();
  for (const state of family) {
    if (!state.parentConversationId || !state.conversationId) continue;
    const list = children.get(state.parentConversationId) ?? [];
    list.push(state.conversationId);
    children.set(state.parentConversationId, list);
  }
  const hasFailedDescendant = (id: string): boolean => {
    const stack = [...(children.get(id) ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const childId = stack.pop()!;
      if (seen.has(childId)) continue;
      seen.add(childId);
      if (failedIds.has(childId)) return true;
      stack.push(...(children.get(childId) ?? []));
    }
    return false;
  };
  return failed.filter((state) => !hasFailedDescendant(state.conversationId!));
}

function belongsToMeetingFamily(
  state: RecoveryConversation | undefined,
  byId: Map<string, RecoveryConversation>,
): boolean {
  if (!state) return false;
  if (state.source === 'meeting') return true;
  const rootId = state.rootConversationId ?? state.conversationId;
  return Boolean(rootId && byId.get(rootId)?.source === 'meeting');
}

/** What the page offers; a start looks at every chat file first. */
export async function getSubflowRecoveryOptions(conversationId: string, signal?: AbortSignal): Promise<SubflowRecoveryOptions> {
  const states = await familyConversationStates(conversationId, signal, knownConversationSummaries);
  const byId = new Map(states.flatMap((state) =>
    state.conversationId ? [[state.conversationId, state] as const] : [],
  ));
  const current = states.find((state) => state.conversationId === conversationId);
  const laneRef = current?.subflowLane ?? current?.recovery?.lane;
  const parentId = current?.parentRunId ?? current?.parentConversationId;
  const active = current ? activeInvocationForChild(current, byId) : undefined;
  const ownedInvocation = current ? activeInvocationOwnedBy(current) : undefined;
  const incompleteSiblingCount = active
    ? active.invocation.lanes.filter((lane) => lane.status !== 'completed').length
    : ownedInvocation && ownedInvocation.status !== 'folded'
      ? ownedInvocation.lanes.filter((lane) => lane.status !== 'completed').length
    : 0;
  const rootId = current?.rootConversationId ?? current?.conversationId ?? conversationId;
  const deepest = deepestFailedStates(states, rootId);
  const hasFailedDescendant = deepest.some((state) => state.conversationId !== conversationId);
  const meetingOwned = belongsToMeetingFamily(current, byId);
  const personaOwned = isAnsweredByPersona(current);
  return {
    conversationId,
    ...(parentId ? { parentConversationId: parentId } : {}),
    ...(laneRef?.invocationId ? { invocationId: laneRef.invocationId } : {}),
    ...(laneRef?.laneId ? { laneId: laneRef.laneId } : {}),
    hasRecoverableFamily: !meetingOwned && !personaOwned && (!!active || !!ownedInvocation || hasFailedDescendant),
    incompleteSiblingCount,
    deepestFailedCount: deepest.length,
    canRetryBranch: !meetingOwned && !personaOwned && !!current && current.status !== 'running',
    canRetrySiblings: !meetingOwned && !personaOwned && !!active && incompleteSiblingCount > 0 && active.parent.status !== 'running',
    canRetryDeepest: !meetingOwned && !personaOwned && deepest.length > 0,
  };
}

async function runRecoveryConversation(state: RecoveryConversation, runFlow: SubflowRunner): Promise<SubflowRunOutcome> {
  if (!state.conversationId) throw new Error('Conversation has no id.');
  const leaseKey = `conversation:${state.conversationId}`;
  const leases = resumeLeases();
  if (leases.has(leaseKey)) throw new Error('Conversation is already running.');
  leases.add(leaseKey);
  try {
    // Re-read after taking the lease so two recovery requests cannot both act
    // on the stale error snapshot returned by the family scan.
    const current = await loadConversationState(state.conversationId);
    if (!current) throw new Error('Conversation not found.');
    if (current.status === 'running') throw new Error('Conversation is already running.');
    if (current.source === 'meeting') {
      throw new Error('Meeting participant recovery must be coordinated by MeetingEngine.');
    }
    if (isAnsweredByPersona(current)) {
      throw new Error('Persona-owned recovery must be coordinated by the Persona dispatcher.');
    }
    const parentId = current.parentRunId ?? current.parentConversationId;
    const liveParent = parentId ? FlowExecutor.conversationStates.get(parentId) : undefined;
    if (liveParent?.isCancelled && !['running', 'awaiting_tool_approval', 'paused_debug'].includes(liveParent.status ?? '')) {
      liveParent.isCancelled = false;
    }
    const source: FlowInvocationSource = current.source ?? (current.parentRunId ? 'subflow' : 'chat');
    return await runFlow({
      conversationId: current.conversationId!,
      mode: 'conversation',
      source,
      flujo: true,
      requireApproval: approvalLevelOf(current),
      debug: current.debugMode ?? false,
      userTurn: false,
      depth: current.runDepth,
      chainDepth: current.chainDepth,
      onApprovalRequired: current.onApprovalRequired,
      ...(current.requestModelOverrides ? { requestModelOverrides: current.requestModelOverrides } : {}),
    });
  } finally {
    leases.delete(leaseKey);
  }
}

export async function retrySubflowRecoveryScope(
  conversationId: string,
  scope: SubflowRecoveryScope,
  runFlow: SubflowRunner,
): Promise<SubflowRecoveryResult> {
  const states = await familyConversationStates(conversationId);
  const current = states.find((state) => state.conversationId === conversationId);
  if (!current) throw new Error('Conversation not found.');
  const byId = new Map(states.flatMap((state) =>
    state.conversationId ? [[state.conversationId, state] as const] : [],
  ));
  if (belongsToMeetingFamily(current, byId)) {
    throw new Error('Meeting participant recovery must be coordinated by MeetingEngine.');
  }
  if (isAnsweredByPersona(current)) {
    throw new Error('Persona-owned recovery must be coordinated by the Persona dispatcher.');
  }

  let targets: RecoveryConversation[] = [];
  if (scope === 'branch') {
    targets = [current];
  } else if (scope === 'siblings') {
    const active = activeInvocationForChild(
      current,
      byId,
    );
    if (!active || active.parent.status === 'running') {
      throw new Error('No recoverable sibling invocation was found.');
    }
    // Re-entering the parent Subflow node is what retries every incomplete lane
    // through its original bounded queue while reusing successful lane outputs.
    targets = [active.parent];
  } else {
    const rootId = current.rootConversationId ?? current.conversationId!;
    targets = deepestFailedStates(states, rootId);
  }

  const result: SubflowRecoveryResult = {
    scope,
    startedConversationIds: [],
    completedConversationIds: [],
    failed: [],
  };
  for (const target of targets) {
    const id = target.conversationId;
    if (!id) continue;
    result.startedConversationIds.push(id);
    try {
      const outcome = await runRecoveryConversation(target, runFlow);
      const updatedLane = await reportSubflowLaneOutcome(outcome, runFlow, true);
      if (!updatedLane) await reportDetachedHelperOutcome(outcome);
      if (outcome.status === 'completed' || outcome.status === 'capped') {
        result.completedConversationIds.push(id);
      } else {
        result.failed.push({ conversationId: id, error: outcome.error?.message || 'Recovery run failed.' });
      }
    } catch (error) {
      result.failed.push({
        conversationId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}
