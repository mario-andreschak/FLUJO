/**
 * Recorded evidence that a model family keeps its results with Light guidance
 * (#1701). A row is added only when a measuring round met the decision rule
 * in docs/features/flows/guidance-levels.md for that family and route group:
 * Light minus Full no worse than the wobble of Full against itself, F1, F2
 * and F7 not worse on any tier decided, cost per passed case not higher, and
 * every crash and cancel round passing at Light. Newer versions of a family
 * on the same route group inherit its row and join the monthly check.
 *
 * Empty until the first measuring round: every model gets Full.
 */
import type { ModelReasoningEffort } from './provider';

/** Direct routes send FLUJO's prompt as the whole system prompt; wrapped routes add their own. */
export type GuidanceRouteGroup = 'direct' | 'codex' | 'antigravity';

export interface GuidanceEvidenceRun {
  /** Day of the measuring round, YYYY-MM-DD. */
  date: string;
  /** FLUJO commit the round ran on (full or short hash). */
  commit: string;
  /** Pass rate of Light and Full over the same cases and repeats, 0 to 1. */
  lightPassRate: number;
  fullPassRate: number;
  /** 95% range of Light minus Full, and of Full against an identical copy (the wobble). */
  lightMinusFull: readonly [number, number];
  wobble: readonly [number, number];
  /** Crash and cancel rounds of compaction-action-acceptance passed at Light, as passed/run. */
  crashRounds: readonly [number, number];
  /** Cost per passed case in US dollars, Light and Full, from labelled sources; null when only "subscription". */
  costPerPassedCase: { light: number | null; full: number | null };
}

export interface GuidanceEvidenceRow {
  /** `claude-opus`, `claude-sonnet`, `gpt-sol`, `gpt-terra`… */
  family: string;
  /** The version measured. Newer versions of the family inherit the row. */
  version: readonly [number, number];
  routeGroup: GuidanceRouteGroup;
  /** The lowest Effort measured; a lower one keeps Full. */
  lowestEffort: ModelReasoningEffort;
  /** True when runs with no Effort set were measured too. */
  measuredWithoutEffort: boolean;
  /**
   * Larger families of the same generation on the same route group that this
   * row covers: Light measured on a generation's smallest model (where #1190
   * and #1191 failed) holds for its larger siblings, such as claude-haiku 5.5
   * covering claude-sonnet and claude-opus 5.5, or gpt-luna 6 covering
   * gpt-terra and gpt-sol 6. Only that exact version, never a newer one.
   */
  covers: readonly string[];
  run: GuidanceEvidenceRun;
}

export const GUIDANCE_EVIDENCE: readonly GuidanceEvidenceRow[] = [];
