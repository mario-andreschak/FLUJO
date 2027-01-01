import { nextTurn, waitUntil, wordsOfPage } from '../helpers/waitFor';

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

it('reads no words where a test of the server has no page, or only a stand-in for one', () => {
  expect(wordsOfPage()).toBe('');
  Object.defineProperty(globalThis, 'document', { value: { visibilityState: 'visible' }, configurable: true });
  try {
    expect(wordsOfPage()).toBe('');
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});

let topAfterEachRuns = 0;
let topAfterEachPolls = 0;
let topAfterEachOutcome: string | undefined;
const writtenStderr: string[] = [];
let stderrSpy: jest.SpyInstance | undefined;

afterEach(async () => {
  topAfterEachRuns += 1;
  if (topAfterEachRuns === 6) {
    void waitUntil(() => { topAfterEachPolls += 1; return false; }, { waitingFor: 'cleanup that never came' })
      .then(() => undefined, (error: Error) => { topAfterEachOutcome = error.message; });
    await waitUntil(() => topAfterEachPolls >= 1);
  }
});

afterAll(async () => {
  try {
    const start = topAfterEachPolls;
    await waitUntil(() => topAfterEachOutcome !== undefined || topAfterEachPolls >= start + 3);
    expect(topAfterEachOutcome).toContain('Gave up waiting for cleanup that never came');
    expect(writtenStderr.join('')).toContain('Gave up waiting for setup that never came');
    expect(writtenStderr.join('')).toContain('Gave up waiting for work that never came');
    expect(writtenStderr.join('')).toContain('Gave up waiting for cleanup that never came');
  } finally {
    stderrSpy?.mockRestore();
  }
});

describe('stops a wait that outlives its hook or test', () => {
  let beforeAllPolls = 0;
  let beforeAllOutcome: string | undefined;
  let testPolls = 0;
  let testOutcome: string | undefined;

  beforeAll(async () => {
    const realWrite = process.stderr.write.bind(process.stderr);
    stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      if (text.includes('never came')) {
        writtenStderr.push(text);
        return true;
      }
      return (realWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write);
    void waitUntil(() => { beforeAllPolls += 1; return false; }, { waitingFor: 'setup that never came' })
      .then(() => undefined, (error: Error) => { beforeAllOutcome = error.message; });
    await waitUntil(() => beforeAllPolls >= 1);
  });

  it('ends a wait left running by beforeAll as soon as the next step begins', async () => {
    const start = beforeAllPolls;
    await waitUntil(() => beforeAllOutcome !== undefined || beforeAllPolls >= start + 3);
    expect(beforeAllOutcome).toContain('Gave up waiting for setup that never came');
  });

  it('starts a wait that outlives this test', async () => {
    void waitUntil(() => { testPolls += 1; return false; }, { waitingFor: 'work that never came' })
      .then(() => undefined, (error: Error) => { testOutcome = error.message; });
    await waitUntil(() => testPolls >= 1);
  });

  it('ends a wait left running by the previous test', async () => {
    const start = testPolls;
    await waitUntil(() => testOutcome !== undefined || testPolls >= start + 3);
    expect(testOutcome).toContain('Gave up waiting for work that never came');
  });
});
