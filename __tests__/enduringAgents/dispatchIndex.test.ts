/** Which finished work of agents with memory has to be opened, told without opening any of it. */
import { promises as fs } from 'fs';
import path from 'path';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { dispatchesOfUpkeep, dispatchesWhere } from '@/backend/services/enduringAgents/dispatchIndex';
import { listPersonaFlowDispatches } from '@/backend/services/enduringAgents';
import { saveCollectionItem } from '@/utils/storage/backend';
import { getWorkspaceDbDir, runWithWorkspace } from '@/utils/workspace';

const COLLECTION = ENDURING_AGENT_COLLECTIONS.flowDispatches;
let workspaces = 0;
const inFreshWorkspace = (task: () => Promise<void>) => () => runWithWorkspace(`dispatch-index-${process.pid}-${workspaces += 1}`, task);

const work = (id: string, personaId: string, conversationId: string, more: object = {}) => saveCollectionItem(COLLECTION, id, {
  id, personaId, state: 'completed', completedAt: 1, activityId: `activity_${id}`, terminalProjectionsSettledAt: 1, flowInput: { conversationId },
  admission: { kind: 'assignment', source: { kind: 'assignment', sourceId: 'ticket' } }, ...more,
});
const upkeep = (id: string, personaId: string, ofWork: string, more: object = {}) => work(id, personaId, `chat_of_${id}`, {
  admission: { kind: 'maintenance', source: { kind: 'maintenance', sourceId: `activity_${ofWork}` } }, ...more,
});
const IDS = ['one', 'two', 'other_chat', 'other_persona', 'upkeep_of_one', 'upkeep_of_other_chat', 'damaged'];
const wanted = (isWanted: (id: string) => boolean) => IDS.filter(isWanted);

async function someWork(): Promise<void> {
  await work('one', 'ada', 'chat');
  await work('two', 'ada', 'chat_before', { outcome: { conversationId: 'chat' }, state: 'running', terminalProjectionsSettledAt: undefined });
  await work('other_chat', 'ada', 'another');
  await work('other_persona', 'bob', 'chat');
  await upkeep('upkeep_of_one', 'ada', 'one');
  await upkeep('upkeep_of_other_chat', 'ada', 'other_chat');
}

it('names the finished work of one chat, the upkeep that read it, and what is damaged', inFreshWorkspace(async () => {
  await someWork();
  expect(wanted(await dispatchesOfUpkeep('ada', 'chat'))).toEqual(['one', 'upkeep_of_one', 'damaged']);
  expect(wanted(await dispatchesOfUpkeep('ada', 'another'))).toEqual(['other_chat', 'upkeep_of_other_chat', 'damaged']);
}));

it('names no more of a chat after thousands of messages than after a few', inFreshWorkspace(async () => {
  const messages = Array.from({ length: 40 }, (_, index) => index);
  const all = messages.flatMap((index) => [`work_${index}`, `run_${index}`]);
  for (const index of messages) {
    await work(`work_${index}`, 'ada', 'chat', { completedAt: index * 10 });
    await upkeep(`run_${index}`, 'ada', `work_${index}`, {
      completedAt: index * 10 + 5,
      ...(index === 12 ? { maintenancePlan: { read: { passedOver: 3 } } } : {}),
      ...(index === 20 ? { state: 'error' } : {}),
      ...(index === 39 ? { state: 'queued' } : {}),
    });
  }
  const isWanted = await dispatchesOfUpkeep('ada', 'chat');
  expect(all.filter(isWanted)).toEqual(['work_12', 'run_12', 'work_20', 'run_20', 'work_38', 'run_38', 'work_39', 'run_39']);
}));

it('follows what is saved', inFreshWorkspace(async () => {
  await someWork();
  const open = () => dispatchesWhere(({ state }) => state === 'open').then(wanted);
  expect(await open()).toEqual(['two', 'damaged']);
  await work('two', 'ada', 'chat_before');
  await work('one', 'ada', 'chat', { state: 'queued' });
  expect(await open()).toEqual(['one', 'damaged']);
}));

it('opens only the work of the agent whose page is shown', inFreshWorkspace(async () => {
  await someWork();
  await dispatchesWhere(() => true);
  const reads = jest.spyOn(fs, 'readFile');
  const folder = path.join(getWorkspaceDbDir(), COLLECTION);
  try {
    await listPersonaFlowDispatches('bob').catch(() => undefined);
    const opened = reads.mock.calls.map(([file]) => String(file)).filter((file) => path.dirname(file) === folder);
    expect(opened.map((file) => path.basename(file, '.json'))).toEqual(['other_persona']);
  } finally {
    reads.mockRestore();
  }
}));
