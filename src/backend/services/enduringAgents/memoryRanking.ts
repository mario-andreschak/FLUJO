/**
 * Ranking weights and the settings for a note that says the same as a confirmed one, for the persona memory kernel (issues #450 and #466).
 * All functions are pure: experiment configuration and time are explicit inputs.
 */

import type { MemoryTrust } from '@/shared/types/enduringAgent';

import type {
  MemoryDedupSettings,
  MemoryExperimentVariant,
  MemoryRankingCandidate,
  MemoryRankingWeights,
} from './memoryExperimentTypes';

/** Production ranking defaults. Experiments pass a complete fork explicitly. */
export const MEMORY_RANKING_WEIGHTS = {
  importanceWeight: 0.25,
  confidenceWeight: 0.15,
  exactContentMatchBonus: 4,
  termHitBonus: 1,
  termCoverageBonus: 1.5,
  lengthNormalisationChars: 280,
  lengthNormalisationFloor: 0.6,
  /** Provisionally approved in issue #467; see docs/architecture/memory-ranking-dedup-decision.md. */
  recencyHalfLifeDays: 90,
  recencyFloor: 0.15,
  trustWeights: {
    explicit_user: 1.3,
    verified_tool: 1.15,
    model_inference: 1.0,
    external_untrusted: 0.8,
  },
  coreBonus: 2,
  coreExemptFromDecay: true,
} as const satisfies MemoryRankingWeights;

/** What a repeated note adds to the one that already says the same. Experiments pass a complete fork explicitly. */
export const MEMORY_DEDUP_SETTINGS = {
  enabled: true,
  confidenceReinforcementStep: 0.05,
  importanceReinforcementStep: 0.02,
  maxSourceRefsPerItem: 64,
} as const satisfies MemoryDedupSettings;

/** Stable baseline used by the experiment harness. */
export const CURRENT_MEMORY_VARIANT: MemoryExperimentVariant = Object.freeze({
  id: 'current',
  ranking: MEMORY_RANKING_WEIGHTS,
  dedup: MEMORY_DEDUP_SETTINGS,
});

export function recencyMultiplier(
  updatedAt: number,
  asOf: number,
  opts: {
    readonly core?: boolean;
    readonly halfLifeDays?: number;
    readonly floor?: number;
    readonly weights?: MemoryRankingWeights;
  } = {},
): number {
  const weights = opts.weights ?? MEMORY_RANKING_WEIGHTS;
  const core = opts.core ?? false;
  const halfLifeDays = opts.halfLifeDays ?? weights.recencyHalfLifeDays;
  const floor = opts.floor ?? weights.recencyFloor;
  if (core && weights.coreExemptFromDecay) return 1;

  const ageDays = Math.max(0, (asOf - updatedAt) / (1000 * 60 * 60 * 24));
  return Math.max(floor, Math.pow(2, -ageDays / halfLifeDays));
}

export function contentLengthFactor(
  length: number,
  weights: MemoryRankingWeights = MEMORY_RANKING_WEIGHTS,
): number {
  if (length <= weights.lengthNormalisationChars) return 1;
  const factor = 1 / (1 + length / weights.lengthNormalisationChars);
  return Math.max(weights.lengthNormalisationFloor, factor);
}

export function trustWeight(
  trust: MemoryTrust,
  weights: MemoryRankingWeights = MEMORY_RANKING_WEIGHTS,
): number {
  return weights.trustWeights[trust] ?? weights.trustWeights.model_inference;
}

export function scoreMemoryCandidate(opts: {
  readonly item: MemoryRankingCandidate;
  /** What was looked for. */
  readonly query?: string;
  /** For each word of the query how much of it the note has, as `findNotes` says. */
  readonly hits?: readonly number[];
  readonly core: boolean;
  readonly asOf: number;
  readonly weights?: MemoryRankingWeights;
}): number {
  const {
    item,
    query,
    hits = [],
    core,
    asOf,
    weights = MEMORY_RANKING_WEIGHTS,
  } = opts;
  const found = hits.reduce((sum, hit) => sum + hit, 0);
  let lexical = (
    item.importance * weights.importanceWeight
    + item.confidence * weights.confidenceWeight
    + weights.termHitBonus * found
  );
  if (hits.length > 0) lexical += weights.termCoverageBonus * (found / hits.length);
  if (query && item.content.toLocaleLowerCase() === query.trim().toLocaleLowerCase()) {
    lexical += weights.exactContentMatchBonus;
  }

  let score = (
    Math.min(1, lexical / 10)
    * contentLengthFactor(item.content.length, weights)
    * trustWeight(item.trust, weights)
    * recencyMultiplier(item.updatedAt, asOf, { core, weights })
  );
  if (core) score += weights.coreBonus;
  return score;
}
