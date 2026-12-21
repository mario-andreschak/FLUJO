import { resolveEffectiveMaxTurns } from '@/backend/execution/flow/handlers/maxTurns';
import { roundLimit } from '@/shared/types/model/model';

// A step's tool rounds are limited only by a limit its author set: first the
// step's own, then its model's. With neither there is no limit, so long work
// keeps going for as long as it makes progress (#48, #399, Dec 2026).
describe('resolveEffectiveMaxTurns', () => {
  it('has no limit when nothing is set', () => {
    expect(resolveEffectiveMaxTurns(undefined, undefined)).toBeUndefined();
  });

  it('uses the model setting when there is no node override', () => {
    expect(resolveEffectiveMaxTurns(undefined, 120)).toBe(120);
  });

  it('lets the per-node override win over the model setting', () => {
    expect(resolveEffectiveMaxTurns(200, 120)).toBe(200);
  });

  it('uses the node override even when the model setting is unset', () => {
    expect(resolveEffectiveMaxTurns(75, undefined)).toBe(75);
  });

  it('ignores zero, negative, NaN and Infinity at each level and falls through to no limit', () => {
    expect(resolveEffectiveMaxTurns(0, 120)).toBe(120);
    expect(resolveEffectiveMaxTurns(-5, 120)).toBe(120);
    expect(resolveEffectiveMaxTurns(NaN, 120)).toBe(120);
    expect(resolveEffectiveMaxTurns(0, 0)).toBeUndefined();
    expect(resolveEffectiveMaxTurns(-3, -7)).toBeUndefined();
    expect(resolveEffectiveMaxTurns(Infinity, Infinity)).toBeUndefined();
  });

  it('lets any explicit limit through unchanged', () => {
    expect(resolveEffectiveMaxTurns(255, undefined)).toBe(255);
    expect(resolveEffectiveMaxTurns(1, 255)).toBe(1);
    expect(resolveEffectiveMaxTurns(undefined, 100_000)).toBe(100_000);
  });
});

describe('roundLimit', () => {
  it('reads only a positive number', () => {
    expect(roundLimit(12.7)).toBe(12);
    expect(roundLimit('12')).toBeUndefined();
    expect(roundLimit(null)).toBeUndefined();
  });
});
