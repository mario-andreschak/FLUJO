import { nextTurn, waitUntil } from '../helpers/waitFor';

const now = performance.now.bind(performance);

afterEach(() => { jest.useRealTimers(); });

it.each([
  ['quick checks', async () => undefined, 150],
  ['checks that take a moment', async () => { const until = now() + 12; while (now() < until) await nextTurn(); }, 3],
])('goes on with %s while the test has stopped the clock', async (_what, look, checks) => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  let asked = 0;
  await waitUntil(async () => {
    await look();
    jest.advanceTimersByTime(60_000);
    asked += 1;
    return asked === checks;
  });
  expect(asked).toBe(checks);
});

it('has patience with a busy machine: a check that takes long hardly uses up the time of a wait', async () => {
  let checks = 0;
  const slowly = () => {
    const until = performance.now() + 150;
    while (performance.now() < until);
    checks += 1;
    return checks === 4;
  };
  // eslint-disable-next-line flujo/test-waits-without-times -- waitUntil's own timeoutMs option is what is tested here
  await waitUntil(slowly, { timeoutMs: 350, waitingFor: 'the fourth look' });
  expect(checks).toBe(4);
  // eslint-disable-next-line flujo/test-waits-without-times -- waitUntil's own timeoutMs option is what is tested here
  await expect(waitUntil(() => false, { timeoutMs: 350, waitingFor: 'what never comes' })).rejects.toThrow('what never comes');
});
