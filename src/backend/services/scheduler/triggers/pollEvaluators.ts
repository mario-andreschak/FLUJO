import { createHash } from 'crypto';
import { AutomationReason, PlannedExecutionState, RunCause, RunRecordStatus } from '@/shared/types/plannedExecution';

/**
 * Pure evaluation logic for MCP polling triggers: given a tool result and the
 * persisted trigger state, decide whether to fire and what the next state is.
 * Kept free of I/O so the semantics (priming, dedup across restarts, caps)
 * are unit-testable.
 */

/** Cap how many new items are handed to the flow in one fire. */
const MAX_NEW_ITEMS = 50;
/** An entry that left the feed stays known: it may move back into a "newest 20" view, or the feed was empty once. */
const MIN_REMEMBERED_DEPARTED_IDS = 10_000;
const DEPARTED_IDS_PER_ACTIVE_ID = 4;
/** A change whose run keeps failing is tried at the next checks first, then with growing pauses: every run may cost money. */
const TRIES_AT_EVERY_CHECK = 3;
const FIRST_RETRY_PAUSE_MS = 5 * 60_000;
const LONGEST_RETRY_PAUSE_MS = 6 * 60 * 60_000;
/** Cap the serialized result embedded into a fire's context. */
const MAX_CONTEXT_CHARS = 8192;

export interface PollEvaluation {
  fire: boolean;
  /** Context for the run prompt when firing. */
  context?: unknown;
  /** Sticky summary for the RunRecord when firing. */
  summary?: string;
  cause?: Pick<RunCause, 'found' | 'count'>;
  /**
   * State fields to persist IMMEDIATELY (merged over the existing state),
   * regardless of any fired run's outcome: priming baselines, no-change
   * bookkeeping, and gate budget counters.
   */
  newState: Partial<PlannedExecutionState>;
  /**
   * Baseline advance to persist ONLY after a fired run COMPLETES successfully
   * (issue #75). Present only when `fire` is true and the change should be
   * retried until it's actually processed (on-change hash / new-items ids).
   * The caller holds this pending and commits it only after success.
   */
  pendingState?: Partial<PlannedExecutionState>;
  /** Configuration-level problem (e.g. itemsPath doesn't resolve to a list). */
  error?: string;
  reason?: AutomationReason;
}

/** JSON.stringify with recursively sorted object keys (deterministic). */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    const result: Record<string, unknown> = {};
    for (const [key, entryValue] of entries) {
      result[key] = sortKeys(entryValue);
    }
    return result;
  }
  return value;
}

export function hashResult(value: unknown): string {
  return createHash('sha256').update(stableStringify(value) ?? 'undefined').digest('hex');
}

/**
 * Commit-after-success baseline transition, shared by mcp-poll and url-watch
 * (issue #75). Given a fired run's outcome and the baseline advance that was
 * held pending, decide what to persist:
 *   - completed  → advance the baseline and clear the failure counter.
 *   - skipped    → overlap (the run was never attempted): change nothing, so
 *                  the next poll re-fires the still-unprocessed change.
 *   - error/etc. → leave the baseline unadvanced and bump the failure counter
 *                  so the change is retried until it succeeds, after a while
 *                  with growing pauses.
 */
export async function commitPendingAfterOutcome(params: {
  status: RunRecordStatus;
  /** A valid negative AI verdict consumed this change without running work. */
  conditionRejected?: boolean;
  pendingState: Partial<PlannedExecutionState>;
  priorFailures: number;
  saveState: (patch: Partial<PlannedExecutionState>) => Promise<void>;
}): Promise<void> {
  const { status, pendingState, priorFailures, saveState } = params;
  if (status === 'completed' || params.conditionRejected === true) {
    const settled = { pendingFailures: 0, pendingChange: undefined, pendingRetryAt: undefined };
    await saveState({ ...pendingState, ...(priorFailures > 0 ? settled : {}) });
    return;
  }
  if (status === 'skipped') {
    return;
  }
  const pendingFailures = priorFailures + 1;
  await saveState({
    pendingFailures,
    pendingChange: hashResult(pendingState),
    pendingRetryAt: new Date(Date.now() + retryPauseMs(pendingFailures)).toISOString(),
  });
}

function retryPauseMs(failures: number): number {
  if (failures < TRIES_AT_EVERY_CHECK) return 0;
  return Math.min(FIRST_RETRY_PAUSE_MS * 2 ** (failures - TRIES_AT_EVERY_CHECK), LONGEST_RETRY_PAUSE_MS);
}

/** Says how often this change has failed while its next try still waits; null when it may run now. */
export function waitForNextTry(
  state: PlannedExecutionState,
  pendingState: Partial<PlannedExecutionState>,
): { message: string; reason: AutomationReason } | null {
  const { pendingChange, pendingRetryAt, pendingFailures = 0 } = state;
  if (!pendingRetryAt || Date.parse(pendingRetryAt) <= Date.now() || pendingChange !== hashResult(pendingState)) return null;
  return {
    message: `The run for this change failed ${pendingFailures} times. Next try at ${pendingRetryAt}`,
    reason: { kind: 'keeps-failing', tries: pendingFailures },
  };
}

/** Resolve a dot path ('a.b.0.c'; '' = the value itself) into a value. */
export function getPath(value: unknown, dotPath: string): unknown {
  if (!dotPath) {
    return value;
  }
  let current: unknown = value;
  for (const segment of dotPath.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Shrink a result for prompt context: full when small, labeled preview when big. */
export function capForContext(value: unknown): unknown {
  const serialized = stableStringify(value) ?? '';
  if (serialized.length <= MAX_CONTEXT_CHARS) {
    return value;
  }
  return {
    truncated: true,
    note: `Result too large to include fully (${serialized.length} chars); this is a preview.`,
    preview: serialized.slice(0, MAX_CONTEXT_CHARS),
  };
}

/** Fire whenever the (normalized) result differs from the last poll. */
export function evaluateOnChange(
  result: unknown,
  state: PlannedExecutionState
): PollEvaluation {
  const hash = hashResult(result);
  if (!state.lastHash) {
    // First poll primes the baseline without firing.
    return { fire: false, newState: { lastHash: hash } };
  }
  if (state.lastHash === hash) {
    return { fire: false, newState: {} };
  }
  return {
    fire: true,
    summary: 'Tool result changed',
    cause: { found: 'change' },
    context: { result: capForContext(result) },
    // Hold the new hash pending: advance the baseline only once a fired run
    // actually processes this change (commit-after-success, issue #75).
    newState: {},
    pendingState: { lastHash: hash },
  };
}

/**
 * Fire when items with unseen ids appear in the list at `itemsPath`.
 * Items without a usable id fall back to a content hash, so id-less feeds
 * still dedup correctly.
 */
export function evaluateNewItems(
  result: unknown,
  itemsPath: string,
  idField: string,
  state: PlannedExecutionState
): PollEvaluation {
  const items = getPath(result, itemsPath);
  if (!Array.isArray(items)) {
    return {
      fire: false,
      newState: {},
      error: `"${itemsPath || '(root)'}" did not resolve to a list in the tool result`,
    };
  }

  const withIds = items.map(item => {
    const raw = getPath(item, idField);
    const id =
      raw === null || raw === undefined || typeof raw === 'object'
        ? `hash:${hashResult(item)}`
        : String(raw);
    return { id, item };
  });

  const seen = state.seenIds;
  const allIds = withIds.map(({ id }) => id);
  const mergeSeenIds = (previous: string[] | undefined, ids: string[]): string[] => {
    const merged = [...(previous ?? [])];
    const known = new Set(merged);
    for (const id of ids) {
      if (!known.has(id)) {
        known.add(id);
        merged.push(id);
      }
    }
    return merged;
  };

  if (!seen) {
    // First poll primes the seen-set without firing (absorb every visible id).
    return { fire: false, newState: { seenIds: mergeSeenIds(undefined, allIds) } };
  }

  const knownIds = new Set(seen);
  const fresh = withIds.filter(({ id }) => !knownIds.has(id));
  if (fresh.length === 0) {
    return { fire: false, newState: {} };
  }
  const activeIds = new Set(allIds);
  const departedLimit = Math.max(MIN_REMEMBERED_DEPARTED_IDS, allIds.length * DEPARTED_IDS_PER_ACTIVE_ID);
  const remembered = [
    ...seen.filter(id => !activeIds.has(id)).slice(-departedLimit),
    ...seen.filter(id => activeIds.has(id)),
  ];
  // Deliver at most MAX_NEW_ITEMS per fire; the rest of the backlog stays unseen
  // and is drained by subsequent polls (issue #140 — no silent overflow drop).
  const delivered = fresh.slice(0, MAX_NEW_ITEMS);
  return {
    fire: true,
    summary: fresh.length === 1 ? '1 new item' : `${fresh.length} new items`,
    cause: { found: 'new-entries', count: fresh.length },
    context: {
      newItems: capForContext(delivered.map(({ item }) => item)),
      ...(fresh.length > MAX_NEW_ITEMS ? { omitted: fresh.length - MAX_NEW_ITEMS } : {}),
    },
    // Hold the freshly-seen ids pending: only remember them once a fired run
    // actually processes them, so a skipped/failed run retries them (#75).
    // Commit ONLY the delivered ids so overflow items (>50) stay unseen and the
    // next poll re-fires to drain them, 50 at a time (issue #140).
    newState: {},
    pendingState: { seenIds: mergeSeenIds(remembered, delivered.map(({ id }) => id)) },
  };
}
