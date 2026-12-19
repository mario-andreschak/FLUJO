import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { AntigravityRestarts } from '@/backend/services/model/adapters/antigravityRestart';

const refused = antigravityProblem('request_rejected');
const unknownTool = antigravityProblem('unbound_tool');
const outage = antigravityProblem('google_unavailable');
const stepDone = { answered: true, stepDone: true }, answeredOnly = { answered: true, stepDone: false }, nothing = { answered: false, stepDone: false };

test('a run that keeps getting work done is never given up', () => {
  const restarts = new AntigravityRestarts();
  for (let round = 0; round < 50; round++) expect(restarts.next(refused, stepDone)).toBe(1_000);
});

test.each([refused, unknownTool, outage])('a run Google never answered ends at once (%s)', problem => {
  expect(new AntigravityRestarts().next(problem, nothing)).toBeUndefined();
});

test.each([refused, unknownTool])('a run whose very first answer was unusable gets two more tries (%s)', problem => {
  const restarts = new AntigravityRestarts();
  expect([answeredOnly, answeredOnly, answeredOnly].map(session => restarts.next(problem, session))).toEqual([5_000, 20_000, undefined]);
});

test.each([refused, unknownTool])('a faulty step that new sessions do not get past ends the run (%s)', problem => {
  const restarts = new AntigravityRestarts();
  expect([stepDone, nothing, answeredOnly, nothing].map(session => restarts.next(problem, session))).toEqual([1_000, 5_000, 20_000, undefined]);
});

test('an outage gets longer waits before the run ends', () => {
  const restarts = new AntigravityRestarts();
  expect([stepDone, nothing, nothing, nothing, nothing].map(session => restarts.next(outage, session))).toEqual([1_000, 5_000, 20_000, 60_000, undefined]);
});

test('what only the person can solve is never retried', () => {
  for (const code of ['sign_in_required', 'quota_exhausted', 'access_denied', 'google_refused', 'model_unavailable'] as const) {
    expect(new AntigravityRestarts().next(antigravityProblem(code), stepDone)).toBeUndefined();
  }
  expect(new AntigravityRestarts().next(new Error('something else'), stepDone)).toBeUndefined();
});
