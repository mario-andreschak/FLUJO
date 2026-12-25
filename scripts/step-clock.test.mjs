import assert from 'node:assert/strict';
import test from 'node:test';
import { createStepClock } from './step-clock.mjs';

function clock(...times) {
  const lines = [];
  return { lines, step: createStepClock({ log: line => lines.push(line), now: () => times.shift() }) };
}

test('a step is named when it starts and timed when it ends, and its result comes back', async () => {
  const { lines, step } = clock(1_000, 13_345);
  let linesAtStart;
  assert.equal(await step('Install the packages', async () => { linesAtStart = [...lines]; return 'done'; }), 'done');
  assert.deepEqual(linesAtStart, ['Install the packages ...']);
  assert.deepEqual(lines, ['Install the packages ...', 'Install the packages: 12.3 s']);
});

test('a failed step is timed too and still fails', async () => {
  const { lines, step } = clock(0, 90_000);
  const failure = new Error('no network');
  await assert.rejects(step('Install the packages', () => { throw failure; }), error => error === failure);
  assert.deepEqual(lines, ['Install the packages ...', 'Install the packages: failed after 90.0 s']);
});
