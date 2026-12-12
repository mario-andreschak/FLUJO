/**
 * Live child-job rows for the Subflow worker queue (issue #157).
 *
 * Chat's SSE consumer folds lane-stamped execution events (laneRun/laneIndex/
 * laneCount, issues #102 and #1749) into this structure; LiveRunIndicator
 * renders it as one progress row per lane. Pure data + pure reducer — kept in
 * utils/shared so the lane logic is unit-testable (node-env Jest) and stays out
 * of the component.
 *
 * A row is one lane of one queue: `laneRun` names the queue (one Subflow-node
 * visit, or one background child started with start_subflow_*), `laneIndex`
 * the job in it. Two background children are each job 1 of 1 of their own
 * queue, so they get two rows even when they come from the same step.
 *
 * Depth semantics: lane rows are created ONLY from subflow:start at depth 1.
 * The emit wrappers compose by stamping `{...raw, depth, ...laneFields}`, so a
 * grandchild lane's events arrive with the PARENT lane's run and index at
 * depth ≥ 2 — those may only animate the owning lane's activity text, never
 * create or terminate rows. Accepted limitation of the same overwrite
 * semantics: a fan-out nested inside a single-child subflow keeps its own lane
 * fields but arrives at depth 2 (byte-identical to grandchild events), so it
 * degrades to activity-text updates with no rows of its own.
 */

import type { ExecutionEvent } from '@/shared/types/execution/events';

export interface LiveLane {
  /** The row's identity: its queue (`laneRun`) and its job number. */
  key: string;
  laneRun?: string;
  laneIndex: number;
  laneCount: number;
  /** Brief / map item title (backend falls back to the subflow name). */
  label: string;
  /** The lane's persisted sidebar conversation, when saveConversation is on. */
  laneConversationId?: string;
  /** Resolved display key for a reusable child session. */
  sessionKey?: string;
  /** 1-based ordinal of the current visit to that session. */
  sessionVisit?: number;
  /** pending = known from laneCount but not yet started (bounded worker pool). */
  status: 'pending' | 'running' | 'completed' | 'error';
  /** Current node/tool inside the lane, shown as secondary text while running. */
  activity?: string;
  lastEventAt: number;
}

export interface LiveLanes {
  /** Rows in the order their queues first showed up, keyed by `LiveLane.key`. */
  byKey: Record<string, LiveLane>;
}

export const EMPTY_LIVE_LANES: LiveLanes = { byKey: {} };

export function hasLanes(lanes: LiveLanes): boolean {
  for (const _ in lanes.byKey) return true;
  return false;
}

/** Rows grouped by queue in the order the queues started, each queue's jobs in order. */
export function laneList(lanes: LiveLanes): LiveLane[] {
  const runs = [...new Set(Object.values(lanes.byKey).map(lane => lane.laneRun ?? ''))];
  return Object.values(lanes.byKey).sort((a, b) =>
    runs.indexOf(a.laneRun ?? '') - runs.indexOf(b.laneRun ?? '') || a.laneIndex - b.laneIndex);
}

export function laneKey(laneRun: string | undefined, laneIndex: number): string {
  return `${laneRun ?? ''}#${laneIndex}`;
}

function fallbackLabel(event: { subflowName?: string; subflowId?: string }, index: number, count: number): string {
  const name = event.subflowName || event.subflowId;
  return name ? `${name} ${index + 1}/${count}` : `Lane ${index + 1}/${count}`;
}

/** Derive the lane's activity text the same way the single-run view derives
 *  activeNode. Returns undefined for events that carry no activity signal. */
function deriveActivity(event: ExecutionEvent): string | undefined {
  switch (event.type) {
    case 'node:enter':
      return event.node?.nodeName || event.node?.nodeId || undefined;
    case 'tool:call':
      return event.name;
    case 'tool:progress':
      return event.message ? `${event.name} — ${event.message}` : event.name;
    case 'subflow:start':
      return `↳ ${event.subflowName || event.subflowId}`;
    case 'handoff':
      return `→ ${event.toNodeId}`;
    default:
      return undefined;
  }
}

/** Every lane event carries laneCount, and lane indices are dense 0..n-1 for
 *  all three lane kinds — so the expected pool size is known from the FIRST
 *  lane event. Pre-create the queue's missing rows as `pending` ("queued"): the
 *  bounded worker pool (and the sequential-spawn path) starts lanes staggered,
 *  and rows-only-on-start would misrepresent a queue whose size is known. */
function ensureRows(byKey: Record<string, LiveLane>, laneRun: string | undefined, laneCount: number, now: number): void {
  for (let i = 0; i < laneCount; i++) {
    const key = laneKey(laneRun, i);
    if (!byKey[key]) {
      byKey[key] = {
        key,
        ...(laneRun !== undefined ? { laneRun } : {}),
        laneIndex: i,
        laneCount,
        label: `Lane ${i + 1}/${laneCount}`,
        status: 'pending',
        lastEventAt: now,
      };
    }
  }
}

const isLive = (lane: LiveLane) => lane.status === 'running' || lane.status === 'pending';

/**
 * A queue that starts while every other queue has finished replaces them (the
 * flow moved on to its next fan-out); one that starts while others still work
 * joins them (background children running side by side).
 */
function rowsForNewQueue(byKey: Record<string, LiveLane>, laneRun: string | undefined): Record<string, LiveLane> {
  const rows = Object.values(byKey);
  if (rows.some(lane => (lane.laneRun ?? '') === (laneRun ?? ''))) return { ...byKey };
  if (rows.some(isLive)) return { ...byKey };
  return {};
}

/**
 * Fold one lane-stamped event into the lane state. Returns `prev` unchanged
 * (same reference) when nothing applies, so callers can setState without
 * spurious re-renders (model:delta et al. carry no activity signal).
 */
export function applyLaneEvent(prev: LiveLanes, event: ExecutionEvent, now: number = Date.now()): LiveLanes {
  const index = event.laneIndex;
  const count = event.laneCount;
  if (index == null || count == null) return prev;
  const run = event.laneRun;
  const key = laneKey(run, index);

  const boundaryAtLaneDepth =
    (event.type === 'subflow:start' || event.type === 'subflow:done') && event.depth === 1;

  if (boundaryAtLaneDepth && event.type === 'subflow:start') {
    const byKey = rowsForNewQueue(prev.byKey, run);
    ensureRows(byKey, run, count, now);
    byKey[key] = {
      key,
      ...(run !== undefined ? { laneRun: run } : {}),
      laneIndex: index,
      laneCount: count,
      label: event.laneTitle || fallbackLabel(event, index, count),
      laneConversationId: event.laneConversationId ?? byKey[key]?.laneConversationId,
      sessionKey: event.sessionKey ?? byKey[key]?.sessionKey,
      sessionVisit: event.sessionVisit ?? byKey[key]?.sessionVisit,
      status: 'running',
      lastEventAt: now,
    };
    return { byKey };
  }

  if (boundaryAtLaneDepth && event.type === 'subflow:done') {
    const byKey = { ...prev.byKey };
    ensureRows(byKey, run, count, now);
    const row = byKey[key];
    byKey[key] = {
      ...row,
      // Backfill label/link for a late-joining client that missed start.
      label: row.label && row.status !== 'pending' ? row.label : event.laneTitle || row.label,
      laneConversationId: row.laneConversationId ?? event.laneConversationId,
      sessionKey: event.sessionKey ?? row.sessionKey,
      sessionVisit: event.sessionVisit ?? row.sessionVisit,
      // A capped lane (issue #253) landed successfully with a summary; show it as
      // completed in the lane row (which has no dedicated 'capped' state).
      status: event.status === 'capped' ? 'completed' : event.status,
      activity: undefined,
      lastEventAt: now,
    };
    return { byKey };
  }

  // Everything else — any lane event at any depth, including subflow:* at
  // depth ≥ 2 (grandchild lanes carry the PARENT's lane fields by construction) —
  // may only update the owning lane's activity text.
  const activity = deriveActivity(event);
  if (activity === undefined) return prev;
  const existing = prev.byKey[key];
  if (existing && existing.activity === activity && existing.status !== 'pending') return prev;
  // Terminal rows stay terminal: a straggler grandchild event must not make a
  // finished lane look busy again.
  if (existing && (existing.status === 'completed' || existing.status === 'error')) return prev;
  const byKey = { ...prev.byKey };
  ensureRows(byKey, run, count, now);
  const row = byKey[key];
  byKey[key] = {
    ...row,
    // Activity implies the lane is live even if its start was missed.
    status: row.status === 'pending' ? 'running' : row.status,
    activity,
    lastEventAt: now,
  };
  return { byKey };
}
