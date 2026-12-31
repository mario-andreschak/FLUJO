/** A new name changes nothing about a running app (real program, real service, real files). */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { MCPService } from '@/backend/services/mcp';
import { appNamesAsNow } from '@/backend/services/mcp/appNames';
import { isSameApp } from '@/backend/services/mcp/connectionNames';
import { restoreServerConfigs } from '@/backend/services/mcp/serverConfigRestore';
import { beginWorkspaceSnapshotBoundary } from '@/backend/services/workspace/workspaceMutationGate';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { _resetLifecycleForTests, listRuntimes, runtimeKey } from '@/backend/services/mcp/lifecycleCoordinator';
import { MCPOAuthClientProvider } from '@/backend/services/mcp/oauth';
import type { MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import type { AccountUser } from '@/shared/types/accounts';
import { passwordHash } from '../accounts/fixtures';
import { useTemporaryDataDir } from '../accounts/helpers';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/services/mcp/runtimeHomeIsolation', () => ({ resolveRuntimeHomeIsolation: async () => false }));

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
let service: MCPService;
let folder: string;

const app = (pids: string, more: Partial<MCPServerConfig> = {}) => ({
  transport: 'stdio', command: process.execPath, args: [path.join(__dirname, 'fixtures', 'waitingStdioServer.mjs')],
  env: { PID_FILE: path.join(folder, pids) }, disabled: false, ...more,
}) as MCPServerConfig;
const started = async (pids: string) => (await fs.readFile(path.join(folder, pids), 'utf8')).trim().split('\n').map(Number);
const answerOf = async (name: string, args: Record<string, unknown> = {}) => {
  const { success, data: result, error } = await service.callTool(name, 'wait', args);
  if (!success) throw new Error(error);
  return Number((result as { content: { text: string }[] }).content[0].text);
};

beforeEach(async () => {
  data = await useTemporaryDataDir();
  folder = await fs.mkdtemp(path.join(process.env.FLUJO_DATA_DIR!, 'renamed-'));
  _resetLifecycleForTests();
  global.__flujo_mcp_app_names = undefined;
  service = new MCPService();
  await service.updateServerConfig('notes', { ...app('notes'), name: 'notes' }, { add: true });
});
afterEach(async () => {
  await service.disconnectAll('test');
  await data.restore();
});

it('goes on under each new name, with the call that runs, and is found under the old names, too', async () => {
  await waitUntil(() => Boolean(service.getClient('notes')));
  const file = path.join(folder, 'go');
  const running = answerOf('notes', { until: file });
  await waitUntil(() => listRuntimes().some(({ leases }) => leases === 1));

  await service.updateServerConfig('notes', { name: 'diary' });
  await service.updateServerConfig('diary', { ...(await service.loadServerConfigs() as MCPServerConfig[])[0], name: 'journal', favorite: true } as MCPServerConfig);
  expect(await service.getServerStatus('journal')).toMatchObject({ status: 'connected' });
  await fs.writeFile(file, '');

  const [pid] = await started('notes');
  expect(await running).toBe(pid);
  expect(await answerOf('journal')).toBe(pid);
  expect(await answerOf('notes')).toBe(pid);
  expect(await started('notes')).toEqual([pid]);
  expect(listRuntimes()).toEqual([expect.objectContaining({ key: runtimeKey('journal'), leases: 0 })]);

  await service.updateServerConfig('journal', { name: 'notes' });
  expect(await answerOf('notes')).toBe(pid);
});

it('goes on when it is called and listed while its new name is being saved', async () => {
  const pid = await answerOf('notes');
  const file = path.join(folder, 'go');
  const running = answerOf('notes', { until: file });
  await waitUntil(() => listRuntimes().some(({ leases }) => leases === 1));

  const held = await beginWorkspaceSnapshotBoundary(undefined, 30_000);
  const renamed = service.updateServerConfig('notes', { name: 'diary' });
  await waitUntil(() => isSameApp('notes', 'diary'));
  const meanwhile = Promise.all([answerOf('notes'), service.listServerTools('notes')]);
  await waitUntil(() => listRuntimes().some(({ leases }) => leases === 2));
  held.release();

  expect(await renamed).toMatchObject({ name: 'diary' });
  expect(await meanwhile).toMatchObject([pid, { tools: [{ name: 'wait' }, { name: 'stop' }] }]);
  await fs.writeFile(file, '');
  expect(await running).toBe(pid);
  expect(await started('notes')).toEqual([pid]);
});

it('works under its old name when a backup from before the new name is brought back', async () => {
  const pid = await answerOf('notes');
  const backup = structuredClone(await loadItem(StorageKey.MCP_SERVERS, {}));
  const madeAt = Date.now();
  await service.updateServerConfig('notes', { name: 'diary' });
  await restoreServerConfigs(backup, madeAt);
  expect(await answerOf('notes')).toBe(pid);
  expect(listRuntimes()).toEqual([expect.objectContaining({ key: runtimeKey('notes') })]);
});

it('is not taken for another app of the backup that has its new name', async () => {
  const pid = await answerOf('notes');
  const { args, env, ...rest } = app('other') as MCPServerConfig & { args: string[] };
  const backup = { ...await loadItem(StorageKey.MCP_SERVERS, {}), diary: { ...rest, args, env } };
  const madeAt = Date.now();
  await service.updateServerConfig('notes', { name: 'diary' });
  for (let time = 0; time < 2; time++) {
    await restoreServerConfigs(backup, madeAt);
    expect(await answerOf('diary')).toBe(pid);
    const [other] = await appNamesAsNow(['diary'], madeAt);
    expect(other).not.toBe('diary');
    expect([await answerOf(other)]).toEqual(await started('other'));
  }
});

it('starts again under its new name when it stops by itself', async () => {
  await answerOf('notes');
  await service.updateServerConfig('notes', { name: 'diary' });
  await service.callTool('diary', 'stop', {});
  await waitUntil(async () => (await started('notes')).length === 2);
  expect(await answerOf('diary')).toBe((await started('notes'))[1]);
});

it('is the same running app when it was renamed, deleted and brought back', async () => {
  const pid = await answerOf('notes');
  const file = path.join(folder, 'go');
  await service.updateServerConfig('notes', { name: 'diary' });
  const running = answerOf('diary', { until: file });
  await waitUntil(() => listRuntimes().some(({ leases }) => leases === 1));
  const [saved] = await service.loadServerConfigs() as MCPServerConfig[];
  await service.deleteServerConfig('diary');
  await service.restoreServerConfig(saved, async place => ({ id: place, isThere: false }));
  await fs.writeFile(file, '');
  expect([await running, await answerOf('diary')]).toEqual([pid, pid]);
});

it('is never taken for a new app that gets its old name', async () => {
  const first = await answerOf('notes');
  await service.updateServerConfig('notes', { name: 'diary' });
  await service.updateServerConfig('notes', { ...app('other'), name: 'notes' }, { add: true });
  expect([await answerOf('notes')]).toEqual(await started('other'));
  expect(await answerOf('diary')).not.toBe(await answerOf('notes'));
  expect((await started('notes'))[0]).toBe(first);

  await service.updateServerConfig('diary', { name: 'journal' });
  await service.updateServerConfig('notes', { name: 'diary' });
  expect([await answerOf('diary')]).toEqual(await started('other'));
  const journal = await answerOf('journal');
  expect(await started('notes')).toContain(journal);
});

it('goes on when a person renames it who may not start programs, in a workspace whose owner may not either', async () => {
  const pid = await answerOf('notes');
  const now = Date.now();
  const person = (id: string, name: string, role: AccountUser['role']): AccountUser => ({
    id, name, displayName: name, role, passwordHash: passwordHash(), hostAccess: false, disabled: false, generation: 1, createdAt: now,
  });
  await mutateAccounts(() => ({
    schemaVersion: 1, enabled: true, revision: 0, teams: [], apiTokens: [],
    users: [person('u_admin00000000000000', 'admin', 'admin'), person('u_anna000000000000000', 'anna', 'member')],
    workspaces: { 'default-workspace': { ownerType: 'user', ownerId: 'u_anna000000000000000', assignedAt: now } },
  }));
  await runWithAccountPrincipal({ kind: 'session', userId: 'u_anna000000000000000', sessionId: 's', generation: 1 }, async () => {
    expect(await service.updateServerConfig('notes', { ...(await service.loadServerConfigs() as MCPServerConfig[])[0], name: 'diary' } as MCPServerConfig)).toMatchObject({ name: 'diary' });
    expect(await answerOf('diary')).toBe(pid);
  });
  expect(await started('notes')).toEqual([pid]);
});

it('keeps a sign-in that is renewed after the app was renamed', async () => {
  const remote = { name: 'mail', transport: 'streamable', serverUrl: 'https://mail.example/mcp', disabled: true, env: {}, oauthScopes: ['read'] } as unknown as MCPStreamableConfig;
  await service.updateServerConfig('mail', remote, { add: true });
  const signIn = new MCPOAuthClientProvider(remote);
  await service.updateServerConfig('mail', { name: 'post' });
  await signIn.saveTokens({ access_token: 'fresh', token_type: 'Bearer' });
  const saved = await service.loadServerConfigs() as MCPStreamableConfig[];
  expect(saved.map(({ name }) => name).sort()).toEqual(['notes', 'post']);
  expect(saved.find(({ name }) => name === 'post')?.oauthTokens).toBeDefined();
});
