import { resolveEffectiveMaxTokens } from '@/backend/execution/flow/handlers/maxTokens';

// Coverage for issue #189: node-level per-run maxTokens override. The effective
// per-completion output-token cap is resolved with the precedence
// per-node override → bound-model setting → adapter default. Unlike maxTurns,
// there is NO numeric system default: everything unset yields `undefined` so
// the adapter's own default stays authoritative.
describe('resolveEffectiveMaxTokens (issue #189)', () => {
  it('recovers a stale discovered output ceiling larger than the selected router window', () => {
    expect(resolveEffectiveMaxTokens(undefined, 235_929, 200_000)).toBe(50_000);
    expect(resolveEffectiveMaxTokens(16_384, 235_929, 200_000)).toBe(16_384);
    expect(resolveEffectiveMaxTokens(undefined, 128_000, 1_050_000)).toBe(128_000);
  });
  it('returns undefined when nothing is set (adapter default applies)', () => {
    expect(resolveEffectiveMaxTokens(undefined, undefined)).toBeUndefined();
  });

  it('uses the model setting when there is no node override', () => {
    expect(resolveEffectiveMaxTokens(undefined, 8192)).toBe(8192);
  });

  it('lets the per-node override win over the model setting', () => {
    expect(resolveEffectiveMaxTokens(2000, 8192)).toBe(2000);
  });

  it('uses the node override even when the model setting is unset', () => {
    expect(resolveEffectiveMaxTokens(4096, undefined)).toBe(4096);
  });

  it('ignores zero / negative / NaN at each level and falls through', () => {
    expect(resolveEffectiveMaxTokens(0, 8192)).toBe(8192);
    expect(resolveEffectiveMaxTokens(-5, 8192)).toBe(8192);
    expect(resolveEffectiveMaxTokens(NaN, 8192)).toBe(8192);
    expect(resolveEffectiveMaxTokens(0, 0)).toBeUndefined();
    expect(resolveEffectiveMaxTokens(-1, -1)).toBeUndefined();
  });

  it('floors positive floats to integers (via normalizeMaxTokens)', () => {
    expect(resolveEffectiveMaxTokens(1000.9, undefined)).toBe(1000);
    expect(resolveEffectiveMaxTokens(undefined, 512.4)).toBe(512);
  });
});

describe('resolveEffectiveMaxTokens provider default (issues #1495, #1501)', () => {
  it('uses the provider default when nothing is configured', () => {
    expect(resolveEffectiveMaxTokens(undefined, undefined, undefined, 64_000)).toBe(64_000);
  });
  it('never overrides a configured cap', () => {
    expect(resolveEffectiveMaxTokens(2_000, undefined, undefined, 64_000)).toBe(2_000);
    expect(resolveEffectiveMaxTokens(undefined, 4_096, undefined, 64_000)).toBe(4_096);
  });
  it('keeps the default to a quarter of a known window so input keeps room', () => {
    expect(resolveEffectiveMaxTokens(undefined, undefined, 200_000, 64_000)).toBe(50_000);
    expect(resolveEffectiveMaxTokens(undefined, undefined, 1_000_000, 64_000)).toBe(64_000);
  });
});
