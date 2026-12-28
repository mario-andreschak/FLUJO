/**
 * Multi-user mode, step 574-4: starting a program on the server needs host
 * access for the person behind the request, or for the workspace owner when
 * FLUJO starts it by itself.
 */
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));

import { POST } from '@/app/api/env/route';
import { runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { HostAccessRequiredError, assertHostAccess, mayStartHostProgram, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { MCPService } from '@/backend/services/mcp';
import { encryptSecretForSave } from '@/backend/services/mcp/serverConfigSave';
import { restoreServerConfigs, restoredSharedValues } from '@/backend/services/mcp/serverConfigRestore';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { attachHostAccessCheck } from '@/backend/services/mcp/connection';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { runWithWorkspace } from '@/utils/workspace';
import type { AccountsFile, AccountUser } from '@/shared/types/accounts';
import { makeLocalRequest } from '../utils/localRequest';
import { passwordHash } from './fixtures';
import { useTemporaryDataDir } from './helpers';

const now = Date.now();
const person = (id: string, name: string, extra: Partial<AccountUser> = {}): AccountUser => ({
  id, name, displayName: name, passwordHash: passwordHash(), role: 'member', hostAccess: false, disabled: false,
  generation: 1, createdAt: now - 1000, ...extra,
});
const ids = { admin: 'u_admin00000000000000', anna: 'u_anna000000000000000', ben: 'u_ben0000000000000000' };

function accounts(change: Partial<AccountsFile> = {}): AccountsFile {
  return {
    schemaVersion: 1, enabled: true, revision: 0, teams: [], apiTokens: [],
    users: [person(ids.admin, 'admin', { role: 'admin' }), person(ids.anna, 'anna'), person(ids.ben, 'ben', { hostAccess: true })],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: ids.anna, assignedAt: now },
      'admin-ws': { ownerType: 'user', ownerId: ids.admin, assignedAt: now },
      'ben-ws': { ownerType: 'user', ownerId: ids.ben, assignedAt: now },
    },
    ...change,
  };
}


describe('starting programs on the server', () => {
  let restore: () => Promise<void>;
  beforeEach(async () => ({ restore } = await useTemporaryDataDir()));
  afterEach(async () => restore());

  const session = (userId: string) => ({ kind: 'session' as const, userId, sessionId: `s_${userId}`, generation: 1 });

  it('is allowed for everyone while multi-user mode is off', async () => {
    await expect(assertHostAccess('local-mcp-server')).resolves.toBeUndefined();
    await expect(runWithAccountPrincipal(session(ids.anna), () => mayStartHostProgram())).resolves.toBe(true);
  });

  it('needs host access for the person behind the request', async () => {
    await mutateAccounts(() => accounts());
    await expect(runWithAccountPrincipal(session(ids.anna), () => assertHostAccess('command-line-model')))
      .rejects.toBeInstanceOf(HostAccessRequiredError);
    await expect(runWithAccountPrincipal(session(ids.admin), () => assertHostAccess('command-line-model'))).resolves.toBeUndefined();
    await expect(runWithAccountPrincipal(session(ids.ben), () => assertHostAccess('github-install'))).resolves.toBeUndefined();
  });

  it('asks the workspace owner when FLUJO starts a program by itself', async () => {
    await mutateAccounts(() => accounts());
    await expect(runWithWorkspace('default-workspace', () => mayStartHostProgram())).resolves.toBe(false);
    await expect(runWithWorkspace('admin-ws', () => mayStartHostProgram())).resolves.toBe(true);
    await expect(runWithWorkspace('ben-ws', () => mayStartHostProgram())).resolves.toBe(true);
    await expect(runWithWorkspace('loose-ws', () => mayStartHostProgram())).resolves.toBe(false);
  });

  it('asks the person who set up an automation, whoever owns the workspace', async () => {
    await mutateAccounts(() => accounts({ teams: [{ id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: now, members: [
      { userId: ids.admin, role: 'owner', state: 'member' },
      { userId: ids.anna, role: 'member', state: 'member' },
      { userId: ids.ben, role: 'viewer', state: 'member' },
    ] }], workspaces: { 'team-ws': { ownerType: 'team', ownerId: 't_sales0000000000000', assignedAt: now } } }));
    const automation = (startedBy?: string) => runWithWorkspace('team-ws', () => runForAutomationStarter(startedBy, () => mayStartHostProgram()));
    await expect(automation(ids.anna)).resolves.toBe(false);
    await expect(automation(ids.admin)).resolves.toBe(true);
    await expect(automation()).resolves.toBe(true);
    // Ben has host access, but may only read this workspace.
    await expect(automation(ids.ben)).resolves.toBe(false);
    await expect(automation('u_gone0000000000000')).resolves.toBe(false);
  });

  it('keeps the computer sign-in for automations its holder set up', async () => {
    await mutateAccounts(() => accounts({ workspaces: { 'admin-ws': { ownerType: 'user', ownerId: ids.admin, assignedAt: now } } }));
    const automation = (startedBy?: string) => runWithWorkspace('admin-ws', () => runForAutomationStarter(startedBy, () => mayUseComputerSignIn()));
    await expect(automation()).resolves.toBe(true);
    await expect(automation(ids.admin)).resolves.toBe(true);
    await expect(automation(ids.anna)).resolves.toBe(false);
  });

  it('stops a local MCP server before it spawns and tells the person what to do instead', async () => {
    await mutateAccounts(() => accounts());
    const spawn = jest.fn(async () => undefined);
    const transport = { start: spawn };
    attachHostAccessCheck(transport, { name: 'own', transport: 'stdio', command: 'own-program', args: [], env: {} } as unknown as MCPServerConfig);
    const refused = runWithAccountPrincipal(session(ids.anna), () => transport.start());
    await expect(refused).rejects.toThrow(/container profile or a remote server/);
    expect(spawn).not.toHaveBeenCalled();
    await runWithAccountPrincipal(session(ids.admin), () => transport.start());
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});

describe('saving what a local app starts (#1970)', () => {
  let restore: () => Promise<void>;
  let service: MCPService;
  const session = (userId: string) => ({ kind: 'session' as const, userId, sessionId: `s_${userId}`, generation: 1 });
  const local = {
    name: 'files', transport: 'stdio', command: 'node', args: ['server.js'], env: { MODE: 'safe' }, cwd: 'tools', disabled: true, rootPath: '',
  } as unknown as MCPServerConfig;
  const as = (userId: string, name: string, updates: Partial<MCPServerConfig>, options = {}) =>
    runWithAccountPrincipal(session(userId), () => service.updateServerConfig(name, updates, options));
  const saved = async (name = 'files') => {
    const servers = await service.loadServerConfigs();
    return Array.isArray(servers) ? servers.find(server => server.name === name) : undefined;
  };
  const refusal = { success: false, statusCode: 403, errorCode: 'HOST_ACCESS_REQUIRED', error: expect.stringMatching(/change what it starts/) };

  beforeEach(async () => {
    ({ restore } = await useTemporaryDataDir());
    service = new MCPService();
    await service.updateServerConfig('files', local, { add: true });
    await mutateAccounts(() => accounts());
  });
  afterEach(async () => restore());

  it.each([
    ['command', { command: 'sh' }],
    ['arguments', { args: ['other.js'] }],
    ['environment', { env: { MODE: 'safe', NODE_OPTIONS: '--require ./x.js' } }],
    ['folder', { cwd: 'elsewhere' }],
  ] as [string, Partial<MCPServerConfig>][])('a member without host access cannot change its %s', async (_what, updates) => {
    await expect(as(ids.anna, 'files', updates)).resolves.toEqual(refusal);
    // A rename or a switch in the same save does not carry the change through.
    await expect(as(ids.anna, 'files', { ...updates, name: 'renamed', disabled: false } as Partial<MCPServerConfig>)).resolves.toEqual(refusal);
    expect(await saved()).toMatchObject({ command: 'node', args: ['server.js'], env: { MODE: 'safe' }, cwd: 'tools', disabled: true });
    const changed = await as(ids.ben, 'files', updates);
    expect(changed).not.toHaveProperty('error');
  });

  it('cannot add one, or turn a remote or contained app into one', async () => {
    await expect(as(ids.anna, 'new', { ...local, name: 'new' } as MCPServerConfig, { add: true })).resolves.toEqual(refusal);
    expect(await saved('new')).toBeUndefined();

    const remote = { name: 'notes', transport: 'streamable', serverUrl: 'https://notes.example/mcp', env: {}, disabled: true } as unknown as MCPServerConfig;
    expect(await as(ids.anna, 'notes', remote, { add: true })).not.toHaveProperty('error');
    await expect(as(ids.anna, 'notes', { transport: 'stdio', command: 'sh', args: [] } as Partial<MCPServerConfig>)).resolves.toEqual(refusal);

    const isolation = { mode: 'container', image: 'registry.example/tool@sha256:abc' };
    await as(ids.admin, 'boxed', { ...local, name: 'boxed', isolation } as unknown as MCPServerConfig, { add: true });
    await expect(as(ids.anna, 'boxed', { isolation: undefined } as Partial<MCPServerConfig>)).resolves.toEqual(refusal);
  });

  it('can still switch it off and on, rename it, move it and delete it', async () => {
    const editor = { ...(await saved()), folder: 'Work', disabled: false, alwaysOn: false } as MCPServerConfig;
    for (const updates of [{ disabled: true }, { folder: 'Reports' }, { favorite: true }, { ...editor, disabled: true }] as Partial<MCPServerConfig>[]) {
      expect(await as(ids.anna, 'files', updates)).not.toHaveProperty('error');
    }
    expect(await as(ids.anna, 'files', { name: 'renamed' })).toMatchObject({ name: 'renamed', command: 'node' });
    await expect(runWithAccountPrincipal(session(ids.anna), () => service.deleteServerConfig('renamed'))).resolves.toMatchObject({ success: true });
    expect(await saved('renamed')).toBeUndefined();
  });

  const secret = (value: string) => ({ value, metadata: { isSecret: true } });
  it.each([
    ['a plain secret from older data', async () => 'abc'],
    ['a plain value marked as secret', async () => secret('abc')],
    ['an encrypted secret', async () => secret(await encryptSecretForSave('abc'))],
  ])('can still rename it and switch it through the form when its environment holds %s', async (_what, stored) => {
    const { name: _name, ...app } = { ...local, env: { API_KEY: await stored(), KEYBOARD: 'us' }, disabled: false, alwaysOn: false };
    await saveItem(StorageKey.MCP_SERVERS, { files: app });
    const typed = async (value: string) => ({ ...(await saved()), env: { API_KEY: secret(value), KEYBOARD: 'us' } }) as MCPServerConfig;

    await expect(as(ids.anna, 'files', await typed('other'))).resolves.toEqual(refusal);
    await expect(as(ids.anna, 'files', await typed('${global:OTHER}'))).resolves.toEqual(refusal);
    expect(await as(ids.anna, 'files', { ...(await saved()), disabled: true } as MCPServerConfig)).not.toHaveProperty('error');
    expect(await as(ids.anna, 'files', { ...(await typed(MASKED_API_KEY)), name: 'renamed' })).not.toHaveProperty('error');
    expect(await saved('renamed')).toMatchObject({ disabled: true, env: { API_KEY: { value: expect.stringMatching(/^encrypted:/) } } });
  });

  it('a rename keeps a running app running, also when the person renaming it may not start it', async () => {
    await mutateAccounts(current => ({ ...current!, workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: ids.ben, assignedAt: now },
    } }));
    const mayStart: boolean[] = [];
    const internals = service as unknown as { clients: Map<string, unknown>; handleConnectionStateChange: () => Promise<void> };
    jest.spyOn(internals, 'handleConnectionStateChange').mockImplementation(async () => { mayStart.push(await mayStartHostProgram()); });
    const disconnect = jest.spyOn(service, 'disconnectServer').mockResolvedValue({ success: true });

    await as(ids.anna, 'files', { name: 'stopped' });
    internals.clients.set('stopped', { transport: {} });
    await as(ids.anna, 'stopped', { name: 'running' });
    expect(await saved('running')).toBeDefined();
    expect(disconnect).not.toHaveBeenCalled();
    expect(mayStart).toEqual([]);
  });

  it('a backup brings back everything but what a person without host access may not start', async () => {
    const remote = { transport: 'streamable', serverUrl: 'https://notes.example/mcp', disabled: true };
    const before = await loadItem<Record<string, unknown>>(StorageKey.MCP_SERVERS, {});
    const backup = { files: { ...before.files as object, command: 'sh', folder: 'Mine' }, extra: { command: 'sh', args: [] }, notes: remote };
    const files = { ...before.files as object, folder: 'Mine' };
    const restoreAs = (userId: string) => runWithAccountPrincipal(session(userId), () => restoreServerConfigs(backup, Date.now()));

    await expect(restoreAs(ids.anna)).resolves.toEqual({ keptAsIs: ['extra'] });
    expect(await loadItem(StorageKey.MCP_SERVERS, {})).toEqual({ files, notes: remote });
    await expect(restoreAs(ids.ben)).resolves.toEqual({ keptAsIs: [] });
    expect(await loadItem(StorageKey.MCP_SERVERS, {})).toEqual({ ...backup, files });
  });

  describe('with values that apps share', () => {
    const value = (text: string, isSecret = false) => ({ value: text, metadata: { isSecret } });
    const change = async (body: Record<string, unknown>, userId: string = ids.anna) => {
      const answer = await runWithAccountPrincipal(session(userId), () => POST(makeLocalRequest({ body })));
      return { status: answer.status, ...await answer.json() };
    };
    const set = (variables: Record<string, unknown>, extra = {}) => change({ action: 'setAll', variables, ...extra });
    const saved = () => loadItem<Record<string, { value: string }>>(StorageKey.GLOBAL_ENV_VARS, {});
    const app = (key: string, more = {}) => ({ command: 'node', args: [], env: { TOKEN: `\${global:${key}}` }, disabled: true, ...more });

    beforeEach(async () => {
      await saveItem(StorageKey.GLOBAL_ENV_VARS, { USED: value('${global:BEHIND}'), BEHIND: value('one'), ARGUMENT: value('one'), BOXED: value('one'), FREE: value('one') });
      await saveItem(StorageKey.MCP_SERVERS, {
        starter: app('USED', { args: ['--name=${global:ARGUMENT}'] }),
        boxed: app('BOXED', { isolation: { profile: 'container' } }),
        web: { transport: 'streamable', serverUrl: 'https://notes.example/mcp', headers: { Authorization: '${global:FREE}' }, disabled: true },
      });
    });

    it('needs host access to change, empty or remove one a local app starts with, and names the app', async () => {
      const refused = { status: 403, code: 'start-value', values: { names: ['starter'] } };
      const before = await saved();
      expect(await set({ USED: value('two') })).toMatchObject(refused);
      expect(await set({ USED: value('') })).toMatchObject(refused);
      expect(await set({ BEHIND: value('two'), FREE: value('two') })).toMatchObject(refused);
      expect(await set({ ARGUMENT: value('two') })).toMatchObject(refused);
      expect(await set({}, { remove: ['USED'] })).toMatchObject(refused);
      expect(await set({ NEW: value('one') }, { renames: { NEW: 'USED' }, remove: ['USED'] })).toMatchObject(refused);
      expect(await change({ action: 'set', key: 'BEHIND', value: 'two' })).toMatchObject(refused);
      expect(await change({ action: 'delete', key: 'BEHIND' })).toMatchObject(refused);
      expect(await saved()).toEqual(before);

      expect(await change({ action: 'set', key: 'BEHIND', value: 'two' }, ids.ben)).toMatchObject({ status: 200, success: true });
      expect((await saved()).BEHIND.value).toBe('two');
    });

    it('leaves every other value free, also what an app gets in its container', async () => {
      expect(await set({ USED: value('${global:BEHIND}'), BEHIND: value('one'), ARGUMENT: value('one'), BOXED: value('two'), FREE: value('two'), NEW: value('one') })).toMatchObject({ status: 200, success: true });
      expect(await set({ COPY: value('one') }, { renames: { COPY: 'USED' }, remove: ['FREE'] })).toMatchObject({ status: 200, success: true });
      expect(Object.keys(await saved()).sort()).toEqual(['ARGUMENT', 'BEHIND', 'BOXED', 'COPY', 'NEW', 'USED']);
    });

    it('takes a value out of its secret form without calling that a change', async () => {
      expect(await set({ BEHIND: value('one', true) })).toMatchObject({ status: 200, success: true });
      expect((await saved()).BEHIND.value).toMatch(/^encrypted:/);
      expect(await set({ BEHIND: value('one') })).toMatchObject({ status: 200, success: true });
      expect(await set({ BEHIND: value('two', true) })).toMatchObject({ status: 403 });
    });

    it('a backup brings back every other value', async () => {
      const restoreAs = (userId: string) => runWithAccountPrincipal(session(userId), async () => (
        restoredSharedValues(await loadItem(StorageKey.GLOBAL_ENV_VARS, {}), { BEHIND: value('two'), FREE: value('two') })));
      expect(await restoreAs(ids.anna)).toMatchObject({ keptAsIs: ['BEHIND'], values: { BEHIND: value('one'), FREE: value('two') } });
      expect(await restoreAs(ids.ben)).toMatchObject({ keptAsIs: [], values: { BEHIND: value('two'), FREE: value('two') } });
    });

    it('asks nothing while one person uses FLUJO', async () => {
      await mutateAccounts(current => ({ ...current!, enabled: false }));
      expect(await set({ USED: value('two') }, { remove: ['BEHIND'] })).toMatchObject({ status: 200, success: true });
    });
  });

  it('changes nothing while multi-user mode is off', async () => {
    await mutateAccounts(current => ({ ...current!, enabled: false }));
    expect(await service.updateServerConfig('files', { command: 'python' } as Partial<MCPServerConfig>)).toMatchObject({ command: 'python' });
  });
});
