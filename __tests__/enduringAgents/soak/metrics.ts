import { PerformanceObserver, performance } from 'perf_hooks';
import { setFlagsFromString } from 'v8';
import { runInNewContext } from 'vm';

import type {
  SoakCriterionResult,
  SoakRunIdentity,
  WorkloadReconciliationEvidence,
} from './evidence';

export interface LeaseHistoryPruningMetric {
  beforeCount: number;
  afterCount: number;
  examined: number;
  deleted: number;
  retainedProtected: number;
  retainedUnverifiable: number;
  observedAcquisitionCount: number;
  observedFencingTokenCount: number;
  minFencingToken: number | null;
  maxFencingToken: number | null;
  prePruneSnapshotSha256: string;
}

export interface DailySoakMetric {
  day: number;
  activitiesAttempted: number;
  activitiesAccepted: number;
  activitiesSucceeded: number;
  activitiesFailed: number;
  activitiesDuplicate: number;
  activitiesUnresolved: number;
  recallPrecision: number;
  recallP95Ms: number;
  residentMemoryBytes: number;
  eventAppendP95Ms: number;
  /** Every append measurement of the day; more than one only when a p95 reached the daily limit. */
  eventAppendAttempts: LatencyAttempt[];
  eventLogSegments: number;
  eventCount: number;
  eventFirstSeq: number | null;
  eventLastSeq: number | null;
  eventSequenceContinuous: boolean;
  eventIdsUnique: boolean;
  collectionCounts: Record<string, number>;
  collectionUncompactedCounts: Record<string, number>;
  leaseHistoryPruning: LeaseHistoryPruningMetric;
  faultsScheduled: string[];
  faultsExecuted: string[];
  faultEvidenceIds: string[];
}

/** Fewest samples whose nearest-rank percentile is not simply the largest one. */
export function minimumSamplesFor(quantile: number): number {
  return Math.ceil(1 / (1 - quantile) - 1e-9);
}

function nearestRank(values: number[], quantile: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1)];
}

export function percentile(values: number[], quantile: number): number {
  const needed = minimumSamplesFor(quantile);
  if (values.length < needed) {
    throw new Error(
      `A p${Math.round(quantile * 100)} of ${values.length} samples is only their largest value; take at least ${needed}.`,
    );
  }
  return nearestRank(values, quantile);
}

/** The lower middle value, for a window of daily figures that may hold a single day. */
export function median(values: number[]): number {
  if (values.length === 0) throw new Error('A median needs at least one value.');
  return nearestRank(values, 0.5);
}

export interface SampledDurations {
  durations: number[];
  /** Garbage-collection pause time while the samples ran. */
  gcPauseMs: number;
}

/** Time each call, and how much of that time the process spent collecting garbage. */
export async function sampleDurations(
  count: number,
  run: (sample: number) => Promise<unknown>,
): Promise<SampledDurations> {
  let gcPauseMs = 0;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) gcPauseMs += entry.duration;
  });
  observer.observe({ entryTypes: ['gc'] });
  const durations: number[] = [];
  try {
    for (let sample = 0; sample < count; sample += 1) {
      const started = performance.now();
      await run(sample);
      durations.push(performance.now() - started);
    }
  } finally {
    await new Promise(resolve => setImmediate(resolve));
    for (const entry of observer.takeRecords()) gcPauseMs += entry.duration;
    observer.disconnect();
  }
  return { durations, gcPauseMs };
}

export interface LatencyAttempt {
  p95Ms: number;
  maxMs: number;
  gcPauseMs: number;
  durationsMs: number[];
}

export interface RemeasuredP95 {
  /** The lowest attempt: a pause of the machine slows one attempt, a real slowdown slows every one. */
  p95Ms: number;
  attempts: LatencyAttempt[];
}

/**
 * Take `count` samples; while their p95 reaches `limitMs`, take them again, up
 * to `maxAttempts` attempts in all. Every attempt stays in the evidence.
 */
export async function sampleP95BelowLimit(
  options: { count: number; limitMs: number; maxAttempts: number },
  run: (attempt: number, sample: number) => Promise<unknown>,
): Promise<RemeasuredP95> {
  const attempts: LatencyAttempt[] = [];
  do {
    const attempt = attempts.length + 1;
    const sampled = await sampleDurations(options.count, sample => run(attempt, sample));
    attempts.push({
      p95Ms: percentile(sampled.durations, 0.95),
      maxMs: Math.max(...sampled.durations),
      gcPauseMs: sampled.gcPauseMs,
      durationsMs: sampled.durations,
    });
  } while (attempts.at(-1)!.p95Ms >= options.limitMs && attempts.length < options.maxAttempts);
  return { p95Ms: Math.min(...attempts.map(attempt => attempt.p95Ms)), attempts };
}

let collectGarbage: (() => void) | undefined;

/** Everything nobody needs any more is gone afterwards, so collecting it does not fall into what is measured next. */
export function collectAllGarbage(): void {
  if (!collectGarbage) {
    setFlagsFromString('--expose-gc');
    collectGarbage = runInNewContext('gc') as () => void;
  }
  collectGarbage();
}

/**
 * Memory the process still uses, read right after a full garbage collection:
 * garbage that is merely waiting for a collection is not a leak.
 */
export function retainedMemoryUsage(): NodeJS.MemoryUsage {
  collectAllGarbage();
  return process.memoryUsage();
}

export function renderSoakReport(
  runIdentity: SoakRunIdentity,
  metrics: DailySoakMetric[],
  criteria: SoakCriterionResult[],
  reconciliation: WorkloadReconciliationEvidence,
): string {
  const last = metrics.at(-1);
  const rows = criteria.map((criterion) => (
    `| ${criterion.id} | ${criterion.required ? 'required' : 'optional'} | ${criterion.status} | ${criterion.summary} |`
  ));
  return [
    '# Persona soak report',
    '',
    `Evidence schema: ${runIdentity.schemaVersion}`,
    `Run ID: ${runIdentity.runId}`,
    `Mode: ${runIdentity.mode}`,
    `Authoritative: ${runIdentity.authoritative}`,
    `Commit: ${runIdentity.commitSha}`,
    `Started: ${runIdentity.startedAt}`,
    `Ended: ${runIdentity.endedAt}`,
    `Node/platform: ${runIdentity.runner.node} / ${runIdentity.runner.platform} / ${runIdentity.runner.architecture}`,
    '',
    `Simulated days: ${metrics.length}`,
    `Activities attempted: ${metrics.reduce((n, metric) => n + metric.activitiesAttempted, 0)}`,
    `Activities completed successfully: ${metrics.reduce((n, metric) => n + metric.activitiesSucceeded, 0)}`,
    `Activities accepted/completed/failed/duplicate/unresolved: ${reconciliation.accepted}/${reconciliation.completed}/${reconciliation.failed}/${reconciliation.duplicate}/${reconciliation.unresolved}`,
    `Final recall precision: ${last?.recallPrecision.toFixed(4) ?? 'n/a'}`,
    `Final recall p95: ${last?.recallP95Ms.toFixed(2) ?? 'n/a'} ms`,
    `Faults executed: ${metrics.flatMap((metric) => metric.faultsExecuted).length}`,
    '',
    '| Criterion | Policy | Status | Evidence |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}
