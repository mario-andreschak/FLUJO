import {
  resolveEffectiveCompaction,
  type CompactionGlobalSettings,
} from '@/backend/execution/flow/handlers/resolveEffectiveCompaction';

describe('resolveEffectiveCompaction (#248, #1877)', () => {
  it('is enabled by default and leaves the fold points to the checkpoint', () => {
    expect(resolveEffectiveCompaction()).toEqual({ enabled: true });
  });

  it('lets a node turn it off; there is no global switch (#1449)', () => {
    expect(resolveEffectiveCompaction({ compactionMode: 'off' }).enabled).toBe(false);
    expect(resolveEffectiveCompaction({ compactionMode: 'auto' }).enabled).toBe(true);
  });

  it('resolves keepTokens with node > global precedence and no default', () => {
    expect(
      resolveEffectiveCompaction({ compactionKeepTokens: 111 }, undefined, { compactionKeepTokens: 222 }).keepTokens,
    ).toBe(111);
    expect(
      resolveEffectiveCompaction(undefined, undefined, { compactionKeepTokens: 222 }).keepTokens,
    ).toBe(222);
    expect(resolveEffectiveCompaction().keepTokens).toBeUndefined();
  });

  it('ignores non-positive / non-finite overrides (falls through)', () => {
    expect(
      resolveEffectiveCompaction({ compactionKeepTokens: 0 }, undefined, { compactionKeepTokens: 500 }).keepTokens,
    ).toBe(500);
    expect(
      resolveEffectiveCompaction({ compactionKeepTokens: -5 }, undefined, { compactionKeepTokens: Number.NaN }).keepTokens,
    ).toBeUndefined();
  });

  it('carries a positive per-model threshold override', () => {
    expect(resolveEffectiveCompaction(undefined, { compactionThreshold: 90000 }).threshold).toBe(90000);
    expect(resolveEffectiveCompaction(undefined, { compactionThreshold: 0 }).threshold).toBeUndefined();
  });

  it('uses the saved model percentage before the global percentage and ignores invalid values', () => {
    expect(resolveEffectiveCompaction(undefined, { compactionThresholdPercent: 40 },
      { compactionThresholdPercent: 75 }).thresholdPercent).toBe(40);
    expect(resolveEffectiveCompaction(undefined, { compactionThresholdPercent: 101 },
      { compactionThresholdPercent: 60 }).thresholdPercent).toBe(60);
  });

  it('ignores the buffer size older versions saved', () => {
    const saved = { compactionBufferTokens: 400_000, compactionKeepTokens: 3_000 } as CompactionGlobalSettings;
    expect(resolveEffectiveCompaction(undefined, undefined, saved)).toEqual({ enabled: true, keepTokens: 3_000 });
  });
});
