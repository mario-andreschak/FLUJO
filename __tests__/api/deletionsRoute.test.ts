/** @jest-environment node */
import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/deletions/route';
import { POST as UNDO } from '@/app/api/deletions/[id]/undo/route';
import { PATCH as changeAgent } from '@/app/api/flow/[id]/route';
import { PUT as changeApp } from '@/app/api/mcp/servers/[name]/route';
import { POST as addApp } from '@/app/api/mcp/servers/route';
import { PATCH as changeAi } from '@/app/api/model/[id]/route';
import { PATCH as changeAutomation } from '@/app/api/planned-executions/[id]/route';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { onceItIsBack } from '@/backend/services/trash/comingBack';
import { deletionSoon, undoDeletion } from '@/backend/services/trash/deletions';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { deleteTrashItemForGood } from '@/backend/services/trash';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { ThingToDelete } from '@/shared/types/deletion';
import { flowApiName } from '@/shared/types/flow/apiName';
import { useTemporaryDataDir } from '../accounts/helpers';

jest.mock('@/backend/services/enduringAgents/runtimeLock', () => {
  const actual = jest.requireActual('@/backend/services/enduringAgents/runtimeLock');
  return { ...actual, withWorkspaceRuntimeLock: jest.fn(actual.withWorkspaceRuntimeLock) };
});

jest.mock('@/backend/services/trash/comingBack', () => ({
  onceItIsBack: jest.fn(jest.requireActual('@/backend/services/trash/comingBack').onceItIsBack),
}));

const request = (method: string, body?: unknown) => new NextRequest('http://localhost/api/deletions', {
  method, headers: { host: 'localhost', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const remove = async (body: unknown) => {
  const response = await POST(request('POST', body));
  return { status: response.status, json: await response.json() };
};
const undo = async (id: string) => (await UNDO(request('POST', {}), { params: Promise.resolve({ id }) })).json();

let restore: () => Promise<void>;
beforeEach(async () => {
  const folder = await useTemporaryDataDir();
  restore = folder.restore;
  await fs.mkdir(path.join(folder.dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
});
afterEach(() => restore());

const ais = async () => (await modelService.loadModels()).map(({ name }) => name).sort();
const automations = async () => (await getSchedulerService().list()).map(({ execution }) => execution.name).sort();

it('deletes things of several kinds in one request, leaves out what it does not know, and brings all of them back', async () => {
  for (const name of ['one', 'two']) await modelService.addModel({ id: `ai-${name}`, name, displayName: name, ApiKey: '', baseUrl: 'http://127.0.0.1:1/v1', provider: 'openai' } as never);
  const { execution } = await getSchedulerService().create({
    name: 'Morning', enabled: false, flowId: 'flow-1', prompt: 'Go', trigger: { type: 'webhook', token: 'token-of-the-morning' },
  });
  const things: ThingToDelete[] = [
    { kind: 'ai', id: 'ai-one', name: 'one' }, { kind: 'ai', id: 'ai-gone', name: 'gone' }, { kind: 'automation', id: execution!.id, name: 'Morning' },
  ];
  const { status, json } = await remove({ id: 'several', things: [...things, { kind: 'machine', id: 'm', name: 'M' }, null] });
  expect([status, json.isDone, json.deleted.length]).toEqual([200, true, 2]);
  expect(json.kept.map(({ id }: { id: string }) => id)).toEqual(['m', 'undefined']);
  expect([await ais(), await automations()]).toEqual([['two'], []]);
  expect(await (await GET(new Request('http://localhost:4200/api/deletions'))).json()).toEqual([]);

  expect((await undo('several')).undo).toEqual({ done: 2, isDone: true, failed: [] });
  expect([await ais(), await automations()]).toEqual([['one', 'two'], ['Morning']]);
});

it('names the reason why something could not come back', async () => {
  await modelService.addModel({ id: 'ai-one', name: 'one', displayName: 'one', ApiKey: '', baseUrl: 'http://127.0.0.1:1/v1', provider: 'openai' } as never);
  const { json } = await remove({ id: 'emptied', things: [{ kind: 'ai', id: 'ai-one', name: 'one' }] });
  await deleteTrashItemForGood(json.deleted[0].trashId);
  expect((await undo('emptied')).undo.failed).toEqual([{ error: expect.any(String), code: 'trash-gone' }]);
});

it('says so when it is not told what to delete', async () => {
  for (const body of [{}, { id: 'a' }, { things: [] }, { id: '../x', things: [] }]) expect((await remove(body)).status).toBe(400);
  expect((await UNDO(request('POST', {}), { params: Promise.resolve({ id: '../x' }) })).status).toBe(400);
});

it('deletes many agents in few turns of their lock, and each comes back once under a name of its own for programs', async () => {
  const ids = Array.from({ length: 100 }, (_, index) => `agent-${index}`);
  for (const id of ids) expect(await flowService.saveFlow({ id, name: 'Helper', nodes: [], edges: [] })).toMatchObject({ success: true });
  const known = async () => new Map((await flowService.loadFlows()).map((flow) => [flow.id, flowApiName(flow)]));
  const turns = jest.mocked(withWorkspaceRuntimeLock).mockClear();

  const { json } = await remove({ id: 'many', things: ids.map((id) => ({ kind: 'agent', id, name: 'Helper' })) });
  expect(json.kept).toEqual([]);
  for (;;) if ((await deletionSoon('many')).isDone) break;
  expect((await known()).size).toBe(0);
  expect(turns.mock.calls.length).toBeLessThan(10);

  await flowService.saveFlow({ id: 'newer', name: 'Helper', nodes: [], edges: [] });
  await undo('many');
  for (;;) if ((await deletionSoon('many')).undo!.isDone) break;
  const after = await known();
  expect([after.size, new Set(after.values()).size]).toEqual([101, 101]);
});

const AI = { id: 'ai-one', name: 'one', displayName: 'one', ApiKey: '', baseUrl: 'http://127.0.0.1:1/v1', provider: 'openai' };
const of = (id: string) => ({ params: Promise.resolve({ id }) });

it.each<[ThingToDelete['kind'], () => Promise<string>, (id: string) => Promise<Response>]>([
  ['ai', async () => { await modelService.addModel(AI as never); return AI.id; }, id => changeAi(request('PATCH', { displayName: 'Mine' }), of(id))],
  ['agent', async () => { await flowService.saveFlow({ id: 'helper', name: 'Helper', nodes: [], edges: [] }); return 'helper'; },
    id => changeAgent(request('PATCH', { favorite: true }), of(id))],
  ['automation', async () => (await getSchedulerService().create({
    name: 'Morning', enabled: false, flowId: 'flow-1', prompt: 'Go', trigger: { type: 'webhook', token: 'token-of-the-morning' },
  })).execution!.id, id => changeAutomation(request('PATCH', { name: 'Evening' }), of(id))],
  ['app', async () => {
    await addApp(request('POST', { name: 'Mail', transport: 'stdio', command: 'no-such-program', args: [], env: {}, disabled: true }));
    return 'Mail';
  }, name => changeApp(request('PUT', { name: 'Mail at home' }), { params: Promise.resolve({ name }) })],
])('saves a change to this %s while Undo still brings it back', async (kind, add, change) => {
  const id = await add();
  expect((await remove({ id: 'slow', things: [{ kind, id, name: id }] })).json.deleted).toHaveLength(1);
  const { onceItIsBack: wait } = jest.requireActual<{ onceItIsBack: typeof onceItIsBack }>('@/backend/services/trash/comingBack');
  const isAskedFor = new Promise<void>((resolve) => {
    jest.mocked(onceItIsBack).mockImplementationOnce((...thing) => {
      resolve();
      return wait(...thing);
    });
  });
  await undoDeletion('slow', {
    remove: async () => ({}),
    restore: async (trashId) => {
      await isAskedFor;
      await restoreDeletedEntity(trashId);
      return undefined;
    },
    agentsTogether: work => work(),
  });
  await wait(kind, 'another one');
  expect((await change(id)).status).toBe(200);
});
