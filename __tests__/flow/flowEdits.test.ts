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
jest.mock('@/backend/services/sharedItems/guard', () => ({ recordChange: async () => undefined }));

import { flowService } from '@/backend/services/flow';
import { saveFlowEdit } from '@/backend/services/flow/flowEdits';
import type { SharedEditor } from '@/backend/services/sharedItems/guard';

let folder: string;
const earlier = process.env.FLUJO_DATA_DIR;

beforeAll(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-flow-edits-'));
  process.env.FLUJO_DATA_DIR = folder;
});
afterAll(async () => {
  if (earlier === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = earlier;
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

const person = (id: string) => ({ user: { id, displayName: `Name of ${id}` } }) as SharedEditor;

async function edit(base: Flow, text: string, editor: SharedEditor | null = null): Promise<Flow> {
  const outcome = await saveFlowEdit(base.id, { base, mine: withText(base, text) }, editor);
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

it('notes in the version who put something else in its place, and where', async () => {
  const base = await savedAgent('replaced-by');
  await edit(base, 'theirs', person('anna'));
  await edit(base, 'mine', person('ben'));
  const [newest, oldest] = await flowService.listFlowVersions('replaced-by');
  expect(newest.replaced).toEqual({ by: 'Name of ben', places: [['nodes', 'step', 'data', 'properties', 'promptTemplate']] });
  expect(oldest.replaced).toBeUndefined();
});

it('keeps what one person wrote when another goes on from there', async () => {
  let flow = await savedAgent('two-people');
  for (const text of ['A', 'Anna']) flow = await edit(flow, text, person('anna'));
  for (const text of ['Anna B', 'Anna Ben']) flow = await edit(flow, text, person('ben'));
  await edit(flow, 'Anna again', person('anna'));
  expect(await versionTexts('two-people')).toEqual(['Anna Ben', 'Anna', 'first']);
});

it('makes no version of every pause while two people write in different places', async () => {
  let anna = await savedAgent('at-once');
  let ben = anna;
  for (const text of ['one', 'one two']) {
    anna = await edit(anna, text, person('anna'));
    const outcome = await saveFlowEdit('at-once', { base: ben, mine: { ...ben, description: text } }, person('ben'));
    if (outcome.status !== 'saved') throw new Error(outcome.status);
    ben = structuredClone(outcome.flow);
  }
  expect(await versionTexts('at-once')).toEqual(['first']);
});

it('keeps what somebody wrote when an older version or an AI takes the place of it', async () => {
  const first = await savedAgent('replaced');
  let flow = first;
  for (const text of ['My', 'My long', 'My long instructions of twenty minutes']) flow = await edit(flow, text);
  const back = await saveFlowEdit('replaced', { base: flow, mine: withText(flow, 'first'), keepsVersion: true }, null);
  if (back.status !== 'saved') throw new Error(back.status);
  await edit(structuredClone(back.flow), 'first and more');
  expect(await versionTexts('replaced')).toEqual(['My long instructions of twenty minutes', 'first']);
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
