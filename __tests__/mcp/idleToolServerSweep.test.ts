/**
 * Tool servers nobody uses close again (#1776), and start again on next use.
 *
 * Real stdio server processes through the real MCP service: the point is
 * which processes are running after the sweep. Settings come from a fixture
 * so each workspace can choose its own idle time.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MCPServerConfig } from '@/shared/types/mcp';

jest.mock('@/backend/services/mcp/config', () => {
  const state = { configs: [] as unknown[] };
  return {
    __configState: state,
    loadServerConfigs: jest.fn(async () => state.configs),
    saveConfig: jest.fn(async () => ({ success: true })),
  };
});
const mockReleaseServerFiles = jest.fn(async () => undefined);
jest.mock('@/backend/services/mcp/serverDeletion', () => ({
  ...jest.requireActual('@/backend/services/mcp/serverDeletion'),
  releaseServerFiles: () => mockReleaseServerFiles(),
}));
jest.mock('@/backend/services/mcp/runtimeHomeIsolation', () => ({
  resolveRuntimeHomeIsolation: jest.fn(async () => false),
}));
const idleMinutesByWorkspace = new Map<string, number>();
jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual('@/utils/storage/backend');
  const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace');
  const { StorageKey } = jest.requireActual('@/shared/types/storage/storage');
  return {
    ...actual,
    loadItem: jest.fn(async (key: unknown, fallback: unknown) => {
      if (key !== StorageKey.SPEECH_SETTINGS) return actual.loadItem(key, fallback);
      const minutes = idleMinutesByWorkspace.get(getCurrentWorkspace());
      return minutes === undefined ? fallback : { mcp: { idleCloseMinutes: minutes } };
    }),
  };
});

import { MCPService } from '@/backend/services/mcp';
import * as configModule from '@/backend/services/mcp/config';
import { sweepIdleToolServers } from '@/backend/services/mcp/idleToolServerSweep';
import {
  _resetLifecycleForTests,
  addLease,
  beginTeardown,
  hasDemand,
  markConnected,
  peekRuntime,
} from '@/backend/services/mcp/lifecycleCoordinator';
import { acquireLease, holdServers, sweepIdleServers, withServersHeld } from '@/backend/services/mcp/mcpLeasePool';
import { retiringServerConfig } from '@/backend/services/mcp/retiringServers';
import { NOT_RUNNING_MESSAGE } from '@/backend/services/mcp/serverStatus';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StorageKey } from '@/shared/types/storage/storage';
import { loadItem } from '@/utils/storage/backend';
import { tellStoredChange } from '@/utils/storage/storedChanges';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { nextTurn, waitUntil } from '../helpers/waitFor';

const setIdleMinutes = (workspace: string, minutes: number) => {
  idleMinutesByWorkspace.set(workspace, minutes);
  runWithWorkspace(workspace, () => tellStoredChange(StorageKey.SPEECH_SETTINGS, undefined, { mcp: { idleCloseMinutes: minutes } }));
};

const FIXTURES = path.join(__dirname, 'fixtures');
const OTHER_WORKSPACE = 'idle-sweep-other';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe('closing tool servers nobody uses', () => {
  let dir: string;
  let pidFile: string;
  let service: MCPService;
  const startedPids = () => fs.existsSync(pidFile)
    ? fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number) : [];
  const runningPids = () => startedPids().filter(alive);

  function useServers(...names: string[]) {
    (configModule as unknown as { __configState: { configs: unknown[] } }).__configState.configs = names.map(name => ({
      name, transport: 'stdio', command: process.execPath, args: [path.join(FIXTURES, 'classicStdioServer.mjs')],
      env: { PID_FILE: pidFile }, rootPath: dir, disabled: false, _buildCommand: '', _installCommand: '',
    }) as MCPServerConfig);
  }

  /** Pretend nothing used the server for `minutes`. */
  function age(serverName: string, minutes: number, workspace = DEFAULT_WORKSPACE) {
    const record = runWithWorkspace(workspace, () => peekRuntime(serverName));
    if (!record) throw new Error(`No runtime for ${serverName}`);
    record.lastUsedAt = Date.now() - minutes * 60_000;
  }

  async function call(serverName: string, workspace = DEFAULT_WORKSPACE) {
    return runWithWorkspace(workspace, () => service.callTool(serverName, 'echo', {}));
  }

  beforeEach(() => {
    // Enough memory for every server here, unless a test says otherwise.
    jest.spyOn(os, 'totalmem').mockReturnValue(64 * 1024 ** 3);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flujo-idle-sweep-'));
    pidFile = path.join(dir, 'pids.txt');
    idleMinutesByWorkspace.clear();
    _resetLifecycleForTests();
    global.__mcp_starting_up = false;
    service = new MCPService();
    useServers('tools', 'other');
  });

  afterEach(async () => {
    getConversationStates().clear();
    for (const workspace of [DEFAULT_WORKSPACE, OTHER_WORKSPACE]) {
      await runWithWorkspace(workspace, () => service.disconnectAll('test cleanup'));
    }
    for (const pid of startedPids()) if (alive(pid)) process.kill(pid);
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('keeps a deleted server for the chats that began with it, starts it again for them, and closes it after the last', async () => {
    const chat = (startedAt: number) => ({
      status: 'running', statisticsRunStartedAt: startedAt,
      flowSnapshot: { id: 'a', nodes: [{ id: 'app', type: 'mcp', data: { properties: { boundServer: 'tools' } } }], edges: [] },
    }) as unknown as SharedState;
    const chats = getConversationStates();
    chats.set('before', chat(Date.now() - 1000));
    jest.spyOn(configModule, 'saveConfig').mockImplementation(async (saved) => {
      (configModule as unknown as { __configState: { configs: unknown[] } }).__configState.configs = [...saved.values()];
      return { success: true };
    });
    expect(await call('tools')).toMatchObject({ success: true });
    mockReleaseServerFiles.mockClear();

    expect(await service.deleteServerConfig('tools')).toMatchObject({ success: true });
    expect((await service.loadServerConfigs() as MCPServerConfig[]).map(config => config.name)).toEqual(['other']);
    expect(await call('tools')).toMatchObject({ success: true });
    await service.disconnectServer('tools');
    expect(await call('tools')).toMatchObject({ success: true });
    expect(runningPids()).toHaveLength(1);
    expect(mockReleaseServerFiles).not.toHaveBeenCalled();

    chats.set('after', chat(Date.now() + 60_000));
    chats.delete('before');
    await waitUntil(() => runningPids().length === 0);
    chats.delete('after');
    await waitUntil(() => retiringServerConfig('tools') === undefined);
    await waitUntil(() => mockReleaseServerFiles.mock.calls.length === 1);
    expect(await call('tools')).toMatchObject({ success: false });
  }, 30_000);

  it('lets a running call finish after its server was deleted', async () => {
    jest.spyOn(configModule, 'saveConfig').mockResolvedValue({ success: true });
    const lease = await service.acquireServerLease('tools');
    await service.deleteServerConfig('tools');
    expect(runningPids()).toHaveLength(1);
    lease.lease!.release();
    await waitUntil(() => runningPids().length === 0);
    await waitUntil(() => retiringServerConfig('tools') === undefined);
  }, 30_000);

  it('closes a server started by first use once it sat idle, and starts it again on the next call', async () => {
    expect(await call('tools')).toMatchObject({ success: true });
    const [first] = startedPids();
    expect(alive(first)).toBe(true);

    age('tools', 9);
    expect(await sweepIdleToolServers()).toEqual([]);
    expect(alive(first)).toBe(true);

    age('tools', 11);
    expect(await sweepIdleToolServers()).toEqual([{ workspace: DEFAULT_WORKSPACE, server: 'tools', reason: 'idle' }]);
    expect(jest.mocked(loadItem).mock.calls.filter(([key]) => key === StorageKey.SPEECH_SETTINGS)).toHaveLength(1);
    await waitUntil(() => !alive(first));
    expect(service.getClient('tools')).toBeUndefined();
    // Closed on purpose is no failure: the page shows it waiting for its next use.
    expect(await service.getServerStatus('tools')).toMatchObject({ status: 'disconnected', message: NOT_RUNNING_MESSAGE });

    expect(await call('tools')).toMatchObject({ success: true });
    expect(startedPids()).toHaveLength(2);
    expect(runningPids()).toEqual([startedPids()[1]]);
  }, 30_000);

  it('keeps a server that is pinned, held by a model turn or proxy request, or in a running call', async () => {
    useServers('pinned', 'held', 'leased');
    for (const name of ['pinned', 'held', 'leased']) expect(await call(name)).toMatchObject({ success: true });
    service.pinServer('pinned', 'always-on');
    const releaseTurn = await holdServers(['held'], 'model-turn');
    const lease = await service.acquireServerLease('leased');
    for (const name of ['pinned', 'held', 'leased']) age(name, 60);

    expect(await sweepIdleToolServers()).toEqual([]);
    expect(runningPids()).toHaveLength(3);

    // A release restarts the idle clock: the server was in use until then.
    releaseTurn();
    lease.lease!.release();
    expect(await sweepIdleToolServers()).toEqual([]);
    age('held', 11);
    age('leased', 11);
    expect((await sweepIdleToolServers()).map(closed => closed.server).sort()).toEqual(['held', 'leased']);
    expect(service.getClient('pinned')).toBeDefined();
  }, 30_000);

  it('keeps a server while a proxied request is running and closes it after', async () => {
    expect(await call('tools')).toMatchObject({ success: true });
    age('tools', 60);
    const swept = await withServersHeld(['tools'], 'mcp-proxy', () => sweepIdleToolServers());
    expect(swept).toEqual([]);
    expect(service.getClient('tools')).toBeDefined();
    age('tools', 11);
    expect(await sweepIdleToolServers()).toEqual([{ workspace: DEFAULT_WORKSPACE, server: 'tools', reason: 'idle' }]);
  }, 30_000);

  it('counts listing tools as use, so a just-listed server is not closed', async () => {
    expect(await call('tools')).toMatchObject({ success: true });
    age('tools', 60);
    expect((await service.listServerTools('tools')).tools.map(tool => tool.name)).toEqual(['echo']);
    expect(await sweepIdleToolServers()).toEqual([]);
    expect(runningPids()).toHaveLength(1);
  }, 30_000);

  it('keeps a server that reports work of its own until it reports that work is done', async () => {
    expect(await service.callTool('tools', 'echo', { busy: true })).toMatchObject({ success: true });
    await waitUntil(() => hasDemand('tools'));
    age('tools', 60);
    expect(await sweepIdleToolServers()).toEqual([]);

    expect(await service.callTool('tools', 'echo', { busy: false })).toMatchObject({ success: true });
    await waitUntil(() => !hasDemand('tools'));
    age('tools', 11);
    expect(await sweepIdleToolServers()).toEqual([{ workspace: DEFAULT_WORKSPACE, server: 'tools', reason: 'idle' }]);
  }, 30_000);

  it('forgets a busy notice when the connection goes, so a restarted server starts idle', async () => {
    expect(await service.callTool('tools', 'echo', { busy: true })).toMatchObject({ success: true });
    await waitUntil(() => hasDemand('tools'));
    await service.disconnectServer('tools');
    expect(hasDemand('tools')).toBe(false);
  }, 30_000);

  it('over the machine\'s server limit, closes the least recently used idle server first', async () => {
    jest.spyOn(os, 'totalmem').mockReturnValue(4 * 1024 ** 3);
    useServers('oldest', 'middle', 'newest');
    for (const name of ['oldest', 'middle', 'newest']) expect(await call(name)).toMatchObject({ success: true });
    age('oldest', 3);
    age('middle', 2);
    age('newest', 0.5);

    expect(await sweepIdleToolServers()).toEqual([{ workspace: DEFAULT_WORKSPACE, server: 'oldest', reason: 'capacity' }]);
    expect(service.getClient('middle')).toBeDefined();
    expect(service.getClient('newest')).toBeDefined();
  }, 30_000);

  it('leaves a server running when a call takes it while its close is being prepared', async () => {
    expect(await call('tools')).toMatchObject({ success: true });
    age('tools', 60);
    const closing = service.disconnectServer('tools', { onlyIf: () => !hasDemand('tools') });
    addLease('tools');
    expect(await closing).toMatchObject({ success: false });
    expect(service.getClient('tools')).toBeDefined();
    expect(runningPids()).toHaveLength(1);
  }, 30_000);

  it('sweeps every workspace with its own idle time; "never" keeps that workspace running', async () => {
    setIdleMinutes(DEFAULT_WORKSPACE, 5);
    setIdleMinutes(OTHER_WORKSPACE, 0);
    expect(await call('tools')).toMatchObject({ success: true });
    expect(await call('other', OTHER_WORKSPACE)).toMatchObject({ success: true });
    age('tools', 6);
    age('other', 600, OTHER_WORKSPACE);

    expect(await sweepIdleToolServers()).toEqual([{ workspace: DEFAULT_WORKSPACE, server: 'tools', reason: 'idle' }]);
    expect(runWithWorkspace(OTHER_WORKSPACE, () => service.getClient('other'))).toBeDefined();
    expect(runningPids()).toHaveLength(1);
  }, 30_000);
});

describe('a lease and a close at the same time', () => {
  beforeEach(() => _resetLifecycleForTests());

  it('waits for a close in progress and then gets a fresh connection, never the closing one', async () => {
    markConnected('closing');
    const closingClient = { name: 'closing' } as unknown as Client;
    const freshClient = { name: 'fresh' } as unknown as Client;
    let current: Client | undefined = closingClient;
    let finishClose!: () => void;
    const teardown = beginTeardown('closing', 'test', () => new Promise<void>(resolve => {
      finishClose = () => { current = undefined; resolve(); };
    }));
    const backend = {
      getClient: () => current,
      connectServer: jest.fn(async () => { current = freshClient; markConnected('closing'); return { success: true }; }),
      disconnectServer: jest.fn(async () => ({ success: true })),
      isServerDisabled: jest.fn(async () => false),
    };

    const acquiring = acquireLease(backend, 'closing');
    await waitUntil(() => backend.isServerDisabled.mock.calls.length > 0);
    await nextTurn();
    expect(backend.connectServer).not.toHaveBeenCalled();
    finishClose();
    await teardown;

    const { lease } = await acquiring;
    expect(lease?.client).toBe(freshClient);
    lease?.release();
  });

  it('the sweep asks the service to close only while the server is still idle', async () => {
    markConnected('quiet');
    peekRuntime('quiet')!.lastUsedAt = Date.now() - 60 * 60_000;
    const backend = {
      getClient: () => ({}) as Client,
      connectServer: jest.fn(),
      isServerDisabled: jest.fn(async () => false),
      disconnectServer: jest.fn(async (_name: string, options?: { onlyIf?: () => boolean }) => {
        addLease('quiet');
        return { success: options?.onlyIf?.() !== false };
      }),
    };
    expect(await sweepIdleServers(backend, 10 * 60_000)).toEqual([]);
    expect(backend.disconnectServer).toHaveBeenCalledWith('quiet', { onlyIf: expect.any(Function) });
  });
});
