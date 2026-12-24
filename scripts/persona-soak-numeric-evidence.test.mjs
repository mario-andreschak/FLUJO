import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePersonaSoakNumericEvidence } from './validate-persona-soak-artifacts.mjs';

/** Raw append samples whose nearest-rank p95 is `p95Ms`. */
function appendAttempt(p95Ms, count = 50) {
  const durationsMs = [...Array(count - 3).fill(Math.min(5, p95Ms)), p95Ms, p95Ms, p95Ms];
  return { p95Ms, maxMs: p95Ms, gcPauseMs: 3, durationsMs };
}

function measureDay(metric, ...attemptP95Ms) {
  metric.eventAppendAttempts = attemptP95Ms.map(p95Ms => appendAttempt(p95Ms));
  metric.eventAppendP95Ms = Math.min(...attemptP95Ms);
}

function report() {
  return {
    runIdentity: {
      days: 28,
      activitiesPerDay: 20,
      configuration: { recallSamplesPerDay: 50, eventAppendSamplesPerDay: 50 },
    },
    metrics: Array.from({ length: 28 }, (_, index) => ({
      day: index + 1,
      residentMemoryBytes: 300 * 1024 * 1024,
      eventAppendP95Ms: 10,
      eventAppendAttempts: [appendAttempt(10)],
      recallP95Ms: 5,
      recallPrecision: 1,
      collectionCounts: { mailboxItems: 627, activities: 563, flowDispatches: 497, leaseHistory: 50, behaviorCallPins: 400 },
      collectionUncompactedCounts: { mailboxItems: 500, activities: 200, flowDispatches: 200, leaseHistory: 50, behaviorCallPins: 200 },
    })),
    criteria: [{ id: 'resident-memory-bound', status: 'passed' }],
  };
}

test('rejects a daily p95 taken from too few samples to be more than the slowest one', () => {
  for (const field of ['recallSamplesPerDay', 'eventAppendSamplesPerDay']) {
    const value = report();
    value.runIdentity.configuration[field] = 19;
    assert.match(validatePersonaSoakNumericEvidence(value, 'smoke').join(), new RegExp(`${field} must be at least 20`));
    value.runIdentity.configuration[field] = 20;
    if (field === 'eventAppendSamplesPerDay') {
      for (const metric of value.metrics) metric.eventAppendAttempts = [appendAttempt(10, 20)];
    }
    assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  }
});

test('accepts the actual numeric boundaries but rejects a forged passing RSS label', () => {
  const value = report();
  value.metrics.at(-1).residentMemoryBytes += 256 * 1024 * 1024;
  assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  value.metrics.at(-1).residentMemoryBytes += 1;
  assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /resident-memory-bound/);
  value.metrics.at(-1).residentMemoryBytes = 300 * 1024 * 1024;
  value.metrics[10].residentMemoryBytes = 768 * 1024 * 1024 + 1;
  assert.match(validatePersonaSoakNumericEvidence(value, 'infrastructure').join(), /resident-memory-bound/);
});

test('independently enforces the append ceiling, trend and noise floor', () => {
  const value = report();
  for (const metric of value.metrics.slice(-7)) measureDay(metric, 20);
  assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  for (const metric of value.metrics.slice(-7)) measureDay(metric, 21);
  assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /flat-event-append-cost/);
  for (const metric of value.metrics) measureDay(metric, 100);
  assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  measureDay(value.metrics[5], 150, 150, 150);
  assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /flat-event-append-cost/);
});

test('a day slowed by a pause of the machine passes once measured again; a real slowdown still fails', () => {
  const paused = report();
  measureDay(paused.metrics[6], 209.35, 11);
  assert.deepEqual(validatePersonaSoakNumericEvidence(paused, 'acceptance'), []);

  const slow = report();
  measureDay(slow.metrics[6], 209.35, 180, 160);
  assert.match(validatePersonaSoakNumericEvidence(slow, 'acceptance').join(), /flat-event-append-cost/);
});

test('fails a run where many days needed measuring again: a slowdown that comes and goes', () => {
  const value = report();
  for (const day of [3, 10, 17]) measureDay(value.metrics[day], 209, 11);
  assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  measureDay(value.metrics[24], 209, 11);
  assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /4 days needed measuring again; at most 3 may/);
});

test('reassesses a release from before #1697 by its kept daily p95 alone', () => {
  const value = report();
  for (const metric of value.metrics) delete metric.eventAppendAttempts;
  assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  value.metrics[6].eventAppendP95Ms = 209;
  assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /flat-event-append-cost contradicts/);

  const mixed = report();
  measureDay(mixed.metrics[6], 209, 11);
  delete mixed.metrics[6].eventAppendAttempts;
  assert.match(validatePersonaSoakNumericEvidence(mixed, 'smoke').join(), /recorded for some days but not others/);
});

test('re-derives the kept append p95 from every raw measurement', () => {
  for (const [mutate, message] of [
    [metric => { metric.eventAppendAttempts = []; }, /must record 1 to 3 append measurements/],
    [metric => measureDay(metric, 209, 180, 170, 11), /must record 1 to 3 append measurements/],
    [metric => { measureDay(metric, 209, 11); metric.eventAppendP95Ms = 5; }, /must keep its lowest append p95/],
    [metric => measureDay(metric, 40, 11), /measured appends again after a p95 below 150 ms/],
    [metric => { measureDay(metric, 209, 11); metric.eventAppendAttempts[1].p95Ms = 9; metric.eventAppendP95Ms = 9; }, /do not match their raw samples/],
    [metric => { metric.eventAppendAttempts[0].durationsMs.pop(); }, /do not match their raw samples/],
  ]) {
    const value = report();
    mutate(value.metrics[6]);
    assert.match(validatePersonaSoakNumericEvidence(value, 'smoke').join(), message);
  }
});

test('rejects missing, excessive or uncontracted collection counts', () => {
  for (const mutate of [
    value => { delete value.metrics[0].collectionCounts.activities; },
    value => { value.metrics[0].collectionCounts.activities = 1249; },
    value => { value.metrics[0].collectionCounts.extra = 1; },
    value => { value.metrics[0].collectionUncompactedCounts.flowDispatches = 201; },
    value => { delete value.metrics[0].collectionCounts.behaviorCallPins; },
    value => { value.metrics[0].collectionUncompactedCounts.behaviorCallPins = 201; },
  ]) {
    const value = report();
    mutate(value);
    assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /bounded-detailed-runtime-state/);
  }
});

test('memory other suites left in the process before the run does not count', () => {
  const value = report();
  value.runIdentity.configuration.residentMemoryAtStartBytes = 900 * 1024 * 1024;
  for (const metric of value.metrics) metric.residentMemoryBytes = 1100 * 1024 * 1024;
  assert.deepEqual(validatePersonaSoakNumericEvidence(value, 'acceptance'), []);
  value.metrics[10].residentMemoryBytes = 1156 * 1024 * 1024 + 1;
  assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /resident-memory-bound/);
});

test('requires finite recall, append and RSS observations and enforces recall bounds', () => {
  for (const field of ['recallP95Ms', 'recallPrecision', 'eventAppendP95Ms', 'residentMemoryBytes']) {
    const value = report();
    delete value.metrics[0][field];
    assert.match(validatePersonaSoakNumericEvidence(value, 'acceptance').join(), /missing or invalid/);
  }
  const value = report();
  value.metrics.at(-1).recallP95Ms = 150;
  value.metrics.at(-1).recallPrecision = 0.94;
  assert.equal(validatePersonaSoakNumericEvidence(value, 'smoke').length, 2);
});
