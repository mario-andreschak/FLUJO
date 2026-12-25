import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { POST as makeBackup } from '@/app/api/backup/route';
import { POST as bringBack } from '@/app/api/restore/route';
import { migrateShippedMcpServers } from '@/backend/services/mcp/shippedServerMigration';
import { SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { encryptApiKey } from '@/backend/services/model/encryption';
import { putInTrash } from '@/backend/services/trash';
import { ORDINARY_BACKUP_SELECTIONS } from '@/backend/services/workspace/backupExport';
import type { RestoreResponse } from '@/shared/types/backup';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir, getWorkspaceDir, runWithWorkspace } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));
jest.mock('@/backend/services/model/subscriptionDetection', () => ({ detectSubscriptions: async () => [
  { provider: 'codex', found: false, ready: false }, { provider: 'claude-subscription', found: true, ready: true },
] }));

const HERE = 'default-workspace';
const EMPTY = 'other-computer';
const BUILT_IN = SHIPPED_MCP_SERVERS.map(({ defaultName }) => defaultName);
type Stored = Record<string, Record<string, unknown>>;

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
beforeEach(async () => {
  data = await useTemporaryDataDir();
  for (const workspace of [HERE, EMPTY]) {
    await fs.mkdir(getWorkspaceDir(workspace), { recursive: true });
    await runWithWorkspace(workspace, migrateShippedMcpServers);
  }
});
afterEach(() => data.restore());

const at = (route: string, workspace: string) => `http://localhost:4200${route}?workspace=${workspace}`;
async function backup(): Promise<ArrayBuffer> {
  const response = await makeBackup(new NextRequest(at('/api/backup', HERE), {
    method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify({ selections: ORDINARY_BACKUP_SELECTIONS }),
  }));
  expect(response.status).toBe(200);
  return response.arrayBuffer();
}
async function restore(file: ArrayBuffer, workspace: string): Promise<RestoreResponse> {
  const form = new FormData();
  form.set('file', new Blob([file]), 'backup.zip');
  form.set('selections', JSON.stringify(ORDINARY_BACKUP_SELECTIONS));
  return (await bringBack(new NextRequest(at('/api/restore', workspace), { method: 'POST', headers: { host: 'localhost:4200' }, body: form }))).json();
}
const models = (workspace: string) => runWithWorkspace(workspace, () => loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []));
const apps = (workspace: string) => runWithWorkspace(workspace, () => loadItem<Stored>(StorageKey.MCP_SERVERS, {}));

const secret = (value: string) => ({ value, metadata: { isSecret: true } });
const plain = (value: string) => ({ value, metadata: { isSecret: false } });
const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef';

/** The workspace of somebody who has used FLUJO for a while. */
const use = () => runWithWorkspace(HERE, async () => {
  const key = await encryptApiKey(KEY);
  await saveItem(StorageKey.MODELS, [
    { id: 'router', name: 'openai/gpt-5', displayName: 'GPT', provider: 'openrouter', ApiKey: key, baseUrl: 'https://openrouter.ai/api/v1' },
    { id: 'home', name: 'qwen', displayName: 'At home', provider: 'ollama', ApiKey: '', baseUrl: 'http://192.168.1.20:11434/v1' },
    { id: 'shared', name: 'mistral-large', provider: 'mistral', ApiKey: '${global:MISTRAL}', baseUrl: 'https://api.mistral.ai/v1' },
  ]);
  await saveItem(StorageKey.GLOBAL_ENV_VARS, { MISTRAL: secret(key) });
  await saveItem(StorageKey.MCP_SERVERS, {
    ...await loadItem<Stored>(StorageKey.MCP_SERVERS, {}),
    github: {
      transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], disabled: false, rootPath: '', folder: 'Work',
      env: { GITHUB_TOKEN: secret(key), GITHUB_HOST: plain('github.example.com') }, source: { type: 'marketplace', id: 'io.github/github' },
    },
    notes: {
      transport: 'streamable', serverUrl: 'https://notes.example/mcp', disabled: false, rootPath: '',
      oauthTokens: { format: 'flujo-oauth-v1', ciphertext: 'v2:tokens' },
    },
    odd: { transport: 'stdio', command: 'odd-tool', args: ['--password=hunter2', 'serve'], disabled: false, rootPath: '' },
    door: { transport: 'streamable', serverUrl: `https://door.example/mcp/${KEY}`, disabled: false, rootPath: '' },
  });
  await saveItem(StorageKey.RUN_RESOURCE_SETTINGS, { keep: 30, storage: { days: 7 } });
});

it('holds the addresses of AIs and the start of apps, and none of their keys', async () => {
  await use();
  const zip = await JSZip.loadAsync(await backup());
  const text = async (key: StorageKey) => zip.file(`storage/${key}.json`)!.async('string');
  const all = await text(StorageKey.MODELS) + await text(StorageKey.MCP_SERVERS) + await text(StorageKey.GLOBAL_ENV_VARS);
  expect(all).not.toMatch(/encrypted:|sk-or|hunter2|v2:/);
  expect(all).not.toContain(getWorkspaceDataDir().replaceAll('\\', '\\\\'));
  expect(JSON.parse(await text(StorageKey.MODELS))).toMatchObject([
    { baseUrl: 'https://openrouter.ai/api/v1' }, { baseUrl: 'http://192.168.1.20:11434/v1' }, { ApiKey: '${global:MISTRAL}' },
  ]);
  const saved = JSON.parse(await text(StorageKey.MCP_SERVERS));
  expect(saved.github).toMatchObject({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_HOST: plain('github.example.com') }, requiredValues: ['GITHUB_TOKEN'] });
  expect(saved.notes).toMatchObject({ serverUrl: 'https://notes.example/mcp', signedIn: true });
  for (const [app, field] of [['odd', 'command'], ['odd', 'args'], ['door', 'serverUrl'], ['bash', 'command'], ['bash', 'cwd']]) expect(saved[app]).not.toHaveProperty(field);
});

it('changes nothing that works when it comes back where it was made', async () => {
  await use();
  const [aisBefore, appsBefore] = [await models(HERE), await apps(HERE)];
  const answer = await restore(await backup(), HERE);
  expect(answer).toMatchObject({ status: 'complete', leftOut: [] });
  expect(answer.stillNeeded).toBeUndefined();
  expect(await models(HERE)).toEqual(aisBefore.map(model => expect.objectContaining(model)));
  expect(await apps(HERE)).toEqual(appsBefore);
  expect(await runWithWorkspace(HERE, () => loadItem(StorageKey.GLOBAL_ENV_VARS, {}))).toMatchObject({ MISTRAL: { value: expect.stringMatching(/^encrypted:/) } });
});

it('says in an empty FLUJO what each AI and app needs, and starts the built-in ones', async () => {
  await use();
  const answer = await restore(await backup(), EMPTY);
  expect(answer.status).toBe('complete');
  expect(answer.stillNeeded).toEqual([
    { selection: 'models', name: 'GPT', what: 'key' },
    { selection: 'mcpServers', name: 'github', what: 'key' },
    { selection: 'mcpServers', name: 'notes', what: 'sign-in' },
    { selection: 'mcpServers', name: 'odd', what: 'start' },
    { selection: 'mcpServers', name: 'door', what: 'address' },
    { selection: 'globalEnvVars', name: 'MISTRAL', what: 'key' },
  ]);
  expect(await models(EMPTY)).toMatchObject([
    { id: 'router', ApiKey: '', baseUrl: 'https://openrouter.ai/api/v1' }, { id: 'home', baseUrl: 'http://192.168.1.20:11434/v1' }, { id: 'shared', ApiKey: '${global:MISTRAL}' },
  ]);
  const there = await apps(EMPTY);
  expect(there.github).toMatchObject({ command: 'npx', folder: 'Work', env: { GITHUB_HOST: plain('github.example.com') } });
  for (const name of BUILT_IN) expect(there[name]).toMatchObject({ command: 'node', args: ['./dist/index.js'], env: { FLUJO_WORKSPACE: EMPTY } });
});

it('puts back what was changed and deleted, and leaves what was added', async () => {
  await use();
  const file = await backup();
  await runWithWorkspace(HERE, async () => {
    const [router, home, shared] = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
    await putInTrash({ kind: 'model', itemId: 'home', label: 'At home', payload: { model: { ...home, ApiKey: 'encrypted:of-home' }, position: 1 } });
    const other = { id: 'other', name: 'other', provider: 'openai', ApiKey: 'encrypted:other', baseUrl: 'https://api.openai.com/v1' };
    await saveItem(StorageKey.MODELS, [{ ...router, displayName: 'Renamed' }, { ...shared, provider: 'openai', ApiKey: 'encrypted:moved', baseUrl: 'https://api.openai.com/v1' }, other]);
    const { github, bash: _bash, ...rest } = await loadItem<Stored>(StorageKey.MCP_SERVERS, {});
    void _bash;
    await saveItem(StorageKey.MCP_SERVERS, { ...rest, github: { ...github, folder: 'Elsewhere', args: ['-y', 'newer'] }, added: { transport: 'stdio', command: 'added', args: [] } });
    await saveItem(StorageKey.RUN_RESOURCE_SETTINGS, { keep: 5, storage: { days: 9, apiKey: 'here' } });
  });
  const before = await apps(HERE);
  const answer = await restore(file, HERE);
  expect(answer.stillNeeded).toBeUndefined();
  expect(await models(HERE)).toMatchObject([
    { id: 'router', displayName: 'GPT', ApiKey: expect.stringMatching(/^encrypted:/), baseUrl: 'https://openrouter.ai/api/v1' },
    { id: 'home', ApiKey: 'encrypted:of-home', baseUrl: 'http://192.168.1.20:11434/v1' },
    { id: 'shared', provider: 'openai', ApiKey: 'encrypted:moved' },
    { id: 'other', ApiKey: 'encrypted:other' },
  ]);
  const after = await apps(HERE);
  expect(after.github).toEqual({ ...before.github, folder: 'Work' });
  expect(after.added).toEqual(before.added);
  expect(after.bash).toMatchObject({ command: 'node', cwd: path.join('mcp-servers', 'bash') });
  expect(await runWithWorkspace(HERE, () => loadItem(StorageKey.RUN_RESOURCE_SETTINGS, {}))).toEqual({ keep: 30, storage: { days: 7, apiKey: 'here' } });
});

/** What FLUJO 3.51.4 and older put into a backup. */
const olderBackup = async () => {
  const zip = new JSZip();
  zip.file('backup-info.json', JSON.stringify({ version: '1.2', timestamp: new Date().toISOString(), selections: ['models', 'mcpServers'] }));
  zip.file(`storage/${StorageKey.MODELS}.json`, JSON.stringify([
    { id: 'router', name: 'openai/gpt-5', displayName: 'GPT', provider: 'openrouter' }, { id: 'home', name: 'qwen', displayName: 'At home', provider: 'ollama' },
  ]));
  const thin = (transport: string) => ({ transport, folder: 'Work', disabled: false });
  zip.file(`storage/${StorageKey.MCP_SERVERS}.json`, JSON.stringify({ ...Object.fromEntries(BUILT_IN.map(name => [name, thin('stdio')])), github: thin('stdio'), notes: thin('streamable') }));
  return zip.generateAsync({ type: 'arraybuffer' });
};

it('brings an older backup back without taking a key, an address or a start away', async () => {
  await use();
  const [aisBefore, appsBefore] = [await models(HERE), await apps(HERE)];
  expect((await restore(await olderBackup(), HERE)).stillNeeded).toBeUndefined();
  expect(await models(HERE)).toEqual(aisBefore.map(model => expect.objectContaining(model)));
  expect(await apps(HERE)).toEqual(Object.fromEntries(Object.entries(appsBefore).map(([name, app]) =>
    [name, [...BUILT_IN, 'github', 'notes'].includes(name) ? { ...app, folder: 'Work' } : app])));

  expect((await restore(await olderBackup(), EMPTY)).stillNeeded).toEqual([
    { selection: 'models', name: 'GPT', what: 'key' }, { selection: 'models', name: 'At home', what: 'address' },
    { selection: 'mcpServers', name: 'github', what: 'start' }, { selection: 'mcpServers', name: 'notes', what: 'address' },
  ]);
  expect((await models(EMPTY))[0].baseUrl).toBe('https://openrouter.ai/api/v1');
  expect((await apps(EMPTY)).bash).toMatchObject({ command: 'node', folder: 'Work' });
});

it('gives the built-in apps back at the next start to somebody who lost them this way', async () => {
  await runWithWorkspace(EMPTY, async () => {
    const thin = Object.fromEntries(BUILT_IN.map(name => [name, { transport: 'stdio', favorite: true, disabled: name === 'browser' }]));
    await saveItem(StorageKey.MCP_SERVERS, { ...thin, mine: { transport: 'stdio', disabled: false } });
    await migrateShippedMcpServers();
    const there = await loadItem<Stored>(StorageKey.MCP_SERVERS, {});
    for (const name of BUILT_IN) expect(there[name]).toMatchObject({ command: 'node', favorite: true, disabled: name === 'browser', source: { type: 'marketplace' } });
    expect(there.mine).toEqual({ transport: 'stdio', disabled: false });

    const { bash, ...others } = there;
    await saveItem(StorageKey.MCP_SERVERS, { ...others, Terminal: bash, bash: { transport: 'stdio', disabled: false } });
    await migrateShippedMcpServers();
    expect((await loadItem<Stored>(StorageKey.MCP_SERVERS, {})).bash).toEqual({ transport: 'stdio', disabled: false });
  });
});
