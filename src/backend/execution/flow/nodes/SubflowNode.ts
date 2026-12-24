import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import { recordVariableSource } from '@/utils/shared/edgeConditions';
import { BaseNode } from '../pocketflow';
import { createHash } from 'node:crypto';
import { fenceSubflowFold, clearSubflowFoldFence, reconcileSubflowFold } from '../subflowFoldFence';
import {
  SubflowOutputBudget, assertOutputChars, outputProperty, outputArrayLength, outputText as checkedOutputText,
  outputJsonStringBytes, measureOutputData, holdSubflowOutput, subflowOutputBudget, releaseSubflowOutput,
  isSubflowOutputPressureError, mapSubflowOutput, SUBFLOW_OUTPUT_LIMITS, refuseSubflowOutput, withSubflowFold, latestSubflowAssistantText,
} from '../subflowOutputBudget';
import { createLogger } from '@/utils/logger';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import {
  assertExecutionExtensionCurrent,
  executionExtensionSubflowCapacity,
  executionExtensionSupportsNativeWorkerRoot,
  ExecutionExtensionError,
  isExecutionProtectedState,
} from '@/backend/execution/extensions';
import {
  SharedState,
  SubflowNodeParams,
  SubflowNodePrepResult,
  SubflowNodeExecResult,
  SubflowLanePlan,
  SubflowLaneResult,
  SubflowHumanWait,
  SubflowInvocation,
  FINAL_RESPONSE_ACTION,
  ERROR_ACTION,
  HUMAN_APPROVAL_ACTION,
  IMPLICIT_SUBFLOW_RETURN_ACTION,
} from '../types';
import {
  childStillWaits, clearDelegatedWaits, humanWaitOfChild, markLaneWaiting, subflowChildIsSaved, subflowPlanMayWait, waitingText,
} from '../subflowHumanWait';
import { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelMediaPart } from '@/shared/types/model/media';
import { EmitFn, NodeRef } from '@/shared/types/execution/events';
import { resolveDataTemplate, resolveRunVars } from '@/utils/shared/resolveRunVars';
import { resolvePromptDynamicReferences } from '@/backend/utils/resolveDynamicReferences';
import { findPromptRefs } from '@/utils/shared/promptRefs';
import { resolveRunResourceRefs } from '../resolveRunResourceRefs';
import { resolveKvNodeRefs, captureKvValue } from '../resolveKvNodeRefs';
import {
  commitFlowDurableMutation,
  assertFlowExecutionCurrent,
  rethrowFlowExecutionAuthorityError,
  subflowExecutionAuthority,
} from '../executionAuthority';
import { pinnedSubflowDefinition } from '../subflowDependencies';
import {
  copyRunResourceToConversation,
  getRunResourceLocalPath,
  writeRunResource,
} from '@/backend/services/runResources';
import { isCancelledByAncestry, isParkAbortSignal } from '../cancellation';
import { isWaitingForPerson } from '../pendingInputs';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { getCurrentWorkspace } from '@/utils/workspace';
import { loadConversationState } from '../loadConversationState';
import {
  persistSubflowParent,
  readPersistedSubflowParent,
  syncLaneFromPersistedChild,
} from '../subflowRecovery';
import {
  acquireSessionExecution,
  normalizeSessionKey,
  normalizeSessionTurnCap,
  resolveSessionIdentity,
  resolveSessionConversationId,
  updateSessionRegistry,
} from '../sessionManagement';
import {
  prepareResumedSessionTranscript,
} from '../sessionTranscriptPolicy';
import {
  assertSubflowLaneCount, assertSubflowSource, estimateSubflowData, isSubflowPreparationPressureError,
  mapSubflowPreparation, preflightSubflowItems, preflightSubflowJson, preflightSubflowReferences, reserveExistingSubflowPlan, reserveSubflowData, reserveSubflowPlan, reserveSubflowSpawn,
  resolveBoundedSubflowTokens, subflowWorkerLimit, withSubflowPreparationBudget,
  type SubflowPreparationBudget, SubflowPreparationPressureError,
} from '../subflowPreparationBudget';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';

const log = createLogger('backend/execution/flow/nodes/SubflowNode');
const nativePreparedSubflows = new WeakMap<
  SubflowNodePrepResult,
  NonNullable<SharedState['executionExtensionContext']>
>();
const consumedNativeSubflows = new WeakSet<SubflowNodePrepResult>();

function isNativeRootExecutionContext(
  context: SharedState['executionExtensionContext'],
): boolean {
  if (!context) return false;
  try {
    return executionExtensionSupportsNativeWorkerRoot(context);
  } catch {
    // Fabricated/stale contexts remain an ordinary protected denial.
    return false;
  }
}


/** The dynamically-imported runFlow module type (import is lazy to break a cycle). */
export type RunFlowModule = typeof import('../runFlow');
/** The single/lane input handed to runFlow (prep sets exactly one form). */
export type SubflowRunInput = { messages: FlujoChatMessage[] } | { prompt: string };

/** Reduce a parent-side lane input to one genuine follow-up turn. The resumed
 * child's own transcript is already persisted, so replaying the parent's full
 * history would replace/duplicate the memory we are trying to preserve. */
export function buildSessionFollowupInput(input: SubflowRunInput, allocation?: { reserve: (bytes: number) => void }): SubflowRunInput {
  if ('prompt' in input) return { prompt: input.prompt };
  let latest: FlujoChatMessage | undefined;
  for (let index = input.messages.length - 1; index >= 0; index--) {
    const message = input.messages[index];
    if ((message.role === 'user' || message.role === 'assistant')
      && (hasContent(message.content) || (message.media?.length ?? 0) > 0)) { latest = message; break; }
  }
  if (!latest) return { prompt: '' };
  if (allocation) {
    let bytes = 4096;
    if (Array.isArray(latest.content)) {
      for (const part of latest.content) {
        if (!part || typeof part !== 'object') continue;
        const value = part as { text?: unknown; refusal?: unknown };
        const text = typeof value.text === 'string' ? value.text : typeof value.refusal === 'string' ? value.refusal : '';
        bytes += text.length * 4 + 16;
      }
    }
    if (latest.media?.length) bytes += estimateSubflowData(latest.media, 'clone').heap * 2;
    allocation.reserve(bytes);
  }
  return {
    messages: [{
      role: 'user',
      content: followupText(latest.content),
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      ...(latest.media?.length ? { media: structuredClone(latest.media) } : {}),
    }],
  };
}

/** True when a message carries real (non-empty) content. */
function hasContent(content: unknown): boolean {
  if (typeof content === 'string') return content.trim().length > 0;
  if (Array.isArray(content)) return content.length > 0;
  return false;
}

/** Convert either user or assistant content into a legal user-turn payload. */
function followupText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => {
    if (!part || typeof part !== 'object') return '';
    const value = part as { text?: unknown; refusal?: unknown };
    if (typeof value.text === 'string') return value.text;
    if (typeof value.refusal === 'string') return value.refusal;
    return '';
  }).join('');
}

/**
 * Resolve the human-readable identity of a finished sub-agent for transcript framing (#403).
 *
 * `laneName` is a caller-resolved, highest-priority per-lane identity; it is not
 * necessarily the lane title. Joined presentation omits it, giving the approved
 * node label -> child-flow name -> legacy name order. Candidates are trimmed and
 * blank values are ignored. Undefined lets callers render the unquoted fallback
 * phrase `the sub-agent`.
 */
export function resolveSubAgentDisplayName(args: {
  laneName?: string;
  nodeLabel?: string;
  subflowName?: string;
  legacyName?: string;
}): string | undefined {
  const pick = (v?: string) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return pick(args.laneName)
    ?? pick(args.nodeLabel)
    ?? pick(args.subflowName)
    ?? pick(args.legacyName);
}

/**
 * Build the message list handed to a subflow from the parent conversation.
 *
 * A subflow runs another flow as a continuation of this conversation, so it
 * needs the genuine exchange — but NOT FLUJO's internal plumbing, which would
 * confuse the child's model (or be invalid against its own toolset):
 *   - drop system messages (the child's StartNode injects its own),
 *   - drop tool-result messages,
 *   - drop assistant messages that made tool calls (handoff or otherwise): they
 *     are mid-action turns whose results we're also dropping, so keeping their
 *     prose would dangle. In the router case this drops the "I'll hand this off"
 *     turn, leaving the history ending on the user's task so the child model
 *     responds to it naturally rather than prefilling an assistant turn,
 *   - drop processNodeId (parent node ids don't exist in the child flow),
 *   - keep user messages and prose-only assistant messages with real content.
 */
function sanitizeForSubflow(messages: FlujoChatMessage[]): FlujoChatMessage[] {
  const out: FlujoChatMessage[] = [];
  for (const msg of messages) {
    if (msg.role === 'system' || msg.role === 'tool') continue;
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      continue;
    }
    if (!hasContent(msg.content)) continue;
    const { processNodeId: _processNodeId, ...rest } = msg;
    out.push({ ...rest });
  }
  return out;
}

/**
 * Scope a sanitized transcript to the current turn's most recent EXCHANGE: the
 * last user message and the last assistant message that follows it
 * ('latest-message' inputMode, issue #74). An orchestrator that hands off to a
 * worker subflow on every loop iteration would otherwise re-send the entire
 * accumulated history — including already-finished tasks — causing the worker to
 * re-anchor on the earliest/loudest task. Pinning to the last user message keeps
 * each invocation on the current task while PRESERVING any trailing
 * assistant/Process-node output for that turn (issue #119): a Process node's
 * produced instruction sits after the last user message, so returning only the
 * user message silently dropped it — the LAST assistant message after it is kept
 * instead. Intermediate turns (earlier nodes' outputs since the last user
 * message) are dropped, so only the latest exchange survives. This mirrors
 * `scopeMessagesForInput` in buildNodeContext.ts (the Process-node path) so the
 * two 'latest-message' implementations cannot diverge again. The input is
 * already sanitized (no tool / tool-call turns), so any assistant here is prose.
 * Falls back to the full sanitized list when there is no user message (unusual,
 * but keeps the subflow fed).
 */
function latestUserMessage(sanitized: FlujoChatMessage[]): FlujoChatMessage[] {
  let lastUserIdx = -1;
  for (let i = sanitized.length - 1; i >= 0; i--) {
    if (sanitized[i].role === 'user') { lastUserIdx = i; break; }
  }
  if (lastUserIdx === -1) return sanitized;
  let lastAssistant: FlujoChatMessage | undefined;
  for (let i = sanitized.length - 1; i > lastUserIdx; i--) {
    if (sanitized[i].role === 'assistant') { lastAssistant = sanitized[i]; break; }
  }
  return lastAssistant ? [sanitized[lastUserIdx], lastAssistant] : [sanitized[lastUserIdx]];
}

/** Flatten a message's content down to plain text (map-over-list source). A
 *  multimodal content array keeps only its text parts. */
function messageText(content: unknown, preparation = false): string {
  if (typeof content === 'string') { if (preparation) assertSubflowSource(content); return content; }
  if (Array.isArray(content)) {
    if (preparation) assertSubflowLaneCount(content.length);
    const chunks: string[] = [];
    let chars = 0;
    for (const part of content) {
      const text = typeof part === 'string' ? part
        : part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : '';
      chars += text.length;
      if (preparation && chars > 4 * 1024 * 1024) throw new SubflowPreparationPressureError('SUBFLOW_PREPARATION_TOO_LARGE', 'message text exceeds 8 MiB');
      chunks.push(text);
    }
    return chunks.join('');
  }
  return '';
}

function buildMediaArtifactSummary(media: ModelMediaPart[]): string {
  if (media.length === 0) return '';
  const lines = media.map((part, index) => {
    const label = part.name?.trim() || `${part.type} ${index + 1}`;
    const mime = part.mimeType ? ` (${part.mimeType})` : '';
    const reference = part.localPath
      ? `${part.localPath}${part.resourceUri ? ` (resource ${part.resourceUri})` : ''}`
      : part.resourceUri ?? part.url;
    return reference ? `- ${label}${mime}: ${reference}` : `- ${label}${mime}: attached media`;
  });
  const hasUnmaterializedRunResource = media.some(
    part => part.resourceUri?.startsWith('flujo://run/') && !part.localPath,
  );
  return [
    'Completed artifacts:',
    ...lines,
    ...(hasUnmaterializedRunResource
      ? ['Pass the `flujo://` URI to `read_resource` if a host-local path is required.']
      : []),
  ].join('\n');
}

/** Copy child-owned media into the parent run so resource access remains scoped. */
async function promoteSubflowMedia(
  media: ModelMediaPart[],
  sharedState: SharedState,
  node_params?: SubflowNodeParams,
  invocationId?: string,
): Promise<ModelMediaPart[]> {
  if (media.length === 0 || !sharedState.conversationId || sharedState.ephemeral) return media;
  const nodeRef: NodeRef = {
    nodeId: node_params?.id ?? 'unknown',
    nodeName: node_params?.properties?.name,
    nodeType: 'subflow',
  };

  const bySource = new Map<string, number>();
  const unique: ModelMediaPart[] = [];
  const indexes: number[] = [];
  for (const part of media) {
    const key = part.resourceUri;
    let index = key ? bySource.get(key) : undefined;
    if (index === undefined) {
      index = unique.length; unique.push(part);
      if (key) bySource.set(key, index);
    }
    indexes.push(index);
  }
  const promoted = await mapSubflowOutput(unique, async (part) => {
    if (!part.resourceUri?.startsWith('flujo://run/')) return part;
    try {
      return await commitFlowDurableMutation(sharedState, async () => {
        const copied = await copyRunResourceToConversation({
          uri: part.resourceUri!,
          conversationId: sharedState.conversationId!,
          ...(invocationId ? { idempotencyKey: `subflow:${invocationId}:media:${part.resourceUri}` } : {}),
          producedBy: {
            source: 'capture',
            nodeId: node_params?.id,
            nodeName: node_params?.properties?.name,
          },
        });
        if (!copied || 'skipped' in copied) {
          log.warn('Subflow media promotion skipped; retaining child resource URI', {
            uri: part.resourceUri,
            reason: copied && 'skipped' in copied ? copied.skipped : 'missing-source',
          });
          return part;
        }
        sharedState.emit?.({
          type: 'resource:write',
          node: nodeRef,
          server: 'flujo',
          uri: copied.uri,
          name: copied.name,
          mimeType: copied.mimeType,
          size: copied.size,
          source: 'capture',
        });
        const localPath = await getRunResourceLocalPath(copied.uri);
        // Never leak the source conversation's path after promotion. A stale path
        // can point at a grandchild artifact even though resourceUri now names the
        // parent-owned copy.
        const { localPath: _sourceLocalPath, ...rest } = part;
        return {
          ...rest,
          resourceUri: copied.uri,
          ...(localPath ? { localPath } : {}),
          url:
            `/v1/chat/conversations/${encodeURIComponent(copied.conversationId)}`
            + `/resources/${encodeURIComponent(copied.id)}/content`
            + `?workspace=${encodeURIComponent(getCurrentWorkspace())}`,
        };
      });
    } catch (error) {
      rethrowFlowExecutionAuthorityError(error);
      if (error instanceof Error && error.name === 'RunResourceIdempotencyError') throw error;
      log.error('Subflow media promotion failed; retaining child resource URI', error);
      return part;
    }
  });
  return indexes.map((index, position) => promotedMediaReference(media[position], promoted[index]));
}

function promotedMediaReference(part: ModelMediaPart, promoted: ModelMediaPart): ModelMediaPart {
  if (part.resourceUri === promoted.resourceUri) return part;
  const { localPath: _sourcePath, ...rest } = part;
  return { ...rest, resourceUri: promoted.resourceUri, url: promoted.url,
    ...(promoted.localPath ? { localPath: promoted.localPath } : {}) };
}

/** Keep only the existing live owner and small visit identity in an unresolved
 * fence, never the newly allocated staged messages/output representations. */
function foldReconciler(parent: SharedState, invocationId: string): () => Promise<void> {
  return async () => {
    const persisted = await readPersistedSubflowParent(parent.conversationId!);
    const committed = persisted?.subflowInvocations?.[invocationId];
    if (!committed?.foldedAt || !committed.foldReceipt) return;
    parent.messages = persisted!.messages; parent.variables = persisted!.variables;
    parent.lastResponse = persisted!.lastResponse;
    parent.subflowInvocations![invocationId] = committed;
    parent.activeSubflowInvocationByNode = persisted!.activeSubflowInvocationByNode;
  };
}

/**
 * Split the resolved subflow input into per-item strings for map-over-list mode
 * (Tier 2a). Each returned string becomes one child run's `prompt`.
 *   - 'lines': split on newlines; whitespace-only lines are dropped; each
 *     remaining line is trimmed into one item.
 *   - 'json-array' (default): parse the input as a JSON array; each element is
 *     one item (strings verbatim, objects/arrays re-stringified so the child
 *     receives valid JSON). Anything that is not a JSON array (parse error or a
 *     non-array value) yields NO items — the caller folds a clean "nothing to
 *     map" result rather than guessing.
 */
function splitItems(text: string, mode: 'json-array' | 'lines'): string[] {
  preflightSubflowItems(text, mode);
  if (mode === 'lines') {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((el) => (typeof el === 'string' ? el : JSON.stringify(el)));
}

/** Compatibility ceiling for the deprecated variable-driven target selector.
 * Model-authored task queues are intentionally NOT capped by this value. */
export const MAX_DYNAMIC_FANOUT_LANES = 32;

function activeInvocationForNode(
  sharedState: SharedState,
  nodeId: string | undefined,
): SubflowInvocation | undefined {
  if (!nodeId) return undefined;
  const invocationId = sharedState.activeSubflowInvocationByNode?.[nodeId];
  if (!invocationId) return undefined;
  const invocation = sharedState.subflowInvocations?.[invocationId];
  if (!invocation || (invocation.status === 'folded' && !invocation.foldReceipt)) {
    delete sharedState.activeSubflowInvocationByNode?.[nodeId];
    return undefined;
  }
  return invocation;
}

function prepFromInvocation(
  sharedState: SharedState,
  invocation: SubflowInvocation,
  budget: SubflowPreparationBudget,
): SubflowNodePrepResult {
  const sharedInput = invocation.sharedInput;
  reserveExistingSubflowPlan(budget, sharedInput, invocation.lanes, invocation.concurrencyLimit, true);
  return {
    nodeId: invocation.parentNodeId,
    nodeType: 'subflow',
    subflowId: invocation.lanes[0]?.subflowId,
    subflowName: invocation.subflowName,
    nodeName: invocation.nodeName,
    depth: invocation.depth,
    chainDepth: invocation.chainDepth,
    parentRunId: invocation.parentRunId ?? invocation.parentConversationId,
    personaAttribution: sharedState.personaAttribution,
    executionAuthority: subflowExecutionAuthority(sharedState.executionAuthority),
    parentFlowSnapshot: sharedState.flowSnapshot,
    plannedExecutionId: invocation.plannedExecutionId,
    showSteps: invocation.showSteps,
    persistConversation: true,
    emit: sharedState.emit,
    invocationId: invocation.id,
    sessionScope: invocation.sessionScope,
    sessionInputMode: invocation.sessionInputMode,
    sessionTurnCap: invocation.sessionTurnCap,
    ...(sharedInput && 'messages' in sharedInput ? { messages: structuredClone(sharedInput.messages) } : {}),
    ...(sharedInput && 'prompt' in sharedInput ? { inputText: sharedInput.prompt } : {}),
    lanes: invocation.lanes.map((lane) => ({
      subflowId: lane.subflowId,
      subflowName: lane.subflowName,
      input: lane.input,
      itemIndex: lane.itemIndex,
      itemCount: lane.itemCount,
      laneTitle: lane.laneTitle,
      laneId: lane.id,
      conversationId: lane.conversationId,
      callerSessionKey: lane.callerSessionKey,
      sessionKey: lane.sessionKey,
    })),
    concurrencyLimit: invocation.concurrencyLimit,
    joinSeparator: invocation.joinSeparator,
    errorStrategy: invocation.errorStrategy,
    resultPresentation: invocation.resultPresentation,
  };
}

async function attachDurableInvocation(
  sharedState: SharedState,
  prepResult: SubflowNodePrepResult,
  budget: SubflowPreparationBudget,
  handoff?: SharedState['handoffInput'],
): Promise<void> {
  const plannedInput: SubflowRunInput = prepResult.messages
    ? { messages: prepResult.messages } : { prompt: prepResult.inputText ?? '' };
  reserveSubflowPlan(budget, plannedInput, prepResult.lanes ?? [], prepResult.concurrencyLimit);
  // A durable join is meaningful only when both parent and children are
  // persisted. Ephemeral runs retain the existing in-request behavior.
  if (
    !sharedState.logicalRunId ||
    !sharedState.conversationId ||
    sharedState.ephemeral ||
    !prepResult.persistConversation ||
    !prepResult.nodeId ||
    !prepResult.lanes?.length
  ) {
    return;
  }

  const now = Date.now();
  const invocationId = crypto.randomUUID();
  const sharedInput: SubflowRunInput = prepResult.messages
    ? { messages: prepResult.messages }
    : { prompt: prepResult.inputText ?? '' };
  const cloneInput = (input: SubflowRunInput): SubflowRunInput => structuredClone(input);
  const invocation: SubflowInvocation = {
    version: 1,
    id: invocationId,
    parentConversationId: sharedState.conversationId,
    parentNodeId: prepResult.nodeId,
    parentRunId: prepResult.parentRunId,
    status: 'running',
    depth: prepResult.depth,
    chainDepth: prepResult.chainDepth,
    plannedExecutionId: prepResult.plannedExecutionId,
    showSteps: prepResult.showSteps,
    nodeName: prepResult.nodeName,
    subflowName: prepResult.subflowName,
    concurrencyLimit: subflowWorkerLimit(prepResult.concurrencyLimit),
    joinSeparator: prepResult.joinSeparator ?? '\n\n',
    errorStrategy: prepResult.errorStrategy ?? 'collect-all',
    resultPresentation: prepResult.resultPresentation,
    sessionScope: prepResult.sessionScope,
    sessionInputMode: prepResult.sessionInputMode,
    sessionTurnCap: prepResult.sessionTurnCap,
    sharedInput: cloneInput(sharedInput),
    lanes: prepResult.lanes.map((lane, index, lanes) => ({
      ...lane,
      id: crypto.randomUUID(),
      index,
      count: lanes.length,
      conversationId: crypto.randomUUID(),
      ...(lane.input ? { input: cloneInput(lane.input) } : {}),
      status: 'pending',
      attempt: 0,
      updatedAt: now,
    })),
    createdAt: now,
    updatedAt: now,
  };
  sharedState.subflowInvocations = sharedState.subflowInvocations ?? {};
  sharedState.subflowInvocations[invocationId] = invocation;
  sharedState.activeSubflowInvocationByNode = sharedState.activeSubflowInvocationByNode ?? {};
  sharedState.activeSubflowInvocationByNode[prepResult.nodeId] = invocationId;
  if (handoff && sharedState.handoffInput === handoff) sharedState.handoffInput = undefined;
  prepResult.invocationId = invocationId;
  prepResult.lanes = invocation.lanes.map((lane) => ({
    subflowId: lane.subflowId,
    subflowName: lane.subflowName,
    input: lane.input,
    itemIndex: lane.itemIndex,
    itemCount: lane.itemCount,
    laneTitle: lane.laneTitle,
    laneId: lane.id,
    conversationId: lane.conversationId,
    callerSessionKey: lane.callerSessionKey,
    sessionKey: lane.sessionKey,
  }));

  // Persist before the first worker starts. This closes the old recovery gap
  // where a parent retry generated a brand-new set of child conversation ids.
  await persistSubflowParent(sharedState);
}

/**
 * Resolve the dynamic fan-out target flow ids (issue #130) from a run-scoped
 * variable's raw value. The value is split with the SAME `itemSplit` semantics
 * as map-over-list (`json-array` default, or `lines`), trimmed, de-duplicated
 * preserving first-seen order, empties dropped, an optional self-reference
 * removed (trivial-recursion guard — the depth cap still backstops), and capped
 * at MAX_DYNAMIC_FANOUT_LANES. Pure: refuses oversized source work before parsing. Id
 * EXISTENCE is validated separately against the flows store in prep().
 */
export function resolveDynamicFanoutIds(
  rawValue: string | undefined | null,
  split: 'json-array' | 'lines',
  excludeId?: string,
): string[] {
  if (typeof rawValue !== 'string' || rawValue.trim() === '') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of splitItems(rawValue, split)) {
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (excludeId && id === excludeId) {
      log.warn('Dynamic fan-out target refers to the running flow itself; skipping (recursion guard)', { id });
      continue;
    }
    out.push(id);
    if (out.length >= MAX_DYNAMIC_FANOUT_LANES) break;
  }
  return out;
}

/**
 * Resolve `${var:NAME}` (run scratchpad), `${res:NAME}` (run resources) and
 * `${kv:NAME}` (persistent kv) references in a subflow input template — the
 * shared resolution for the isolated inputText AND each spawn brief (issue
 * #156), so briefs behave exactly like a promptTemplate.
 */
async function resolveSubflowTemplate(
  text: string,
  sharedState: SharedState,
  nodeId: string | undefined,
  templateValues?: Record<string, unknown>,
  budget?: SubflowPreparationBudget,
): Promise<string> {
  if (!budget) return withSubflowPreparationBudget(owned => resolveSubflowTemplate(text, sharedState, nodeId, templateValues, owned));
  assertSubflowSource(text);
  reserveSubflowData(budget, { variables: sharedState.variables, templateValues });
  const mergedValues = { ...(sharedState.variables ?? {}), ...(templateValues ?? {}) };
  const runVariables = Object.fromEntries(
    Object.entries(mergedValues)
      .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
      .map(([key, value]) => [key, String(value)]),
  );
  let resolved = await resolveBoundedSubflowTokens(text, /\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g,
    async token => resolveDataTemplate(token, mergedValues), budget);
  resolved = await resolveBoundedSubflowTokens(resolved, /\$\{var:([^}]+)\}/g,
    async token => resolveRunVars(token, runVariables), budget);
  resolved = await resolveBoundedSubflowTokens(resolved, /\$\{res:([^}]+)\}/g, token => resolveRunResourceRefs(
    token,
    sharedState.ephemeral ? undefined : sharedState.conversationId,
    sharedState.emit,
    nodeId ? { nodeId, nodeType: 'subflow' } : undefined,
    sharedState,
    { maxChars: 200_000 },
  ), budget, true);
  if (resolved.includes('${kv:')) {
    let folder: string | undefined;
    try {
      if (sharedState.flowSnapshot) {
        folder = sharedState.flowSnapshot.folder;
      } else {
        const { flowService } = await import('@/backend/services/flow/index');
        folder = (await flowService.getFlow(sharedState.flowId))?.folder;
      }
    } catch { /* best effort */ }
    resolved = await resolveBoundedSubflowTokens(resolved, /\$\{kv:([^}]+)\}/g, token => resolveKvNodeRefs(token, {
      flowId: sharedState.flowId,
      folder,
      executionAuthority: sharedState.executionAuthority,
      personaAttribution: sharedState.personaAttribution,
    }), budget, true);
  }
  if (templateValues !== undefined) {
    preflightSubflowReferences(resolved);
    const references = findPromptRefs(resolved).filter(reference => reference.kind === 'mention' || reference.kind === 'global');
    resolved = await resolveBoundedSubflowTokens(resolved,
      references,
      async token => String(await resolvePromptDynamicReferences(token, {
      flowId: sharedState.flowId,
      conversationId: sharedState.conversationId,
      nodeId,
    }) ?? ''), budget, true);
  }
  budget.resolved(resolved);
  return resolved;
}

/** Extract lane-local JSON fields for `{{field}}` resolution. Plain-text lanes
 * still expose their value as `{{item}}`; structured objects retain nesting. */
function laneTemplateValues(lane: SubflowLanePlan): Record<string, unknown> {
  const input = lane.input;
  let text: string | undefined;
  if (input && 'prompt' in input) {
    text = input.prompt;
  } else if (input && 'messages' in input) {
    const latest = [...input.messages].reverse().find((message) => hasContent(message.content));
    text = latest ? messageText(latest.content, true) : undefined;
  }
  if (text) {
    preflightSubflowJson(text);
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ...(parsed as Record<string, unknown>), item: parsed, laneIndex: lane.itemIndex };
      }
    } catch { /* a normal text lane */ }
  }
  return { item: text ?? '', laneIndex: lane.itemIndex };
}

/** Graph handoffs and inline calls resolve the same saved child-memory key. */
export async function resolveSubflowSessionKeys(
  preparation: SubflowNodePrepResult,
  sharedState: SharedState,
  nodeId: string | undefined,
  budget?: SubflowPreparationBudget,
): Promise<void> {
  if (preparation.sessionScope !== 'per-key' || !preparation.lanes?.length) return;
  if (!budget) return withSubflowPreparationBudget(owned => resolveSubflowSessionKeys(preparation, sharedState, nodeId, owned));
  reserveSubflowPlan(budget, preparation.messages ? { messages: preparation.messages } : { prompt: preparation.inputText ?? '' },
    preparation.lanes, preparation.concurrencyLimit);
  preparation.lanes = await mapSubflowPreparation(preparation.lanes, async (lane, laneIndex) => {
    const callerKey = normalizeSessionKey(lane.callerSessionKey);
    const template = preparation.sessionKeyTemplate?.trim();
    const templateKey = !callerKey && template
      ? normalizeSessionKey(await resolveSubflowTemplate(template, sharedState, nodeId, laneTemplateValues(lane), budget))
      : undefined;
    const resolvedKey = callerKey ?? templateKey;
    const { sessionKey: _previousKey, ...baseLane } = lane;
    if (!resolvedKey) {
      log.debug('Per-key Subflow lane has no concrete session key; using per-visit execution', {
        nodeId, laneIndex, callerKeyProvided: Boolean(lane.callerSessionKey), templateConfigured: Boolean(template),
      });
      return baseLane;
    }
    return { ...baseLane, sessionKey: resolvedKey };
  });
}

/**
 * Build the per-child `emit` wrapper that folds a subflow run's events onto the
 * PARENT conversation's channel.
 *
 * Every child event is forwarded at depth + 1 (wrappers COMPOSE, so a grandchild
 * arrives two deep). The child's run boundaries are translated to
 * subflow:start / subflow:done — a raw child `run:done` on the parent channel
 * would terminate the parent's SSE streams mid-run, so that safeguard is
 * preserved PER LANE. When `lane` is provided (parallel fan-out, issue #102),
 * every forwarded event is additionally stamped with `laneRun`/`laneIndex`/`laneCount` so
 * concurrent lanes stay separable in the live view; when it is omitted the
 * output is identical to the single-child behavior (no lane fields).
 */
function buildChildEmit(
  parentEmit: EmitFn | undefined,
  showSteps: boolean,
  nodeRef: NodeRef,
  subflowId: string,
  subflowName: string | undefined,
  lane?: {
    run: string;
    index: number;
    count: number;
    title?: string;
    conversationId?: string;
    sessionKey?: string;
    sessionVisit?: number;
  },
): EmitFn | undefined {
  if (!parentEmit || !showSteps) return undefined;
  const laneFields = lane ? { laneRun: lane.run, laneIndex: lane.index, laneCount: lane.count } : {};
  // Lane identity rides ONLY on the synthesized subflow:start / subflow:done
  // (both, so a late-joining client that missed start still gets label + link)
  // — never on every forwarded event.
  const laneIdentity = lane
    ? {
        ...(lane.title ? { laneTitle: lane.title } : {}),
        ...(lane.conversationId ? { laneConversationId: lane.conversationId } : {}),
        ...(lane.sessionKey ? { sessionKey: lane.sessionKey } : {}),
        ...(lane.sessionVisit !== undefined ? { sessionVisit: lane.sessionVisit } : {}),
      }
    : {};
  return (raw) => {
    const depth = (raw.depth ?? 0) + 1;
    if (raw.type === 'run:start') {
      parentEmit({ type: 'subflow:start', node: nodeRef, subflowId, subflowName, depth, ...laneFields, ...laneIdentity });
      return;
    }
    if (raw.type === 'run:done') {
      parentEmit({ type: 'subflow:done', node: nodeRef, subflowId, status: raw.status, depth, ...laneFields, ...laneIdentity });
      return;
    }
    if (raw.type === 'message') {
      // Stamp depth onto the message payload too: live consumers and the log
      // projection key nested display off message.depth.
      parentEmit({ ...raw, depth, message: { ...raw.message, depth }, ...laneFields });
      return;
    }
    parentEmit({ ...raw, depth, ...laneFields });
  };
}

/**
 * A node that runs another flow as a subroutine via the flow-as-callable
 * keystone (runFlow, ephemeral mode), then folds the subflow's output back into
 * the parent conversation and hands off to its successor.
 *
 * Input mapping (v1): an explicit `promptTemplate` property wins; otherwise the
 * subflow receives the parent conversation's latest message text.
 * Output mapping (v1): the subflow's final assistant text is appended to the
 * parent transcript as an assistant message attributed to this node, and set as
 * the parent's lastResponse.
 *
 * Isolation: the subflow runs in ephemeral state (nothing persisted to the
 * conversations store) at runDepth+1, so runFlow's depth guard stops infinite
 * recursion.
 */
export class SubflowNode extends BaseNode<SubflowNodeParams, SharedState, SubflowNodePrepResult, SubflowNodeExecResult> {
  async prep(sharedState: SharedState, node_params?: SubflowNodeParams): Promise<SubflowNodePrepResult> {
    return withSubflowPreparationBudget(budget => this.prepAdmitted(sharedState, node_params, budget));
  }

  private async prepAdmitted(sharedState: SharedState, node_params: SubflowNodeParams | undefined,
    budget: SubflowPreparationBudget): Promise<SubflowNodePrepResult> {
    const extensionContext = sharedState.executionExtensionContext;
    const protectedParent = Boolean(extensionContext) || isExecutionProtectedState(sharedState);
    const nativeRoot = isNativeRootExecutionContext(extensionContext);
    // Protected children are available only through the captured Native root's
    // installed, one-child plan. Ordinary protected adapters and synthetic
    // callers still stop before prompt projection or durable invocation.
    if (protectedParent && !nativeRoot) {
      throw new ExecutionExtensionError('execution_subflow_child_authority_required');
    }
    if (nativeRoot) {
      await assertExecutionExtensionCurrent(extensionContext, {
        conversationId: sharedState.conversationId,
        runId: sharedState.logicalRunId,
      });
      if (await executionExtensionSubflowCapacity(extensionContext!, node_params?.id ?? '') !== 1) {
        throw new ExecutionExtensionError('execution_subflow_child_authority_required');
      }
    }
    const subflowId = node_params?.properties?.subflowId;
    const existingInvocation = activeInvocationForNode(sharedState, node_params?.id);
    if (existingInvocation) {
      if (nativeRoot) throw new ExecutionExtensionError('execution_subflow_child_authority_required');
      log.info('Reusing durable Subflow invocation', {
        invocationId: existingInvocation.id,
        nodeId: node_params?.id,
        laneCount: existingInvocation.lanes.length,
        status: existingInvocation.status,
      });
      clearDelegatedWaits(sharedState);
      return prepFromInvocation(sharedState, existingInvocation, budget);
    }
    // Consume the single-shot, node-id-scoped handoff input ONCE here (issue #96
    // caller prompt + issue #130 Phase 4 caller-chosen fan-out set). Reading it
    // in one place — and clearing it only when it targets THIS node — means both
    // the isolated-mode prompt (below) and the agentic fan-out set draw from the
    // same value, and a stale value can never leak to a later node or a
    // subsequent turn. A value targeting a DIFFERENT node is left untouched.
    const handoffForThisNode =
      sharedState.handoffInput && sharedState.handoffInput.targetNodeId === node_params?.id
        ? sharedState.handoffInput
        : undefined;
    // Admission refusals must preserve the pending handoff. Consume it only
    // after the complete plan is accepted, alongside durable publication.
    assertSubflowLaneCount(node_params?.properties?.parallelSubflowIds?.length ?? 0);
    assertSubflowLaneCount(node_params?.properties?.spawnBriefs?.length ?? 0);
    assertSubflowLaneCount(handoffForThisNode?.tasks?.length ?? 0);
    assertSubflowLaneCount(handoffForThisNode?.parallelFlows?.length ?? 0);
    assertSubflowLaneCount(handoffForThisNode?.sessionKeys?.length ?? 0);
    const workerLimit = subflowWorkerLimit(handoffForThisNode?.concurrencyLimit ?? node_params?.properties?.concurrencyLimit);
    reserveSubflowData(budget, { handoff: handoffForThisNode, properties: node_params?.properties });
    let parallelIds = (node_params?.properties?.parallelSubflowIds ?? []).filter(
      (id): id is string => typeof id === 'string' && id.trim() !== '',
    );
    const mapOverList = node_params?.properties?.mapOverList === true;
    const itemSplit = node_params?.properties?.itemSplit === 'lines' ? 'lines' : 'json-array';
    const sequential = node_params?.properties?.sequential === true;
    // Dynamic fan-out target selection (issue #130): when `parallelSubflowIdsVar`
    // names a run-scoped variable, resolve the fan-out set from it at RUNTIME so
    // an upstream model/process node can decide WHICH (and how many) flows fan
    // out. Reuses the plaintext run-var scratchpad (never resolveGlobalVars → no
    // secret decryption). A NON-EMPTY dynamic resolution OVERRIDES the static
    // list; an empty one falls back to it (today's behavior). The helper trims,
    // de-dupes, drops a self-reference and caps the count; unknown ids are
    // dropped below after validating against the flows store.
    const parallelSubflowIdsVar = node_params?.properties?.parallelSubflowIdsVar?.trim();
    let dynamicFanout = false;
    if (parallelSubflowIdsVar) {
      const raw = sharedState.variables?.[parallelSubflowIdsVar];
      if (typeof raw === 'string') preflightSubflowItems(raw, itemSplit, budget);
      const dyn = resolveDynamicFanoutIds(
        sharedState.variables?.[parallelSubflowIdsVar],
        itemSplit,
        sharedState.flowId,
      );
      if (dyn.length > 0) {
        parallelIds = dyn;
        dynamicFanout = true;
        log.info('Dynamic fan-out targets resolved from run variable', {
          variable: parallelSubflowIdsVar,
          count: dyn.length,
        });
      } else {
        log.info('Dynamic fan-out variable resolved to no targets; using static parallelSubflowIds', {
          variable: parallelSubflowIdsVar,
          staticCount: parallelIds.length,
        });
      }
    }
    // Legacy Phase 4 agentic fan-out (issue #130): when this node opted into
    // `allowCallerFanout` and the handoff tool that routed here carried a
    // `parallelFlows` list, the ROUTING MODEL's chosen set wins over BOTH the
    // dynamic-var and static lists. No handoff tool exposes the parameter
    // anymore (superseded by spawn-with-brief `task` calls — issue #156), but a
    // resumed old conversation may still deliver one, so the path stays honored.
    // Normalized/capped/self-reference-dropped by the same pure helper, then
    // validated against the flows store below. An all-unknown caller set is a
    // loud ERROR now, not the old silent zero-lane success (issue #156 defect 2).
    let callerFanout = false;
    const allowCallerFanout = node_params?.properties?.allowCallerFanout === true;
    if (allowCallerFanout && handoffForThisNode?.parallelFlows && handoffForThisNode.parallelFlows.length > 0) {
      const callerIds = resolveDynamicFanoutIds(
        JSON.stringify(handoffForThisNode.parallelFlows),
        'json-array',
        sharedState.flowId,
      );
      if (callerIds.length > 0) {
        parallelIds = callerIds;
        dynamicFanout = true;
        callerFanout = true;
        log.info('Caller-chosen fan-out targets resolved from handoff tool', {
          count: callerIds.length,
          nodeId: node_params?.id,
        });
      }
    }
    // Every matching model handoff call contributes one queued task. This is no
    // longer gated by `allowCallerFanout`: queueing is the canonical Subflow
    // execution model. Author briefs remain compatibility-only for saved flows.
    const callerTasks =
      handoffForThisNode?.tasks && handoffForThisNode.tasks.length > 0
        ? handoffForThisNode.tasks
        : undefined;
    const callerSessionKeys = handoffForThisNode?.sessionKeys;
    const authorBriefs = (node_params?.properties?.spawnBriefs ?? [])
      .map((b) => (typeof b === 'string' ? b.trim() : ''))
      .filter((b) => b !== '');
    let spawnTasks = callerTasks ?? (authorBriefs.length > 0 ? authorBriefs : undefined);
    if (nativeRoot && (
      !subflowId
      || parallelIds.length > 0
      || Boolean(node_params?.properties?.parallelSubflowIdsVar?.trim())
      || mapOverList
      || Boolean(spawnTasks && spawnTasks.length > 1)
      || node_params?.properties?.allowCallerFanout === true
      || Boolean(handoffForThisNode?.parallelFlows?.length)
      || Boolean(handoffForThisNode?.tasks && handoffForThisNode.tasks.length > 1)
      || Boolean(callerSessionKeys?.length)
      || node_params?.properties?.sessionScope !== undefined
      || node_params?.properties?.sessionKey !== undefined
      || node_params?.properties?.saveConversation === false
    )) {
      throw new ExecutionExtensionError('execution_subflow_child_authority_required');
    }
    const promptTemplate = node_params?.properties?.promptTemplate?.trim();
    // Back-compat: a promptTemplate saved before the explicit 'isolated' mode
    // existed used to override the history unconditionally. Preserve that by
    // treating "has a promptTemplate but no explicit inputMode" as isolated.
    const inputMode =
      node_params?.properties?.inputMode ?? (promptTemplate ? 'isolated' : 'full-history');
    const showSteps = node_params?.properties?.outputMode !== 'final-only';
    // Debugging (issue #125 / #138): persist this subflow's OWN run as a sidebar
    // conversation. Canonical default is ON — absent => persist (issue #138 fixed
    // the frontend/backend default mismatch where the UI showed ON while the
    // backend treated absent as ephemeral). Only an explicit `false` opts out.
    // Honored on the single-child path AND per parallel lane (issue #156
    // defect 1 — spawned/fan-out/map lanes used to stay force-ephemeral, so
    // sub-agent conversations never reached the sidebar).
    const persistConversation = !getHarnessExecution() && node_params?.properties?.saveConversation !== false;

    // 'isolated' mode sends `promptTemplate` as the subflow's single user prompt,
    // ignoring the parent conversation. Otherwise, pass the parent conversation so
    // the subflow continues with genuine context — either the full sanitized
    // history (default) or, in 'latest-message' mode, just the most recent user
    // instruction so each invocation is scoped to the current task (issue #74).
    const prepResult: SubflowNodePrepResult = {
      nodeId: node_params?.id || '',
      nodeType: 'subflow',
      subflowId,
      depth: (sharedState.runDepth ?? 0) + 1,
      // Carry the parent run's event-chain depth unchanged (a subflow call is
      // not an event hop) so a `signal` node inside the child emits at the right
      // depth and maxChainDepth stays effective for nested signals (issue #117).
      chainDepth: sharedState.chainDepth ?? 0,
      parentRunId: sharedState.conversationId,
      // One approval gate (#1284): a child follows the parent's setting and,
      // since it cannot pause on its own, asks live in the conversation the
      // person is viewing instead of running tools unasked.
      requireApproval: requireApprovalOf(sharedState.requireApproval),
      approvalConversationId: sharedState.approvalConversationId
        ?? (sharedState.ephemeral ? undefined : sharedState.conversationId),
      onApprovalRequired: sharedState.onApprovalRequired,
      // Wave lineage (issue #220): carry the parent run's planned-execution id
      // down to each persisted child run so a sub-flow conversation inherits the
      // parent's wave membership instead of being bucketed as "Ad-hoc". Absent
      // for an ad-hoc parent (no wave), which correctly keeps the child ad-hoc.
      plannedExecutionId: sharedState.plannedExecutionId,
      // Structural children remain part of the same leased Activity. Carry the
      // safe attribution for audit and the runtime-only fence for every child
      // model/tool/write boundary.
      personaAttribution: sharedState.personaAttribution,
      executionAuthority: subflowExecutionAuthority(sharedState.executionAuthority),
      parentFlowSnapshot: sharedState.flowSnapshot,
      showSteps,
      persistConversation,
      // The engine attaches the run's emit to sharedState for the duration of
      // this step; capturing it here lets execCore forward the child run's
      // events onto the PARENT conversation's channel, nested by depth.
      emit: sharedState.emit,
      nodeName: node_params?.properties?.name,
      // Result presentation mode for parallel subflows (issue #359):
      // 'separate' or 'joined' (default 'separate' per new requirements).
      resultPresentation: node_params?.properties?.resultPresentation ?? 'separate',
      sessionScope: node_params?.properties?.sessionScope,
      sessionKeyTemplate: node_params?.properties?.sessionKey,
      sessionInputMode: node_params?.properties?.sessionInputMode ?? 'resume',
      sessionTurnCap: normalizeSessionTurnCap(node_params?.properties?.sessionTurnCap),
    };
    if (sharedState.personaAttribution) {
      for (const id of parallelIds) pinnedSubflowDefinition(prepResult, id);
      if (subflowId) pinnedSubflowDefinition(prepResult, subflowId);
    }
    if (inputMode === 'isolated') {
      // Isolated mode sends a single authored prompt. When this node opted into
      // `allowCallerPrompt` (issue #96) and an upstream routing model passed a
      // `prompt` via the handoff tool, that caller prompt OVERRIDES the authored
      // `promptTemplate` (which becomes the default/fallback). The transient
      // handoffInput is single-shot and node-id-scoped: only apply it when it
      // targets THIS node, and clear it once inspected so it can never leak to a
      // later node or a subsequent turn.
      // Canonical default ON (issue #138): absent => the caller MAY pass a prompt,
      // matching the modal's display. Only an explicit `false` opts out.
      const allowCallerPrompt = node_params?.properties?.allowCallerPrompt !== false;
      // The captured handoff remains pending until the complete plan is admitted.
      if (allowCallerPrompt && handoffForThisNode?.prompt?.trim()) {
        prepResult.inputText = handoffForThisNode.prompt;
        log.info('Using caller-supplied prompt for isolated subflow', { nodeId: node_params?.id });
      } else {
        prepResult.inputText = promptTemplate ?? '';
      }
    } else {
      // Check retained/recovered context before sanitizing/copying its graph.
      reserveSubflowSpawn(budget, { messages: sharedState.messages }, spawnTasks?.length ?? 0, Boolean(spawnTasks));
      const sanitized = sanitizeForSubflow(sharedState.messages);
      prepResult.messages = inputMode === 'latest-message' ? latestUserMessage(sanitized) : sanitized;
    }

    // Tier 2c (named variables): inject `${var:NAME}` from the run-scoped
    // scratchpad into the subflow's isolated input — the "later enhancement" the
    // promptTemplate doc comment named. Only the isolated `inputText` is templated
    // (the history paths carry the verbatim transcript). When mapOverList splits
    // this text into items below, each item is already resolved.
    if (prepResult.inputText !== undefined) {
      // Tier 3 `${res:NAME}` and Tier 4 `${kv:NAME}` resolve alongside vars —
      // shared with the spawn-brief resolution (issue #156). Kv keys scope off
      // the PARENT flow (its folder), so a subflow node shares a board with the
      // parent flow's process nodes.
      prepResult.inputText = await resolveSubflowTemplate(prepResult.inputText, sharedState, node_params?.id, undefined, budget);
    }

    // Lane plan. The single decision point for both concurrency features: which
    // (if any) lanes prep resolves. The fan-out (issue #102) and map-over-list
    // (Tier 2a) branches both feed the SAME bounded pool / join / error strategy
    // downstream in execParallel; the ONLY difference is how lanes are built and
    // whether each lane carries its own input. Child-flow display names are
    // resolved best-effort for subflow:start attribution — never block on a lookup.
    if (mapOverList && parallelIds.length > 0) {
      // Defensive: the compiler and validator forbid combining the two modes.
      // If a hand-crafted node reaches here with both, keep the fan-out path
      // byte-for-byte and ignore mapOverList (matches the compiler's precedence).
      log.warn('SubflowNode sets both mapOverList and parallelSubflowIds; ignoring mapOverList (fan-out precedence)', {
        nodeId: node_params?.id,
      });
    }
    if (spawnTasks && spawnTasks.length > 0 && !subflowId) {
      // Spawning needs the single sub-agent target; without one the briefs are
      // undeliverable. Fall through to the normal (error) path rather than
      // silently dropping model-authored work.
      log.warn('Spawn briefs received but the node has no subflowId; briefs are ignored', {
        nodeId: node_params?.id,
        briefCount: spawnTasks.length,
      });
      spawnTasks = undefined;
    }
    if (spawnTasks && spawnTasks.length > 0 && subflowId) {
      reserveSubflowSpawn(budget, prepResult.messages ? { messages: prepResult.messages } : { prompt: prepResult.inputText ?? '' },
        spawnTasks.length, prepResult.messages !== undefined);
      // Spawn-with-brief (issue #156): one lane per brief, all running THIS
      // node's sub-agent. Each lane's input composes the brief with the node's
      // inputMode: isolated lanes receive the brief as their single prompt
      // (overriding promptTemplate, like a caller prompt); history-mode lanes
      // receive the shared sanitized/scoped transcript PLUS the brief appended
      // as the closing user instruction, so every spawned worker sees the
      // conversation context and its own assignment. Briefs resolve ${var:} /
      // ${res:} / ${kv:} exactly like a promptTemplate.
      if (parallelIds.length > 0) {
        log.warn('SubflowNode has both spawn briefs and parallelSubflowIds; spawn briefs win for this visit', {
          nodeId: node_params?.id,
        });
      }
      let subflowName: string | undefined;
      try {
        const { flowService } = await import('@/backend/services/flow/index');
        subflowName = (pinnedSubflowDefinition(prepResult, subflowId).flowDefinition ?? await flowService.getFlow(subflowId))?.name;
      } catch {
        /* attribution only */
      }
      const resolvedBriefs = await mapSubflowPreparation(spawnTasks,
        brief => resolveSubflowTemplate(brief, sharedState, node_params?.id, undefined, budget));
      prepResult.lanes = resolvedBriefs.map((brief, i) => {
        const hasBrief = brief.trim().length > 0;
        const suppliedKey = callerSessionKeys?.[i];
        const callerSessionKey = typeof suppliedKey === 'string' && suppliedKey.trim()
          ? suppliedKey
          : undefined;
        return {
          subflowId,
          subflowName,
          // A handoff call without a task is still a job; leaving input absent
          // makes it inherit the node's configured prompt/history.
          ...(hasBrief
            ? {
                input:
                  prepResult.messages !== undefined
                    ? {
                        messages: [
                          ...prepResult.messages,
                          { role: 'user' as const, content: brief, id: crypto.randomUUID(), timestamp: Date.now() },
                        ],
                      }
                    : { prompt: brief },
              }
            : {}),
          itemIndex: i,
          itemCount: resolvedBriefs.length,
          laneTitle: hasBrief ? buildConversationTitle(brief) : subflowName,
          ...(callerSessionKey ? { callerSessionKey } : {}),
        };
      });
      prepResult.subflowName = subflowName;
      prepResult.concurrencyLimit = workerLimit;
      // Model-created queues always drain completely. Legacy author-defined
      // briefs keep their saved join/error settings for backwards compatibility.
      prepResult.joinSeparator = callerTasks ? '\n\n' : node_params?.properties?.joinSeparator ?? '\n\n';
      prepResult.errorStrategy = callerTasks
        ? 'collect-all'
        : node_params?.properties?.errorStrategy ?? 'collect-all';
      log.info('Spawn-with-brief lanes resolved', {
        nodeId: node_params?.id,
        laneCount: resolvedBriefs.length,
        source: callerTasks ? 'caller' : 'author',
      });
    } else if (parallelIds.length > 0) {
      let lanes: SubflowLanePlan[] = parallelIds.map((id) => ({ subflowId: id }));
      try {
        const { flowService } = await import('@/backend/services/flow/index');
        const missing = new Set<string>();
        await mapSubflowPreparation(lanes, async (lane) => {
            try {
              const flow = pinnedSubflowDefinition(prepResult, lane.subflowId).flowDefinition ?? await flowService.getFlow(lane.subflowId);
              if (flow?.name) lane.subflowName = flow.name;
              // Dynamic fan-out (issue #130): a model-chosen id that matches no
              // known flow is DROPPED (with a warning) rather than run; an
              // author-fixed static id is left untouched (existing behavior).
              else if (dynamicFanout && !flow) missing.add(lane.subflowId);
            } catch {
              if (dynamicFanout) missing.add(lane.subflowId);
            }
          });
        if (dynamicFanout && missing.size > 0) {
          log.warn('Dropping unknown dynamic fan-out target id(s)', { dropped: [...missing] });
          lanes = lanes.filter((lane) => !missing.has(lane.subflowId));
        }
        // Assign top-level subflowName if all lanes target the same flow
        if (lanes.length > 0 && lanes.every(lane => lane.subflowId === lanes[0].subflowId)) {
          prepResult.subflowName = lanes[0].subflowName;
        }
      } catch (error) {
        if (isSubflowPreparationPressureError(error)) throw error;
        /* attribution only */
      }
      // Dynamic fan-out that validated away ALL lanes: a CALLER-chosen set that
      // resolved to nothing is a loud error (issue #156 defect 2 — the model
      // named flows that don't exist; the old behavior was a silent zero-lane
      // success that looked like the fan-out ran). A var-driven set keeps the
      // documented clean-empty fold.
      if (dynamicFanout && lanes.length === 0) {
        if (callerFanout) {
          prepResult.laneResolutionError =
            `None of the requested parallel flows exist: ${parallelIds.join(', ')}. ` +
            'The handoff "parallelFlows" argument must name existing flows; to run several copies of THIS sub-agent, call the handoff tool once per task instead.';
        } else {
          prepResult.fanOutResolvedEmpty = true;
        }
      }
      prepResult.lanes = lanes;
      prepResult.concurrencyLimit = workerLimit;
      prepResult.joinSeparator = node_params?.properties?.joinSeparator ?? '\n\n';
      prepResult.errorStrategy = node_params?.properties?.errorStrategy ?? 'collect-all';
    } else if (mapOverList && subflowId) {
      // Map-over-list (Tier 2a): run the SINGLE child flow once per item parsed
      // from the resolved input. Isolated mode splits `inputText`; history modes
      // split the LAST user message (via latestUserMessage) so the item source is
      // a genuine instruction, not the whole transcript. Each item becomes its own
      // lane input, overriding the shared runInput in execParallel.
      const sourceText =
        prepResult.inputText !== undefined
          ? prepResult.inputText
          : messageText(latestUserMessage(prepResult.messages ?? [])[0]?.content, true);
      preflightSubflowItems(sourceText ?? '', itemSplit, budget);
      const items = splitItems(sourceText ?? '', itemSplit);
      let subflowName: string | undefined;
      try {
        const { flowService } = await import('@/backend/services/flow/index');
        const flow = pinnedSubflowDefinition(prepResult, subflowId).flowDefinition ?? await flowService.getFlow(subflowId);
        if (flow?.name) subflowName = flow.name;
      } catch {
        /* attribution only */
      }
      prepResult.lanes = items.map((item, i) => ({
        subflowId,
        subflowName,
        input: { prompt: item },
        itemIndex: i,
        itemCount: items.length,
        laneTitle: buildConversationTitle(item),
      }));
      prepResult.subflowName = subflowName;
      prepResult.mapOverList = true; // let execCore treat an EMPTY list as "nothing to map"
      // `sequential` pins the pool to 1 (in-order, one item at a time) rather than
      // adding a second execution path.
      prepResult.concurrencyLimit = sequential ? 1 : workerLimit;
      prepResult.joinSeparator = node_params?.properties?.joinSeparator ?? '\n\n';
      prepResult.errorStrategy = node_params?.properties?.errorStrategy ?? 'collect-all';
    } else if (subflowId) {
      let subflowName: string | undefined;
      try {
        const { flowService } = await import('@/backend/services/flow/index');
        const flow = pinnedSubflowDefinition(prepResult, subflowId).flowDefinition ?? await flowService.getFlow(subflowId);
        if (flow?.name) subflowName = flow.name;
      } catch {
        /* attribution only — never block the run on a name lookup */
      }
      prepResult.subflowName = subflowName;
      // A normal execution is a one-item queue. Direct traversal contributes
      // this default job; repeated handoff calls take the task branch above and
      // contribute one job per call.
      prepResult.lanes = [{ subflowId, subflowName, itemIndex: 0, itemCount: 1, laneTitle: subflowName }];
      prepResult.concurrencyLimit = workerLimit;
      prepResult.joinSeparator = '\n\n';
      prepResult.errorStrategy = 'collect-all';
    }

    // Resolve one canonical key per lane. A non-empty handoff key wins over the
    // authored template; templates see run variables, dynamic references, and
    // lane-local JSON fields such as `{{scene_id}}`. Missing/unresolved values
    // deliberately remain per-visit and never collapse into an empty session.
    reserveSubflowPlan(budget, prepResult.messages ? { messages: prepResult.messages } : { prompt: prepResult.inputText ?? '' },
      prepResult.lanes ?? [], prepResult.concurrencyLimit);
    await resolveSubflowSessionKeys(prepResult, sharedState, node_params?.id, budget);

    // Validate the complete resolved plan before durable child admission. In a
    // Persona run a dynamic ID outside this node's authored set fails loudly.
    for (const lane of prepResult.lanes ?? []) pinnedSubflowDefinition(prepResult, lane.subflowId);
    if (nativeRoot) {
      if (prepResult.lanes?.length !== 1 || prepResult.lanes[0]?.subflowId !== subflowId) {
        throw new ExecutionExtensionError('execution_subflow_child_authority_required');
      }
      // Native children require a fresh persisted conversation and one attached
      // lane. This removes the session-resume and detached/ephemeral run paths.
      prepResult.persistConversation = true;
      prepResult.concurrencyLimit = 1;
      prepResult.sessionScope = undefined;
      prepResult.sessionKeyTemplate = undefined;
    }
    // A child that may wait for a person is saved, so this visit needs a join that can wait too (#1095).
    prepResult.persistConversation ||= await subflowPlanMayWait(prepResult);
    await attachDurableInvocation(sharedState, prepResult, budget, handoffForThisNode);
    if (handoffForThisNode && sharedState.handoffInput === handoffForThisNode) sharedState.handoffInput = undefined;
    if (nativeRoot) nativePreparedSubflows.set(prepResult, extensionContext!);

    log.info('prep() completed', {
      subflowId,
      depth: prepResult.depth,
      mode: inputMode,
      historyCount: prepResult.messages?.length,
      laneCount: prepResult.lanes?.length,
      invocationId: prepResult.invocationId,
      showSteps,
    });
    return prepResult;
  }

  async execCore(prepResult: SubflowNodePrepResult, _node_params?: SubflowNodeParams): Promise<SubflowNodeExecResult> {
    // Lazy import breaks the static cycle:
    // SubflowNode -> runFlow -> FlowExecutor -> PocketflowEngine -> FlowConverter -> nodes
    const { runFlow } = await import('../runFlow');

    const nodeRef: NodeRef = {
      nodeId: prepResult.nodeId,
      nodeName: prepResult.nodeName,
      nodeType: 'subflow',
    };
    // prep sets exactly one of messages / inputText; jobs without their own brief
    // receive this shared input.
    const runInput: SubflowRunInput = prepResult.messages
      ? { messages: prepResult.messages }
      : { prompt: prepResult.inputText ?? '' };

    // A lane plan that failed to resolve (issue #156 defect 2: caller-requested
    // fan-out flows that don't exist) is a REAL error — never a silent success.
    if (prepResult.laneResolutionError) {
      return { success: false, error: prepResult.laneResolutionError };
    }

    // All current Subflow executions resolve a job list, including the ordinary
    // one-child case. Deprecated fan-out/map settings also normalize here for
    // compatibility with saved flows.
    if (prepResult.lanes && prepResult.lanes.length > 0) {
      return this.execJobs(prepResult, runFlow, nodeRef, runInput);
    }

    // Map-over-list that resolved ZERO items: nothing to map. Fold a clean empty
    // result and hand off — never fall through and run the child once.
    if (prepResult.mapOverList || prepResult.fanOutResolvedEmpty) {
      log.info('execCore() resolved no lanes → nothing to run', {
        subflowId: prepResult.subflowId,
        reason: prepResult.fanOutResolvedEmpty ? 'dynamic-fanout-empty' : 'map-over-list-empty',
      });
      return { success: true, outputText: '', subStatus: 'completed', lanes: [] };
    }

    if (!prepResult.subflowId) {
      return { success: false, error: 'Subflow node has no flow selected (subflowId is empty).' };
    }

    // Single-child path (unchanged): fold the child run's events into the PARENT
    // conversation (outputMode 'steps', the default) with depth + 1, translating
    // run boundaries to subflow:start / subflow:done so a raw child run:done never
    // terminates the parent's SSE streams. Wrappers COMPOSE: a grandchild arrives
    // at depth 2.
    const childEmit = buildChildEmit(
      prepResult.emit,
      prepResult.showSteps,
      nodeRef,
      prepResult.subflowId,
      prepResult.subflowName,
    );

    log.info('execCore() running subflow', {
      subflowId: prepResult.subflowId,
      depth: prepResult.depth,
      showSteps: prepResult.showSteps,
      foldingEvents: !!childEmit,
    });
    const result = await runFlow({
      flowId: prepResult.subflowId,
      ...pinnedSubflowDefinition(prepResult, prepResult.subflowId!),
      ...runInput,
      source: 'subflow',
      // Debugging (issue #125): persist this subflow's own run as a sidebar
      // conversation when opted in, via the sanctioned runFlow mode (never a
      // persistConversationState call-site bypass). Default stays ephemeral.
      mode: prepResult.persistConversation ? 'conversation' : 'ephemeral',
      flujo: true,
      requireApproval: requireApprovalOf(prepResult.requireApproval),
      approvalConversationId: prepResult.approvalConversationId,
      onApprovalRequired: prepResult.onApprovalRequired,
      debug: false,
      depth: prepResult.depth,
      chainDepth: prepResult.chainDepth,
      parentRunId: prepResult.parentRunId,
      ...(prepResult.plannedExecutionId ? { plannedExecutionId: prepResult.plannedExecutionId } : {}),
      ...(prepResult.personaAttribution ? { personaAttribution: prepResult.personaAttribution } : {}),
      ...(prepResult.executionAuthority ? { executionAuthority: prepResult.executionAuthority } : {}),
      ...(childEmit ? { emit: childEmit } : {}),
    });

    if (result.status === 'error') {
      return {
        success: false,
        error: result.error?.message || 'Subflow execution failed',
        errorDetails: result.error?.details,
        subStatus: result.status,
      };
    }
    return {
      success: true,
      outputText: result.outputText,
      outputMedia: result.outputMedia,
      subStatus: result.status,
    };
  }

  /** Thin delegate (issue #385 extraction): the actual lane engine is the
   * standalone `runSubflowLanes()` below, so a tool-mode Subflow invocation
   * (`invocationMode: 'tool'`, dispatched from ProcessNode's synthetic
   * `call_subflow_*` tool executor) can run the SAME bounded lane pool
   * inline inside a tool call, without going through this node's
   * prep/execCore/post lifecycle or an engine graph transition. */
  private async execJobs(
    prepResult: SubflowNodePrepResult,
    runFlow: RunFlowModule['runFlow'],
    nodeRef: NodeRef,
    runInput: SubflowRunInput,
  ): Promise<SubflowNodeExecResult> {
    return runSubflowLanes(prepResult, runFlow, nodeRef, runInput);
  }

  async post(
    prepResult: SubflowNodePrepResult,
    execResult: SubflowNodeExecResult,
    sharedState: SharedState,
    node_params?: SubflowNodeParams,
  ): Promise<string> {
    return withSubflowFold(sharedState, () => this.postStaged(prepResult, execResult, sharedState, node_params));
  }

  private async postStaged(
    prepResult: SubflowNodePrepResult, execResult: SubflowNodeExecResult, sharedState: SharedState, node_params?: SubflowNodeParams,
  ): Promise<string> {
    const budget = subflowOutputBudget(execResult);
    try {
      await reconcileSubflowFold(sharedState);
      const existing = prepResult.invocationId ? sharedState.subflowInvocations?.[prepResult.invocationId] : undefined;
      // Success and error results can both arrive late. Neither may overwrite a
      // committed visit or start another child batch before continuation.
      if (existing?.foldedAt) return existing.foldReceipt?.action ?? this.continuationAction(sharedState, node_params);
      if (execResult.waiting?.length) {
        if (sharedState.ephemeral) {
          // Nothing can come back to a run that is not saved: end the children's steps and say so.
          const message = 'A sub-flow waits for a person, but this run is not saved, so it cannot wait. Start the flow from the chat, an automation or an MCP client.';
          const waits = execResult.waiting;
          void import('@/backend/services/humanTasks/dropHumanTask').then(({ dropWaitingChildSteps }) => dropWaitingChildSteps(waits, message));
          sharedState.lastResponse = { success: false, error: message, errorDetails: { message, type: 'approval_required', name: 'human_step' } };
          return ERROR_ACTION;
        }
        // A child waits for a person: show its steps here and let runFlow save and stop this run.
        sharedState.pendingToolCalls = execResult.waiting.map((wait) => wait.call);
        sharedState.lastResponse = undefined;
        return HUMAN_APPROVAL_ACTION;
      }
      if (!outputProperty(execResult, 'success')) return await this.postAdmitted(prepResult, execResult, sharedState, node_params);

      const text = checkedOutputText(outputProperty(execResult, 'outputText'));
      const media = outputProperty(execResult, 'outputMedia') ?? [];
      const mediaCount = outputArrayLength(media, SUBFLOW_OUTPUT_LIMITS.media);
      const mediaSize = measureOutputData(media);
      const lanes = outputProperty(execResult, 'lanes') ?? [];
      const laneCount = outputArrayLength(lanes, 4096);
      let laneChars = 0, laneJson = 0, metadataBytes = 0;
      for (let i = 0; i < laneCount; i++) {
        const lane = outputProperty(lanes, String(i));
        const laneText = checkedOutputText(outputProperty(lane, outputProperty(lane, 'success') ? 'outputText' : 'error'));
        laneChars += laneText.length; laneJson += outputJsonStringBytes(laneText);
        for (const key of ['subflowId', 'subflowName', 'laneTitle', 'conversationId', 'sessionKey']) metadataBytes += checkedOutputText(outputProperty(lane, key)).length * 12;
        const laneMedia = outputProperty(lane, 'outputMedia');
        if (laneMedia) measureOutputData(laneMedia);
      }
      const framing = measureOutputData({ label: node_params?.label, properties: {
        name: node_params?.properties?.name, captureResource: node_params?.properties?.captureResource,
        captureKv: node_params?.properties?.captureKv, captureVariable: node_params?.properties?.captureVariable,
      }, subflowName: prepResult.subflowName });
      // Parent-owned promoted URI/path metadata has a bounded 16 KiB allowance
      // per reference, checked again before manifests are materialized.
      const frameCount = prepResult.resultPresentation === 'separate' && laneCount > 1 ? laneCount : 1;
      const metadata = mediaSize.heap + mediaSize.json + mediaCount * 16 * 1024 + metadataBytes + (framing.heap + framing.json) * frameCount;
      let variableFields = 0;
      if (node_params?.properties?.captureVariable && sharedState.variables) {
        for (const key in sharedState.variables) {
          if (!Object.hasOwn(sharedState.variables, key)) continue;
          outputProperty(sharedState.variables, key);
          if (++variableFields > SUBFLOW_OUTPUT_LIMITS.values) refuseSubflowOutput('variable capture metadata exceeds 100000 values');
        }
      }
      assertOutputChars(text.length + laneChars + Math.ceil(metadata / 2) + (laneCount + 1) * 1024);
      budget.reserve(text.length * 6 + laneChars * 2 + outputJsonStringBytes(text) * 12 + laneJson * 6
        + metadata * 4 + variableFields * 64 + (sharedState.messages.length + laneCount + 1) * 1024);
      const staged: SharedState = { ...sharedState, executionAuthority: sharedState.executionAuthority,
        executionExtensionContext: sharedState.executionExtensionContext,
        messages: [...sharedState.messages], variables: node_params?.properties?.captureVariable ? { ...sharedState.variables } : sharedState.variables,
        ...(existing ? { subflowInvocations: { ...sharedState.subflowInvocations, [existing.id]: { ...existing } },
          activeSubflowInvocationByNode: { ...sharedState.activeSubflowInvocationByNode } } : {}) };
      try {
        const action = await this.postAdmitted(prepResult, execResult, staged, node_params, sharedState);
        await assertFlowExecutionCurrent(sharedState);
        clearSubflowFoldFence(sharedState);
        sharedState.messages = staged.messages;
        sharedState.variables = staged.variables;
        sharedState.lastResponse = staged.lastResponse;
        if (existing) {
          sharedState.subflowInvocations![existing.id] = staged.subflowInvocations![existing.id];
          sharedState.activeSubflowInvocationByNode = staged.activeSubflowInvocationByNode;
        }
        return action;
      } catch (error) {
        const reconciled = await reconcileSubflowFold(sharedState);
        const alreadyCommitted = existing ? sharedState.subflowInvocations?.[existing.id] : undefined;
        if (alreadyCommitted?.foldedAt && alreadyCommitted.foldReceipt) {
          rethrowFlowExecutionAuthorityError(error);
          return alreadyCommitted.foldReceipt.action;
        }
        if (reconciled) throw error;
        if (existing && sharedState.conversationId && !sharedState.ephemeral) {
          // The snapshot may have committed before a later projection failed.
          // Reconcile its receipt; never revert/delete an actual committed fold.
          const persisted = await readPersistedSubflowParent(sharedState.conversationId);
          const committed = persisted?.subflowInvocations?.[existing.id];
          if (committed?.foldReceipt && committed.foldedAt) {
            sharedState.messages = persisted!.messages; sharedState.variables = persisted!.variables;
            sharedState.lastResponse = persisted!.lastResponse;
            sharedState.subflowInvocations![existing.id] = committed;
            sharedState.activeSubflowInvocationByNode = persisted!.activeSubflowInvocationByNode;
            rethrowFlowExecutionAuthorityError(error);
            return committed.foldReceipt.action;
          }
          if (committed?.captureKvReceipt) existing.captureKvReceipt = committed.captureKvReceipt;
        }
        throw error;
      }
    } finally { releaseSubflowOutput(execResult); }
  }

  private async postAdmitted(
    prepResult: SubflowNodePrepResult, execResult: SubflowNodeExecResult, sharedState: SharedState, node_params?: SubflowNodeParams,
    liveParent?: SharedState,
  ): Promise<string> {
    const invocation = prepResult.invocationId
      ? sharedState.subflowInvocations?.[prepResult.invocationId]
      : undefined;

    if (!execResult.success) {
      log.error('Subflow failed', { subflowId: prepResult.subflowId, error: execResult.error });
      if (invocation) {
        invocation.status = 'blocked';
        invocation.updatedAt = Date.now();
        await persistSubflowParent(sharedState);
      }
      sharedState.lastResponse = {
        success: false,
        error: execResult.error || 'Subflow execution failed',
        errorDetails: execResult.errorDetails,
      };
      return ERROR_ACTION;
    }

    // Fold the subflow's text + generated media into the parent transcript as an
    // assistant message attributed to this node, and expose a textual artifact
    // manifest as the latest response for model/capture consumers.
    const outputText = execResult.outputText ?? '';
    const sourceMedia = execResult.outputMedia ?? [];
    const outputMedia = await promoteSubflowMedia(sourceMedia, sharedState, node_params, invocation?.id);
    const promotedBySource = new Map(sourceMedia.map((part, index) => [part.resourceUri ?? part, outputMedia[index]]));
    // Store-generated metadata must fit its pre-admitted allowance before any
    // manifest join. Large existing media payload strings remain child-owned.
    for (const part of outputMedia) {
      let chars = 0;
      for (const key of ['resourceUri', 'url', 'localPath']) chars += checkedOutputText(outputProperty(part, key)).length;
      if (chars > 8192) refuseSubflowOutput('promoted media metadata exceeds its admitted 16 KiB allowance');
    }
    const artifactSummary = buildMediaArtifactSummary(outputMedia);
    const resultText = [outputText, artifactSummary].filter(part => part.trim().length > 0).join('\n\n');

    // Issue #359: Result presentation mode for parallel subflows.
    // When resultPresentation === 'separate' and there are multiple lanes,
    // create one framed assistant message per lane instead of joining them.
    const resultPresentation = prepResult.resultPresentation ?? 'joined';
    const hasMultipleLanes = (execResult.lanes?.length ?? 0) > 1;
    const useSeparatePresentation = resultPresentation === 'separate' && hasMultipleLanes;

    if (useSeparatePresentation && execResult.lanes) {
      // Separate presentation: one message per lane with structured metadata.
      const laneCount = execResult.lanes.length;
      for (let laneIndex = 0; laneIndex < laneCount; laneIndex++) {
        const lane = execResult.lanes[laneIndex];
        const laneText = lane.success ? (lane.outputText ?? '') : (lane.error ?? 'Subflow execution failed');
        const laneMedia = lane.success ? (lane.outputMedia ?? []) : [];
        const promotedLaneMedia = laneMedia.map(part => promotedMediaReference(part, promotedBySource.get(part.resourceUri ?? part) ?? part));
        const laneSummary = buildMediaArtifactSummary(promotedLaneMedia);
        const laneResultText = [laneText, laneSummary].filter(part => part.trim().length > 0).join('\n\n');

        // Separate presentation uses the child-flow name as the lane identity,
        // falling back to the lane title. A distinct lane title remains visible
        // once as a suffix so task attribution is not lost.
        const lanePresentationTitle = lane.laneTitle?.trim() || `Lane ${laneIndex + 1}`;
        const laneIdentity = lane.subflowName?.trim() || lane.laneTitle?.trim();
        const subAgentName = resolveSubAgentDisplayName({
          laneName: laneIdentity,
          nodeLabel: node_params?.label,
          subflowName: prepResult.subflowName,
          legacyName: node_params?.properties?.name,
        });
        const laneSuffix = subAgentName === lanePresentationTitle ? '' : ` (${lanePresentationTitle})`;
        const who = subAgentName ? `sub-agent "${subAgentName}"` : 'the sub-agent';
        const framedLaneContent =
          laneResultText.trim().length > 0
            ? `[↩ Returned result from ${who}${laneSuffix} — this is a FINISHED sub-task result handed back to you, not your own message. Use it to continue your task; do not wait for further output from it.]\n\n${laneResultText}`
            : `[↩ ${who}${laneSuffix} finished and returned control to you with no output. Continue your task; do not wait for further output from it.]`;

        const laneMessage: FlujoChatMessage = {
          role: 'assistant',
          content: framedLaneContent,
          id: invocation ? `${invocation.id}:fold:v1:separate:${laneIndex}` : crypto.randomUUID(),
          timestamp: Date.now(),
          processNodeId: node_params?.id,
          ...(promotedLaneMedia.length > 0 ? { media: promotedLaneMedia } : {}),
          subflowResult: {
            subflowId: lane.subflowId,
            subflowName: lane.subflowName,
            laneTitle: lane.laneTitle,
            laneIndex,
            laneCount,
            status: lane.success ? 'completed' : 'error',
            conversationId: lane.conversationId,
            sessionKey: lane.sessionKey,
          },
        };
        sharedState.messages.push(laneMessage);
      }
    } else {
      // Joined presentation (default): single message with all lanes merged.
      // Issue #218: FRAME the folded output as an explicit returned result. On the
      // model wire, stripHandoffPlumbing removes the caller's `handoff_to_*` call
      // and its tool result but KEEPS the caller's departing prose — so an unframed
      // fold reads as a SECOND assistant turn the caller itself wrote. That is the
      // reported dead-end: after a bidirectional sub-agent returns, the caller sees
      // what looks like its own message, concludes the work is still pending, says
      // "awaiting the sub-agent's report", and ends its turn on plain text (which
      // terminates the run). A short attribution header makes the boundary explicit
      // and tells the model the sub-task is FINISHED, not in-flight. The RAW
      // `resultText` is kept for lastResponse and every capture path below so the
      // frame never leaks into programmatic outputs (captureVariable/Resource/kv)
      // or the run's returned outputText.
      // Joined presentation has no lane identity: the authored node label
      // intentionally wins over the referenced child-flow name, followed by the
      // legacy persisted name. The resolver trims and skips blank candidates.
      const subAgentName = resolveSubAgentDisplayName({
        nodeLabel: node_params?.label,
        subflowName: prepResult.subflowName,
        legacyName: node_params?.properties?.name,
      });
      const who = subAgentName ? `sub-agent "${subAgentName}"` : 'the sub-agent';
      const framedContent =
        resultText.trim().length > 0
          ? `[↩ Returned result from ${who} — this is a FINISHED sub-task result handed back to you, not your own message. Use it to continue your task; do not wait for further output from it.]\n\n${resultText}`
          : `[↩ ${who} finished and returned control to you with no output. Continue your task; do not wait for further output from it.]`;
      const assistantMessage: FlujoChatMessage = {
        role: 'assistant',
        content: framedContent,
        id: invocation ? `${invocation.id}:fold:v1:joined:0` : crypto.randomUUID(),
        timestamp: Date.now(),
        processNodeId: node_params?.id,
        ...(outputMedia.length > 0 ? { media: outputMedia } : {}),
      };
      sharedState.messages.push(assistantMessage);
    }
    sharedState.lastResponse = resultText;

    // Tier 2c (named variables): capture the child's folded output into the
    // PARENT run's scratchpad so a later step can inject it via `${var:NAME}`.
    // This is the supported capture path — a var set inside the ephemeral child
    // run is discarded, so capture happens here on the parent's subflow node.
    const captureVariable = node_params?.properties?.captureVariable?.trim();
    if (captureVariable) {
      sharedState.variables = sharedState.variables ?? {};
      sharedState.variables[captureVariable] = resultText;
      recordVariableSource(sharedState, captureVariable, 'model');
      log.info('Captured subflow output into run variable', { captureVariable, nodeId: node_params?.id });
    }

    // Tier 3: also store the folded output as a NAMED run-scoped resource on
    // the PARENT run (like captureVariable above — the ephemeral child's store
    // writes are disabled, so this is the supported capture path).
    const captureResource = node_params?.properties?.captureResource?.trim();
    if (captureResource && sharedState.conversationId && !sharedState.ephemeral) {
      try {
        await commitFlowDurableMutation(sharedState, async () => {
          const written = await writeRunResource({
            conversationId: sharedState.conversationId!,
            name: captureResource,
            mimeType: 'text/markdown',
            kind: 'text',
            data: { text: resultText },
            ...(invocation ? { idempotencyKey: `subflow:${invocation.id}:capture:${captureResource}` } : {}),
            producedBy: {
              source: 'capture',
              nodeId: node_params?.id,
              nodeName: node_params?.properties?.name,
            },
          });
          if ('skipped' in written) {
            log.warn('captureResource skipped by store cap', { captureResource, reason: written.skipped });
          } else {
            sharedState.emit?.({
              type: 'resource:write',
              node: { nodeId: node_params?.id ?? 'unknown', nodeName: node_params?.properties?.name, nodeType: 'subflow' },
              server: 'flujo',
              uri: written.uri,
              name: captureResource,
              mimeType: written.mimeType,
              size: written.size,
              source: 'capture',
            });
            log.info('Captured subflow output into run resource', { captureResource, uri: written.uri, nodeId: node_params?.id });
          }
        });
      } catch (error) {
        rethrowFlowExecutionAuthorityError(error);
        if (error instanceof Error && error.name === 'RunResourceIdempotencyError') throw error;
        log.error('captureResource failed; continuing run', error);
      }
    }

    // Tier 4 (persistent kv): also save the folded output to a PERSISTENT
    // cross-run key with `captureKv: "NAME"` (scope-prefixable). Survives across
    // runs, unlike captureVariable/captureResource. Scope keys off the parent
    // flow; execution-fence loss is the one capture failure that aborts the run.
    const captureKv = node_params?.properties?.captureKv?.trim();
    if (captureKv) {
      if (invocation?.captureKvReceipt?.status === 'pending') throw new Error('Subflow KV capture has an unresolved durable receipt; reconcile the KV value before retrying this join.');
      try {
        let folder: string | undefined;
        try {
          if (sharedState.flowSnapshot) {
            folder = sharedState.flowSnapshot.folder;
          } else {
            const { flowService } = await import('@/backend/services/flow/index');
            folder = (await flowService.getFlow(sharedState.flowId))?.folder;
          }
        } catch { /* best effort */ }
        const fingerprint = createHash('sha256').update(captureKv).update('\0').update(resultText).digest('hex');
        if (invocation?.captureKvReceipt && (invocation.captureKvReceipt.key !== captureKv || invocation.captureKvReceipt.fingerprint !== fingerprint)) throw new Error('Subflow KV capture receipt conflicts with the retry output');
        if (invocation && !invocation.captureKvReceipt) {
          invocation.captureKvReceipt = { key: captureKv, fingerprint, status: 'pending' };
          // Save only the effect intent, before any parent messages/variables.
          const live = getConversationStates().get(sharedState.conversationId!);
          if (!live) throw new Error('Subflow KV capture requires its live parent');
          const intent = { ...live, executionAuthority: live.executionAuthority, executionExtensionContext: live.executionExtensionContext,
            subflowInvocations: { ...live.subflowInvocations,
            [invocation.id]: { ...live.subflowInvocations![invocation.id], captureKvReceipt: invocation.captureKvReceipt } } };
          await persistSubflowParent(intent, { publishLive: false });
          live.subflowInvocations![invocation.id].captureKvReceipt = invocation.captureKvReceipt;
        }
        const res = invocation?.captureKvReceipt?.status === 'done' ? {} : await captureKvValue(captureKv, resultText, {
          flowId: sharedState.flowId,
          folder,
          executionAuthority: sharedState.executionAuthority,
          personaAttribution: sharedState.personaAttribution,
        });
        if (invocation?.captureKvReceipt) invocation.captureKvReceipt = { ...invocation.captureKvReceipt, status: 'done' };
        if ('skipped' in res) {
          log.warn('captureKv skipped', { captureKv, reason: res.skipped });
        } else {
          log.info('Captured subflow output into persistent kv', { captureKv, nodeId: node_params?.id });
        }
      } catch (error) {
        rethrowFlowExecutionAuthorityError(error);
        if (invocation?.captureKvReceipt?.status === 'pending') throw error;
        log.error('captureKv failed; continuing run', error);
      }
    }

    if (invocation) {
      const now = Date.now();
      invocation.status = 'folded';
      invocation.foldedAt = now;
      invocation.updatedAt = now;
      const presentation = useSeparatePresentation ? 'separate' : 'joined';
      invocation.foldReceipt = { version: 1, id: `${invocation.id}:fold:v1`, presentation,
        action: this.continuationAction(sharedState, node_params),
        messageIds: sharedState.messages.filter(message => message.id?.startsWith(`${invocation.id}:fold:v1:`)).map(message => message.id!) };
      if (liveParent?.conversationId && !liveParent.ephemeral) {
        fenceSubflowFold(liveParent, foldReconciler(liveParent, invocation.id));
      }
      await persistSubflowParent(sharedState, { publishLive: false });
    }

    return this.continuationAction(sharedState, node_params);
  }

  private continuationAction(sharedState: SharedState, node_params?: SubflowNodeParams): string {

    // An explicit successor always wins. This is the sequence shape from the
    // canvas: Process -> Subflow -> next node, or an explicit bidirectional
    // reverse successor. Only a truly terminal one-way Subflow falls through to
    // the implicit sub-agent return below.
    const actions = this.successors instanceof Map
      ? Array.from(this.successors.keys())
      : Object.keys(this.successors || {});
    if (actions.length > 0) {
      const action = actions[0];
      log.info(`post() completed, handing off via action: ${action}`);
      return action;
    }

    // A Process -> Subflow edge with no node following the Subflow is a
    // call-and-return sub-agent even when the canvas edge is one-way. The engine
    // records the ACTUAL invoking Process at entry, so a terminal Subflow shared
    // by several callers returns to the right one. Direct Start -> Subflow leaves
    // have no marker and retain normal final-response behavior.
    if (
      node_params?.id &&
      sharedState.pendingSubflowReturn?.subflowNodeId === node_params.id
    ) {
      log.info('post() completed, terminal sub-agent returning to its Process caller', {
        callerNodeId: sharedState.pendingSubflowReturn.callerNodeId,
      });
      return IMPLICIT_SUBFLOW_RETURN_ACTION;
    }

    log.info('post() completed, no successor → FINAL_RESPONSE_ACTION');
    return FINAL_RESPONSE_ACTION;
  }

  _clone(): BaseNode {
    return new SubflowNode();
  }
}

/** Run every queued child job through a bounded worker pool. A lane-scoped
 * emit keeps interleaved live events separable, while result slots preserve
 * request order rather than completion order. Siblings run at the same depth,
 * so concurrency does not deepen the call tree. Current model-created queues
 * always drain; legacy saved configurations may still supply errorStrategy.
 *
 * Standalone (issue #385, extracted from SubflowNode.execJobs so it can also
 * back a `call_subflow_*` TOOL invocation — see subflowToolInvocation.ts —
 * without depending on a SubflowNode instance). Genuinely concurrent: a
 * bounded pool of `poolSize` workers race a shared cursor over `lanes` via
 * `Promise.all`, NOT a sequential await loop — confirmed by re-reading this
 * function before the extraction (issue #385 pre-work verification). */
export async function runSubflowLanes(
  prepResult: SubflowNodePrepResult,
  runFlow: RunFlowModule['runFlow'],
  nodeRef: NodeRef,
  runInput: SubflowRunInput,
): Promise<SubflowNodeExecResult> {
  const outputBudget = new SubflowOutputBudget();
  try {
    const result = await withSubflowPreparationBudget(budget => runSubflowLanesAdmitted(prepResult, runFlow, nodeRef, runInput, budget, outputBudget));
    holdSubflowOutput(result, outputBudget);
    return result;
  } catch (error) { outputBudget.release(); throw error; }
}

async function runSubflowLanesAdmitted(
  prepResult: SubflowNodePrepResult, runFlow: RunFlowModule['runFlow'], nodeRef: NodeRef,
  runInput: SubflowRunInput, budget: SubflowPreparationBudget, outputBudget: SubflowOutputBudget,
): Promise<SubflowNodeExecResult> {
    const lanes = prepResult.lanes ?? [];
    const laneCount = lanes.length;
    const laneRun = crypto.randomUUID();
    const concurrencyLimit = subflowWorkerLimit(prepResult.concurrencyLimit);
    const joinSeparator = prepResult.joinSeparator ?? '\n\n';
    const errorStrategy = prepResult.errorStrategy ?? 'collect-all';
    const parentState = prepResult.parentRunId
      ? getConversationStates().get(prepResult.parentRunId)
      : undefined;
    const extensionContext = parentState?.executionExtensionContext;
    const nativeRoot = isNativeRootExecutionContext(extensionContext);
    const invocation = prepResult.invocationId && parentState
      ? parentState.subflowInvocations?.[prepResult.invocationId]
      : undefined;
    // Every lane entry point converges here, including synthetic inline and
    // detached tools that do not call SubflowNode.prep. A protected parent
    // cannot mint a child run by presenting a fabricated prep result. The only
    // exception is a current Native root with the exact durable one-lane plan
    // minted by prep(); the adapter revalidates that lane again at runFlow.
    const protectedPlan = Boolean(prepResult.executionExtensionContext)
      || isExecutionProtectedState(prepResult)
      || Boolean(parentState && (parentState.executionExtensionContext || isExecutionProtectedState(parentState)));
    if (protectedPlan && !nativeRoot) {
      throw new ExecutionExtensionError('execution_subflow_child_authority_required');
    }
    if (invocation?.foldedAt && invocation.foldReceipt) return { success: true, outputText: '', subStatus: 'completed' };
    reserveExistingSubflowPlan(budget, runInput, lanes, concurrencyLimit);
    if (nativeRoot) {
      if (nativePreparedSubflows.get(prepResult) !== extensionContext
        || consumedNativeSubflows.has(prepResult)) {
        throw new ExecutionExtensionError('execution_subflow_child_authority_required');
      }
      // Reserve synchronously before the first await so concurrent/replayed
      // callers cannot both consume the same durable lane plan.
      consumedNativeSubflows.add(prepResult);
      await assertExecutionExtensionCurrent(extensionContext, {
        conversationId: parentState?.conversationId,
        runId: parentState?.logicalRunId,
      });
      const lane = lanes[0];
      const durableLane = lane?.laneId && invocation
        ? invocation.lanes.find((candidate) => candidate.id === lane.laneId)
        : undefined;
      if (
        prepResult.executionExtensionContext
        || !parentState
        || parentState.runDepth !== 0
        || parentState.parentRunId
        || parentState.parentConversationId
        || parentState.subflowLane
        || parentState.isCancelled
        || parentState.status !== 'running'
        || !parentState.logicalRunId
        || prepResult.parentRunId !== parentState.conversationId
        || !prepResult.invocationId
        || !invocation
        || invocation.status !== 'running'
        || invocation.parentRunId !== parentState.conversationId
        || invocation.parentConversationId !== parentState.conversationId
        || invocation.parentNodeId !== prepResult.nodeId
        || invocation.concurrencyLimit !== 1
        || invocation.lanes.length !== 1
        || !durableLane
        || durableLane.status !== 'pending'
        || durableLane.attempt !== 0
        || durableLane.conversationId !== lane?.conversationId
        || durableLane.subflowId !== lane?.subflowId
        || lane?.subflowId !== prepResult.subflowId
        || lane?.sessionKey !== undefined
        || lane?.callerSessionKey !== undefined
        || prepResult.persistConversation !== true
        || prepResult.concurrencyLimit !== 1
        || prepResult.sessionScope !== undefined
        || prepResult.mapOverList
        || prepResult.fanOutResolvedEmpty
        || prepResult.laneResolutionError
        || laneCount !== 1
        || await executionExtensionSubflowCapacity(extensionContext!, prepResult.nodeId ?? '') !== 1
      ) {
        throw new ExecutionExtensionError('execution_subflow_child_authority_required');
      }
    }

    log.info('runSubflowLanes() running queued subflow jobs', {
      laneCount,
      concurrencyLimit,
      errorStrategy,
      depth: prepResult.depth,
    });

    const results: (SubflowLaneResult | undefined)[] = new Array(laneCount);
    let cursor = 0;
    let aborted = false;

    // Cancellation is checked before a queue claim and again after a lane has
    // waited for keyed ownership, so cancelled work never starts late.
    const parentChainCancelled = (): boolean =>
      Boolean(prepResult.abortSignal?.aborted)
      || isCancelledByAncestry(prepResult.parentRunId, getConversationStates());

    const runLane = async (i: number): Promise<void> => {
      const lane = lanes[i];
      // Pre-generate the lane's conversation id so the live view can deep-link
      // into the lane's sidebar conversation (issue #157). Safe: runFlow treats
      // a fresh caller-supplied id as memory-miss → storage-miss → create-new.
      const durableLane = lane.laneId && invocation
        ? invocation.lanes.find((candidate) => candidate.id === lane.laneId)
        : undefined;

      // Authored session scope is effective immediately; no global switch.
      const sessionIdentity = prepResult.persistConversation
        ? resolveSessionIdentity(
            parentState?.logicalRunId ?? prepResult.parentRunId,
            prepResult.nodeId,
            prepResult.sessionScope,
            lane.sessionKey,
          )
        : undefined;

      const releaseSession = sessionIdentity
        ? await acquireSessionExecution(sessionIdentity)
        : undefined;
      const laneScratch = budget.scratch();
      try {
        if (parentChainCancelled()) {
          aborted = true;
          return;
        }

      // Ephemeral children need the same stable live address as persisted ones
      // for scoped steering/replies; the run mode still controls persistence.
      let laneConversationId: string | undefined = lane.conversationId ?? crypto.randomUUID();
      let resumedVisit = false;
      let sessionVisit: number | undefined;
      let recoveryConversationId: string | undefined;
      const priorSessionEntry = sessionIdentity && parentState?.subflowSessions?.[sessionIdentity]
        ? structuredClone(parentState.subflowSessions[sessionIdentity])
        : undefined;
      if (prepResult.persistConversation) {
        const result = resolveSessionConversationId(
          parentState,
          sessionIdentity,
          prepResult.nodeId,
          lane.sessionKey,
        );
        laneConversationId = result.conversationId;
        resumedVisit = result.resumedVisit;
        sessionVisit = durableLane?.sessionVisit ?? result.sessionVisit;
        // For non-session lanes, prefer durable lane ID
        if (!sessionIdentity) {
          laneConversationId = lane.conversationId ?? durableLane?.conversationId ?? laneConversationId;
        }
      }

      // Issue #389: preparation stays inside the effective-session lock and
      // completes before the incoming task is constructed. A missing/corrupt
      // child is replaced speculatively; the parent registry is swapped only
      // after runFlow has initialized a valid replacement state.
      if (resumedVisit && laneConversationId && !lane.goesOn) {
        const preparation = await prepareResumedSessionTranscript({
          conversationId: laneConversationId,
          childFlowId: lane.subflowId,
          inputMode: prepResult.sessionInputMode,
          sessionTurnCap: prepResult.sessionTurnCap,
          nodeId: prepResult.nodeId,
          executionAuthority: prepResult.executionAuthority,
        });
        if (preparation.kind === 'recovery') {
          if (sessionIdentity && parentState && priorSessionEntry) {
            parentState.subflowSessions ??= {};
            parentState.subflowSessions[sessionIdentity] = priorSessionEntry;
          }
          recoveryConversationId = crypto.randomUUID();
          laneConversationId = recoveryConversationId;
          resumedVisit = false;
          log.warn('Recovering unusable Subflow child session with a fresh conversation', {
            sessionIdentity,
            reason: preparation.reason,
            detail: preparation.detail,
          });
        } else if (preparation.summarized || preparation.trimmedTurns > 0) {
          log.info('Prepared resumed Subflow transcript', {
            sessionIdentity,
            summarized: preparation.summarized,
            trimmedTurns: preparation.trimmedTurns,
          });
        }
      }

      // Jobs without a brief fall back to the child-flow name so live-view row
      // labels and sidebar titles agree (and are non-empty).
      const laneTitle = lane.laneTitle ?? lane.subflowName;
      // Legacy map jobs carry an explicit item index/count; ordinary queue jobs
      // use their queue position. The live view separates both through the same
      // laneIndex/laneCount wire fields.
      const emit = buildChildEmit(
        prepResult.emit,
        prepResult.showSteps,
        nodeRef,
        lane.subflowId,
        lane.subflowName,
        {
          run: laneRun,
          index: lane.itemIndex ?? i,
          count: lane.itemCount ?? laneCount,
          title: laneTitle,
          conversationId: laneConversationId,
          ...(sessionVisit !== undefined && lane.sessionKey ? { sessionKey: lane.sessionKey } : {}),
          ...(sessionVisit !== undefined ? { sessionVisit } : {}),
        },
      );

      let effectiveInput: SubflowRunInput | undefined;
      let continueWaitingChild = false;
      const childSaved = lane.goesOn || await subflowChildIsSaved(prepResult, async () => {
        const pinned = pinnedSubflowDefinition(prepResult, lane.subflowId).flowDefinition;
        if (pinned) return pinned;
        const { flowService } = await import('@/backend/services/flow/index');
        return flowService.getFlow(lane.subflowId);
      });
      const prepareEffectiveInput = (): SubflowRunInput => {
        try {
          return resumedVisit ? buildSessionFollowupInput(lane.input ?? runInput, laneScratch) : (lane.input ?? runInput);
        } catch (error) {
          if (isSubflowPreparationPressureError(error) && sessionIdentity && parentState && priorSessionEntry) {
            parentState.subflowSessions![sessionIdentity] = priorSessionEntry;
          }
          throw error;
        }
      };
      if (durableLane) {
        // A newly-created visit may intentionally point at a child conversation
        // that completed on an earlier visit. Only heal from that persisted child
        // once this durable lane has actually attempted its own execution;
        // otherwise the old completion would swallow the new follow-up turn.
        const shouldHealPersistedAttempt = (durableLane.status !== 'completed' || (!durableLane.outputText?.trim() && !durableLane.outputMedia?.length))
          && (!resumedVisit || durableLane.attempt > 0);
        const recoveredLane = { ...durableLane };
        const healed = shouldHealPersistedAttempt
          ? await syncLaneFromPersistedChild(recoveredLane, outputBudget)
          : false;
        if (healed || durableLane.status === 'completed') {
          const recovered = healed ? recoveredLane : durableLane;
          outputBudget.lane(String(i), { outputText: recovered.outputText, outputMedia: recovered.outputMedia });
          if (healed) Object.assign(durableLane, recoveredLane);
        }
        if (healed && parentState) {
          invocation!.updatedAt = Date.now();
          await persistSubflowParent(parentState);
        }
        if (durableLane.status === 'waiting') {
          // The child stopped at a Human step. Ask again while it only waits; once its
          // step has an answer (or its own children's do), carry on from where it stopped.
          const child = await loadConversationState(durableLane.conversationId, { throwOnReadError: true });
          const waits = childStillWaits(child) ? humanWaitOfChild(child, durableLane.conversationId) : undefined;
          if (waits) {
            markLaneWaiting(durableLane, waits);
            results[i] = {
              subflowId: lane.subflowId, subflowName: lane.subflowName, laneTitle: lane.laneTitle, success: false,
              error: waitingText(waits), laneId: durableLane.id, conversationId: durableLane.conversationId,
              sessionKey: durableLane.sessionKey, waiting: waits,
            };
            return;
          }
          if (!child || child.status === 'error' || child.isCancelled) {
            // Stopped or failed while it waited: never start it again from here.
            const error = child?.isCancelled ? 'The sub-flow was stopped while it waited for a person.' : 'The sub-flow ended with an error while it waited for a person.';
            Object.assign(durableLane, { status: child?.isCancelled ? 'cancelled' : 'error', humanTasks: undefined, error, updatedAt: Date.now() });
            results[i] = {
              subflowId: lane.subflowId, subflowName: lane.subflowName, laneTitle: lane.laneTitle, success: false,
              error, laneId: durableLane.id, conversationId: durableLane.conversationId, sessionKey: durableLane.sessionKey,
            };
            if (parentState) await persistSubflowParent(parentState);
            return;
          }
          continueWaitingChild = true;
          laneConversationId = durableLane.conversationId;
          durableLane.humanTasks = undefined;
        }
        if (durableLane.status === 'completed') {
          // Replayed parent runs still receive a concise lane boundary, while
          // the expensive child and any side effects are not executed again.
          emit?.({ type: 'run:start', flowId: lane.subflowId });
          emit?.({ type: 'run:done', status: 'completed' });
          results[i] = {
            subflowId: lane.subflowId,
            subflowName: lane.subflowName,
            laneTitle: lane.laneTitle,
            success: true,
            outputText: durableLane.outputText,
            outputMedia: durableLane.outputMedia,
            laneId: durableLane.id,
            conversationId: durableLane.conversationId,
            sessionKey: durableLane.sessionKey,
          };
          return;
        }
        effectiveInput = prepareEffectiveInput();
        // Publish session visibility only after its follow-up clone/join is admitted.
        if (sessionIdentity) {
          durableLane.conversationId = laneConversationId!;
          durableLane.sessionIdentity = sessionIdentity;
          durableLane.sessionKey = lane.sessionKey;
          durableLane.resumedVisit = resumedVisit;
          durableLane.sessionVisit = sessionVisit;
        }
        durableLane.status = 'running';
        durableLane.attempt += 1;
        durableLane.error = undefined;
        durableLane.updatedAt = Date.now();
        invocation!.status = 'running';
        invocation!.updatedAt = Date.now();
        if (parentState) await persistSubflowParent(parentState);
      } else if (lane.goesOn) {
        const child = await loadConversationState(laneConversationId!, { throwOnReadError: true });
        const finished = { conversationId: laneConversationId } as SubflowInvocation['lanes'][number];
        if (await syncLaneFromPersistedChild(finished, outputBudget) || child?.status === 'error') {
          const { outputText, outputMedia } = finished;
          results[i] = {
            subflowId: lane.subflowId, subflowName: lane.subflowName, laneTitle: lane.laneTitle, conversationId: laneConversationId,
            ...(child?.status === 'error'
              ? { success: false, error: 'The sub-flow ended while it waited for a person.' } : { success: true, outputText, outputMedia }),
          };
          return;
        }
        continueWaitingChild = Boolean(child);
      }
      effectiveInput ??= prepareEffectiveInput();
      if (nativeRoot) {
        await assertExecutionExtensionCurrent(extensionContext, {
          conversationId: parentState?.conversationId,
          runId: parentState?.logicalRunId,
        });
        if (await executionExtensionSubflowCapacity(extensionContext!, prepResult.nodeId ?? '') !== 1
          || invocation?.status !== 'running'
          || durableLane?.status !== 'running'
          || durableLane.attempt !== 1
          || durableLane.conversationId !== laneConversationId) {
          throw new ExecutionExtensionError('execution_subflow_child_authority_required');
        }
      }
      try {
        // Briefed jobs carry their own input. Unbriefed jobs fall back to the
        // Subflow node's configured shared input.
        // saveConversation is honored PER LANE (issue #156 defect 1): each lane
        // persists as its own sidebar conversation via the sanctioned runFlow
        // mode, titled by its brief/item and linked through parentRunId — lanes
        // no longer stay force-ephemeral.
        let r = await runFlow({
          flowId: lane.subflowId,
          ...pinnedSubflowDefinition(prepResult, lane.subflowId),
          // A child that waited goes on from where it stopped; it gets no new input.
          ...(continueWaitingChild ? {} : effectiveInput),
          source: 'subflow',
          mode: childSaved ? 'conversation' : 'ephemeral',
          ...(laneConversationId ? { conversationId: laneConversationId } : {}),
          ...(resumedVisit && !continueWaitingChild ? { resumeAsNewTurn: true } : {}),
          ...(childSaved && laneTitle ? { title: laneTitle } : {}),
          flujo: true,
          requireApproval: requireApprovalOf(prepResult.requireApproval),
          approvalConversationId: prepResult.approvalConversationId,
          onApprovalRequired: prepResult.onApprovalRequired,
          debug: false,
          depth: prepResult.depth,
          chainDepth: prepResult.chainDepth,
          parentRunId: prepResult.parentRunId,
          ...(prepResult.abortSignal ? { abortSignal: prepResult.abortSignal } : {}),
          lane: {
            laneIndex: lane.itemIndex ?? i,
            laneCount: lane.itemCount ?? laneCount,
            ...(laneTitle ? { laneTitle } : {}),
            ...(laneConversationId ? { conversationId: laneConversationId } : {}),
            ...(prepResult.invocationId ? { invocationId: prepResult.invocationId } : {}),
            ...(lane.laneId ? { laneId: lane.laneId } : {}),
            ...(prepResult.toolCallId ? { toolCallId: prepResult.toolCallId } : {}),
            ...(prepResult.nodeId ? { parentNodeId: prepResult.nodeId } : {}),
            ...(sessionVisit !== undefined && sessionIdentity ? { sessionIdentity } : {}),
            ...(sessionVisit !== undefined && lane.sessionKey ? { sessionKey: lane.sessionKey } : {}),
            ...(sessionVisit !== undefined ? { sessionVisit } : {}),
          },
          ...(prepResult.plannedExecutionId ? { plannedExecutionId: prepResult.plannedExecutionId } : {}),
          ...(prepResult.personaAttribution ? { personaAttribution: prepResult.personaAttribution } : {}),
          ...(prepResult.executionAuthority ? { executionAuthority: prepResult.executionAuthority } : {}),
          ...(emit ? { emit } : {}),
        });
        if (
          recoveryConversationId
          && sessionIdentity
          && parentState
          && r.sharedState?.conversationId === recoveryConversationId
        ) {
          const previous = priorSessionEntry;
          parentState.subflowSessions ??= {};
          parentState.subflowSessions[sessionIdentity] = {
            version: 1,
            conversationId: recoveryConversationId,
            nodeId: prepResult.nodeId,
            sessionKey: normalizeSessionKey(lane.sessionKey),
            visits: previous?.visits ?? 0,
            lastUsedAt: Date.now(),
            status: 'running',
          };
          if (durableLane) durableLane.conversationId = recoveryConversationId;
        }
        const waits = childSaved ? humanWaitOfChild(r.sharedState, laneConversationId) : undefined;
        if (waits) {
          results[i] = {
            subflowId: lane.subflowId, subflowName: lane.subflowName, laneTitle: lane.laneTitle, success: false,
            error: waitingText(waits), laneId: lane.laneId, conversationId: laneConversationId, sessionKey: lane.sessionKey, waiting: waits,
          };
          if (durableLane) {
            markLaneWaiting(durableLane, waits);
            invocation!.updatedAt = Date.now();
            if (parentState) await persistSubflowParent(parentState);
          }
          return;
        }
        if (isWaitingForPerson(r.sharedState)) {
          results[i] = { subflowId: lane.subflowId, subflowName: lane.subflowName, success: false, error: 'The sub-flow waits for a person.' };
          if (durableLane) markLaneWaiting(durableLane, []);
          return;
        }
        if (r.status === 'awaiting_tool_approval' || r.status === 'paused_debug') {
          // Never fold a child that stopped half-way as if it had finished.
          r = { ...r, status: 'error', error: { message: 'The sub-flow stopped to wait for a decision it cannot get here. Inside a sub-flow, only a Human step can wait for a person.', statusCode: 409 } };
        }
        const cancelled = Boolean(
          r.sharedState?.isCancelled || r.sharedState?.recovery?.classification === 'cancelled',
        );
        // A nested worker can finish by handing off without writing new prose.
        // runFlow then legitimately reports an empty outputText even though an
        // earlier child result is present in its transcript. Carry that latest
        // assistant result upward. Do not replace media-only completions: their
        // artifact payload is already promoted separately by post().
        outputBudget.lane(String(i), r.status === 'error' ? { error: r.error?.message } : { outputText: r.outputText, outputMedia: r.outputMedia });
        const upwardOutputText = r.status === 'error' ? undefined : r.outputText?.trim()
          ? r.outputText
          : (r.outputMedia?.length ? r.outputText : latestSubflowAssistantText(r.messages, outputBudget));
        // Admission precedes the parent's durable output cache serialization.
        // Refusal leaves its original dispatch identity intact; the completed
        // child's own history is the recovery source on the next join attempt.
        outputBudget.lane(String(i), r.status === 'error' ? { error: r.error?.message } : { outputText: upwardOutputText, outputMedia: r.outputMedia });
        results[i] =
          r.status === 'error'
            ? {
                subflowId: lane.subflowId,
                subflowName: lane.subflowName,
                success: false,
                error: r.error?.message || 'Subflow execution failed',
                laneTitle: lane.laneTitle,
                laneId: lane.laneId,
                conversationId: laneConversationId,
                sessionKey: lane.sessionKey,
                ...(r.problemReports?.length ? { problemReports: r.problemReports } : {}),
              }
            : {
                subflowId: lane.subflowId,
                subflowName: lane.subflowName,
                success: true,
                outputText: upwardOutputText,
                outputMedia: r.outputMedia,
                laneTitle: lane.laneTitle,
                laneId: lane.laneId,
                conversationId: laneConversationId,
                sessionKey: lane.sessionKey,
                ...(r.problemReports?.length ? { problemReports: r.problemReports } : {}),
              };
        if (durableLane) {
          durableLane.status = r.status === 'error' ? (cancelled ? 'cancelled' : 'error') : 'completed';
          durableLane.outputText = r.status === 'error' ? undefined : upwardOutputText;
          durableLane.outputMedia = r.status === 'error' ? undefined : r.outputMedia;
          durableLane.error = r.status === 'error' ? (r.error?.message || 'Subflow execution failed') : undefined;
          durableLane.updatedAt = Date.now();
          invocation!.updatedAt = Date.now();
          if (parentState) await persistSubflowParent(parentState);
        }
        // Issue #391: fold this visit's outcome back into the session registry
        // (visits counter, lastUsedAt, idle/failed status) now that the lane has
        // a terminal status. No-op when sessionIdentity is undefined (flag off
        // or per-visit scope).
        updateSessionRegistry(
          parentState,
          sessionIdentity,
          durableLane ? durableLane.status as 'completed' | 'error' | 'cancelled' : (r.status === 'error' ? 'error' : 'completed'),
        );
      } catch (err) {
        // Output refusal is not a child failure. Preserve dispatch markers and
        // the persisted child's terminal history; recovery heals a running lane.
        if (isSubflowOutputPressureError(err)) throw err;
        rethrowFlowExecutionAuthorityError(err);
        outputBudget.lane(String(i), { error: err instanceof Error ? err.message : String(err) });
        results[i] = {
          subflowId: lane.subflowId,
          subflowName: lane.subflowName,
          success: false,
          error: err instanceof Error ? err.message : String(err),
          laneTitle: lane.laneTitle,
          laneId: lane.laneId,
          conversationId: laneConversationId,
          sessionKey: lane.sessionKey,
        };
        if (durableLane) {
          durableLane.status = 'error';
          durableLane.outputText = undefined;
          durableLane.outputMedia = undefined;
          durableLane.error = err instanceof Error ? err.message : String(err);
          durableLane.updatedAt = Date.now();
          invocation!.updatedAt = Date.now();
          if (parentState) await persistSubflowParent(parentState);
        }
        // Issue #391: a thrown runFlow() is still a terminal (error) outcome
        // for the session registry.
        updateSessionRegistry(parentState, sessionIdentity, 'error');
        // runFlow THREW (rather than returning status 'error'), so the child
        // never emitted run:done and no subflow:done reached the live view —
        // the lane's row would spin until run end and the partial-failure
        // count would undercount. Synthesize the terminal event through the
        // same wrapper (it translates run:done → subflow:done + lane fields).
        emit?.({ type: 'run:done', status: 'error' });
      }
      if (!results[i]!.success && errorStrategy === 'fail-fast') {
        aborted = true; // stop the pool from starting any further lanes
      }
      } finally {
        laneScratch.release();
        releaseSession?.();
      }
    };

    // Build one FIFO queue per reusable session identity. This prevents a busy
    // key's waiters from occupying every bounded worker while another key is
    // runnable. Per-visit lanes get unique queues and keep legacy concurrency.
    const queueMap = new Map<string, number[]>();
    lanes.forEach((lane, index) => {
      const identity = prepResult.persistConversation
        ? resolveSessionIdentity(
            parentState?.logicalRunId ?? prepResult.parentRunId,
            prepResult.nodeId,
            prepResult.sessionScope,
            lane.sessionKey,
          )
        : undefined;
      const queueKey = identity ?? `per-visit:${index}`;
      const queue = queueMap.get(queueKey) ?? [];
      queue.push(index);
      queueMap.set(queueKey, queue);
    });
    const laneQueues = [...queueMap.values()];

    const worker = async (): Promise<void> => {
      for (;;) {
        if (aborted) return;
        if (parentChainCancelled()) {
          aborted = true;
          return;
        }
        const queue = laneQueues[cursor++];
        if (!queue) return;
        for (const i of queue) {
          if (aborted || parentChainCancelled()) {
            aborted = true;
            return;
          }
          await runLane(i);
        }
      }
    };

    const poolSize = Math.min(concurrencyLimit, laneQueues.length);
    let workerFailed = false, workerFailure: unknown;
    await Promise.all(Array.from({ length: poolSize }, async () => {
      try { await worker(); }
      catch (error) {
        aborted = true;
        if (!workerFailed) { workerFailed = true; workerFailure = error; }
      }
    }));
    // Persistence/authority failures can escape a lane's ordinary error fold.
    // Keep admission until every started child and durable write has settled.
    if (workerFailed) throw workerFailure;

    // The children are parked with what they asked, and so is the run that waits for them.
    if (isParkAbortSignal(parentState?.abortSignal)) throw parentState!.abortSignal!.reason;

    // Filter preserves array index order => deterministic child-order join.
    const ordered = results.filter((r): r is SubflowLaneResult => r !== undefined);
    const waiting: SubflowHumanWait[] = [];
    for (const lane of ordered) if (lane.waiting) waiting.push(...lane.waiting);
    const succeeded = ordered.filter((r) => r.success);
    const failedLanes = ordered.filter((r) => !r.success && !r.waiting);
    const anyFailed = failedLanes.length > 0;
    // Failed/partial results are also serialized by inline tool consumers.
    // Their top-level error aliases a lane error, so charge both occurrences
    // before returning any branch, including fail-fast/all-failed outcomes.
    const resultDescriptors = measureOutputData(ordered);
    outputBudget.reserve(resultDescriptors.heap + resultDescriptors.json * 6 + ordered.length * 2048);
    // `collect-all` may fold ordinary lane errors into a partial result, but a
    // cancellation is different: the user explicitly stopped work and expects
    // the durable join to remain recoverable. Pending/running lanes also mean an
    // ancestor cancellation stopped the pool before the batch was complete.
    const hasCancelledOrIncompleteLane = Boolean(invocation?.lanes.some((lane) =>
      lane.status === 'cancelled' || lane.status === 'pending' || lane.status === 'running',
    ));

    if (invocation && parentState) {
      const blocksJoin =
        (errorStrategy === 'fail-fast' && anyFailed) ||
        hasCancelledOrIncompleteLane ||
        waiting.length > 0 ||
        invocation.lanes.every((lane) => lane.status !== 'completed');
      invocation.status = blocksJoin ? 'blocked' : 'ready';
      invocation.updatedAt = Date.now();
      await persistSubflowParent(parentState);
    }

    if (errorStrategy === 'fail-fast' && anyFailed) {
      const firstFailed = ordered.find((r) => !r.success);
      return {
        success: false,
        error: firstFailed?.error || 'A parallel subflow lane failed',
        subStatus: 'error',
        lanes: ordered,
      };
    }

    if (hasCancelledOrIncompleteLane) {
      return {
        success: false,
        error: 'Subflow execution was cancelled before every queued job completed',
        subStatus: 'error',
        lanes: ordered,
      };
    }

    if (waiting.length > 0) {
      // Independent lanes ran to their end; the join waits for the children that wait for a person.
      return { success: false, error: waitingText(waiting), subStatus: 'awaiting_tool_approval', lanes: ordered, waiting };
    }

    if (succeeded.length === 0) {
      return {
        success: false,
        error: ordered.length === 1 ? ordered[0]?.error || 'Subflow execution failed' : 'All queued subflow jobs failed',
        subStatus: 'error',
        lanes: ordered,
      };
    }

    // All arithmetic and descriptor work precede join/flatMap/summary strings.
    let joinedChars = Math.max(0, succeeded.length - 1) * joinSeparator.length;
    let jsonBytes = Math.max(0, succeeded.length - 1) * (outputJsonStringBytes(joinSeparator) - 2);
    let mediaCount = 0, mediaBytes = 0;
    for (const lane of ordered) {
      const text = checkedOutputText(outputProperty(lane, lane.success ? 'outputText' : 'error'));
      if (lane.success) joinedChars += text.length;
      else joinedChars += checkedOutputText(outputProperty(lane, 'subflowId')).length + text.length + 32;
      jsonBytes += outputJsonStringBytes(text);
      assertOutputChars(joinedChars);
      if (lane.outputMedia) {
        mediaCount += outputArrayLength(lane.outputMedia, SUBFLOW_OUTPUT_LIMITS.media);
        if (mediaCount > SUBFLOW_OUTPUT_LIMITS.media) refuseSubflowOutput('media count exceeds 4096');
        const measured = measureOutputData(lane.outputMedia);
        mediaBytes += measured.heap + measured.json;
      }
    }
    if (anyFailed) joinedChars += joinSeparator.length + 64;
    assertOutputChars(joinedChars);
    outputBudget.reserve(joinedChars * 4 + jsonBytes * 4 + mediaBytes * 4 + ordered.length * 2048);
    let outputText = succeeded.length === 1 ? succeeded[0].outputText ?? '' : succeeded.map((r) => r.outputText ?? '').join(joinSeparator);
    const outputMedia = succeeded.flatMap((r) => r.outputMedia ?? []);
    if (anyFailed) {
      const summary = failedLanes.map((r) => `- ${r.subflowId}: ${r.error ?? 'unknown error'}`).join('\n');
      outputText += `${joinSeparator}[${failedLanes.length} queued subflow job(s) failed:\n${summary}]`;
    }

    return {
      success: true,
      outputText,
      outputMedia: outputMedia.length > 0 ? outputMedia : undefined,
      subStatus: 'completed',
      lanes: ordered,
      partial: anyFailed,
    };
}
