import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { GET as LIST, POST as START } from '@/app/api/backups/route';
import { POST as CHANGE } from '@/app/api/backups/[backupId]/route';
import { GET as DOWNLOAD } from '@/app/api/backups/[backupId]/file/route';
import { listConversationIds, loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { _setConversationLogDirForTests } from '@/backend/execution/flow/conversationLog';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { getSchedulerService } from '@/backend/services/scheduler';
import { listTrash } from '@/backend/services/trash';
import { receiveUpload } from '@/backend/services/uploads';
import type { BackupJob } from '@/shared/types/backup';
import type { Flow } from '@/shared/types/flow';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getWorkspaceDir, renameWorkspace, runWithWorkspace } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';
import { addAndSave, newChat, says } from '../helpers/chatOnDisk';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));

const MINE = 'default-workspace';
const OFFICE = 'office';
const ALL = ['models', 'mcpServers', 'flows', 'automations', 'chatHistory', 'settings', 'globalEnvVars'];

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
beforeEach(async () => {
  data = await useTemporaryDataDir();
  _setConversationLogDirForTests(undefined as never);
  for (const workspace of [MINE, OFFICE]) await fs.mkdir(getWorkspaceDir(workspace), { recursive: true });
  await renameWorkspace(OFFICE, 'Office');
});
afterEach(async () => {
  for (const workspace of [MINE, OFFICE]) await runWithWorkspace(workspace, () => getSchedulerService().setPaused(true));
  await data.restore();
});

const request = (workspace: string, route: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost:4200${route}?workspace=${workspace}`, {
    method, headers: { host: 'localhost:4200', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const params = (backupId: string) => ({ params: Promise.resolve({ backupId }) });
const start = async (workspace: string, body: unknown) => (await (await START(request(workspace, '/api/backups', 'POST', body))).json()).backup as BackupJob;
const change = (workspace: string, id: string, body: unknown) => CHANGE(request(workspace, `/api/backups/${id}`, 'POST', body), params(id));
async function reached(workspace: string, id: string, isThere: (job: BackupJob) => boolean): Promise<BackupJob> {
  let job: BackupJob | undefined;
  await waitUntil(async () => {
    job = ((await (await LIST(request(workspace, '/api/backups'))).json()).backups as BackupJob[]).find(entry => entry.id === id);
    if (job?.state === 'failed') throw new Error(`failed: ${job.error}`);
    return job !== undefined && isThere(job);
  });
  return job!;
}

const agent = (id: string, name: string) => ({ id, name, nodes: [], edges: [] }) as unknown as Flow;
const ai = (id: string, displayName: string, ApiKey = '') => ({ id, name: 'gpt', displayName, ApiKey, baseUrl: 'https://example.com/v1', adapter: 'openai' });

async function fill(what: 'mine' | 'office') {
  await saveItem(StorageKey.MODELS, what === 'mine' ? [ai('ai-1', 'My AI', 'my-key'), ai('ai-2', 'Private AI', 'other-key')] : [ai('ai-1', 'Office AI', 'office-key'), ai('ai-3', 'New AI')]);
  await flowService.restoreFlows(what === 'mine' ? [agent('helper', 'Salary helper'), agent('mine', 'Only mine')] : [agent('helper', 'Office helper'), agent('team', 'Team agent')]);
  await saveItem(StorageKey.GLOBAL_ENV_VARS, what === 'mine' ? { CITY: 'Rome' } : { CITY: 'Berlin', TEAM: 'blue' });
  await addAndSave(newChat('shared'), [says('m-1', what === 'mine' ? 'my words with sk-abcdefghijklmnopqrstuvwxyz123456' : 'office words'), ...(what === 'mine' ? [says('m-2', 'added later')] : [])]);
  await addAndSave(newChat(what === 'mine' ? 'private' : 'team'), [says('m-2')]);
  await addAndSave(newChat(what === 'mine' ? 'elsewhere' : 'goes-on'), [says('m-3')]);
  getConversationStates().clear();
}

async function here() {
  getConversationStates().clear();
  return {
    models: await loadItem<Array<{ id: string; displayName: string; ApiKey: string }>>(StorageKey.MODELS, []).then(all => all.map(({ id, displayName, ApiKey }) => [id, displayName, ApiKey])),
    agents: (await flowService.loadFlows()).map(({ id, name }) => [id, name]).filter(([id]) => ['helper', 'mine', 'team'].includes(id)).toSorted(),
    values: await loadItem(StorageKey.GLOBAL_ENV_VARS, {}),
    chats: (await listConversationIds()).toSorted(),
    words: (await loadConversationFile<{ messages: Array<{ content: string }> }>('shared', { messages: [] })).messages.map(({ content }) => content),
  };
}

async function backupOfOffice(): Promise<string> {
  const { id } = await start(OFFICE, { selections: ALL });
  await reached(OFFICE, id, ({ state }) => state === 'finished');
  const bytes = await (await DOWNLOAD(request(OFFICE, `/api/backups/${id}/file`), params(id))).arrayBuffer();
  const uploadId = randomUUID();
  await runWithWorkspace(MINE, () => receiveUpload(uploadId, new Blob([bytes]).stream()));
  return uploadId;
}

it('says what is in the file and where it comes from, changes nothing until somebody agrees, and puts everything back', async () => {
  await runWithWorkspace(OFFICE, () => fill('office'));
  await runWithWorkspace(MINE, () => fill('mine'));
  const before = await runWithWorkspace(MINE, here);
  const uploadId = await backupOfOffice();

  const { id } = await start(MINE, { selections: ALL, from: { uploadId, fileName: 'office.zip' }, look: true });
  const { preview } = await reached(MINE, id, ({ state }) => state === 'review');
  expect(preview).toMatchObject({ from: { name: OFFICE, title: 'Office' }, isOfAnother: true, madeAt: expect.any(Number) });
  expect(preview!.parts).toEqual(expect.arrayContaining([
    { selection: 'models', inFile: 2, replaced: 1 }, { selection: 'globalEnvVars', inFile: 2, replaced: 1 }, { selection: 'chatHistory', inFile: 3, replaced: 1 },
  ]));
  expect(await runWithWorkspace(MINE, here)).toEqual(before);

  await change(MINE, id, { confirmed: true });
  const restored = await reached(MINE, id, ({ state }) => state === 'finished');
  expect(restored.undoUntil).toBeGreaterThan(Date.now());
  const mixed = await runWithWorkspace(MINE, here);
  expect(mixed.words).toEqual(['office words']);
  expect(mixed.chats).toEqual(['elsewhere', 'goes-on', 'private', 'shared', 'team']);
  expect(mixed.agents).toContainEqual(['helper', 'Office helper']);

  await runWithWorkspace(MINE, async () => {
    const chat = { ...newChat('goes-on'), updatedAt: Date.now() + 1000 };
    await addAndSave(chat, [says('m-3'), says('m-4', 'and on')]);
    getConversationStates().clear();
  });
  await change(MINE, id, { undo: true });
  expect(await reached(MINE, id, ({ state, undone }) => state === 'finished' && undone !== undefined)).toMatchObject({ undone: { keptChats: 1 } });
  expect(await runWithWorkspace(MINE, here)).toEqual({ ...before, chats: ['elsewhere', 'goes-on', 'private', 'shared'] });
  expect((await runWithWorkspace(MINE, () => listTrash())).map(({ itemId }) => itemId)).toEqual(expect.arrayContaining(['team', 'ai-3']));

  await change(MINE, id, { undo: true });
  await change(MINE, id, {});
  expect((await runWithWorkspace(MINE, here)).chats).toEqual(['elsewhere', 'goes-on', 'private', 'shared']);
});

it('finds an app that got another name after the restore, and so do its agents', async () => {
  const save = async (folder: string) => {
    await saveItem(StorageKey.MCP_SERVERS, { mail: { transport: 'streamable', serverUrl: 'https://mail.example.com/mcp', disabled: true, folder } });
    await flowService.restoreFlows([{ ...agent('helper', folder), nodes: [{ id: 'app', type: 'mcp', position: { x: 0, y: 0 }, data: { label: folder, type: 'mcp', properties: { boundServer: 'mail' } } }] } as unknown as Flow]);
  };
  await runWithWorkspace(OFFICE, () => save('Office'));
  await runWithWorkspace(MINE, () => save('Mine'));
  const uploadId = await backupOfOffice();
  const { id } = await start(MINE, { selections: ['mcpServers', 'flows'], from: { uploadId, fileName: 'office.zip' } });
  await reached(MINE, id, ({ state }) => state === 'finished');

  await runWithWorkspace(MINE, () => mcpService.updateServerConfig('mail', { name: 'post' }));
  await change(MINE, id, { undo: true });
  await reached(MINE, id, ({ state, undone }) => state === 'finished' && undone !== undefined);

  await runWithWorkspace(MINE, async () => {
    const apps = await loadItem<Record<string, { folder?: string }>>(StorageKey.MCP_SERVERS, {});
    expect(apps.mail).toBeUndefined();
    expect(apps.post.folder).toBe('Mine');
    const helper = (await flowService.loadFlows()).find(flow => flow.id === 'helper')!;
    expect(helper.name).toBe('Mine');
    expect(helper.nodes[0].data.properties?.boundServer).toBe('post');
  });
});
