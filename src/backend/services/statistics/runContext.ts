import type { PersonaAttribution } from '@/shared/types/enduringAgent';
import type { StatisticsRunContext } from '@/shared/types/statistics';

export interface KnownRun { context: StatisticsRunContext; personaAttribution?: PersonaAttribution }

/** What the runs of this process are about; every record of a run is written with it. */
const RUNS: unique symbol = Symbol.for('flujo.statistics.runs') as typeof RUNS;
const shared = globalThis as typeof globalThis & { [RUNS]?: Map<string, KnownRun> };
const knownRuns = shared[RUNS] ??= new Map();

export function describeStatisticsRun(runId: string, run: KnownRun): void {
  knownRuns.set(runId, run);
}

export function forgetStatisticsRun(runId: string): void {
  knownRuns.delete(runId);
}

export function knownStatisticsRun(runId: string): KnownRun | undefined {
  return knownRuns.get(runId);
}
