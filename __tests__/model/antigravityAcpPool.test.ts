import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BridgeTool } from '@/backend/services/model/adapters/codexToolBridge';

const PEER = path.join(__dirname, 'fixtures', 'agyAcpPeer.cjs');
let mockScenario: Record<string, unknown> = {};
let mockPeerLog = '';
let mockRoot = '';
let mockSpawns = 0;
let mockBridgeTools: BridgeTool[][] = [];
let mockListTools: Array<(() => void) | undefined> = [];
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
jest.mock('@/utils/workspace', () => ({ ...jest.requireActual('@/utils/workspace'), getWorkspaceDataDir: () => path.join(mockRoot, 'workspace') }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({
  assertHostAccess: jest.fn(async () => {}),
  mayUseComputerSignIn: jest.fn(async () => true),
}));
jest.mock('@/backend/services/model/adapters/codexToolBridge', () => ({
  startCodexToolBridge: jest.fn(async (tools: BridgeTool[], _instructions: unknown, _stable: unknown, _owned: unknown, onListTools?: () => void) => {
    mockBridgeTools.push(tools);
    mockListTools.push(onListTools);
    // agy lists the session's tools as soon as it connects.
    setTimeout(() => onListTools?.(), 5);
    return { url: `http://127.0.0.1:1/mcp/${mockBridgeTools.length}`, close: jest.fn(async () => {}), bindNativeThread: () => {} };
  }),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => {
  const actual = jest.requireActual('@/backend/services/model/adapters/antigravityAcpProfile');
  return {
    ...actual,
    agyLaunch: async (profile: { workDir: string }, purpose: never, extraArgs: string[], options?: { apiKey?: string }) => {
      mockSpawns++;
      return {
        command: process.execPath, args: [PEER, ...actual.agyArguments(profile, purpose, extraArgs)], cwd: profile.workDir,
        env: { ...actual.agyEnvironment(profile, process.env, options?.apiKey), ACP_PEER_SCENARIO: JSON.stringify(mockScenario), ACP_PEER_LOG: mockPeerLog },
        version: '1.5.22',
      };
    },
    resolveAgyRuntime: async () => ({ binary: process.execPath, version: '1.5.22' }),
  };
});

import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { _setAgyAccountAuthenticateTimeoutForTests } from '@/backend/services/model/adapters/antigravityAcpConnection';
import {
  antigravityPoolSnapshot, antigravitySignInGeneration, leaseAntigravitySession, listAntigravityModels, maxParkedAntigravitySessions,
  resetAntigravityProfile, reopenAntigravityProfile, withAntigravityConnection, _resetAntigravityPoolForTests, _setAntigravityMemoryForTests,
  type AntigravityLease, type OpenAntigravitySessionOptions,
} from '@/backend/services/model/adapters/antigravityAcpPool';
import { antigravityAccountProfile, antigravityProfileFor, _resetAntigravityProfileSweepForTests } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { runAntigravityRecheck, _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import { nextTurn, waitForCalls, waitUntil } from '../helpers/waitFor';

const GiB = 1024 * 1024 * 1024;
interface PeerEntry { event: string; message?: { method?: string; params?: Record<string, unknown> } }
async function peerLog(): Promise<PeerEntry[]> {
  const text = await fs.readFile(mockPeerLog, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as PeerEntry);
}
const methods = async () => (await peerLog()).filter(entry => entry.event === 'received').map(entry => entry.message?.method);
const count = async (method: string) => (await methods()).filter(each => each === method).length;
/** Let go of the answers the scenario holds back (`holds`, `holdCommands`; see fixtures/agyAcpPeer.cjs). */
const release = (name: string) => fs.writeFile(path.join(mockRoot, `release-${name.replace(/[^a-z0-9]+/gi, '-')}`), '');

async function lease(overrides: Partial<OpenAntigravitySessionOptions> = {}): Promise<AntigravityLease> {
  return leaseAntigravitySession({
    profile: await antigravityProfileFor('synthetic-key'), apiKey: 'synthetic-key', tools: [], model: 'default',
    deadlineAt: Date.now() + 20_000, ...overrides,
  });
}

beforeEach(async () => {
  mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-acp-pool-'));
  mockPeerLog = path.join(mockRoot, 'peer.log');
  mockScenario = {};
  mockSpawns = 0;
  mockBridgeTools = [];
  mockListTools = [];
  jest.mocked(assertHostAccess).mockReset().mockResolvedValue(undefined);
  _resetAntigravitySignInForTests();
  await _resetAntigravityProfileSweepForTests();
});
afterEach(async () => {
  await _resetAntigravityPoolForTests();
  await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('one agy per profile, also when several turns start it at once', async () => {
  const leases = await Promise.all([lease(), lease(), lease()]);
  expect(mockSpawns).toBe(1);
  expect(new Set(leases.map(each => each.sessionId)).size).toBe(3);
  expect(await count('authenticate')).toBe(1);
  expect(antigravityPoolSnapshot().fronts).toHaveLength(1);
  for (const each of leases) await each.release(false);
  expect(await count('session/close')).toBe(3);
  expect(antigravityPoolSnapshot().sessions).toEqual([]);
});

test('a parked session is reused without any ACP call; a released one-off is closed', async () => {
  const first = await lease();
  await first.release(true);
  expect(antigravityPoolSnapshot().sessions).toEqual([{ id: first.sessionId, profile: first.profile.id, state: 'idle' }]);
  const before = (await methods()).length;
  const again = await lease({ resumeId: first.sessionId });
  expect(again.continued).toBe(true);
  expect(again.sessionId).toBe(first.sessionId);
  expect((await methods()).length).toBe(before);
  await again.release(false);
  expect(await count('session/close')).toBe(1);
});

test('a saved session is resumed; when agy asks for load it is loaded with its replay dropped; when it is gone a new one starts', async () => {
  const id = '22222222-2222-4222-8222-222222222222';
  mockScenario = { resume: 'ok' };
  const resumed = await lease({ resumeId: id });
  expect(resumed).toMatchObject({ continued: true, sessionId: id });
  await resumed.release(false);
  await _resetAntigravityPoolForTests();

  mockScenario = { resume: 'retry-load', load: 'ok' };
  const updates: string[] = [];
  const loaded = await lease({ resumeId: id });
  loaded.bind({ update: update => updates.push(update.sessionUpdate), permission: async () => ({ outcome: { outcome: 'cancelled' } }), tools: new Map() }, () => {});
  expect(loaded).toMatchObject({ continued: true, sessionId: id });
  expect(updates).toEqual([]);
  expect(await count('session/load')).toBe(1);
  await loaded.release(false);
  await _resetAntigravityPoolForTests();

  mockScenario = { resume: 'retry-load', load: 'not-found' };
  const fresh = await lease({ resumeId: id });
  expect(fresh.continued).toBe(false);
  expect(fresh.sessionId).not.toBe(id);
  expect(await count('session/new')).toBe(1);
  await fresh.release(false);
});

test('a session agy continues on its own after resume is never used: it is cancelled, closed, and a new one starts', async () => {
  mockScenario = { resume: 'ok', autoRunAfterResume: true };
  const id = '33333333-3333-4333-8333-333333333333';
  const fresh = await lease({ resumeId: id });
  expect(fresh.continued).toBe(false);
  expect(fresh.sessionId).not.toBe(id);
  const received = (await peerLog()).filter(entry => entry.event === 'received' && entry.message?.params?.sessionId === id).map(entry => entry.message?.method);
  expect(received).toEqual(expect.arrayContaining(['session/resume', 'session/cancel', 'session/close']));
  await fresh.release(false);
});

test('model and effort are set after every open, and a level agy lowers on its own is refused', async () => {
  const opened = await lease({ model: 'gemini-4-neon', effort: 'xhigh' });
  const sets = (await peerLog()).filter(entry => entry.message?.method === 'session/set_config_option').map(entry => entry.message!.params);
  expect(sets).toEqual([
    { sessionId: opened.sessionId, configId: 'model', value: 'gemini-4-neon' },
    { sessionId: opened.sessionId, configId: 'thought_level', value: 'xhigh' },
  ]);
  await opened.release(false);
  await expect(lease({ model: 'gemini-3.1-pro', effort: 'max' })).rejects.toMatchObject({ code: 'effort_unavailable',
    message: 'This Antigravity model has no "max" effort level. It offers low, high. Choose one of them in the model settings.' });
  await expect(lease({ model: 'no-such-model' })).rejects.toMatchObject({ code: 'model_unavailable' });
  await _resetAntigravityPoolForTests();
  mockScenario = { silentlyLowerTo: 'low' };
  await expect(lease({ model: 'gemini-4-neon-high' })).rejects.toMatchObject({ code: 'effort_unavailable' });
  // Every refused session was closed again.
  expect(antigravityPoolSnapshot().sessions).toEqual([]);
});

test('a refused level names only the levels FLUJO offers, never agy\'s "none"', async () => {
  mockScenario = { levels: { 'gemini-3.1-pro': ['none', 'low', 'high'], 'gemini-3.6-flash': ['none'] } };
  await expect(lease({ model: 'gemini-3.1-pro', effort: 'medium' })).rejects.toMatchObject({ code: 'effort_unavailable',
    message: 'This Antigravity model has no "medium" effort level. It offers low, high. Choose one of them in the model settings.' });
  await expect(lease({ model: 'gemini-3.6-flash', effort: 'low' })).rejects.toMatchObject({ code: 'effort_unavailable',
    message: 'This Antigravity model has no effort levels. Clear the effort setting in the model settings.' });
  expect(antigravityPoolSnapshot().sessions).toEqual([]);
});

test('agy\'s default agent instead of FLUJO\'s stops before anything is sent; no command list at all is not fatal', async () => {
  mockScenario = { defaultAgent: true };
  await expect(lease()).rejects.toMatchObject({ code: 'agent_not_applied',
    message: 'Antigravity 1.5.22 does not keep to the limits FLUJO sets for it, so FLUJO sent it nothing. Update FLUJO. Until then, choose another AI model.' });
  expect(await count('session/prompt')).toBe(0);
  await _resetAntigravityPoolForTests();
  mockScenario = { noCommands: true };
  const opened = await lease();
  expect(opened.sessionId).toBeTruthy();
  await opened.release(false);
});

test('a session in default mode stays; another mode is switched back to default', async () => {
  mockScenario = { mode: 'accept-edits' };
  const opened = await lease();
  expect((await peerLog()).find(entry => entry.message?.method === 'session/set_mode')?.message?.params).toEqual({ sessionId: opened.sessionId, modeId: 'default' });
  await opened.release(false);
  await _resetAntigravityPoolForTests();
  mockScenario = { mode: 'accept-edits', refuseMode: true };
  await expect(lease()).rejects.toMatchObject({ code: 'agy_incompatible' });
});

test('the bridge routes tool calls to the turn holding the session, and to nobody once it ended', async () => {
  const handler = jest.fn(async () => ({ content: [{ type: 'text' as const, text: 'ran' }] }));
  const opened = await lease({ tools: [{ name: 'srv__lookup', description: 'Looks up.', inputSchema: { type: 'object', properties: {} } }] });
  expect(opened.toolNames).toEqual(new Set(['srv__lookup']));
  const [tool] = mockBridgeTools[0];
  opened.bind({ update: () => {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }), tools: new Map([['srv__lookup', handler]]) }, () => {});
  await expect(tool.handler({ q: 1 })).resolves.toEqual({ content: [{ type: 'text', text: 'ran' }] });
  expect(handler).toHaveBeenCalledWith({ q: 1 }, undefined, undefined);
  await opened.release(true);
  await expect(tool.handler({})).resolves.toMatchObject({ isError: true, content: [{ text: 'This agentic turn has ended; no further tools may run.' }] });
  const [server] = (await peerLog()).filter(entry => entry.message?.method === 'session/new').map(entry => entry.message!.params!.mcpServers);
  expect(server).toEqual([{ type: 'http', name: 'flujo', url: 'http://127.0.0.1:1/mcp/1', headers: [] }]);
});

test('agy\'s messages and tool calls run in the context of the turn holding the session, not the one that opened it', async () => {
  const turn = new AsyncLocalStorage<string>();
  mockScenario = { prompts: [{ steps: [{ text: 'hello' }] }] };
  const opened = await turn.run('first turn', () => lease({ tools: [{ name: 'srv__lookup', description: 'Looks up.', inputSchema: undefined }] }));
  const [tool] = mockBridgeTools[0];
  const seen: string[] = [];
  turn.run('second turn', () => opened.bind({
    update: () => { seen.push(`update in ${turn.getStore()}`); }, permission: async () => ({ outcome: { outcome: 'cancelled' } }),
    tools: new Map([['srv__lookup', async () => ({ content: [{ type: 'text' as const, text: `tool in ${turn.getStore()}` }] })]]),
  }, () => {}));
  await expect(turn.run('the bridge server', () => tool.handler({}))).resolves.toEqual({ content: [{ type: 'text', text: 'tool in second turn' }] });
  const picture = { type: 'image' as const, data: 'YQ==', mimeType: 'image/png' };
  expect(opened.takesPictures).toBe(true);
  await turn.run('a third turn', () => opened.prompt('x', 10_000, [picture]));
  const asked = (await peerLog()).findLast(({ message }) => message?.method === 'session/prompt');
  expect(asked?.message?.params).toMatchObject({ prompt: [{ type: 'text', text: 'x' }, picture] });
  expect(seen).toContain('update in second turn');
  await opened.release(false);
});

test('two keys get two agy processes, each with only its own key; the account\'s agy gets none', async () => {
  const first = await lease();
  const second = await lease({ profile: await antigravityProfileFor('other-key'), apiKey: 'other-key' });
  const signedIn = await leaseAntigravitySession({ profile: antigravityAccountProfile(), apiKey: '', tools: [], model: 'default', deadlineAt: Date.now() + 20_000 });
  expect(first.profile.id).not.toBe(second.profile.id);
  expect(mockSpawns).toBe(3);
  const keys = (await peerLog()).filter(entry => entry.event === 'start').map(entry => (entry as { env?: { GEMINI_API_KEY: string | null } }).env?.GEMINI_API_KEY);
  expect(keys.sort()).toEqual(['other-key', 'synthetic-key', null].sort());
  for (const held of [first, second, signedIn]) await held.release(false);
});

test('a session nobody opened that acts while another opens is cancelled and closed', async () => {
  const stray = '44444444-4444-4444-8444-444444444444';
  mockScenario = { strayDuringNew: stray };
  const opened = await lease();
  await waitUntil(async () => (await peerLog()).some(entry => entry.message?.method === 'session/close' && entry.message.params?.sessionId === stray));
  const forStray = (await peerLog()).filter(entry => entry.message?.params?.sessionId === stray).map(entry => entry.message?.method);
  expect(forStray).toEqual(['session/cancel', 'session/close']);
  await opened.release(false);
});

describe('waiting is bounded by the turn', () => {
  test('a turn that is stopped while agy starts stops waiting at once; agy\'s start goes on for the next turn', async () => {
    // agy keeps its sign-in answer back until the test lets it go.
    mockScenario = { holds: { authenticate: 1 } };
    const controller = new AbortController();
    const stopped = lease({ signal: controller.signal });
    await waitUntil(async () => (await count('authenticate')) === 1);
    controller.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    await release('authenticate');
    const next = await lease();
    expect(mockSpawns).toBe(1);
    await next.release(false);
  });

  test('a session request ignores the startup deadline, then closes a late answer after Stop', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      mockScenario = { holds: { 'session/new': 2 } };
      const first = await lease();
      await first.release(false);
      const controller = new AbortController();
      const opening = lease({ deadlineAt: Date.now() + 300, signal: controller.signal });
      let settled = false;
      void opening.then(() => { settled = true; }, () => { settled = true; });
      await waitUntil(async () => (await count('session/new')) === 2);
      await jest.advanceTimersByTimeAsync(301);
      expect(settled).toBe(false);
      controller.abort();
      await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
      await release('session/new');
      await waitUntil(async () => (await count('session/close')) === 2);
      expect(antigravityPoolSnapshot().sessions).toEqual([]);
      expect(antigravityPoolSnapshot().fronts).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a slow agy that answers a sign-of-life question keeps its time until Stop', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      _setAntigravityMemoryForTests({ usable: () => 8 * GiB, available: () => 8 * GiB });
      mockScenario = { silent: ['session/new'] };
      const controller = new AbortController();
      const opening = lease({ deadlineAt: Date.now() + 30 * 60_000, signal: controller.signal });
      opening.catch(() => {});
      while (!(await methods()).includes('session/new')) await new Promise(resolve => setImmediate(resolve));
      for (let asked = 1; asked <= 4; asked++) {
        await jest.advanceTimersByTimeAsync(90_000);
        while (await count('_flujo/ping') < asked) await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => jest.requireActual('node:timers').setTimeout(resolve, 100));
      }
      expect(mockSpawns).toBe(1);
      expect(antigravityPoolSnapshot().fronts).toHaveLength(1);
      controller.abort();
      await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      jest.useRealTimers();
    }
  }, 30_000);

  test('an agy that gives no sign of life is stopped and the turn goes on with a fresh one', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      _setAntigravityMemoryForTests({ usable: () => 8 * GiB, available: () => 8 * GiB });
      mockScenario = { silent: ['session/new', '_flujo/ping'] };
      const opening = lease({ deadlineAt: Date.now() + 60_000 });
      opening.catch(() => {});
      while (!(await methods()).includes('session/new')) await new Promise(resolve => setImmediate(resolve));
      mockScenario = {};
      await jest.advanceTimersByTimeAsync(90_000);
      while (!(await count('_flujo/ping'))) await new Promise(resolve => setImmediate(resolve));
      await jest.advanceTimersByTimeAsync(90_000);
      while (mockSpawns < 2) {
        await jest.advanceTimersByTimeAsync(1);
        await new Promise(resolve => setImmediate(resolve));
      }
      jest.useRealTimers();
      const opened = await opening;
      expect(await count('_flujo/ping')).toBe(1);
      expect(mockSpawns).toBe(2);
      await opened.release(false);
    } finally {
      jest.useRealTimers();
    }
  }, 30_000);

  test('a turn stopped after a saved conversation was reopened keeps that conversation for the next turn', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    const profile = await antigravityProfileFor('synthetic-key');
    await writeConversation(profile.geminiDir, id);
    // agy keeps the command list of the reopened conversation back until the test lets it go.
    mockScenario = { resume: 'ok', holdCommands: true };
    const controller = new AbortController();
    const stopped = lease({ resumeId: id, signal: controller.signal });
    await waitUntil(async () => (await methods()).includes('session/resume'));
    controller.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    expect(await methods()).not.toContain('session/prompt');
    expect(await conversationExists(profile.geminiDir, id)).toBe(true);
    await release('commands');
    const next = await lease({ resumeId: id });
    expect(next).toMatchObject({ continued: true, sessionId: id });
    await next.release(false);
  });

  test('an agy idle for almost ten minutes is not stopped under a turn that is still opening', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      let available = 8 * GiB;
      _setAntigravityMemoryForTests({ usable: () => 8 * GiB, available: () => available });
      const first = await lease({ deadlineAt: Date.now() + 30 * 60_000 });
      await first.release(false);
      await jest.advanceTimersByTimeAsync(10 * 60_000 - 2_000);
      available = 0;
      const opening = lease({ deadlineAt: Date.now() + 30 * 60_000 });
      // Let the turn reach its wait for memory.
      for (let spin = 0; spin < 200; spin++) await new Promise(resolve => setImmediate(resolve));
      await jest.advanceTimersByTimeAsync(3_000);
      expect(antigravityPoolSnapshot().fronts).toHaveLength(1);
      available = 8 * GiB;
      await jest.advanceTimersByTimeAsync(500);
      jest.useRealTimers();
      const opened = await opening;
      expect(mockSpawns).toBe(1);
      await opened.release(false);
    } finally {
      jest.useRealTimers();
    }
  }, 30_000);
});

describe('memory', () => {
  test('parked sessions scale with the memory this process may use', () => {
    expect(maxParkedAntigravitySessions(1 * GiB)).toBe(1);
    expect(maxParkedAntigravitySessions(4 * GiB)).toBe(2);
    expect(maxParkedAntigravitySessions(64 * GiB)).toBe(32);
  });

  test('more parked sessions than memory allows close the oldest first', async () => {
    _setAntigravityMemoryForTests({ usable: () => 4 * GiB, available: () => 8 * GiB });
    const leases = [await lease(), await lease(), await lease()];
    for (const each of leases) await each.release(true);
    const idleIds = () => antigravityPoolSnapshot().sessions.filter(session => session.state === 'idle').map(session => session.id);
    await waitUntil(() => idleIds().length === 2);
    const idle = idleIds();
    expect(idle).toEqual([leases[1].sessionId, leases[2].sessionId]);
  });

  test('short on memory: a parked session makes room; with none, the turn waits and gives up only at its deadline', async () => {
    let available = 8 * GiB;
    _setAntigravityMemoryForTests({ usable: () => 8 * GiB, available: () => available });
    const parked = await lease();
    await parked.release(true);
    available = 0;
    const waiting = lease();
    // The parked session is closed to make room; memory is freed when its worker ends.
    await waitUntil(() => !antigravityPoolSnapshot().sessions.some(session => session.id === parked.sessionId));
    available = 8 * GiB;
    _setAntigravityMemoryForTests({ usable: () => 8 * GiB, available: () => available });
    const admitted = await waiting;
    await admitted.release(false);
    available = 0;
    await expect(lease({ deadlineAt: Date.now() + 600 })).rejects.toMatchObject({ code: 'memory_wait_expired', transient: true });
  });

  test('short on memory, parked sessions are closed one at a time, each after the one before has ended', async () => {
    let free = 16 * GiB;
    const available = jest.fn(() => free);
    _setAntigravityMemoryForTests({ usable: () => 16 * GiB, available });
    // agy does not end a worker until the test lets it.
    mockScenario = { holds: { 'session/close': 1 } };
    const held = [await lease(), await lease(), await lease()];
    for (const each of held) await each.release(true);
    free = 0;
    const waiting = lease({ deadlineAt: Date.now() + 20_000 });
    await waitUntil(async () => (await count('session/close')) === 1);
    // Two more passes of the memory wait, each of which would close another parked session if it could.
    await waitForCalls(available, available.mock.calls.length + 2);
    const states = antigravityPoolSnapshot().sessions.map(session => session.state).sort();
    expect(states).toEqual(['closing', 'idle', 'idle']);
    free = 16 * GiB;
    await release('session/close');
    const admitted = await waiting;
    await admitted.release(false);
  });
});

describe('agy ending', () => {
  test('a crash ends the open sessions of that agy and the next turn starts a new one', async () => {
    mockScenario = { prompts: [{ steps: [{ text: 'bye' }, { exit: 9 }] }] };
    const opened = await lease();
    await expect(opened.prompt('x', 10_000)).rejects.toMatchObject({ code: 'agy_stopped' });
    await waitUntil(() => antigravityPoolSnapshot().fronts.length === 0 && antigravityPoolSnapshot().sessions.length === 0);
    expect(antigravityPoolSnapshot()).toEqual({ fronts: [], sessions: [] });
    await opened.release(true);
    mockScenario = {};
    const next = await lease();
    expect(mockSpawns).toBe(2);
    await next.release(false);
  });

  test('a crash deletes the conversation of the cut turn before agy starts again, and keeps the one that ended cleanly', async () => {
    mockScenario = { prompts: [{ steps: [{ text: 'done' }] }, { steps: [{ text: 'half' }, { exit: 9 }] }] };
    const clean = bound(await lease());
    const cut = bound(await lease());
    const profile = clean.profile;
    for (const id of [clean.sessionId, cut.sessionId]) await writeConversation(profile.geminiDir, id);
    await clean.prompt('first', 10_000);
    await clean.release(true);
    expect(await fs.readdir(path.join(profile.root, 'running-turns'))).toEqual([]);
    const crashed = cut.prompt('second', 10_000);
    await expect(crashed).rejects.toMatchObject({ code: 'agy_stopped' });
    await cut.release(false);
    mockScenario = {};
    const next = await lease();
    expect(mockSpawns).toBe(2);
    expect(await conversationExists(profile.geminiDir, cut.sessionId)).toBe(false);
    expect(await conversationExists(profile.geminiDir, clean.sessionId)).toBe(true);
    expect(await fs.readdir(path.join(profile.root, 'running-turns'))).toEqual([]);
    await next.release(false);
  });

  test('closing a parked conversation keeps it for the next turn; a conversation FLUJO will not continue is deleted', async () => {
    mockScenario = { prompts: [{ steps: [{ text: 'one' }] }, { steps: [{ text: 'two' }] }] };
    _setAntigravityMemoryForTests({ usable: () => 2 * GiB, available: () => 16 * GiB });
    const parked = bound(await lease());
    const discarded = bound(await lease());
    const profile = parked.profile;
    for (const id of [parked.sessionId, discarded.sessionId]) await writeConversation(profile.geminiDir, id);
    await parked.prompt('first', 10_000);
    await parked.release(true);
    await discarded.prompt('second', 10_000);
    await discarded.release(false);
    expect(await conversationExists(profile.geminiDir, discarded.sessionId)).toBe(false);
    // One parked session fits this memory: a third one closes the oldest parked worker, but not its conversation.
    const third = await lease();
    await third.release(true);
    await waitUntil(() => !antigravityPoolSnapshot().sessions.some(session => session.id === parked.sessionId));
    expect(await conversationExists(profile.geminiDir, parked.sessionId)).toBe(true);
  });
});

/** A turn holds the session, as the adapter's turn does. */
function bound(held: AntigravityLease): AntigravityLease {
  held.bind({ update: () => {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }), tools: new Map() }, () => {});
  return held;
}

async function writeConversation(geminiDir: string, id: string): Promise<void> {
  const file = path.join(geminiDir, 'antigravity-cli', 'conversations', `${id}.db`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'conversation');
}

const conversationExists = (geminiDir: string, id: string) =>
  fs.stat(path.join(geminiDir, 'antigravity-cli', 'conversations', `${id}.db`)).then(() => true, () => false);

describe('the computer\'s Google sign-in', () => {
  const account = () => leaseAntigravitySession({ profile: antigravityAccountProfile(), apiKey: '', tools: [], model: 'default', deadlineAt: Date.now() + 20_000 });

  test('not signed in: agy is not started again until the person loads the model list or tests the model', async () => {
    mockScenario = { authenticate: { error: { code: -32000, message: 'Authentication required' } } };
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(mockSpawns).toBe(1);
    await expect(listAntigravityModels(antigravityAccountProfile(), '', { retrySignIn: true })).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(mockSpawns).toBe(2);
    mockScenario = {};
    await expect(runAntigravityRecheck(() => account())).resolves.toBeDefined();
    expect(mockSpawns).toBe(3);
  });

  test('a missing sign-in stays known after a restart: nothing nobody asked for starts agy, which would open Google\'s page', async () => {
    const lookUp = () => listAntigravityModels(antigravityAccountProfile(), '');
    const restarted = () => _resetAntigravityPoolForTests();
    mockScenario = { authenticate: { error: { code: -32000, message: 'Authentication required' } } };
    await expect(lookUp()).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(mockSpawns).toBe(1);
    await restarted();
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    await expect(lookUp()).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(mockSpawns).toBe(1);
    mockScenario = {};
    await expect(listAntigravityModels(antigravityAccountProfile(), '', { retrySignIn: true })).resolves.toMatchObject({ agentVersion: '1.5.22' });
    await restarted();
    await (await account()).release(false);
    await expect(lookUp()).resolves.toMatchObject({ agentVersion: '1.5.22' });
  });

  test('agy losing the sign-in while it runs is stopped; the model list stops showing it, and loading the list authenticates a new agy', async () => {
    mockScenario = { signedOutAfterSessions: 1 };
    const first = await account();
    await first.release(false);
    const generation = antigravitySignInGeneration('account');
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(antigravitySignInGeneration('account')).toBe(generation + 1);
    await waitUntil(() => antigravityPoolSnapshot().fronts.length === 0);
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(mockSpawns).toBe(1);
    mockScenario = {};
    await expect(listAntigravityModels(antigravityAccountProfile(), '', { retrySignIn: true })).resolves.toMatchObject({ agentVersion: '1.5.22' });
    expect(mockSpawns).toBe(2);
    expect(await count('authenticate')).toBe(2);
  });

  test('a key profile\'s agy that loses its key is started again for the next turn', async () => {
    mockScenario = { signedOutAfterSessions: 1 };
    const first = await lease();
    await first.release(false);
    await expect(lease()).rejects.toMatchObject({ code: 'agy_stopped' });
    mockScenario = {};
    const next = await lease();
    expect(mockSpawns).toBe(2);
    await next.release(false);
  });

  test('a sign-in reset keeps the conversation of a turn that ended cleanly while it waited', async () => {
    mockScenario = { prompts: [{ steps: [{ text: 'done' }] }] };
    const running = bound(await account());
    await writeConversation(running.profile.geminiDir, running.sessionId);
    const reset = resetAntigravityProfile('account');
    await running.prompt('x', 10_000);
    await running.release(true);
    await reset;
    expect(await conversationExists(running.profile.geminiDir, running.sessionId)).toBe(true);
    await resetAntigravityProfile('account', 'signed-in');
  });

  test('agy waiting for a browser sign-in on this computer is told as not signed in after a short wait, and not started again by the next turn', async () => {
    _setAgyAccountAuthenticateTimeoutForTests(300);
    try {
      mockScenario = { authenticate: { wait: true } };
      const started = Date.now();
      await expect(account()).rejects.toMatchObject({ code: 'sign_in_required', transient: false });
      expect(Date.now() - started).toBeLessThan(5_000);
      await waitUntil(async () => (await peerLog()).some(entry => entry.event === 'stdin-end'));
      await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
      expect(mockSpawns).toBe(1);
    } finally {
      _setAgyAccountAuthenticateTimeoutForTests(undefined);
    }
  });

  test('agy showing a Google sign-in link instead of answering is told as not signed in at once, and stopped', async () => {
    mockScenario = { authenticate: { printLink: true, wait: true } };
    const started = Date.now();
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(Date.now() - started).toBeLessThan(5_000);
    await waitUntil(async () => (await peerLog()).some(entry => entry.event === 'stdin-end'));
  });

  test('host access and PR 1\'s rules are checked for every turn, also on a running agy', async () => {
    const first = await account();
    await first.release(true);
    jest.mocked(assertHostAccess).mockRejectedValueOnce(Object.assign(new Error('host access required'), { code: 'host_access_required' }));
    await expect(account()).rejects.toThrow('host access required');
    const mayUse = jest.requireMock('@/backend/services/accounts/hostAccess').mayUseComputerSignIn as jest.Mock;
    mayUse.mockResolvedValueOnce(false);
    await expect(account()).rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
  });

  test('a sign-in or sign-out holds new turns at the gate and reopens it, setting or clearing the sign-in state', async () => {
    const running = await account();
    const reset = resetAntigravityProfile('account');
    const waiting = account();
    // Its host-access check is the last step before the gate; the checks after it only settle promises.
    await waitForCalls(jest.mocked(assertHostAccess), 2);
    await nextTurn();
    await running.release(true);
    await reset;
    expect(antigravityPoolSnapshot().fronts).toEqual([]);
    expect(await count('session/new')).toBe(1);
    const generation = antigravitySignInGeneration('account');
    await resetAntigravityProfile('account', 'signed-in');
    expect(antigravitySignInGeneration('account')).toBe(generation + 1);
    const opened = await waiting;
    await opened.release(false);

    await resetAntigravityProfile('account');
    await expect(leaseAntigravitySession({ profile: antigravityAccountProfile(), apiKey: '', tools: [], model: 'default', deadlineAt: Date.now() + 300 }))
      .rejects.toMatchObject({ code: 'sign_in_in_progress', transient: true });
    await resetAntigravityProfile('account', 'signed-out');
    await expect(account()).rejects.toMatchObject({ code: 'sign_in_required' });
    await resetAntigravityProfile('account');
    reopenAntigravityProfile('account');
    await expect(listAntigravityModels(antigravityAccountProfile(), '', { retrySignIn: true })).resolves.toMatchObject({ agentVersion: '1.5.22' });
  });

  test('a running turn is told to end when a reset finds it still running after its grace time', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      const running = await account();
      const cancelTurn = jest.fn();
      running.bind({ update: () => {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }), tools: new Map() }, cancelTurn);
      const reset = resetAntigravityProfile('account');
      await jest.advanceTimersByTimeAsync(2 * 60_000 + 1);
      expect(cancelTurn).toHaveBeenCalledTimes(1);
      jest.useRealTimers();
      await reset;
      reopenAntigravityProfile('account');
    } finally {
      jest.useRealTimers();
    }
  }, 30_000);

  test('a short-lived connection for sign-out is initialized, not authenticated, and stopped afterwards', async () => {
    const result = await withAntigravityConnection(antigravityAccountProfile(), 'sign-in', async connection => {
      expect(connection.capabilities).toEqual({ logout: true, pictures: true });
      await connection.authenticate();
      await connection.logout();
      return connection.agentVersion;
    });
    expect(result).toBe('1.5.22');
    expect(await methods()).toEqual(['initialize', 'authenticate', 'logout']);
    expect((await peerLog()).some(entry => entry.event === 'stdin-end')).toBe(true);
  });
});

test('the model list comes from a one-off session that is closed right away', async () => {
  const listed = await listAntigravityModels(await antigravityProfileFor('synthetic-key'), 'synthetic-key');
  expect(listed.models).toContainEqual({ id: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)' });
  expect(listed.agentVersion).toBe('1.5.22');
  expect(await count('session/close')).toBe(1);
  expect(antigravityPoolSnapshot().sessions).toEqual([]);
});
