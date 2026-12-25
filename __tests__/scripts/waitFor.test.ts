import { nextTurn, waitUntil } from '../helpers/waitFor';

afterEach(() => { jest.useRealTimers(); });

it.each([
  ['quick checks', async () => undefined, 150],
  ['checks that take a moment', async () => { const until = performance.now() + 12; while (performance.now() < until) await nextTurn(); }, 3],
])('goes on with %s while the test has stopped the clock', async (_what, look, checks) => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] });
  let asked = 0;
  await waitUntil(async () => {
    await look();
    asked += 1;
    return asked === checks;
  });
  expect(asked).toBe(checks);
});
