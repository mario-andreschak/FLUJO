import type { PersonaFlowDispatchRecord } from '@/backend/services/enduringAgents/personaDispatcher';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { dispatchAtRest } from '@/backend/services/scheduler/whenAtRest';
import { tellStoredChange } from '@/utils/storage/storedChanges';

const work = (state: string) => ({ id: 'work-1', state }) as PersonaFlowDispatchRecord;
const mockSaved = { now: work('running') };
const mockRead = jest.fn(async () => mockSaved.now);
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({ getPersonaFlowDispatch: () => mockRead() }));

let ended: PersonaFlowDispatchRecord | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  mockRead.mockClear();
  mockSaved.now = work('running');
  ended = undefined;
  void dispatchAtRest(work('queued')).then((dispatch) => { ended = dispatch; });
});
afterEach(() => { jest.useRealTimers(); });

const save = (state: string) => {
  mockSaved.now = work(state);
  tellStoredChange(ENDURING_AGENT_COLLECTIONS.flowDispatches, 'work-1', mockSaved.now);
};

it('hears at once that the work of an agent with memory has ended, and hardly reads while it goes on', async () => {
  await jest.advanceTimersByTimeAsync(60 * 60_000);
  expect(mockRead.mock.calls.length).toBeLessThan(750);
  save('waiting');
  await jest.advanceTimersByTimeAsync(0);
  expect(ended?.state).toBe('waiting');
});

it('finds out within seconds when another process has saved it', async () => {
  await jest.advanceTimersByTimeAsync(60_000);
  mockSaved.now = work('completed');
  await jest.advanceTimersByTimeAsync(5_000);
  expect(ended?.state).toBe('completed');
});
