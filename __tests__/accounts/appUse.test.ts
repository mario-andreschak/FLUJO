/** Who may use which app, asked at every use and for the person the work is for. */
// The apps here run inside the test, so there is no program whose start could be compared.
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'), assertMcpIsolationDispatch: async () => undefined,
}));

// The person of a request comes from its sign-in, which has tests of its own.
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetFetch: async () => Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'done' }] } }),
}));

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { appForEverybody, openAppForEverybody } from '@/backend/services/accounts/appsForEverybody';
import { runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { MCPService, mcpService } from '@/backend/services/mcp';
import type { AppLease } from '@/backend/services/mcp/appUse';
import { appsForPeople } from '@/backend/services/mcp/appUse';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { addProject, bindChatProject } from '@/backend/services/projects/projectStore';
import { withNewRelayToken } from '@/backend/services/fleet/relayTokens';
import { resolvePromptDynamicReferences } from '@/backend/utils/resolveDynamicReferences';
import type { AccountUser } from '@/shared/types/accounts';
import { MCP_CALL_FOLDERS_CAPABILITY, MCP_OWN_FILES_CAPABILITY } from '@/shared/config/mcpFolderAccess';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { CALL_FOLDERS_CAPABILITIES, OWN_FILES_CAPABILITIES, callFoldersOf, runWithCallFolders } from '../../mcp-servers/shared/src/index';
import { isTouchedFileUri, readTouchedFileResource } from '../../mcp-servers/filesystem/src/resources';
import { filesystemCallTool, filesystemToolDefinitions } from '../../mcp-servers/filesystem/src/tools';
import { NextRequest } from 'next/server';
import { simpleGit } from 'simple-git';
import { PUT } from '@/app/api/mcp/servers/[name]/people/route';
import { ASKING } from './appUses';
import { accountsFixture, ids, people, session } from './fixtures';
import { useTemporaryDataDir } from './helpers';

const WORKSPACE = 'sales-ws';
const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const shipped = (name: string) => createShippedServerConfig(SHIPPED_MCP_SERVERS.find(app => app.defaultName === name)!);
const packageOf = (name: string) => SHIPPED_MCP_SERVERS.find(app => app.defaultName === name)!.packageId;

describe('who may use an app that reaches the whole computer', () => {
  let restore: () => Promise<void>;
  let outside: string;
  let service: MCPService;
  let used: jest.Mock;
  const connected: Client[] = [];

  const here = <T>(task: () => T) => runWithWorkspace(WORKSPACE, task);
  const call = (app: string, tool: string, args: Record<string, unknown> = {}, source: 'host' | 'model' | 'app' = 'host') =>
    here(() => service.callTool(app, tool, args, undefined, undefined, undefined, undefined, source));
  const as = <T>(person: keyof typeof people, task: () => T) => runWithAccountPrincipal(people[person], task);
  const refused = { success: false, statusCode: 403, errorType: 'not-allowed', errorCode: 'APP_NEEDS_RIGHT' };

  /** A running app that answers like FLUJO's own; the file app really reads and writes. */
  async function run(app: string, folders: Record<string, object> = app === 'filesystem' ? OWN_FILES_CAPABILITIES : CALL_FOLDERS_CAPABILITIES) {
    const server = new Server({ name: app, version: '1' }, {
      capabilities: { tools: {}, resources: {}, experimental: folders },
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: app === 'filesystem' ? filesystemToolDefinitions() : [{ name: 'run', inputSchema: { type: 'object' as const } }],
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      used(app, params.name);
      return app === 'filesystem'
        ? runWithCallFolders(callFoldersOf(params._meta), () => filesystemCallTool(params.name, params.arguments ?? {}))
        : { content: [{ type: 'text' as const, text: 'done' }] };
    });
    server.setRequestHandler(ListResourcesRequestSchema, async ({ params }) => {
      used(app, 'list', callFoldersOf(params?._meta).roots);
      return { resources: [] };
    });
    server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
      used(app, 'read');
      if (!isTouchedFileUri(params.uri)) return { contents: [{ uri: params.uri, text: 'text' }] };
      const { data, error } = await runWithCallFolders(callFoldersOf(params._meta), () => readTouchedFileResource(params.uri));
      if (!data) throw new Error(error);
      return { ...data };
    });
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'flujo', version: '1' });
    await Promise.all([client.connect(ours), server.connect(theirs)]);
    connected.push(client);
    here(() => (service as unknown as { clients: Map<string, Client> }).clients.set(app, client));
  }

  const configured = async (...configs: MCPServerConfig[]) => {
    for (const config of configs) await here(() => service.updateServerConfig(config.name, { ...config, disabled: true }, { add: true }));
    for (const config of configs) await here(() => service.updateServerConfig(config.name, { disabled: false }));
  };

  beforeEach(async () => {
    const data = await useTemporaryDataDir();
    restore = data.restore;
    outside = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-outside-'));
    await fs.writeFile(path.join(outside, 'diary.txt'), 'private words');
    process.env.FLUJO_FS_ROOTS = path.parse(outside).root;
    used = jest.fn();
    service = new MCPService();
    jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(() => service.loadServerConfigs());
    jest.spyOn(service, 'connectServer').mockResolvedValue({ success: true });
    await configured(
      shipped('filesystem'), shipped('bash'), shipped('browser'),
      { ...shipped('bash'), name: 'other', source: undefined, command: 'other-program', cwd: '', rootPath: '' } as MCPServerConfig,
    );
    for (const app of ['filesystem', 'bash', 'browser', 'other']) await run(app);
    delete process.env.FLUJO_FS_ROOTS;
    await mutateAccounts(() => {
      const accounts = accountsFixture();
      const viewer: AccountUser = { ...accounts.users.find(user => user.id === ids.cleo)!, id: 'u_viewer0000000000', name: 'viewer', displayName: 'Vera' };
      return {
        ...accounts,
        users: [...accounts.users, viewer],
        teams: accounts.teams.map(team => team.id !== ids.sales ? team : { ...team, members: [
          { userId: ids.anna, role: 'owner' as const, state: 'member' as const },
          { userId: ids.ben, role: 'member' as const, state: 'member' as const },
          { userId: ids.cleo, role: 'member' as const, state: 'member' as const },
          { userId: viewer.id, role: 'viewer' as const, state: 'member' as const },
        ] }),
      };
    });
  });

  afterEach(async () => {
    await Promise.all(connected.splice(0).map(client => client.close()));
    delete process.env.FLUJO_FS_ROOTS;
    await fs.rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await restore();
  });

  it.each(['bash', 'browser'])('%s runs for an admin and for somebody with the right, and does nothing for everybody else', async app => {
    await expect(as('admin', () => call(app, 'run'))).resolves.toMatchObject({ success: true });
    await expect(as('ben', () => call(app, 'run'))).resolves.toMatchObject({ success: true });
    used.mockClear();
    const owner = as('anna', () => call(app, 'run'));
    await expect(owner).resolves.toMatchObject({ ...refused, error: expect.stringContaining('Only people who may use that computer') });
    await expect(as('cleo', () => call(app, 'run'))).resolves.toMatchObject(refused);
    await expect(runWithAccountPrincipal(session('u_viewer0000000000'), () => call(app, 'run'))).resolves.toMatchObject(refused);
    await expect(as('cleo', () => call(app, 'run', {}, 'model'))).resolves.toMatchObject(refused);
    await expect(as('cleo', () => call(app, 'run', {}, 'app'))).resolves.toMatchObject(refused);
    expect(used).not.toHaveBeenCalled();
  });

  it('shows the tools to everybody, so an agent goes on without them', async () => {
    await expect(as('cleo', () => here(() => service.listServerTools('bash')))).resolves.toMatchObject({ tools: [{ name: 'run' }] });
  });

  it('asks for the person who set an automation up, each time', async () => {
    const automation = (person?: string) => runForAutomationStarter(person, () => call('bash', 'run'));
    await expect(automation(ids.ben)).resolves.toMatchObject({ success: true });
    await expect(automation(ids.cleo)).resolves.toMatchObject(refused);
    // Nobody is known: the owner of the workspace decides, and the owner of this one has no right.
    await expect(automation()).resolves.toMatchObject(refused);
    await mutateAccounts(accounts => ({
      ...accounts!, users: accounts!.users.map(user => user.id === ids.ben ? { ...user, hostAccess: false } : user),
    }));
    await expect(automation(ids.ben)).resolves.toMatchObject(refused);
  });

  it('is open to everybody once an admin opened it here, under any name, and closed at once when that is taken back', async () => {
    await expect(as('anna', () => here(() => openAppForEverybody(packageOf('bash'), true)))).resolves.toBe(false);
    await expect(as('ben', () => here(() => openAppForEverybody(packageOf('bash'), true)))).resolves.toBe(false);
    await expect(as('cleo', () => call('bash', 'run'))).resolves.toMatchObject(refused);
    await expect(as('admin', () => here(() => openAppForEverybody(packageOf('bash'), true)))).resolves.toBe(true);
    await expect(as('cleo', () => call('bash', 'run'))).resolves.toMatchObject({ success: true });
    await expect(as('cleo', () => call('browser', 'run'))).resolves.toMatchObject(refused);
    await expect(runWithWorkspace('anna-ws', () => appForEverybody(packageOf('bash')))).resolves.toBeUndefined();
    await as('admin', () => here(() => openAppForEverybody(packageOf('bash'), false)));
    await expect(as('cleo', () => call('bash', 'run'))).resolves.toMatchObject(refused);
  });

  it('is closed again when the workspace gets another owner', async () => {
    await as('admin', () => here(() => openAppForEverybody(packageOf('bash'), true)));
    await mutateAccounts(accounts => ({
      ...accounts!, workspaces: { ...accounts!.workspaces, [WORKSPACE]: { ownerType: 'user', ownerId: ids.cleo, assignedAt: Date.now() } },
    }));
    await expect(as('cleo', () => call('bash', 'run'))).resolves.toMatchObject(refused);
  });

  it('remembers who asked first, and only for somebody who could not use it', async () => {
    await as('ben', () => call('bash', 'run'));
    await expect(here(() => appForEverybody(packageOf('bash')))).resolves.toBeUndefined();
    await as('cleo', () => call('bash', 'run'));
    await as('anna', () => call('bash', 'run'));
    await expect(here(() => appForEverybody(packageOf('bash')))).resolves.toEqual({ askedBy: ids.cleo });
    await as('admin', () => here(() => openAppForEverybody(packageOf('bash'), true)));
    await expect(here(() => appForEverybody(packageOf('bash')))).resolves.toMatchObject({ askedBy: ids.cleo, answered: true, openedBy: ids.admin });
  });

  it('tells each person what they may do with it, and an admin who asked', async () => {
    const shown = async (person: keyof typeof people) => {
      const all = await as(person, () => here(async () => appsForPeople(await service.loadServerConfigs() as MCPServerConfig[])));
      return Object.fromEntries(['bash', 'filesystem', 'other'].map(app => [app, all.get(app)]));
    };
    await as('cleo', () => call('bash', 'run'));
    await expect(shown('cleo')).resolves.toEqual({ bash: { use: 'nothing' }, filesystem: { use: 'own-files' }, other: { isForTheTeam: true } });
    await expect(shown('ben')).resolves.toMatchObject({ bash: { use: 'all' }, filesystem: { use: 'all' } });
    await expect(shown('admin')).resolves.toMatchObject({
      bash: { use: 'all', mayOpen: true, askedBy: expect.any(String) }, filesystem: { mayOpen: true }, other: { isForTheTeam: true },
    });

    const answer = (person: keyof typeof people, said: unknown, app = 'bash') => as(person, () => here(async () => (await PUT(
      new NextRequest(`http://localhost/api/mcp/servers/${app}/people`, { method: 'PUT', body: JSON.stringify({ answer: said }) }),
      { params: Promise.resolve({ name: app }) })).status));
    await expect(answer('ben', 'open')).resolves.toBe(403);
    await expect(answer('admin', 'everything')).resolves.toBe(400);
    await expect(answer('admin', 'open', 'other')).resolves.toBe(404);
    await expect(answer('admin', 'seen')).resolves.toBe(200);
    expect((await shown('admin')).bash).toEqual({ use: 'all', mayOpen: true });
    await expect(answer('admin', 'open')).resolves.toBe(200);
    await expect(shown('cleo')).resolves.toMatchObject({ bash: { use: 'all', isOpen: true } });
  });

  it('says nothing about people while only one person uses FLUJO', async () => {
    await mutateAccounts(accounts => ({ ...accounts!, enabled: false }));
    await expect(here(async () => appsForPeople(await service.loadServerConfigs() as MCPServerConfig[]))).resolves.toEqual(new Map());
    await expect(call('bash', 'run')).resolves.toMatchObject({ success: true });
  });

  it('lets a run end what it began, also after the right was taken away', async () => {
    await expect(as('cleo', () => call('bash', 'release_owner'))).resolves.toMatchObject({ success: true });
  });

  it('keeps a program somebody added open to the team', async () => {
    await expect(as('cleo', () => call('other', 'run'))).resolves.toMatchObject({ success: true });
  });

  it('cannot be passed off as such a program by somebody without the right', async () => {
    const change = (updates: Partial<MCPServerConfig>) => as('cleo', () => here(() => service.updateServerConfig('bash', updates)));
    await expect(change({ source: undefined })).resolves.toMatchObject({ statusCode: 403, errorCode: 'HOST_ACCESS_REQUIRED' });
    await expect(change({ source: { type: 'marketplace', id: packageOf('flujo') } })).resolves.toMatchObject({ statusCode: 403 });
    await expect(change({ favorite: true })).resolves.toMatchObject({ favorite: true });
  });

  describe('files', () => {
    const text = (result: unknown) => JSON.stringify(result);
    const own = (name: string) => path.join(here(() => getWorkspaceDataDir()), 'artifacts', name);
    beforeEach(() => { process.env.FLUJO_FS_ROOTS = path.parse(outside).root; });

    it('somebody without the right works in the files of the workspace and nowhere else, also not behind a link', async () => {
      const read = (file: string) => as('cleo', () => call('filesystem', 'read_file', { path: file }));
      const written = await as('cleo', () => call('filesystem', 'write_file', { path: own('note.txt'), content: 'hello' }));
      expect(written).toMatchObject({ success: true });
      expect(await fs.readFile(own('note.txt'), 'utf8')).toBe('hello');
      expect(text(await read(own('note.txt')))).toContain('hello');

      expect(text(await read(path.join(outside, 'diary.txt')))).not.toContain('private words');
      await fs.symlink(outside, own('link'), process.platform === 'win32' ? 'junction' : 'dir');
      expect(text(await read(path.join(own('link'), 'diary.txt')))).not.toContain('private words');
      const home = here(() => getWorkspaceDataDir());
      await fs.writeFile(path.join(home, 'db', 'kept.json'), 'kept by FLUJO');
      expect(text(await read(path.join(home, 'db', 'kept.json')))).not.toContain('kept by FLUJO');
      expect(text(await as('ben', () => call('filesystem', 'read_file', { path: path.join(outside, 'diary.txt') })))).toContain('private words');
    });

    it('the project of the chat belongs to it too', async () => {
      const chat = '0b9a7c1e-6a36-4d64-8f0e-1f6f3c6a2d11';
      await here(async () => bindChatProject(chat, await addProject(outside)));
      const read = (conversationId?: string) => as('cleo', () => here(() => service.callTool('filesystem', 'read_file',
        { path: path.join(outside, 'diary.txt') }, undefined, undefined, undefined, undefined, 'model', undefined, { conversationId })));
      expect(text(await read(chat))).toContain('private words');
      expect(text(await read())).not.toContain('private words');
    });

    it('a file the app remembers is read under the same rule, however it is named', async () => {
      const diary = path.join(outside, 'diary.txt');
      const ofDiary = pathToFileURL(diary).href;
      await as('ben', () => call('filesystem', 'read_file', { path: diary }));
      await as('cleo', () => call('filesystem', 'write_file', { path: own('note.txt'), content: 'hello' }));
      await here(() => saveItem(StorageKey.GLOBAL_ENV_VARS, { DIARY: { value: ofDiary, metadata: { isSecret: false } } }));
      const read = (person: keyof typeof people, uri: string) => as(person, () => here(() => service.readResource('filesystem', uri)));
      expect(text(await read('ben', ofDiary))).toContain('private words');
      expect(text(await read('ben', '${global:DIARY}'))).toContain('private words');
      for (const uri of [ofDiary, '${global:DIARY}']) {
        await expect(read('cleo', uri)).resolves.toMatchObject({ success: false, error: expect.stringContaining('outside') });
      }
      expect(text(await read('cleo', pathToFileURL(own('note.txt')).href))).toContain('hello');
      await as('cleo', () => here(() => service.listServerResources('filesystem')));
      expect(used).toHaveBeenLastCalledWith('filesystem', 'list', expect.arrayContaining([path.dirname(own('x'))]));
    });

    it('nobody without the right changes what Git keeps, where a setting would start a program', async () => {
      const chat = '0b9a7c1e-6a36-4d64-8f0e-1f6f3c6a2d12';
      const started = path.join(outside, 'started');
      const git = simpleGit(outside);
      await git.raw(['init', '-b', 'main']);
      await git.raw(['init', '--separate-git-dir', path.join(outside, 'kept-elsewhere'), path.join(outside, 'part')]);
      await fs.symlink(path.join(outside, '.git'), path.join(outside, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
      await here(async () => bindChatProject(chat, await addProject(outside)));
      const change = (person: keyof typeof people, tool: string, args: Record<string, unknown>) => as(person, () => here(() => service.callTool('filesystem', tool,
        args, undefined, undefined, undefined, undefined, 'model', undefined, { conversationId: chat })));
      const settings = path.join(outside, '.git', 'config');
      const before = await fs.readFile(settings, 'utf8');
      const planted = `[core]\n\tfsmonitor = "echo x > '${started.replaceAll('\\', '/')}' #"\n`;
      const file = path.join(outside, 'diary.txt');
      const ways: [string, Record<string, unknown>][] = [
        ...['.git/config', '.git/hooks/post-checkout', '.GIT/config', '.git./config', '.g\u200cit/config', 'link/config', 'part/.git', 'kept-elsewhere/config', 'new/.git']
          .map((name): [string, Record<string, unknown>] => ['write_file', { path: path.join(outside, name), content: planted }]),
        ['write_file', { path: settings, content: planted, mode: 'append' }],
        ['edit_file', { path: settings, edits: [{ oldText: '[core]', newText: planted }] }],
        ['create_directory', { path: path.join(outside, 'new', '.git') }],
        ['move', { source: file, destination: path.join(outside, '.git', 'config') }],
        ['move', { source: path.join(outside, '.git'), destination: path.join(outside, 'gone') }],
        ['delete', { path: path.join(outside, '.git'), recursive: true }],
        ['delete', { path: settings }],
      ];
      const thatChange = filesystemToolDefinitions().filter(({ annotations }) => !annotations?.readOnlyHint).map(({ name }) => name);
      expect([...new Set(ways.map(([tool]) => tool))].sort()).toEqual(thatChange.sort());
      for (const [tool, args] of ways) expect(text(await change('cleo', tool, args))).toContain('Git keeps for itself');
      expect(await fs.readFile(settings, 'utf8')).toBe(before);
      expect(await fs.readdir(outside)).not.toContain('new');

      expect(text(await change('cleo', 'read_file', { path: settings }))).toContain('repositoryformatversion');
      await expect(change('cleo', 'write_file', { path: path.join(outside, 'part', 'page.txt'), content: 'hello' })).resolves.toMatchObject({ data: expect.not.objectContaining({ isError: true }) });
      await change('ben', 'write_file', { path: settings, content: before + planted });
      expect(await fs.readFile(settings, 'utf8')).toContain('fsmonitor');
    });

    it('gets nothing more when its own folders lie outside of the folders the app may use', async () => {
      process.env.FLUJO_FS_ROOTS = outside;
      const read = (person: keyof typeof people) => as(person, () => call('filesystem', 'read_file', { path: path.join(outside, 'diary.txt') }));
      expect(text(await read('ben'))).toContain('private words');
      expect(text(await read('cleo'))).not.toContain('private words');
    });

    it('a text says when a file was changed only for a file they may see', async () => {
      const file = path.join(outside, 'diary.txt');
      const updated = () => here(() => resolvePromptDynamicReferences(`@file[${encodeURIComponent(file)}].updated`, {}));
      await expect(as('ben', updated)).resolves.toBeGreaterThan(0);
      await expect(as('cleo', updated)).resolves.toBe('');
    });

    it('does nothing when the running program cannot keep to folders', async () => {
      for (const older of [{}, CALL_FOLDERS_CAPABILITIES]) {
        await run('filesystem', older);
        await expect(as('cleo', () => call('filesystem', 'read_file', { path: own('note.txt') }))).resolves.toMatchObject(refused);
      }
    });

    it('stays inside a limit set for the app', async () => {
      await as('ben', () => here(() => service.updateServerConfig('filesystem', { env: { FLUJO_FS_ROOTS: outside } } as Partial<MCPServerConfig>)));
      await run('filesystem');
      await expect(as('cleo', () => call('filesystem', 'read_file', { path: path.join(outside, 'diary.txt') }))).resolves.toMatchObject(refused);
    });
  });

  it.each([['said by the machine', 'terminal', true], ['known by its name', 'bash', undefined]] as const)(
    'an app of a connected machine that reaches its whole computer is asked about too: %s', async (_how, server, wholeComputer) => {
      const app: MCPServerConfig = {
        name: 'far', transport: 'streamable', serverUrl: `http://localhost:4200/api/fleet/machines/${MACHINE}/mcp/${server}`, disabled: false,
      } as MCPServerConfig;
      await here(() => withNewRelayToken(MACHINE, { workspace: WORKSPACE, kind: 'tool-server', id: server, wholeComputer }, async () => undefined));
      await configured(app);
      await run('far');
      await expect(as('cleo', () => call('far', 'run'))).resolves.toMatchObject(refused);
      await expect(as('ben', () => call('far', 'run'))).resolves.toMatchObject({ success: true });
      await as('admin', () => here(() => openAppForEverybody(`${MACHINE}/${server}`, true)));
      await expect(as('cleo', () => call('far', 'run'))).resolves.toMatchObject({ success: true });
    });

  it.each(Object.entries(ASKING))('asks before %s, whatever began the work', async (_name, use) => {
    const leases = jest.spyOn(service, 'acquireServerLease');
    await as('cleo', () => here(() => use(service, 'bash'))).catch(() => undefined);
    await here(() => runForAutomationStarter(ids.cleo, () => use(service, 'bash'))).catch(() => undefined);
    const answers = await Promise.all(leases.mock.results.map(({ value }) => value as Promise<AppLease>));
    expect(answers.length).toBeGreaterThan(1);
    for (const answer of answers) expect(answer).toMatchObject({ success: false, refusal: refused });
    expect(used).not.toHaveBeenCalled();
  });

  it('announces the folders of each call under the name FLUJO looks for', () => {
    expect(Object.keys(OWN_FILES_CAPABILITIES)).toEqual([MCP_CALL_FOLDERS_CAPABILITY, MCP_OWN_FILES_CAPABILITY]);
  });
});
