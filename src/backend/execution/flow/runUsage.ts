// Token usage totals of a run, per node, with the live usage event.
import { EmitFn, UsageTotals } from '@/shared/types/execution/events';
import { SharedState } from '@/backend/execution/flow/types';
import { FlujoChatMessage } from '@/shared/types/chat';

/** Adds the tokens of discarded (retried) attempts to the run's totals; the context meter never sees them. */
const addDiscardedUsage = (totals: UsageTotals, emit: EmitFn, msg: FlujoChatMessage) => {
  const discarded = msg.discardedUsage;
  if (!discarded) return;
  const nodeKey = msg.processNodeId || 'unknown';
  const node = totals.byNode[nodeKey] ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 };
  for (const target of [totals, node]) {
    target.promptTokens += discarded.promptTokens;
    target.completionTokens += discarded.completionTokens;
    target.totalTokens += discarded.totalTokens;
    target.costUsd += discarded.costUsd ?? 0;
    if (discarded.cacheReadTokens) target.cacheReadTokens = (target.cacheReadTokens ?? 0) + discarded.cacheReadTokens;
    if (discarded.cacheWriteTokens) target.cacheWriteTokens = (target.cacheWriteTokens ?? 0) + discarded.cacheWriteTokens;
  }
  totals.byNode[nodeKey] = node;
  emit({
    type: 'usage',
    node: msg.processNodeId ? { nodeId: msg.processNodeId } : undefined,
    promptTokens: discarded.promptTokens,
    completionTokens: discarded.completionTokens,
    totalTokens: discarded.totalTokens,
    costUsd: discarded.costUsd ?? 0,
    ...(discarded.cacheReadTokens ? { cacheReadTokens: discarded.cacheReadTokens } : {}),
    ...(discarded.cacheWriteTokens ? { cacheWriteTokens: discarded.cacheWriteTokens } : {}),
  });
};

/**
 * Adds one message's reported usage to the run's totals (overall and per
 * node) and emits the usage event. A call that reported no usage is counted,
 * so a total of 0 reads as "not reported" rather than "nothing used".
 */
export const accumulateUsage = (sharedState: Pick<SharedState, 'usage'>, emit: EmitFn, msg: FlujoChatMessage) => {
  if (!msg.usage && !msg.usageNotReported && !msg.discardedUsage) return;
  const totals: UsageTotals = sharedState.usage ?? {
    promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, byNode: {},
  };
  sharedState.usage = totals;
  if (msg.discardedUsage) addDiscardedUsage(totals, emit, msg);
  if (!msg.usage && !msg.usageNotReported) return;
  if (!msg.usage) {
    // Count the call, so a total of 0 reads as "not reported" rather than "nothing used".
    const nodeKey = msg.processNodeId || 'unknown';
    const node = totals.byNode[nodeKey] ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 };
    totals.unreportedCalls = (totals.unreportedCalls ?? 0) + 1;
    node.unreportedCalls = (node.unreportedCalls ?? 0) + 1;
    totals.byNode[nodeKey] = node;
    emit({
      type: 'usage',
      node: msg.processNodeId ? { nodeId: msg.processNodeId } : undefined,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      notReported: true,
    });
    return;
  }
  totals.promptTokens += msg.usage.promptTokens;
  totals.completionTokens += msg.usage.completionTokens;
  totals.totalTokens += msg.usage.totalTokens;
  totals.costUsd += msg.usage.costUsd ?? 0;
  // Cache RE-READ tokens are a subset of promptTokens; track them separately so
  // the UI can show the honest "fresh (+cached)" split (#87). Guard with ?? 0
  // so state persisted before #87 (no cacheReadTokens) doesn't produce NaN.
  const msgCacheRead = msg.usage.cacheReadTokens ?? 0;
  if (msgCacheRead) totals.cacheReadTokens = (totals.cacheReadTokens ?? 0) + msgCacheRead;
  const msgCacheWrite = msg.usage.cacheWriteTokens ?? 0;
  if (msgCacheWrite) totals.cacheWriteTokens = (totals.cacheWriteTokens ?? 0) + msgCacheWrite;
  const nodeKey = msg.processNodeId || 'unknown';
  const node = totals.byNode[nodeKey] ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 };
  node.promptTokens += msg.usage.promptTokens;
  node.completionTokens += msg.usage.completionTokens;
  node.totalTokens += msg.usage.totalTokens;
  node.costUsd += msg.usage.costUsd ?? 0;
  if (msgCacheRead) node.cacheReadTokens = (node.cacheReadTokens ?? 0) + msgCacheRead;
  if (msgCacheWrite) node.cacheWriteTokens = (node.cacheWriteTokens ?? 0) + msgCacheWrite;
  totals.byNode[nodeKey] = node;
  emit({
    type: 'usage',
    node: msg.processNodeId ? { nodeId: msg.processNodeId } : undefined,
    promptTokens: msg.usage.promptTokens,
    completionTokens: msg.usage.completionTokens,
    totalTokens: msg.usage.totalTokens,
    costUsd: msg.usage.costUsd ?? 0,
    ...(msgCacheRead ? { cacheReadTokens: msgCacheRead } : {}),
    ...(msgCacheWrite ? { cacheWriteTokens: msgCacheWrite } : {}),
  });
};

export function usageOfMessages(messages: readonly FlujoChatMessage[]): UsageTotals | undefined {
  const state: Pick<SharedState, 'usage'> = {};
  for (const message of messages) {
    if (!message.depth) accumulateUsage(state, () => undefined, message);
  }
  return state.usage;
}

type NodeUsageEntry = UsageTotals['byNode'][string];

function subtractNodeUsage(now: NodeUsageEntry, before: NodeUsageEntry | undefined): NodeUsageEntry | undefined {
  const promptTokens = Math.max(0, now.promptTokens - (before?.promptTokens ?? 0));
  const completionTokens = Math.max(0, now.completionTokens - (before?.completionTokens ?? 0));
  const totalTokens = Math.max(0, now.totalTokens - (before?.totalTokens ?? 0));
  const costUsd = Math.max(0, now.costUsd - (before?.costUsd ?? 0));
  const cacheReadTokens = Math.max(0, (now.cacheReadTokens ?? 0) - (before?.cacheReadTokens ?? 0));
  const cacheWriteTokens = Math.max(0, (now.cacheWriteTokens ?? 0) - (before?.cacheWriteTokens ?? 0));
  const unreportedCalls = Math.max(0, (now.unreportedCalls ?? 0) - (before?.unreportedCalls ?? 0));
  if (
    promptTokens === 0
    && completionTokens === 0
    && totalTokens === 0
    && costUsd === 0
    && cacheReadTokens === 0
    && cacheWriteTokens === 0
    && unreportedCalls === 0
  ) {
    return undefined;
  }
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    ...(unreportedCalls ? { unreportedCalls } : {}),
  };
}

export function usageSince(before: UsageTotals | undefined, now: UsageTotals | undefined): UsageTotals | undefined {
  if (!now) return undefined;
  if (!before) return structuredClone(now);
  const top = subtractNodeUsage(now, before);
  const byNode: UsageTotals['byNode'] = {};
  for (const [nodeId, entry] of Object.entries(now.byNode)) {
    const delta = subtractNodeUsage(entry, before.byNode[nodeId]);
    if (delta) byNode[nodeId] = delta;
  }
  if (!top && Object.keys(byNode).length === 0) return undefined;
  return {
    promptTokens: top?.promptTokens ?? 0,
    completionTokens: top?.completionTokens ?? 0,
    totalTokens: top?.totalTokens ?? 0,
    costUsd: top?.costUsd ?? 0,
    ...(top?.cacheReadTokens ? { cacheReadTokens: top.cacheReadTokens } : {}),
    ...(top?.cacheWriteTokens ? { cacheWriteTokens: top.cacheWriteTokens } : {}),
    ...(top?.unreportedCalls ? { unreportedCalls: top.unreportedCalls } : {}),
    byNode,
  };
}
