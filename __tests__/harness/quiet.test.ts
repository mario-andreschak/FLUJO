/** An AI or a tool that takes its time gets its answer through, and a real tool never runs again by itself. */
import { FIRST_QUIET_ALLOWANCE_MS, HarnessQuiet, whileActive } from '@/backend/services/harness/comparisonTools';
import { answerHarnessTool, harnessResourceSnapshot, withHarnessOutsideWork } from '@/backend/services/harness/executionScope';
import { HarnessRealToolRan, probeHarnessRuntime } from '@/backend/services/harness/runtimeProbe';
import { runFlow } from '@/backend/execution/flow/runFlow';
import type { HarnessCase, HarnessRun } from '@/shared/types/harness';

jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
jest.mock('@/backend/services/harness/targets', () => ({ harnessCandidateFlow: jest.fn(runtime => runtime.flow) }));
jest.mock('@/backend/services/harness/model', () => ({ getHarnessModel: jest.fn() }));
jest.mock('@/backend/services/enduringAgents/behaviorRevisions', () => ({ hashBehaviorFlow: () => 'candidate' }));
jest.mock('@/backend/services/enduringAgents/personaCoreApps', () => ({ authorizePersonaCoreAppAccess: jest.fn() }));

const SLOW_MS = FIRST_QUIET_ALLOWANCE_MS + 20_000;
let arrive: (value: string) => void = () => {};
const slowly = () => new Promise<string>(resolve => { arrive = resolve; });
const untilStopped = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
const settled = async <T>(work: Promise<T>) => {
  const result = work.then(value => ({ value }), error => ({ error }));
  await jest.advanceTimersByTimeAsync(SLOW_MS);
  arrive('here at last');
  return result;
};

const example: HarnessCase = { id: 'task', split: 'train', input: 'Task', required: [], forbidden: [] };
const run = { origin: 'manual', input: { realTools: ['shop::order'], realReads: true },
  runtime: { flow: { id: 'flow', name: 'Flow', nodes: [], edges: [] }, invocation: 'flow', modelFingerprints: {},
    target: { kind: 'flow', flowId: 'flow', nodeId: 'agent' }, baseRevision: 'revision' } } as unknown as HarnessRun;
const probe = () => probeHarnessRuntime(run, { kind: 'probe', key: 'probe', candidateId: 'baseline', system: 'Do it.', user: 'Task', example },
  { signal: new AbortController().signal, quiet: { longestMs: 0 }, beforeCall: async () => {}, afterCall: async () => {} });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('gives the next try more time after a silence was cut, so a slow AI gets its answer through', async () => {
  const quiet = { longestMs: 0 };
  const ask = () => settled(whileActive(new AbortController().signal, quiet, signal => Promise.race([slowly(), untilStopped(signal)])));
  expect(await ask()).toEqual({ error: expect.any(HarnessQuiet) });
  expect(await ask()).toEqual({ value: 'here at last' });
});

it.each([
  ['a real tool', () => { answerHarnessTool('shop::order', {}); return withHarnessOutsideWork(slowly); }],
  ['a document', () => harnessResourceSnapshot('menu', slowly, 'shop::menu')],
])('does not take the time of %s for a silence of the AI', async (_name, work) => {
  jest.mocked(runFlow).mockImplementationOnce(async () => ({ status: 'completed', outputText: await work() }) as Awaited<ReturnType<typeof runFlow>>);
  expect(await settled(probe())).toEqual({ value: expect.objectContaining({ output: 'here at last' }) });
});

it('says that a real tool ran when the AI goes silent after it', async () => {
  jest.mocked(runFlow).mockImplementationOnce(input => {
    answerHarnessTool('shop::order', {});
    return untilStopped(input.abortSignal!);
  });
  const { error } = await settled(probe()) as { error: Error };
  expect(error).toBeInstanceOf(HarnessRealToolRan);
  expect(error.cause).toBeInstanceOf(HarnessQuiet);
});
