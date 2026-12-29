/**
 * An agent with memory asks for each thing it saves whether it still holds the right to work. That may not cost a message
 * thousands of calls to the disk again, and not more of them the longer the agent works for somebody (#2132).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const notCounted = new AsyncLocalStorage<boolean>();
const HANDLE_ACTS = ['appendFile', 'close', 'datasync', 'read', 'readFile', 'stat', 'sync', 'truncate', 'write', 'writeFile', 'writev'] as const;
type Act = (...what: unknown[]) => unknown;

function countDiskCalls(): { count: () => number; stop: () => void } {
  let calls = 0;
  const real = { ...fs } as unknown as Record<string, Act>;
  const count = () => { if (!notCounted.getStore()) calls += 1; };
  for (const [name, act] of Object.entries(real)) {
    if (typeof act !== 'function' || name === 'watch') continue;
    Object.assign(fs, { [name]: async (...what: unknown[]) => {
      count();
      const answer = await act(...what);
      if (name !== 'open') return answer;
      const handle = answer as Record<string, Act>;
      for (const one of HANDLE_ACTS) {
        const go = handle[one].bind(handle);
        handle[one] = (...args) => { count(); return go(...args); };
      }
      return handle;
    } });
  }
  return { count: () => calls, stop: () => { Object.assign(fs, real); } };
}

/** A right to work is renewed every five seconds. A slow disk lets that happen in the middle, and it is not what the message costs. */
function holdRenewals(): () => void {
  const { getPersonaFilesystemClock, _setPersonaRuntimeClockForTests } =
    jim.flujo.part<typeof import('@/backend/services/enduringAgents/runtimeClock')>('backend/services/enduringAgents/runtimeClock');
  const before = _setPersonaRuntimeClockForTests(undefined);
  const clock = before ?? getPersonaFilesystemClock();
  const held = new Set<() => void>();
  _setPersonaRuntimeClockForTests({ ...clock, setTimer: (act, ms) => {
    if (ms < 5_000) return clock.setTimer(act, ms);
    held.add(act);
    return { clear: () => { held.delete(act); }, unref: () => undefined };
  } });
  return () => {
    _setPersonaRuntimeClockForTests(before);
    held.forEach(act => act());
  };
}

const parts = {
  index: () => jim.flujo.part<typeof import('@/utils/storage/folderIndex')>('utils/storage/folderIndex'),
  lock: () => jim.flujo.part<typeof import('@/backend/services/enduringAgents/runtimeLock')>('backend/services/enduringAgents/runtimeLock'),
};

/** Saves the small lists and gives the locks back, which otherwise happens a moment later by itself. */
async function putEverythingAway(): Promise<void> {
  await parts.index().saveIndexesNow();
  await parts.lock().retireIdleWorkspaceWriterRegistration();
}

const isAnswered = () => notCounted.run(true, () => jim.flujo.rest());

/** Jim wrote down what he keeps of the last message. */
const isLearned = () => notCounted.run(true, () => waitUntil(async () => {
  const works = await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id);
  const asked = works.filter(({ admission }) => admission.kind !== 'maintenance').sort((a, b) => a.createdAt - b.createdAt).at(-1)!;
  return works.some(({ state, maintenancePlan }) => state === 'completed' && maintenancePlan?.sourceDispatchId === asked.id);
}, { waitingFor: 'Jim to write down what he keeps' }));

/** Somebody sees what needs him, asks Jim in a new chat, and Jim has answered once. */
async function begin(chat: string): Promise<void> {
  jim.chat = chat;
  await jim.flujo.api().needsYou();
  await jim.send('first');
  await isAnswered();
  await isLearned();
}

async function ask(id: string): Promise<{ untilAnswered: number; inAll: number }> {
  await putEverythingAway();
  const letRenewalsGo = holdRenewals();
  const disk = countDiskCalls();
  try {
    await jim.send(id);
    await isAnswered();
    const untilAnswered = disk.count();
    await isLearned();
    await putEverythingAway();
    return { untilAnswered, inAll: disk.count() };
  } finally {
    disk.stop();
    letRenewalsGo();
  }
}

/** Jim has worked for somebody for long: `many` works, notes and looks back, all of them in this chat. */
async function growOld(many: number): Promise<void> {
  const personaId = jim.setup.answerer.id;
  const { saveFinishedWork } = require('../../scripts/lots-of-data/finishedWork') as typeof import('../../scripts/lots-of-data/finishedWork');
  const store = require('@/backend/services/enduringAgents/store') as typeof import('@/backend/services/enduringAgents/store');
  const { saveIndexedCollectionItems } = require('@/backend/services/enduringAgents/indexing') as typeof import('@/backend/services/enduringAgents/indexing');
  const { ENDURING_AGENT_COLLECTIONS } = require('@/backend/services/enduringAgents/collections') as typeof import('@/backend/services/enduringAgents/collections');
  const { saveCollectionItem } = require('@/utils/storage/backend') as typeof import('@/utils/storage/backend');
  const at = Date.now() - 86_400_000;
  const all = Array.from({ length: many }, (_, index) => index);
  const copy = <T extends { id: string }>(one: T, index: number, more: Partial<T> = {}): T => (
    { ...one, id: `${one.id.slice(0, -6)}${String(index).padStart(6, '0')}`, ...more });

  await saveFinishedWork('default-workspace', personaId, all.map(index => (
    { at: at + index * 1_000, asked: `Please ${index}`, answer: `Done ${index}`, isTask: index % 4 === 0 })), 100);
  await store.saveMemoryItems(personaId, all.map((index): MemoryItem => ({
    schemaVersion: 1, id: `note-${personaId.slice(8, 28)}-${index}`, personaId, kind: 'semantic', status: 'active', scope: 'persona',
    trust: 'explicit_user', content: `Thing ${index} costs ${index * 7} euros.`, confidence: 1, importance: 0.5,
    sourceRefs: [{ kind: 'conversation', id: jim.chat }], createdAt: at + index, updatedAt: at + index,
  })));
  await parts.lock().withPersonaRuntimeLock(personaId, async () => {
    const lease = (await store.getPersonaLease(personaId))!;
    const leases = all.map(index => copy(lease, index, { fencingToken: lease.fencingToken + index + 1 }));
    await saveIndexedCollectionItems(ENDURING_AGENT_COLLECTIONS.leaseHistory, personaId, leases);
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.leases, personaId, leases.at(-1));
  });
  const [run] = await store.listBehaviorMaintenanceRuns(personaId);
  const dispatch = (await jim.dispatcher().listPersonaFlowDispatches(personaId)).find(({ flowInput }) => flowInput?.conversationId === jim.chat)!;
  for (const index of all) {
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns, copy(run, index).id, copy(run, index));
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.flowDispatches, copy(dispatch, index).id, copy(dispatch, index));
  }
}

/**
 * It takes about 850 until the answer and 1,850 in all. On a busy machine more of the work after the answer falls before
 * it, which costs nobody a call, so the best of several counts.
 */
async function takesFewEnough(...ids: string[]): Promise<void> {
  const asked: Awaited<ReturnType<typeof ask>>[] = [];
  for (const id of ids) asked.push(await ask(id));
  expect(Math.min(...asked.map(({ untilAnswered }) => untilAnswered))).toBeLessThan(1_000);
  expect(Math.min(...asked.map(({ inAll }) => inAll))).toBeLessThan(2_100);
}

it('answers with a third of the calls it took, and puts its work away with few more', async () => {
  jim.setup = jim.setups.queue;
  await begin('counted');
  await takesFewEnough('second', 'third', 'fourth');
  expect(await jim.said()).toEqual(['first', 'second', 'third', 'fourth']);
});

it('needs no more of them after hundreds of works and notes', async () => {
  jim.setup = await jim.newJim('long at work');
  await begin('counted-later');
  await growOld(300);
  await ask('second');
  await takesFewEnough('third', 'fourth', 'fifth');
  expect(await jim.said()).toEqual(['first', 'second', 'third', 'fourth', 'fifth']);
});
