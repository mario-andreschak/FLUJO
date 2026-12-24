import fixtureJson from '../fixtures/memory-ranking/golden-v1.json';
import notePairsJson from '../fixtures/memory-ranking/note-pairs-v1.json';
import { findConfirmedSameNote } from '@/backend/services/enduringAgents/memoryDeduplication';
import {
  createMemoryExperimentVariant,
  memoryNotePairsDataset,
  runMemoryExperiment,
} from '@/backend/services/enduringAgents/memoryExperimentHarness';
import type {
  MemoryExperimentDataset,
  MemoryNotePairs,
  MemoryRankingCandidate,
} from '@/backend/services/enduringAgents/memoryExperimentTypes';
import {
  CURRENT_MEMORY_VARIANT,
  MEMORY_DEDUP_SETTINGS,
  MEMORY_RANKING_WEIGHTS,
  scoreMemoryCandidate,
} from '@/backend/services/enduringAgents/memoryRanking';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';

const fixture = fixtureJson as unknown as MemoryExperimentDataset;
const asOf = 2_000_000_000_000;
const day = 24 * 60 * 60 * 1_000;

const candidate = (
  overrides: Partial<MemoryRankingCandidate> = {},
): MemoryRankingCandidate => ({
  id: 'candidate',
  content: 'release stable',
  confidence: 0.5,
  importance: 0.5,
  trust: 'model_inference',
  updatedAt: asOf - day,
  ...overrides,
});

function score(
  item: MemoryRankingCandidate,
  terms: readonly string[],
  variant = CURRENT_MEMORY_VARIANT,
): number {
  return scoreMemoryCandidate({
    item,
    terms,
    core: false,
    asOf,
    weights: variant.ranking,
  });
}

describe('memory ranking experiment harness (issue #466)', () => {
  it('reproduces all checked-in baseline expectations and metrics', () => {
    const baselineCandidate = candidate();
    expect(scoreMemoryCandidate({
      item: baselineCandidate,
      terms: ['release'],
      core: false,
      asOf,
    })).toBe(scoreMemoryCandidate({
      item: baselineCandidate,
      terms: ['release'],
      core: false,
      asOf,
      weights: MEMORY_RANKING_WEIGHTS,
    }));

    const [result] = runMemoryExperiment(fixture, [CURRENT_MEMORY_VARIANT]);

    expect(result.mode).toBe('lexical-only');
    expect(result.queryOutcomes.every((outcome) => (
      outcome.hit && outcome.exactOrderMatch !== false
    ))).toBe(true);
    expect(result.duplicateOutcomes.every((outcome) => outcome.correct)).toBe(true);
    expect(result.metrics.recallHitRate.value).toBe(1);
    expect(result.metrics.rankingAccuracy.value).toBe(1);
    expect(result.metrics.duplicateMergePrecision.value).toBe(1);
    expect(result.metrics.duplicateRecall.value).toBe(1);
  });

  it('evaluates sequential and concurrent variants without leaking configuration', async () => {
    const defaultsBefore = JSON.stringify({
      ranking: MEMORY_RANKING_WEIGHTS,
      dedup: MEMORY_DEDUP_SETTINGS,
    });
    const fastDecay = createMemoryExperimentVariant({
      id: 'fast-decay',
      ranking: { recencyHalfLifeDays: 15 },
    });
    const strictDedup = createMemoryExperimentVariant({
      id: 'strict-dedup',
      dedup: { enabled: false },
    });

    const sequential = runMemoryExperiment(fixture, [
      CURRENT_MEMORY_VARIANT,
      fastDecay,
      strictDedup,
    ]);
    const concurrent = await Promise.all([
      Promise.resolve(runMemoryExperiment(fixture, [fastDecay])),
      Promise.resolve(runMemoryExperiment(fixture, [strictDedup])),
    ]);

    expect(concurrent[0][0]).toEqual(sequential[1]);
    expect(concurrent[1][0]).toEqual(sequential[2]);
    expect(JSON.stringify({
      ranking: MEMORY_RANKING_WEIGHTS,
      dedup: MEMORY_DEDUP_SETTINGS,
    })).toBe(defaultsBefore);
  });

  it('applies ranking overrides only through the supplied variant', () => {
    const baselineItem = candidate();
    const variants = {
      importance: createMemoryExperimentVariant({
        id: 'importance',
        ranking: { importanceWeight: 1 },
      }),
      confidence: createMemoryExperimentVariant({
        id: 'confidence',
        ranking: { confidenceWeight: 1 },
      }),
      exact: createMemoryExperimentVariant({
        id: 'exact',
        ranking: { exactContentMatchBonus: 8 },
      }),
      hit: createMemoryExperimentVariant({
        id: 'hit',
        ranking: { termHitBonus: 3 },
      }),
      coverage: createMemoryExperimentVariant({
        id: 'coverage',
        ranking: { termCoverageBonus: 4 },
      }),
      recency: createMemoryExperimentVariant({
        id: 'recency',
        ranking: { recencyHalfLifeDays: 365 },
      }),
      trust: createMemoryExperimentVariant({
        id: 'trust',
        ranking: { trustWeights: { model_inference: 2 } },
      }),
      length: createMemoryExperimentVariant({
        id: 'length',
        ranking: { lengthNormalisationChars: 10_000 },
      }),
    };

    expect(score(candidate({ importance: 1 }), [], variants.importance))
      .toBeGreaterThan(score(candidate({ importance: 1 }), []));
    expect(score(candidate({ confidence: 1 }), [], variants.confidence))
      .toBeGreaterThan(score(candidate({ confidence: 1 }), []));
    expect(score(candidate({ content: 'release' }), ['release'], variants.exact))
      .toBeGreaterThan(score(candidate({ content: 'release' }), ['release']));
    expect(score(baselineItem, ['release'], variants.hit))
      .toBeGreaterThan(score(baselineItem, ['release']));
    expect(score(baselineItem, ['release', 'stable'], variants.coverage))
      .toBeGreaterThan(score(baselineItem, ['release', 'stable']));
    expect(score(candidate({ updatedAt: asOf - 180 * day }), [], variants.recency))
      .toBeGreaterThan(score(candidate({ updatedAt: asOf - 180 * day }), []));
    expect(score(baselineItem, [], variants.trust))
      .toBeGreaterThan(score(baselineItem, []));
    expect(score(candidate({ content: 'x'.repeat(1_000) }), [], variants.length))
      .toBeGreaterThan(score(candidate({ content: 'x'.repeat(1_000) }), []));
  });

  it('takes the newest note that says the same, then the first ID', () => {
    const candidates = [
      {
        id: 'new-unrelated',
        content: 'nothing alike',
        kind: 'semantic' as const,
        scope: 'persona' as const,
        status: 'active' as const,
        updatedAt: 20,
      },
      {
        id: 'z-duplicate',
        content: 'release branch stable',
        kind: 'semantic' as const,
        scope: 'persona' as const,
        status: 'active' as const,
        updatedAt: 10,
      },
      {
        id: 'a-duplicate',
        content: 'release branch stable',
        kind: 'semantic' as const,
        scope: 'persona' as const,
        status: 'active' as const,
        updatedAt: 10,
      },
    ];
    const incoming = {
      content: 'release branch stable',
      kind: 'semantic' as const,
      scope: 'persona' as const,
    };

    expect(findConfirmedSameNote(candidates, incoming)?.id).toBe('a-duplicate');
    expect(findConfirmedSameNote(
      [...candidates, { ...candidates[1], id: 'z-newest', updatedAt: 11 }],
      incoming,
    )?.id).toBe('z-newest');
  });

  it('rejects unknown, invalid, and duplicate variant IDs', () => {
    expect(() => createMemoryExperimentVariant({
      id: 'unknown',
      ranking: { surprise: 1 },
    })).toThrow(/unknown key/i);
    expect(() => createMemoryExperimentVariant({
      id: 'invalid-floor',
      ranking: { recencyFloor: 2 },
    })).toThrow(/between 0 and 1/i);
    expect(() => runMemoryExperiment(fixture, [
      CURRENT_MEMORY_VARIANT,
      createMemoryExperimentVariant({ id: 'current' }),
    ])).toThrow(/duplicate variant id/i);
  });

  it('reports null for metrics with zero denominators', () => {
    const dataset: MemoryExperimentDataset = {
      ...fixture,
      duplicates: [],
    };
    const [result] = runMemoryExperiment(dataset, [CURRENT_MEMORY_VARIANT]);

    expect(result.metrics.duplicateMergePrecision).toEqual({
      value: null,
      numerator: 0,
      denominator: 0,
    });
    expect(result.metrics.duplicateRecall.value).toBeNull();
  });
});

describe('labelled pairs of a confirmed note and a new one (issue #2032)', () => {
  const pairs = notePairsJson as unknown as MemoryNotePairs;
  const { items, duplicates } = memoryNotePairsDataset(pairs);

  it('covers every language FLUJO offers with at least 200 pairs', () => {
    expect(Object.keys(pairs.languages).sort()).toEqual(SUPPORTED_LOCALES.map(({ code }) => code).sort());
    expect(duplicates.length).toBeGreaterThanOrEqual(200);
  });

  const table = duplicates.map((pair, index) => ({ ...pair, confirmed: items[index] }));
  it.each(table.filter(({ expectedDuplicate }) => !expectedDuplicate))(
    'keeps $id apart: $confirmed.content | $incoming.content',
    ({ confirmed, incoming }) => {
      expect(findConfirmedSameNote([confirmed], incoming)).toBeUndefined();
    },
  );

  it.each(table.filter(({ expectedDuplicate, mayWait }) => expectedDuplicate && !mayWait))(
    'joins $id: $confirmed.content | $incoming.content',
    ({ confirmed, incoming }) => {
      expect(findConfirmedSameNote([confirmed], incoming)).toBe(confirmed);
    },
  );
});
