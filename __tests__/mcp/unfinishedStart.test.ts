/** An app that is still trying to start stops trying as soon as nobody wants it like that (real programs, real service). */
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { MCPService } from '@/backend/services/mcp';
import { saveConfig } from '@/backend/services/mcp/config';
import { _resetLifecycleForTests, peekRuntime } from '@/backend/services/mcp/lifecycleCoordinator';
import { acquireLease } from '@/backend/services/mcp/mcpLeasePool';
import { withServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { useTemporaryDataDir } from '../accounts/helpers';
import { isRunning } from '../helpers/isRunning';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/services/mcp/runtimeHomeIsolation', () => ({ resolveRuntimeHomeIsolation: async () => false }));

/** Far less than an app has to answer (80 seconds), and enough for a busy computer. */
const AT_ONCE_MS = 15_000;

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
let service: MCPService;
let pidFile: string;

const app = (program: string, more: Partial<MCPServerConfig> = {}) => ({
  name: 'notes', transport: 'stdio', command: process.execPath, args: [path.join(__dirname, 'fixtures', program)],
  env: { PID_FILE: pidFile }, disabled: false, ...more,
}) as MCPServerConfig;
const started = async () => (await fs.readFile(pidFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);

async function silentProgram(): Promise<{ pid: number; attempt: Promise<unknown> }> {
  const attempt = service.updateServerConfig('notes', app('silentStdioServer.mjs'), { add: true });
  await waitUntil(async () => (await started()).length === 1);
  return { pid: (await started())[0], attempt };
}

async function atOnce<T>(work: Promise<T>): Promise<T> {
  const before = performance.now();
  const result = await work;
  expect(performance.now() - before).toBeLessThan(AT_ONCE_MS);
  return result;
}

beforeEach(async () => {
  data = await useTemporaryDataDir();
  pidFile = path.join(process.env.FLUJO_DATA_DIR!, 'started');
  _resetLifecycleForTests();
  service = new MCPService();
});
afterEach(async () => {
  await service.disconnectAll('test');
  await data.restore();
});

it('is deleted at once, and its program ends', async () => {
  const { pid, attempt } = await silentProgram();
  expect(await atOnce(service.deleteServerConfig('notes'))).toMatchObject({ success: true });
  await attempt;
  expect(isRunning(pid)).toBe(false);
  expect(await service.loadServerConfigs()).toEqual([]);
  expect(await started()).toHaveLength(1);
});

it('is deleted at once also while a chat waits for it, and the chat hears it', async () => {
  const { pid, attempt } = await silentProgram();
  const uses = { id: 'agent', name: 'Agent', edges: [], nodes: [{ id: 'app', type: 'mcp', data: { type: 'mcp', properties: { boundServer: 'notes' } } }] };
  getConversationStates().set('chat', { conversationId: 'chat', status: 'running', flowSnapshot: uses } as unknown as SharedState);
  try {
    const waiting = acquireLease(service, 'notes');
    expect(await atOnce(service.deleteServerConfig('notes'))).toMatchObject({ success: true });
    expect(await atOnce(waiting)).toMatchObject({ success: false });
    await attempt;
    expect(isRunning(pid)).toBe(false);
    expect(await atOnce(acquireLease(service, 'notes'))).toMatchObject({ success: false });
    expect(await started()).toHaveLength(1);
  } finally {
    getConversationStates().delete('chat');
  }
});

it('is switched off at once', async () => {
  const { pid, attempt } = await silentProgram();
  expect(await atOnce(service.updateServerConfig('notes', { disabled: true }))).toMatchObject({ disabled: true });
  await attempt;
  expect(isRunning(pid)).toBe(false);
  expect(peekRuntime('notes')?.connectPromise).toBeUndefined();
  expect(service.getClient('notes')).toBeUndefined();
});

it('starts with its new settings at once', async () => {
  const { pid, attempt } = await silentProgram();
  await atOnce(service.updateServerConfig('notes', { args: [path.join(__dirname, 'fixtures', 'waitingStdioServer.mjs')] }));
  await attempt;
  expect(isRunning(pid)).toBe(false);
  expect(await service.getServerStatus('notes')).toMatchObject({ status: 'connected' });
});

it('who waited for it to start gets the one with the new settings', async () => {
  const { attempt } = await silentProgram();
  const waiting = [service.connectServer('notes'), service.connectServer(app('silentStdioServer.mjs'))];
  await atOnce(service.updateServerConfig('notes', { args: [path.join(__dirname, 'fixtures', 'waitingStdioServer.mjs')] }));
  expect(await atOnce(Promise.all(waiting))).toEqual([{ success: true }, { success: true }]);
  await attempt;
  expect(await started()).toHaveLength(2);
});

it('who waited for one that begins again under its new name gets that one', async () => {
  const { attempt } = await silentProgram();
  const waiting = service.connectServer('notes');
  await withServerConfigTurn((turn) => saveConfig(new Map([['notes', app('silentStdioServer.mjs', { trustedHost: {} })]]), turn));
  await atOnce(service.updateServerConfig('notes', { ...app('waitingStdioServer.mjs'), name: 'diary', trustedHost: undefined }));
  expect(await atOnce(waiting)).toEqual({ success: true });
  await attempt;
  expect(await service.getServerStatus('diary')).toMatchObject({ status: 'connected' });
  expect(await started()).toHaveLength(2);
});

it('who waited for it hears that it is switched off, and nothing starts again', async () => {
  const { attempt } = await silentProgram();
  const waiting = service.connectServer('notes');
  await service.updateServerConfig('notes', { disabled: true });
  expect(await atOnce(waiting)).toMatchObject({ success: false });
  await attempt;
  expect(await started()).toHaveLength(1);
});

it('goes on trying when it is only shown differently or saved unchanged', async () => {
  const { pid } = await silentProgram();
  await service.updateServerConfig('notes', { favorite: true } as Partial<MCPServerConfig>);
  const again = service.updateServerConfig('notes', app('silentStdioServer.mjs'));
  await waitUntil(async () => Boolean((await service.loadServerConfigs() as MCPServerConfig[])[0]?.favorite));
  expect(isRunning(pid)).toBe(true);
  await service.deleteServerConfig('notes');
  await again;
  expect(await started()).toEqual([pid]);
});

it('of an address that never answers is deleted at once, too', async () => {
  let asked = 0;
  const silent = http.createServer(() => { asked += 1; }).listen(0, '127.0.0.1');
  await waitUntil(() => silent.listening);
  const serverUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/mcp`;
  const attempt = service.updateServerConfig('notes', { name: 'notes', transport: 'streamable', serverUrl } as MCPServerConfig, { add: true });
  await waitUntil(() => asked > 0);
  await atOnce(service.deleteServerConfig('notes'));
  await attempt;
  silent.closeAllConnections();
  await new Promise(resolve => { silent.close(resolve); });
});
