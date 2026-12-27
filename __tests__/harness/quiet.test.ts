/** An AI or a tool that takes its time gets its answer through, and a real tool never runs again by itself. */
import { answerHarnessTool } from '@/backend/services/harness/executionScope';
import { HarnessRealToolRan, probeHarnessRuntime } from '@/backend/services/harness/runtimeProbe';
import { runFlow } from '@/backend/execution/flow/runFlow';
import type { HarnessCase, HarnessRun } from '@/shared/types/harness';

jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
jest.mock('@/backend/services/harness/targets', () => ({ harnessCandidateFlow: jest.fn(runtime => runtime.flow) }));
jest.mock('@/backend/services/harness/model', () => ({ getHarnessModel: jest.fn() }));
jest.mock('@/backend/services/enduringAgents/behaviorRevisions', () => ({ hashBehaviorFlow: () => 'candidate' }));
jest.mock('@/backend/services/enduringAgents/personaCoreApps', () => ({ authorizePersonaCoreAppAccess: jest.fn() }));

const VERY_LONG_MS = 3 * 60 * 60_000;

const example: HarnessCase = { id: 'task', split: 'train', input: 'Task', required: [], forbidden: [] };
const run = { origin: 'manual', input: { realTools: ['shop::order'], realReads: true },
  runtime: { flow: { id: 'flow', name: 'Flow', nodes: [], edges: [] }, invocation: 'flow', modelFingerprints: {},
    target: { kind: 'flow', flowId: 'flow', nodeId: 'agent' }, baseRevision: 'revision' } } as unknown as HarnessRun;
const probe = () => probeHarnessRuntime(run, { kind: 'probe', key: 'probe', candidateId: 'baseline', system: 'Do it.', user: 'Task', example },
  { signal: new AbortController().signal, beforeCall: async () => {}, afterCall: async () => {} });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it.each([
  ['the AI', async () => {}],
  ['a real tool', async () => { answerHarnessTool('shop::order', {}); }],
])('waits for the answer however long %s says nothing', async (_name, before) => {
  jest.mocked(runFlow).mockImplementationOnce(async ({ abortSignal }) => {
    await before();
    return new Promise((resolve, reject) => {
      abortSignal!.addEventListener('abort', () => reject(abortSignal!.reason));
      setTimeout(() => resolve({ status: 'completed', outputText: 'here at last' } as Awaited<ReturnType<typeof runFlow>>), VERY_LONG_MS);
    });
  });
  const answer = probe();
  await jest.advanceTimersByTimeAsync(VERY_LONG_MS);
  expect(await answer).toMatchObject({ output: 'here at last' });
});

it('says that a real tool ran when the try did not end after it', async () => {
  const broken = new Error('The connection broke.');
  jest.mocked(runFlow).mockImplementationOnce(async () => {
    answerHarnessTool('shop::order', {});
    throw broken;
  });
  const error = await probe().catch((thrown: unknown) => thrown) as Error;
  expect(error).toBeInstanceOf(HarnessRealToolRan);
  expect(error.cause).toBe(broken);
});
