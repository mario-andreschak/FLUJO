import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { POST as makeBackup } from '@/app/api/backup/route';
import { POST as bringBack } from '@/app/api/restore/route';
import { migrateShippedMcpServers } from '@/backend/services/mcp/shippedServerMigration';
import { SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { admitCatalogModel } from '@/backend/services/model/catalogAdmission';
import { decryptApiKey, encryptApiKey } from '@/backend/services/model/encryption';
import { placeOfModel } from '@/backend/services/sharedValues/places';
import { ANY_KEY } from '@/shared/types/model/connection';
import { putInTrash } from '@/backend/services/trash';
import { ORDINARY_BACKUP_SELECTIONS } from '@/backend/services/workspace/backupExport';
import type { RestoreResponse } from '@/shared/types/backup';
import { StorageKey } from '@/shared/types/storage';
import { authenticate, initializeEncryption } from '@/utils/encryption/secure';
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
async function restore(file: ArrayBuffer, workspace: string, selections: readonly string[] = ORDINARY_BACKUP_SELECTIONS): Promise<RestoreResponse> {
  const form = new FormData();
  form.set('file', new Blob([file]), 'backup.zip');
  form.set('selections', JSON.stringify(selections));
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

it('holds no key that is part of an address or of what starts an app, whatever the key looks like', async () => {
  const hex = () => randomBytes(16).toString('hex');
  const digits = () => hex().replace(/[a-f]/g, letter => String(parseInt(letter, 16) - 9));
  const kinds = [
    [digits, (key: string) => ({ transport: 'streamable', serverUrl: `https://mcp.example/fc-${key}/mcp` })],
    [digits, (key: string) => ({ transport: 'stdio', command: 'mail', args: ['serve', key] })],
    [hex, (key: string) => ({ transport: 'streamable', serverUrl: `https://mcp.firecrawl.dev/fc-${key}/v2/mcp` })],
    [randomUUID, (key: string) => ({ transport: 'streamable', serverUrl: `https://mcp.example/${key}/sse` })],
    [hex, (key: string) => ({ transport: 'streamable', serverUrl: `https://mcp.example/#${key}` })],
    [() => randomBytes(24).toString('base64'), (key: string) => ({ transport: 'stdio', command: 'npx', args: ['mcp-remote', 'https://mcp.example', '--header', `Authorization: Basic ${key}`] })],
    [hex, (key: string) => ({ transport: 'stdio', command: 'mail', args: ['serve', key] })],
    [() => randomBytes(15).toString('hex').toUpperCase(), (key: string) => ({ transport: 'streamable', serverUrl: 'http://127.0.0.1:8080/mcp', launch: { command: 'mail', args: [key] } })],
    [() => `ghp_${randomBytes(27).toString('hex').slice(0, 36)}`, (key: string) => ({
      transport: 'stdio', command: 'node', args: ['index.js'], _installCommand: `git clone https://${key}@github.com/me/private.git && npm ci`, _buildCommand: `curl -H "X-Api-Key: ${key}" https://files.example`,
    })],
  ] as const;
  const keys: string[] = [];
  const made = kinds.flatMap(([makeKey, appWith]) => Array.from({ length: 200 }, () => {
    const key = makeKey();
    keys.push(key);
    return appWith(key);
  }));
  const harmless = {
    remote: { transport: 'stdio', command: 'npx', args: ['mcp-remote', 'https://mcp.example', '--header', 'Authorization:${AUTH_HEADER}', '--header', 'X-Api-Key: ${global:MAIL}'] },
    image: { transport: 'stdio', command: 'docker', args: ['run', '-i', `mcp/time@sha256:${hex()}${hex()}`] },
    commit: { transport: 'stdio', command: 'uvx', args: ['--from', `git+https://github.com/acme/mail@${hex()}abcdef12`, 'mail'] },
    folder: { transport: 'stdio', command: 'node', args: ['C:\\Users\\Ada\\MyNotesOf2025AndLater\\modelcontextprotocol\\index.js'], _installCommand: 'npm ci && npm run build' },
  };
  await runWithWorkspace(HERE, async () => {
    await saveItem(StorageKey.MCP_SERVERS, { ...Object.fromEntries(made.map((app, index) => [`app-${index}`, app])), ...harmless });
    await saveItem(StorageKey.MODELS, Array.from({ length: 200 }, (_, index) => {
      const key = hex();
      keys.push(key);
      return { id: `ai-${index}`, name: 'ai', provider: 'openai', ApiKey: '', baseUrl: `https://ai.example/${key}/v1` };
    }));
  });
  const zip = await JSZip.loadAsync(await backup());
  const [ais, apps] = await Promise.all([StorageKey.MODELS, StorageKey.MCP_SERVERS].map(key => zip.file(`storage/${key}.json`)!.async('string')));
  expect(keys.filter(key => (ais + apps).includes(key))).toEqual([]);
  expect(JSON.parse(apps)).toMatchObject(harmless);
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

it('asks an AI on the own computer or network again without a key, and no AI of a service', async () => {
  await use();
  await restore(await backup(), EMPTY);
  const keyOf = (id: string) => runWithWorkspace(EMPTY, async () => {
    const { model } = await admitCatalogModel(id);
    expect((await modelService.getModel(id))?.ApiKey).toBe(model.ApiKey);
    return modelService.resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model));
  });
  expect(await keyOf('home')).toBeTruthy();
  expect(await keyOf('router')).toBeNull();
});

it('names a home-network AI that lost a real key, but not one that accepted any key', async () => {
  await runWithWorkspace(HERE, async () => saveItem(StorageKey.MODELS, [
    { id: 'secured-lan', name: 'secured', displayName: 'Secured at home', provider: 'openai', ApiKey: await encryptApiKey(KEY), baseUrl: 'http://192.168.1.30:8000/v1' },
    { id: 'open-lan', name: 'open', displayName: 'Open at home', provider: 'openai', ApiKey: await encryptApiKey(ANY_KEY), baseUrl: 'http://192.168.1.31:8000/v1' },
  ]));

  const answer = await restore(await backup(), EMPTY, ['models']);
  expect(answer.stillNeeded).toEqual([{ selection: 'models', name: 'Secured at home', what: 'key' }]);
  const restored = await models(EMPTY);
  expect(restored).toMatchObject([
    { id: 'secured-lan', ApiKey: '' }, { id: 'open-lan', ApiKey: '' },
  ]);
  for (const model of restored) expect(model).not.toHaveProperty('keyWasSet');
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

describe('a backup of an older FLUJO that holds the keys, behind a password', () => {
  const WITH_KEY = ['encryptionKey', ...ORDINARY_BACKUP_SELECTIONS];
  beforeEach(async () => {
    await runWithWorkspace(HERE, async () => {
      await initializeEncryption('a password');
      await authenticate('a password');
    });
    await use();
  });
  const file = async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.1', timestamp: new Date().toISOString(), selections: WITH_KEY }));
    for (const key of [StorageKey.ENCRYPTION_KEY, StorageKey.MODELS, StorageKey.MCP_SERVERS, StorageKey.GLOBAL_ENV_VARS]) {
      zip.file(`storage/${key}.json`, JSON.stringify(await runWithWorkspace(HERE, () => loadItem(key, null))));
    }
    return zip.generateAsync({ type: 'arraybuffer' });
  };
  const keysThere = () => runWithWorkspace(EMPTY, async () => {
    const [[router], { github }, { MISTRAL }] = [await models(EMPTY), await apps(EMPTY), await loadItem<Stored>(StorageKey.GLOBAL_ENV_VARS, {})];
    const token = (github.env as Stored).GITHUB_TOKEN;
    return Promise.all([router.ApiKey, token.value, MISTRAL.value].map(key => decryptApiKey(key as string)));
  });
  const needsKey = (answer: RestoreResponse) => answer.stillNeeded?.filter(({ what }) => what === 'key').map(({ name }) => name) ?? [];

  it('brings them back, and they work once the password is entered', async () => {
    expect(needsKey(await restore(await file(), EMPTY, WITH_KEY))).toEqual([]);
    expect(await runWithWorkspace(EMPTY, () => authenticate('a password'))).toBeTruthy();
    expect(await keysThere()).toEqual([KEY, KEY, KEY]);
  });

  it('names what lost its key when nothing here opens them, and gives each back with the key of the file later', async () => {
    const older = await file();
    expect(needsKey(await restore(older, EMPTY))).toEqual(['GPT', 'github', 'MISTRAL']);
    expect(needsKey(await restore(older, EMPTY, WITH_KEY))).toEqual([]);
    await runWithWorkspace(EMPTY, () => authenticate('a password'));
    expect(await keysThere()).toEqual([KEY, KEY, KEY]);
  });
});

it('goes on after an entry that is broken, and names the rest', async () => {
  const zip = await JSZip.loadAsync(await olderBackup());
  for (const [key, broken] of [[StorageKey.MODELS, (list: unknown[]) => [null, ...list]], [StorageKey.MCP_SERVERS, (list: object) => ({ broken: null, ...list })]] as const) {
    const name = `storage/${key}.json`;
    zip.file(name, JSON.stringify(broken(JSON.parse(await zip.file(name)!.async('string')))));
  }
  const answer = await restore(await zip.generateAsync({ type: 'arraybuffer' }), EMPTY);
  expect(answer.selectionResults).toMatchObject({ models: { restored: 1, failed: 1 }, mcpServers: { restored: 1 } });
  expect(answer.stillNeeded?.map(({ name }) => name)).toEqual(['GPT', 'At home', 'github', 'notes']);
});

it('fills only what is empty here, and only where the key belongs', async () => {
  const app = (more: object) => ({ transport: 'stdio', command: 'npx', args: ['mail'], disabled: false, rootPath: '', ...more });
  const older = new JSZip();
  older.file('backup-info.json', JSON.stringify({ version: '1.1', timestamp: new Date().toISOString() }));
  older.file(`storage/${StorageKey.MCP_SERVERS}.json`, JSON.stringify({
    same: app({ env: { KEY: 'then', PLACE: 'then', GONE: 'then' } }), moved: app({ env: { KEY: 'then' } }), startless: app({ env: { KEY: '', PLACE: 'then' } }),
  }));
  older.file(`storage/${StorageKey.MODELS}.json`, JSON.stringify([{ id: 'home', name: 'qwen', provider: 'ollama', baseUrl: 'http://192.168.1.20:11434/v1' }]));
  await runWithWorkspace(EMPTY, async () => {
    await saveItem(StorageKey.MCP_SERVERS, {
      same: app({ env: { KEY: '', PLACE: 'now' } }), moved: app({ args: ['other'], env: { KEY: '' } }), startless: app({ command: undefined, args: undefined, env: { KEY: 'now' } }),
    });
    await saveItem(StorageKey.MODELS, [{ id: 'home', name: 'qwen', provider: 'ollama', ApiKey: '' }]);
  });
  await restore(await older.generateAsync({ type: 'arraybuffer' }), EMPTY);
  expect(await apps(EMPTY)).toMatchObject({
    same: { env: { KEY: 'then', PLACE: 'now' } }, moved: { args: ['other'], env: { KEY: '' } }, startless: { command: 'npx', env: { KEY: 'now', PLACE: 'then' } },
  });
  expect((await apps(EMPTY)).same.env).not.toHaveProperty('GONE');
  expect(await models(EMPTY)).toMatchObject([{ baseUrl: 'http://192.168.1.20:11434/v1' }]);
});

it('brings an app back beside another one that has its name since', async () => {
  const add = (command: string) => mcpService.updateServerConfig('mail', { name: 'mail', transport: 'stdio', command, args: [], disabled: true }, { add: true });
  await runWithWorkspace(HERE, () => add('mail-then'));
  const file = await backup();
  await runWithWorkspace(HERE, async () => {
    const { mail: _mail, ...others } = await apps(HERE);
    void _mail;
    await saveItem(StorageKey.MCP_SERVERS, others);
    await add('mail-now');
  });
  for (let times = 0; times < 2; times += 1) {
    await restore(file, HERE);
    const there = await apps(HERE);
    expect([there.mail.command, there['mail-2'].command, there['mail-3']]).toEqual(['mail-now', 'mail-then', undefined]);
  }
});

it('says which apps have to be installed again, because a backup brings no programs', async () => {
  const github = { type: 'github', repositoryUrl: 'https://github.com/acme/notes' };
  await runWithWorkspace(HERE, async () => {
    const files = path.join(getWorkspaceDataDir(), 'mcp-servers');
    await fs.mkdir(path.join(files, 'mcpb', 'hello'), { recursive: true });
    for (const folder of ['acme-notes', 'acme-mail']) await fs.mkdir(path.join(files, folder), { recursive: true });
    const app = (more: object) => ({ transport: 'stdio', command: 'node', args: ['index.js'], disabled: false, env: {}, ...more });
    await saveItem(StorageKey.MCP_SERVERS, {
      notes: app({ rootPath: 'mcp-servers/acme-notes', source: github }),
      mail: app({ rootPath: path.join(files, 'acme-mail'), args: [path.join(files, 'acme-mail', 'index.js')], env: { MAIL_KEY: secret('mail-key') }, source: github }),
      hello: app({
        rootPath: path.join(files, 'mcpb', 'hello'), args: [path.join(files, 'mcpb', 'hello', 'server.js')], env: { TOKEN: secret('hello-key') },
        source: { type: 'mcpb', bundleName: 'hello', version: '1.0.0', digest: 'a'.repeat(64) },
      }),
      fetched: app({ command: 'npx', args: ['-y', 'fetched'], rootPath: 'mcp-servers/fetched', source: { type: 'registry', registryName: 'io.github/fetched' } }),
    });
  });
  const file = await backup();
  expect((await restore(file, HERE)).stillNeeded).toBeUndefined();
  expect((await restore(file, EMPTY)).stillNeeded).toEqual(['notes', 'mail', 'hello'].map(name => ({ selection: 'mcpServers', name, what: 'files' })));
  const there = await apps(EMPTY);
  expect(there.notes).toMatchObject({ command: 'node', args: ['index.js'], rootPath: 'mcp-servers/acme-notes', source: github });
  expect(there.mail).toMatchObject({ rootPath: 'mcp-servers/acme-mail', source: github });
  expect(there.hello).toEqual({ transport: 'stdio', disabled: false, source: { type: 'mcpb', bundleName: 'hello', version: '1.0.0', digest: 'a'.repeat(64) } });
  expect(JSON.stringify(there)).not.toContain(HERE);
});
