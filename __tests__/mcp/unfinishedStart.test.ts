/** An app that is still trying to start stops trying as soon as nobody wants it like that, and one that runs starts again with new settings (real programs, real service). */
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

type Place = { arrived: number; goOn: Promise<void> };
/** Who wants an app to run waits here, before its start begins. */
let mockWanting: Place;
jest.mock('@/backend/services/mcp/startRefusal', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/mcp/startRefusal')>('@/backend/services/mcp/startRefusal');
  return { ...actual, startRefusal: async (...given: Parameters<typeof actual.startRefusal>) => {
    mockWanting.arrived += 1;
    await mockWanting.goOn;
    return actual.startRefusal(...given);
  } };
});
/** Who starts an app or looks whether it runs waits here, with the settings it has read. */
let mockLooking: Place;
jest.mock('@/backend/services/mcp/runtimeHomeIsolation', () => ({
  resolveRuntimeHomeIsolation: async () => { mockLooking.arrived += 1; await mockLooking.goOn; return false; },
}));
/** A call with this argument waits here, when it has the app and is not yet sent to it. */
let mockCalling: Place;
jest.mock('@/backend/utils/resolveGlobalVars', () => {
  const actual = jest.requireActual<typeof import('@/backend/utils/resolveGlobalVars')>('@/backend/utils/resolveGlobalVars');
  return { ...actual, resolveGlobalVars: async (...given: Parameters<typeof actual.resolveGlobalVars>) => {
    if (given[0] && typeof given[0] === 'object' && 'holds' in given[0]) { mockCalling.arrived += 1; await mockCalling.goOn; }
    return actual.resolveGlobalVars(...given);
  } };
});

/** Far less than an app has to answer (80 seconds), and enough for a busy computer. */
const AT_ONCE_MS = 15_000;

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
let service: MCPService;
let pidFile: string;

const app = (program: string, more: Partial<MCPServerConfig> = {}) => ({
  name: 'notes', transport: 'stdio', command: process.execPath, args: [path.join(__dirname, 'fixtures', program)],
  env: { PID_FILE: pidFile }, disabled: false, ...more,
}) as MCPServerConfig;
/** Everybody who comes to a place from now on waits there until `goOn`. */
const hold = (place: Place) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  Object.assign(place, { arrived: 0, goOn: promise });
  return { goOn: resolve, somebodyWaits: (many = 1) => waitUntil(() => place.arrived >= many) };
};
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
  mockWanting = { arrived: 0, goOn: Promise.resolve() };
  mockLooking = { arrived: 0, goOn: Promise.resolve() };
  mockCalling = { arrived: 0, goOn: Promise.resolve() };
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

it('starts with the last of two changes that come right after each other', async () => {
  const { goOn, somebodyWaits } = hold(mockWanting);
  const broken = service.updateServerConfig('notes', app('', { args: ['--eval', 'process.exit(1)'] }), { add: true });
  await somebodyWaits();
  const repaired = service.updateServerConfig('notes', { args: [path.join(__dirname, 'fixtures', 'waitingStdioServer.mjs')] });
  await somebodyWaits(2);
  goOn();
  await Promise.all([broken, repaired]);
  expect(await service.getServerStatus('notes')).toMatchObject({ status: 'connected' });
  expect(await started()).toHaveLength(1);
});

it('who waited for it to start gets the one with the new settings', async () => {
  const { attempt } = await silentProgram();
  const waiting = [service.connectServer('notes'), service.connectServer('notes')];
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

describe('an app that runs and gets other settings', () => {
  const pidOf = async (name: string, args: Record<string, unknown> = {}) => {
    const { success, data: result, error } = await service.callTool(name, 'wait', args);
    if (!success) throw new Error(error);
    return Number((result as { content: { text: string }[] }).content[0].text);
  };
  const isSaved = (name: string, folder: string) => waitUntil(async () =>
    (await service.loadServerConfigs() as MCPServerConfig[]).some(saved => saved.name === name && saved.folder === folder));

  beforeEach(async () => { await service.updateServerConfig('notes', app('waitingStdioServer.mjs'), { add: true }); });

  it.each(['notes', 'diary'])('runs as %s with settings that are saved while somebody looks whether it runs', async name => {
    const before = await pidOf('notes');
    const { goOn, somebodyWaits } = hold(mockLooking);
    const looking = service.connectServer('notes');
    await somebodyWaits();
    const saving = service.updateServerConfig('notes', { name, folder: 'Mine', args: [path.join(__dirname, 'fixtures', 'waitingStdioServer.mjs'), 'again'] });
    await isSaved(name, 'Mine');
    goOn();

    expect(await looking).toEqual({ success: true });
    expect(await saving).toMatchObject({ name });
    expect(await service.getServerStatus(name)).toEqual(expect.objectContaining({ status: 'connected' }));
    expect(await started()).toEqual([before, await pidOf(name)]);
    await waitUntil(() => !isRunning(before));
  });

  it('answers a call that began before, and the next one with its new settings', async () => {
    const before = await pidOf('notes');
    const { goOn, somebodyWaits } = hold(mockCalling);
    const calling = pidOf('notes', { holds: true });
    await somebodyWaits();
    await service.updateServerConfig('notes', { name: 'diary', args: [path.join(__dirname, 'fixtures', 'waitingStdioServer.mjs'), 'again'] });
    expect(await pidOf('notes')).not.toBe(before);
    goOn();

    expect(await calling).toBe(before);
    expect(await started()).toEqual([before, await pidOf('diary')]);
    await waitUntil(() => !isRunning(before));
  });
});
