import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { AntigravityRestarts } from '@/backend/services/model/adapters/antigravityRestart';

const refused = antigravityProblem('request_rejected');
const unknownTool = antigravityProblem('unbound_tool');
const outage = antigravityProblem('google_unavailable');

test('a run that keeps getting work done is never given up', () => {
  const restarts = new AntigravityRestarts();
  for (let round = 0; round < 50; round++) expect(restarts.next(refused, true)).toBe(1_000);
});

test.each([refused, unknownTool, outage])('a run that never got a step done ends at once (%s)', problem => {
  expect(new AntigravityRestarts().next(problem, false)).toBeUndefined();
});

test.each([refused, unknownTool])('a faulty step that new sessions do not get past ends the run (%s)', problem => {
  const restarts = new AntigravityRestarts();
  expect([true, false, false, false].map(progressed => restarts.next(problem, progressed))).toEqual([1_000, 5_000, 20_000, undefined]);
});

test('an outage gets longer waits before the run ends', () => {
  const restarts = new AntigravityRestarts();
  expect([true, false, false, false, false].map(progressed => restarts.next(outage, progressed))).toEqual([1_000, 5_000, 20_000, 60_000, undefined]);
});

test('what only the person can solve is never retried', () => {
  for (const code of ['sign_in_required', 'quota_exhausted', 'access_denied', 'google_refused', 'model_unavailable'] as const) {
    expect(new AntigravityRestarts().next(antigravityProblem(code), true)).toBeUndefined();
  }
  expect(new AntigravityRestarts().next(new Error('something else'), true)).toBeUndefined();
});
