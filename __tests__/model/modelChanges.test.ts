/**
 * PATCH /api/model/{id}: the page changes one field at a time on the model as it
 * is saved now, and the order of the list decides who answers new chats.
 */
import { modelService } from '@/backend/services/model';
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';
import { changedModel, movedBefore } from '@/shared/types/model/changes';
import { PATCH } from '@/app/api/model/[id]/route';
import { buildDefaultFlujoAgent, DEFAULT_FLUJO_AGENT_ID } from '@/backend/services/flow/defaultAgent';
import { flowService } from '@/backend/services/flow';
import { encryptApiKey } from '@/backend/services/model/encryption';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs, runWithWorkspace } from '@/utils/workspace';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
beforeAll(async () => { privateFixture = await installPrivateProfileFixture(); });
afterAll(async () => { await privateFixture?.restore(); });

const model = (id: string): Model => ({
  id, displayName: id, name: `vendor/${id}`, provider: 'openrouter', adapter: 'openai', ApiKey: `encrypted:${id}`,
  baseUrl: 'https://openrouter.ai/api/v1', description: 'kept',
});

let workspace = '';
let sequence = 0;
const isolated = (task: () => Promise<void>) => () => {
  workspace = `model-changes-${process.pid}-${++sequence}`;
  return runWithWorkspace(workspace, async () => {
    await ensureWorkspaceDirs();
    await saveItem(StorageKey.MODELS, [model('a'), model('b'), model('c')]);
    await task();
  });
};
const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);
const order = async () => (await stored()).map(({ id }) => id);
const patch = (id: string, body: unknown) => PATCH(new Request(`http://localhost/api/model/${id}?workspace=${workspace}`, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}) as never, { params: Promise.resolve({ id }) });

it('changes only the named fields and keeps the key', isolated(async () => {
  const response = await patch('b', { displayName: 'New name', folder: 'Work' });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ displayName: 'New name', ApiKey: MASKED_API_KEY });
  await patch('b', { folder: null, standInId: 'a' });
  expect((await stored())[1]).toEqual({ ...model('b'), displayName: 'New name', standInId: 'a' });
}));

it('keeps two changes made at the same moment', isolated(async () => {
  await Promise.all([patch('b', { displayName: 'New name' }), patch('b', { description: 'new' })]);
  expect((await stored())[1]).toMatchObject({ displayName: 'New name', description: 'new' });
}));

it('changes the key of all that have the same one, wherever it is kept, and of no other', isolated(async () => {
  const claude = async (id: string, ApiKey: string, provider: Model['provider'] = 'claude-subscription'): Promise<Model> =>
    ({ id, displayName: id, name: id, provider, adapter: provider === 'claude-subscription' ? 'claude-cli' : 'anthropic', ApiKey, baseUrl: '' });
  const token = await encryptApiKey('one token');
  const again = await encryptApiKey('one token');
  expect(again).not.toBe(token);
  const others = [
    await claude('other token', await encryptApiKey('another token')), await claude('no token', ''),
    await claude('other service', token, 'anthropic'),
  ];
  await saveItem(StorageKey.MODELS, [await claude('chosen', token), await claude('same', again), ...others]);

  await patch('chosen', { ApiKey: '' });
  expect((await stored()).map(({ ApiKey }) => ApiKey)).toEqual(['', again, ...others.map(({ ApiKey }) => ApiKey)]);

  await saveItem(StorageKey.MODELS, [await claude('chosen', token), await claude('same', again), ...others]);
  expect((await patch('chosen', { ApiKey: '', forSameKey: true })).status).toBe(200);
  expect(await stored()).toEqual([await claude('chosen', ''), await claude('same', ''), ...others]);

  await saveItem(StorageKey.MODELS, [await claude('chosen', token), await claude('same', again), await claude('third', again)]);
  const change = modelService.changeModel.bind(modelService);
  jest.spyOn(modelService, 'changeModel').mockImplementation(async (id, changes) => {
    if (id === 'same') throw new Error('The disk is full.');
    return change(id, changes);
  });
  const answer = await patch('chosen', { ApiKey: '', forSameKey: true });
  expect([answer.status, (await answer.json()).keptOldKey]).toMatchObject([200, { code: 'old-token-kept', values: { names: ['same'] } }]);
  expect((await stored()).map(({ ApiKey }) => ApiKey)).toEqual(['', again, '']);
}));

it('moves an AI, and the FLUJO agent goes on with the one at the top', isolated(async () => {
  const agent = buildDefaultFlujoAgent();
  const usedBy = async () => (await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID))!.nodes.find(node => node.type === 'process')!.data.properties!.boundModel;
  agent.nodes.find(node => node.type === 'process')!.data.properties!.boundModel = 'a';
  await flowService.saveFlow(agent);

  await patch('c', { before: 'a' });
  expect(await order()).toEqual(['c', 'a', 'b']);
  expect(await usedBy()).toBe('c');

  await patch('c', { before: null });
  expect(await order()).toEqual(['a', 'b', 'c']);
  expect(await usedBy()).toBe('a');

  agent.nodes.find(node => node.type === 'process')!.data.properties!.boundModel = 'b';
  await flowService.saveFlow(agent);
  await patch('c', { before: 'b' });
  expect(await usedBy()).toBe('b');

  await patch('c', { before: 'a' });
  expect(await usedBy()).toBe('c');
  agent.nodes.find(node => node.type === 'process')!.data.properties!.boundModel = 'b';
  await flowService.saveFlow(agent);
  await patch('c', { before: 'c' });
  expect(await usedBy()).toBe('c');
}));

it('never gives new chats to an AI that cannot use apps', isolated(async () => {
  await saveItem(StorageKey.MODELS, [model('a'), model('b'), { ...model('pictures'), supportsTools: false }]);
  await flowService.saveFlow(buildDefaultFlujoAgent());
  await patch('pictures', { before: 'a' });
  expect((await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID))!.nodes.find(node => node.type === 'process')!.data.properties!.boundModel).toBe('a');
}));

it('orders the AIs of a policy also while one of them is in the trash', isolated(async () => {
  const policy = (modelIds: string[]): Model => ({ id: 'policy', name: 'policy/first', ApiKey: '', fallbackPolicy: { modelIds } });
  await saveItem(StorageKey.MODELS, [model('a'), model('b'), policy(['deleted', 'a'])]);
  expect((await patch('policy', { fallbackPolicy: { modelIds: ['a', 'deleted', 'b'] } })).status).toBe(200);
  expect((await stored())[2].fallbackPolicy?.modelIds).toEqual(['a', 'deleted', 'b']);
  expect((await patch('policy', { fallbackPolicy: { modelIds: ['a', 'never-there'] } })).status).toBe(400);
}));

it('says what is wrong', isolated(async () => {
  expect((await patch('b', {})).status).toBe(400);
  expect((await patch('nobody', { folder: 'Work' })).status).toBe(404);
  expect((await patch('b', { standInId: 'b' })).status).toBe(400);
}));

it('works on plain values', () => {
  expect(changedModel(model('a'), { id: 'x', folder: 'F', before: 'b' } as never)).toMatchObject({ id: 'a', folder: 'F' });
  expect(changedModel(model('a'), { before: 'b' })).not.toHaveProperty('before');
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  expect(movedBefore(items, 'c', 'b').map(({ id }) => id)).toEqual(['a', 'c', 'b']);
  expect(movedBefore(items, 'a', 'gone').map(({ id }) => id)).toEqual(['b', 'c', 'a']);
  expect(movedBefore(items, 'nobody', 'a')).toEqual(items);
});
