import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import type { Flow } from '@/shared/types/flow';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { clearFlowCache: jest.fn() } }));
const chats = new Map<string, Partial<ConversationSummary>>();
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  openConversationIndex: async () => ({ ids: () => chats.keys(), get: (id: string) => chats.get(id) }),
}));

import { flowService } from '@/backend/services/flow';
import { saveFlowEdit } from '@/backend/services/flow/flowEdits';

let folder: string;
const earlier = process.env.FLUJO_DATA_DIR;

beforeAll(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-flow-edits-'));
  process.env.FLUJO_DATA_DIR = folder;
});
afterAll(async () => {
  if (earlier === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = earlier;
  await fs.rm(folder, { recursive: true, force: true });
});
beforeEach(() => chats.clear());

const withText = (flow: Flow, text: string): Flow => ({
  ...flow, nodes: flow.nodes.map(node => ({ ...node, data: { ...node.data, properties: { promptTemplate: text } } })),
});

async function savedAgent(id: string): Promise<Flow> {
  const flow: Flow = {
    id, name: id, edges: [],
    nodes: [{ id: 'step', type: 'process', position: { x: 0, y: 0 }, data: { label: 'Step', type: 'process', properties: { promptTemplate: 'first' } } }],
  };
  expect(await flowService.saveFlow(flow)).toMatchObject({ success: true });
  return structuredClone(flow);
}

async function edit(base: Flow, text: string): Promise<Flow> {
  const outcome = await saveFlowEdit(base.id, { base, mine: withText(base, text) }, null);
  if (outcome.status !== 'saved') throw new Error(outcome.status);
  return structuredClone(outcome.flow);
}

const versionTexts = async (id: string) => Promise.all((await flowService.listFlowVersions(id)).map(async ({ versionId }) =>
  (await flowService.getFlowVersion(id, versionId))?.flow.nodes[0].data.properties?.promptTemplate));

it('keeps the agent as it was before the first change, and not every pause while typing', async () => {
  let flow = await savedAgent('typing');
  for (const text of ['w', 'wr', 'write']) flow = await edit(flow, text);
  expect(await versionTexts('typing')).toEqual(['first']);
});

it('keeps a version of what was tried or used', async () => {
  let flow = await edit(await savedAgent('tried'), 'tried text');
  chats.set('chat', { flowId: 'tried', createdAt: flow.updatedAt! + 1, updatedAt: flow.updatedAt! + 1 });
  flow = await edit(flow, 'after the try');
  chats.clear();
  await edit(flow, 'still typing');
  expect(await versionTexts('tried')).toEqual(['tried text', 'first']);
});

it('does not take a chat that began earlier and still works for a new use', async () => {
  const flow = await edit(await savedAgent('works'), 'now');
  chats.set('chat', { flowId: 'works', createdAt: 1, lastUserMessageAt: 2, updatedAt: Date.now() + 60_000 });
  await edit(flow, 'later');
  expect(await versionTexts('works')).toEqual(['first']);
});

it('keeps the text somebody else wrote into the same field', async () => {
  const base = await savedAgent('both');
  await edit(base, 'theirs');
  const mine = await edit(base, 'mine');
  expect(mine.nodes[0].data.properties?.promptTemplate).toBe('mine');
  expect(await versionTexts('both')).toEqual(['theirs', 'first']);
});

it('leaves the star, the folder and the owner as they are saved', async () => {
  const base = await savedAgent('labels');
  await flowService.updateStoredFlow('labels', flow => ({ ...flow, favorite: true, folder: 'Office' }));
  const outcome = await saveFlowEdit('labels', { base, mine: { ...withText(base, 'x'), folder: 'Home', personaOwnership: { personaId: 'p' } } }, null);
  expect(outcome).toMatchObject({ status: 'saved', flow: { favorite: true, folder: 'Office' } });
  expect(outcome.status === 'saved' && outcome.flow.personaOwnership).toBeFalsy();
  expect(await versionTexts('labels')).toEqual(['first']);
});

it('says when the agent is gone', async () => {
  const flow = { id: 'nobody', name: 'x', nodes: [], edges: [] };
  expect(await saveFlowEdit('nobody', { base: flow, mine: flow }, null)).toEqual({ status: 'not-found' });
});
