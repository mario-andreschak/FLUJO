/** A choice of several AIs moves on to the next one in a test as it does in a chat. */
import { probeHarnessRuntime } from '@/backend/services/harness/runtimeProbe';
import { completeHarnessOperation, getHarnessModel } from '@/backend/services/harness/model';
import type { HarnessCase, HarnessRun } from '@/shared/types/harness';
import { ChatsWithAis } from '../helpers/chatsWithAis';

jest.mock('@/utils/logger', () => ({ ...jest.requireActual('@/utils/logger'), createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(60_000);

let ais: ChatsWithAis;
beforeAll(async () => {
  ais = await ChatsWithAis.start();
  await ais.connectAi('first');
  await ais.connectAi('second');
  await ais.connectAi('choice', { name: 'policy/choice', fallbackPolicy: { modelIds: ['first', 'second'], cooldownSeconds: 0 }, ApiKey: '' });
});
afterAll(() => ais.stop());
beforeEach(() => {
  ais.asked.length = 0;
  ais.busy.clear();
});

const counted = () => {
  const calls = { started: 0, tokens: 0 };
  return { calls, driver: {
    signal: new AbortController().signal,
    beforeCall: async () => { calls.started += 1; },
    afterCall: async (tokens: number | null) => { calls.tokens += tokens ?? 0; },
  } };
};
const probe = async (driver: ReturnType<typeof counted>['driver']) => {
  const flow = await ais.saveAgent('tested', 'choice', 'Answer.');
  const example: HarnessCase = { id: 'task', split: 'train', input: 'Hello', required: [], forbidden: [] };
  const run = { origin: 'manual', input: {}, runtime: {
    flow, invocation: 'flow', modelFingerprints: {}, target: { kind: 'flow', flowId: flow.id, nodeId: 'tested-process' }, baseRevision: 'revision',
  } } as unknown as HarnessRun;
  return probeHarnessRuntime(run, { kind: 'probe', key: 'probe', candidateId: 'baseline', system: 'Answer.', user: 'Hello', example },
    { ...driver, quiet: { longestMs: 0 } });
};

it('says which AI answered an example, and counts each request once', async () => {
  const { calls, driver } = counted();
  expect(await probe(driver)).toMatchObject({ output: 'Answer of first', answeredBy: ['AI first'] });
  expect(calls).toEqual({ started: 1, tokens: 10 });
});

it('takes the stand-in while the first AI is busy', async () => {
  ais.busy.add('first');
  const { calls, driver } = counted();
  expect(await probe(driver)).toMatchObject({ output: 'Answer of second', evaluationFailure: undefined, answeredBy: ['AI second'] });
  expect(calls).toEqual({ started: 2, tokens: 10 });

  const operation = { kind: 'propose', key: 'propose', system: 'Improve.', user: 'All of it.' } as never;
  expect(await completeHarnessOperation(await getHarnessModel('choice'), operation, driver))
    .toMatchObject({ output: 'Answer of second', answeredBy: ['AI second'] });
});

it('ends the try when none of them answers', async () => {
  ais.busy.add('first').add('second');
  await expect(probe(counted().driver)).rejects.toMatchObject({ code: 'fallback_exhausted' });
});
